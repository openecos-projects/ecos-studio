import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import type { EccWorkspaceOpenResult } from '@ecos-studio/shared'

export interface EditSnapshot {
  geometryManifestPath: string
  workspaceHandle: string
  workspaceRevision: number
  sourceSha256?: string
}

async function readSnapshot(path: string, staged: boolean) {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile() || (staged && stat.nlink !== 1n))
    throw new Error('Invalid route snapshot file')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { stat, sha256: hash.digest('hex') }
}

export async function snapshotDigest(path: string, staged = false): Promise<string> {
  return (await readSnapshot(path, staged)).sha256
}

// Bind the next save to the file the viewer installed. Checking the file stamp
// across the reload catches replacements without hashing a large design twice.
export async function prepareRouteReload(
  edit: EditSnapshot,
  session: () => EccWorkspaceOpenResult | Promise<EccWorkspaceOpenResult> | undefined,
) {
  const current = await session()
  const revision = current?.workspaceRevision
  if (
    current?.workspaceHandle !== edit.workspaceHandle ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw new Error('ECC did not return the current workspace revision.')

  const path = edit.geometryManifestPath
  const { stat: before, sha256 } = await readSnapshot(path, false)
  return async () => {
    const verified = await session()
    const after = await lstat(path, { bigint: true })
    if (
      verified?.workspaceHandle !== edit.workspaceHandle ||
      verified.workspaceRevision !== revision ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.ctimeNs !== after.ctimeNs ||
      before.mtimeNs !== after.mtimeNs
    )
      throw new Error(
        'The workspace changed while loading the ECCDB snapshot. Reopen the editor.',
      )
    edit.workspaceRevision = revision
    edit.sourceSha256 = sha256
  }
}
