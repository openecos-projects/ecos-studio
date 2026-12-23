import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { pdkProfile } from './eccCli/pdkSignature'
import {
  EXPECTED_ECC_COMMIT,
  normalizeEccVersion,
  type CliInstallSelfCheck,
} from '@ecos-studio/shared'

/** Minimal child-process surface the self-check consumes. */
export interface CliSelfCheckChild {
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
}

export type CliSpawnLike = (
  command: string,
  args: readonly string[],
  options: import('node:child_process').SpawnOptions & { timeout?: number },
) => CliSelfCheckChild

/** ADR-D7 strict 7-field `ecc version --json` contract. */
export interface EccVersionContract {
  readonly schema_version: 2
  readonly version: string
  readonly commit: string
  readonly cli_protocol_version: 2
  readonly workspace_schema_version: 3
  readonly pdk_schema: 'ics55-v2'
  readonly supported_pdk_profiles: readonly string[]
}

/**
 * Validates the strict 7-field ADR-D7 `ecc version --json` output.
 * Returns null if the JSON is malformed or violates required protocol/schema versions.
 */
const FROZEN_D7_VERSION_KEYS = new Set([
  'schema_version',
  'version',
  'commit',
  'cli_protocol_version',
  'workspace_schema_version',
  'pdk_schema',
  'supported_pdk_profiles',
])

export function parseEccVersionContract(raw: string | null): EccVersionContract | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.trim())
  } catch {
    return null
  }
  return versionContract(parsed)
}

const requiredProfiles = ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full']

function versionContract(parsed: unknown): EccVersionContract | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  // P1-N18 / ADR-D7: Reject unexpected extra fields beyond the 7 frozen contract keys.
  const keys = Object.keys(obj)
  if (
    keys.length !== FROZEN_D7_VERSION_KEYS.size ||
    !keys.every((k) => FROZEN_D7_VERSION_KEYS.has(k))
  ) {
    return null
  }
  if (obj.schema_version !== 2) return null
  if (typeof obj.version !== 'string' || !obj.version.trim()) return null
  if (typeof obj.commit !== 'string' || !obj.commit.trim()) return null
  if (obj.cli_protocol_version !== 2) return null
  if (obj.workspace_schema_version !== 3) return null
  if (obj.pdk_schema !== 'ics55-v2') return null
  const profiles = obj.supported_pdk_profiles
  if (
    !Array.isArray(profiles) ||
    !requiredProfiles.every((tier) => profiles.includes(tier)) ||
    !profiles.every((tier) => requiredProfiles.includes(tier) || tier === 'ics55-9t-ccs')
  ) {
    return null
  }
  return {
    schema_version: 2,
    version: obj.version,
    commit: obj.commit,
    cli_protocol_version: 2,
    workspace_schema_version: 3,
    pdk_schema: obj.pdk_schema,
    supported_pdk_profiles: profiles,
  }
}

/**
 * Runs `<executable> version --json` and validates strict 7-field ADR-D7 compatibility.
 */
