import { createHash } from 'node:crypto'
import { link, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { prepareRouteReload, snapshotDigest } from './routeSnapshot'

async function routeFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'route-snapshot-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const geometryManifestPath = join(directory, 'design.edb')
  await writeFile(geometryManifestPath, 'installed design')
  const edit = {
    geometryManifestPath,
    workspaceHandle: 'ws',
    workspaceRevision: 2,
    sourceSha256: 'previous',
  }
  const current = { directory, workspaceHandle: 'ws', workspaceRevision: 3 }
  return { edit, current, path: geometryManifestPath }
}

it('adopts the installed revision and digest only after verification', async () => {
  const { edit, current } = await routeFixture()
  const verify = await prepareRouteReload(edit, () => current)
  expect(edit).toMatchObject({ workspaceRevision: 2, sourceSha256: 'previous' })
  await verify()
  expect(edit).toMatchObject({
    workspaceRevision: 3,
    sourceSha256: createHash('sha256').update('installed design').digest('hex'),
  })
})

it.each(['workspace', 'revision', 'file'])(
  'rejects a changed %s during reload',
  async (change) => {
    const { edit, current, path } = await routeFixture()
    const verify = await prepareRouteReload(edit, () => current)
    if (change === 'workspace') current.workspaceHandle = 'other'
    if (change === 'revision') current.workspaceRevision++
    if (change === 'file') {
      await writeFile(path + '.tmp', 'installed design')
      await rename(path + '.tmp', path)
    }
    await expect(verify()).rejects.toThrow('workspace changed')
    expect(edit).toMatchObject({ workspaceRevision: 2, sourceSha256: 'previous' })
  },
)

it('rejects hard-linked or symbolic staged snapshots', async () => {
  const { path } = await routeFixture()
  await link(path, path + '.stage')
  await expect(snapshotDigest(path + '.stage', true)).rejects.toThrow('Invalid route')
  await symlink(path, path + '.link')
  await expect(snapshotDigest(path + '.link', true)).rejects.toThrow('Invalid route')
})
