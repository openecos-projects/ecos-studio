import { pdkSignature, pdkProfile } from './pdkSignature'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { ManualPdkConfiguration } from '@ecos-studio/shared'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'

export const DEFAULT_PDK_VERIFY_TIMEOUT_MS = 600_000

export function pdkVerifyTimeout(env: NodeJS.ProcessEnv = process.env) {
  const ms = Number(
    env.ECOS_PDK_VERIFY_TIMEOUT_MS ?? process.env.ECOS_PDK_VERIFY_TIMEOUT_MS,
  )
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647
    ? ms
    : DEFAULT_PDK_VERIFY_TIMEOUT_MS
}

// Resource Manager and the external CLI self-check run in the same process.
// The cache key includes the executable, whose identity is rechecked on hits.
type Verified = { signature: string; files: ManualPdkConfiguration; expires: number }
const cache = new Map<string, Verified>()
const pending = new Map<string, Promise<ManualPdkConfiguration>>()

export function createCachedPdkVerifier(
  executable: () => string | null,
  verify: (root: string, command: string) => Promise<ManualPdkConfiguration>,
) {
  return async (root: string, refresh = false) => {
    const command = executable()
    if (!command) throw new Error('ECC PDK verification is unavailable')
    const canonical = await realpath(root)
    const key = JSON.stringify([canonical, command])
    const hit = cache.get(key)
    if (
      !refresh &&
      hit &&
      hit.expires > Date.now() &&
      hit.signature === (await pdkSignature(canonical, command, hit.files))
    ) {
      return structuredClone(hit.files)
    }
    const current = pending.get(key)
    if (current) return structuredClone(await current)
    const replacement = cache.get(key)
    if (replacement && replacement !== hit) return structuredClone(replacement.files)
    cache.delete(key)
    const result = verify(canonical, command).then(async (files) => {
      const signature = await pdkSignature(canonical, command, files)
      if (cache.size >= 64) cache.delete(cache.keys().next().value!)
      cache.set(key, { files, signature, expires: Date.now() + 600_000 })
      return files
    })
    pending.set(key, result)
    try {
      return structuredClone(await result)
    } finally {
      pending.delete(key)
    }
  }
}

function parseVerifyRecords(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function verifyIcs55PdkRoot(
  cli: EccCliProcess,
  root: string,
): Promise<ManualPdkConfiguration> {
  const profile = await pdkProfile(root)
  const response = await cli
    .run(
      [
        'pdk',
        'verify',
        '--root',
        root,
        '--pdk',
        'ics55',
        ...(profile ? ['--profile', profile] : []),
        '--json',
      ],
      {
        timeoutMs: pdkVerifyTimeout(),
      },
    )
    .catch((error: unknown) => {
      if (error instanceof EccCliCommandError) {
        const records = parseVerifyRecords(error.stdout)
        const failure =
          Array.isArray(records) &&
          records.find((r) => r?.pdk === 'verify' && r.status !== 'pass')
        if (failure)
          throw new Error(
            typeof failure.reason === 'string'
              ? failure.reason
              : 'ECC PDK verification failed',
          )
      }
      throw error
    })
  return parseVerifiedPdk(response.stdout)
}

export function parseVerifiedPdk(stdout: string): ManualPdkConfiguration {
  const absolute = (v: unknown): v is string => typeof v === 'string' && isAbsolute(v)
  const paths = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.every(absolute)
  const records = parseVerifyRecords(stdout)
  const record =
    Array.isArray(records) &&
    records.find((r) => r?.pdk === 'verify' && r.status === 'pass')
  if (
    !absolute(record?.tech_lef_path) ||
    !paths(record.lef_paths) ||
    !paths(record.lib_paths)
  ) {
    throw new Error(
      'ECC did not verify the required ICS55 9T technology, LEF and Liberty files',
    )
  }
  return {
    techLef: record.tech_lef_path,
    cellLefs: record.lef_paths,
    liberty: record.lib_paths,
  }
}
