import { pdkSignature, pdkProfile } from './pdkSignature'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { ManualPdkConfiguration } from '@ecos-studio/shared'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'

export function createCachedPdkVerifier(
  executable: () => string | null,
  verify: (root: string, command: string) => Promise<ManualPdkConfiguration>,
) {
  type Verified = { signature: string; files: ManualPdkConfiguration }
  const cache = new Map<string, { expires: number; result: Promise<Verified> }>()
  return async (root: string, refresh = false) => {
    const command = executable()
    if (!command) throw new Error('ECC PDK verification is unavailable')
    const canonical = await realpath(root)
    const hit = cache.get(canonical)
    if (!refresh && hit && hit.expires > Date.now()) {
      const { files, signature } = await hit.result
      if (signature === (await pdkSignature(canonical, command, files)))
        return structuredClone(files)
      const concurrent = cache.get(canonical)
      if (concurrent && concurrent !== hit)
        return structuredClone((await concurrent.result).files)
    }
    const result = verify(canonical, command).then(async (files) => ({
      files,
      signature: await pdkSignature(canonical, command, files),
    }))
    if (cache.size >= 64) cache.delete(cache.keys().next().value!)
    cache.set(canonical, { expires: Date.now() + 30000, result })
    try {
      return structuredClone((await result).files)
    } catch (error) {
      if (cache.get(canonical)?.result === result) cache.delete(canonical)
      throw error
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
  const absolute = (v: unknown): v is string => typeof v === 'string' && isAbsolute(v)
  const paths = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.every(absolute)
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
        timeoutMs: 30000,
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
  const records = parseVerifyRecords(response.stdout)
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