export function runVersionContractProbe(
  spawnImpl: CliSpawnLike,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ ok: true; contract: EccVersionContract } | { ok: false; detail: string }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (
      result: { ok: true; contract: EccVersionContract } | { ok: false; detail: string },
    ): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    try {
      const child = spawnImpl(executable, ['version', '--json'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      child.on('error', (error: Error) => {
        finish({ ok: false, detail: `spawn failed: ${error.message}` })
      })
      child.on('close', (code: number | null) => {
        if (code !== 0) {
          finish({
            ok: false,
            detail:
              `ecc version --json exited with code ${code ?? 'null'}: ${stderr.trim() || stdout.trim()}`.trim(),
          })
          return
        }
        const contract = parseEccVersionContract(stdout)
        if (!contract) {
          finish({
            ok: false,
            detail: 'ecc version --json failed strict 7-field ADR-D7 contract validation',
          })
          return
        }
        finish({ ok: true, contract })
      })
    } catch (error) {
      finish({
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })
}

/**
 * Best-effort semver extraction from `<ecc> --version` output. Returns null
 * when the output carries no full version (callers then skip version drift
 * reporting rather than guess).
 */
export function parseVersionFromSelfCheckDetail(detail: string | null): string | null {
  if (!detail) return null
  const match = detail
    .trim()
    .match(
      /^ecc(?:,? version)?[ \t]+v?(\d+\.\d+\.\d+(?:(?:a|b|rc)\d+|[-.][0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/i,
    )
  return match?.[1] ?? null
}

export function pdkFailureSummary(detail: string | null): string {
  const raw = detail?.replace(/^pdk failed:\s*/i, '').trim() ?? ''
  const hint = '请检查 PDK 根目录和校验清单后重试。'
  let reason = ''
  try {
    const payload: unknown = JSON.parse(raw)
    const entries = Array.isArray(payload) ? payload : [payload]
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const message = [
        entry.reason,
        entry.message,
        entry.error?.message,
        entry.error,
      ].find((value) => typeof value === 'string' && value.trim())
      if (message) {
        reason = message
        if (entry.kind === 'error' || entry.reason) break
      }
    }
  } catch {
    // Never expose an incomplete JSON document or a list of filesystem paths.
    if (!raw.startsWith('[') && !raw.startsWith('{')) reason = raw
  }
  if (/Ambiguous PDK manifests/i.test(raw))
    return 'PDK 校验失败：Ambiguous PDK manifests。请检查 PDK 根目录与 sha256/ 下是否存在重复的校验清单。'
  const line = reason
    .trim()
    .split(/[\r\n]/, 1)[0]
    .slice(0, 160)
  return line ? 'PDK 校验失败：' + line + '。' + hint : 'PDK 校验失败。' + hint
}

/**
 * Run `<executable> --version` with the given env and capture whether the
 * bundle binary is usable on this host. Never rejects: environmental
 * failures (missing nix-ld, broken loaders) come back as a failed check
 * with the captured output.
 */
function probe(
  args: string[],
  spawnImpl: CliSpawnLike,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CliInstallSelfCheck> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: CliInstallSelfCheck): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    try {
      const child = spawnImpl(executable, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
      })
      let output = ''
      let diagnostics = ''
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
      })
      child.stderr.on('data', (chunk: Buffer) => {
        diagnostics += chunk.toString()
      })
      child.on('error', (error: Error) => {
        finish({ ok: false, detail: `${output}spawn failed: ${error.message}`.trim() })
      })
      child.on('close', (code: number | null) => {
        const trimmed = (code === 0 ? output : output + diagnostics).trim()
        // P1-16: Empty --version output MUST NOT pass self-check even if exit code is 0.
        if (code !== 0 || (args[0] === '--version' && trimmed === '')) {
          finish({
            ok: false,
            detail:
              trimmed === ''
                ? `ecc ${args.join(' ')} produced empty output (exit code ${code ?? 'null'})`
                : trimmed,
          })
          return
        }
        finish({ ok: true, detail: trimmed })
      })
    } catch (error) {
      finish({
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })
}

export function checkCapabilities(text: string, expectedVersion?: string) {
  checkCompatibility(JSON.parse(text), expectedVersion)
}

export function checkCompatibility(info: unknown, expectedVersion?: string) {
  const contract = versionContract(info)
  if (
    !contract ||
    (expectedVersion !== undefined &&
      (normalizeEccVersion(contract.version.replace(/^v/i, '')) !==
        normalizeEccVersion(expectedVersion) ||
        contract.commit !== EXPECTED_ECC_COMMIT))
  ) {
    throw new Error(
      'Incompatible ECC source commit, CLI protocol or ICS55 9T capabilities',
    )
  }
}

/** Coalesce repeat checks of the active executable. Never cache a failed probe. */
export function cacheEccExecutableCheck<T>(
  check: (executable: string, expectedVersion?: string) => Promise<T>,
) {
  let cached: { identity: string; result: Promise<T> } | undefined
  return async (executable: string, expectedVersion?: string): Promise<T> => {
    const file = await stat(executable, { bigint: true })
    const identity = JSON.stringify([
      executable,
      expectedVersion,
      String(file.dev),
      String(file.ino),
      String(file.ctimeNs),
      String(file.size),
    ])
    if (cached?.identity === identity) return cached.result
    const result = check(executable, expectedVersion)
    cached = { identity, result }
    try {
      return await result
    } catch (error) {
      if (cached?.result === result) cached = undefined
      throw error
    }
  }
}

/** Probe the executable itself. Older releases can share a version with a 9T build. */
export async function assertEccCapabilities(
  executable: string,
  env: NodeJS.ProcessEnv,
  options: { spawn?: CliSpawnLike; timeoutMs?: number; expectedVersion?: string } = {},
): Promise<void> {
  const result = await runVersionContractProbe(
    options.spawn ?? (spawn as unknown as CliSpawnLike),
    executable,
    env,
    options.timeoutMs ?? 30_000,
  )
  if (!result.ok) {
    throw new Error(`ECC with ICS55 9T support is required: ${result.detail}`)
  }
  checkCompatibility(result.contract, options.expectedVersion)
}

export async function runSelfCheck(
  spawnImpl: CliSpawnLike,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  expectedVersion?: string,
): Promise<CliInstallSelfCheck> {
  return (
    await runSelfCheckWithVersion(spawnImpl, executable, env, timeoutMs, expectedVersion)
  ).selfCheck
}

export async function runSelfCheckWithVersion(
  spawnImpl: CliSpawnLike,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  expectedVersion?: string,
): Promise<{ selfCheck: CliInstallSelfCheck; installedVersion: string | null }> {
  const run = (args: string[]) => probe(args, spawnImpl, executable, env, timeoutMs)
  const version = await run(['--version'])
  if (!version.ok) return { selfCheck: version, installedVersion: null }
  const protocol = await runVersionContractProbe(spawnImpl, executable, env, timeoutMs)
  if (!protocol.ok)
    return {
      selfCheck: protocol,
      installedVersion: parseVersionFromSelfCheckDetail(version.detail),
    }
  const installedVersion = protocol.contract.version.trim().replace(/^v/i, '')
  const failure = (detail: string) => ({
    selfCheck: { ok: false, detail },
    installedVersion,
  })
  try {
    checkCompatibility(protocol.contract, expectedVersion)
  } catch (error) {
    return failure(String(error))
  }
  const pdk = env.ECC_PDK_ROOT || env.CHIPCOMPILER_ICS55_PDK_ROOT
  const probes = [['doctor', '--json']]
  if (pdk) {
    try {
      const profile = await pdkProfile(pdk)
      probes.push([
        'pdk',
        'verify',
        '--root',
        pdk,
        '--pdk',
        'ics55',
        '--profile',
        profile ?? 'auto',
        '--json',
      ])
    } catch (error) {
      return failure(String(error))
    }
  }
  for (const args of probes) {
    const result = await run(args)
    if (!result.ok)
      return failure(
        args[0] === 'pdk'
          ? pdkFailureSummary(result.detail)
          : args[0] + ' failed: ' + (result.detail ?? 'no output'),
      )
  }
  return { selfCheck: version, installedVersion }
}
