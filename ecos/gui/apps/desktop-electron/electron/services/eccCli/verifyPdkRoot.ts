import { pdkSignature, pdkProfile } from './pdkSignature'
import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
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
        if (profile) throw error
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
      return null
    })
  if (response) {
    const records = parseVerifyRecords(response.stdout)
    const record =
      Array.isArray(records) &&
      records.find((r) => r?.pdk === 'verify' && r.status === 'pass')
    if (
      absolute(record?.tech_lef_path) &&
      paths(record.lef_paths) &&
      paths(record.lib_paths)
    )
      return {
        techLef: record.tech_lef_path,
        cellLefs: record.lef_paths,
        liberty: record.lib_paths,
      }
  }
  const directory = await mkdtemp(join(tmpdir(), 'ecos-pdk-verify-'))
  try {
    // Older CLIs resolve the installed PDK defaults during workspace creation.
    await writeFile(
      join(directory, 'preview.v'),
      'module preview(input clk); endmodule\n',
    )
    await writeFile(
      join(directory, 'ecc.toml'),
      `[design]
name = "preview"
top = "preview"
clock_port = "clk"
frequency_mhz = 100
rtl = ["preview.v"]
[flow]
preset = "rtl2gds"
[pdk]
name = "ics55"
root = ${JSON.stringify(root)}
`,
    )
    await cli.run(
      [
        'workspace',
        'create',
        'preview',
        '--from',
        'synthesis',
        '--to',
        'synthesis',
        '--project',
        directory,
        '--plain',
      ],
      {
        cwd: directory,
        timeoutMs: 30_000,
      },
    )
    const config = JSON.parse(
      await readFile(join(directory, 'preview', 'config', 'db_ecc.json'), 'utf8'),
    )
    const input = config?.INPUT
    if (
      !absolute(input?.tech_lef_path) ||
      !paths(input.lef_paths) ||
      !paths(input.lib_path)
    ) {
      throw new Error('ECC workspace configuration is missing default PDK resources')
    }
    return {
      techLef: input.tech_lef_path,
      cellLefs: input.lef_paths,
      liberty: input.lib_path,
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
