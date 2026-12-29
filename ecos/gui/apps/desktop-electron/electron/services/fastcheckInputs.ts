import { lstat, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import type { WorkspaceFastcheckRequest } from '@ecos-studio/shared'
import { containedFile } from './rtlPatch'
import { parseFilelistContent } from './designFilelist'

async function collectSources(
  root: string,
  dir: string,
  paths: Set<string>,
  recursive = true,
) {
  const directory = join(root, dir)
  const stat = await lstat(directory).catch((e) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (!stat?.isDirectory()) return
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (recursive && entry.isDirectory()) await collectSources(root, path, paths)
    else if (entry.isFile() && /\.(v|sv|vh|svh)$/i.test(entry.name)) paths.add(path)
  }
}
export async function fastcheckInputs(input: WorkspaceFastcheckRequest) {
  const config = await readFile(
    await containedFile(input.projectRoot, 'ecc.toml'),
    'utf8',
  ).catch((e) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
  const design = parse(config).design
  const declared =
    design && typeof design === 'object' && 'rtl' in design ? design.rtl : undefined
  const configured =
    input.files ??
    (typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared : [])
  const files = new Set<string>()
  const includes = new Set<string>()
  for (const entry of configured) {
    if (typeof entry !== 'string') throw Error('Expected RTL source path')
    if (/\.(?:f|flist|filelist|fl)$/i.test(entry)) {
      const list = await readFile(await containedFile(input.projectRoot, entry), 'utf8')
      for (const line of parseFilelistContent(list)) {
        if (line.kind === 'file') files.add(join(dirname(entry), line.path))
        else if (line.raw.trim().startsWith('+incdir+')) {
          for (const d of line.raw.trim().slice(8).split('+').filter(Boolean))
            includes.add(join(dirname(entry), d))
        }
      }
    } else files.add(entry.replace(/^\.\//, ''))
  }
  const staged = new Set<string>()
  if (!configured.length) {
    await collectSources(input.projectRoot, 'rtl', staged)
    for (const path of staged) if (/\.(?:v|sv)$/i.test(path)) files.add(path)
  }
  for (const override of input.overrides) files.add(override.path)
  for (const path of files) {
    staged.add(path)
    includes.add(dirname(path))
  }
  for (const dir of includes) {
    // Validate every parent before walking a filelist include directory.
    if (dir !== '.')
      await containedFile(input.projectRoot, join(dir, '__fastcheck_probe__'))
    await collectSources(input.projectRoot, dir, staged, dir !== '.')
  }
  for (const path of staged) includes.add(dirname(path))
  const units = [...files].filter((p) => /\.(?:sv|v)$/i.test(p))
  const top =
    input.top ??
    (design &&
    typeof design === 'object' &&
    'top' in design &&
    typeof design.top === 'string'
      ? design.top
      : undefined)
  return { staged, units: units.length ? units : [...files], includes, top }
}
