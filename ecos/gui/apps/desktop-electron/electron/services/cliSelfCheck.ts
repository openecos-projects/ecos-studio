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
  const match = detail.match(/\d+\.\d+\.\d+(?:(?:-|\+|\.)[0-9A-Za-z.-]+|(?:a|b|rc)\d+)?/)
  return match ? match[0] : null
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

export async function runSelfCheck(
  spawnImpl: CliSpawnLike,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  expectedVersion?: string,
): Promise<CliInstallSelfCheck> {
  const run = (args: string[]) => probe(args, spawnImpl, executable, env, timeoutMs)
  const version = await run(['--version'])
  if (!version.ok) return version
  const protocol = await runVersionContractProbe(spawnImpl, executable, env, timeoutMs)
  if (!protocol.ok) return protocol
  try {
    checkCompatibility(protocol.contract, expectedVersion)
  } catch (error) {
    return { ok: false, detail: String(error) }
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
      return { ok: false, detail: String(error) }
    }
  }
  for (const args of probes) {
    const result = await run(args)
    if (!result.ok)
      return { ok: false, detail: args[0] + ' failed: ' + (result.detail ?? 'no output') }
  }
  return version
}
