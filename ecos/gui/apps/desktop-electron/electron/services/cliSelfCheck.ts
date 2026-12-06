import { supportsEccCliContract } from './eccCli/contract'
import type { CliInstallSelfCheck } from '@ecos-studio/shared'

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

/**
 * Best-effort semver extraction from a recorded ECC self-check detail. Returns null
 * when the output carries no full version (callers then skip version drift
 * reporting rather than guess).
 */
export function parseVersionFromSelfCheckDetail(detail: string | null): string | null {
  if (!detail) return null
  const match = detail.match(/\d+\.\d+\.\d+(?:(?:-|\+|\.)[0-9A-Za-z.-]+|(?:a|b|rc)\d+)?/)
  return match ? match[0] : null
}

/**
 * Run `<executable> version --json` with the given env and capture whether the
 * bundle binary is usable on this host. Never rejects: environmental
 * failures (missing nix-ld, broken loaders) come back as a failed check
 * with the captured output.
 */
export function runSelfCheck(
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
      const child = spawnImpl(executable, ['version', '--json'], {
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
        finish({
          ok: false,
          detail: `${diagnostics} spawn failed: ${error.message}`.trim(),
        })
      })
      child.on('close', (code: number | null) => {
        if (code !== 0) {
          finish({
            ok: false,
            detail: (diagnostics || output).trim() || 'ECC version probe failed',
          })
          return
        }
        try {
          const value: unknown = JSON.parse(output)
          if (supportsEccCliContract(value)) {
            finish({ ok: true, detail: typeof value.ecc === 'string' ? value.ecc : null })
            return
          }
        } catch {
          // Older bundles may print plain text or malformed JSON.
        }
        finish({ ok: false, detail: 'Installed ECC does not support CLI contract 1.' })
      })
    } catch (error) {
      finish({
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })
}
