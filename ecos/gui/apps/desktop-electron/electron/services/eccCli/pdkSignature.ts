import { readFile, realpath, stat } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import type { ManualPdkConfiguration } from '@ecos-studio/shared'

async function metadata(path: string) {
  try {
    const { dev, ino, ctimeMs, mtimeMs, size } = await stat(path)
    return [path, dev, ino, ctimeMs, mtimeMs, size]
  } catch {
    return [path, null]
  }
}

async function optionalText(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function pdkProfile(root: string) {
  const view = await optionalText(join(root, '.ecos-view.json'))
  if (!view) return
  const id = JSON.parse(view).pdk_profile
  return ['lite', 'standard', 'full'].find((tier) => id === 'ics55-9t-' + tier)
}

// Include the exact LEF/Liberty inputs returned by ECC, even for an imported
// PDK with a nonstandard layout. Never recursively hash gigabytes on a hit.
export async function pdkSignature(
  root: string,
  command: string,
  files: ManualPdkConfiguration,
) {
  const view = await optionalText(join(root, '.ecos-view.json'))
  const markers = [view, await optionalText(join(root, '.ecos-complete.json'))]
  if (view) {
    const meta = JSON.parse(view)
    if (meta.complete === false || meta.integrity === 'failed')
      throw new Error('Incomplete PDK view')
    for (const layer of meta.layers ?? []) {
      if (!/^[a-f0-9]{64}$/.test(layer.tree_sha256))
        throw new Error('Invalid PDK tree identity')
      const marker = await optionalText(
        join(root, '../../../trees', layer.tree_sha256, '.ecos-complete.json'),
      )
      if (!marker || JSON.parse(marker).tree_sha256 !== layer.tree_sha256)
        throw new Error('Incomplete PDK layer')
      markers.push(marker)
    }
  }
  const paths = [files.techLef, ...files.cellLefs, ...files.liberty]
  return JSON.stringify([
    'ics55-v2/1',
    await metadata(await realpath(command)),
    await metadata(root),
    markers,
    await optionalText(join(root, 'VERSION')),
    await Promise.all(
      paths.map((file) => metadata(isAbsolute(file) ? file : join(root, file))),
    ),
  ])
}
