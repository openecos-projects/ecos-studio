import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { StudioStorageService } from './studioStorageService'

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'ecos-studio-storage-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  return {
    base,
    openPath: vi.fn<(path: string) => Promise<string>>().mockResolvedValue(''),
  }
}

it('accounts for project files, registered workspaces, and managed cache once', async () => {
  const { base, openPath } = await fixture()
  const project = join(base, 'project')
  const baseline = join(project, 'baseline')
  const nested = join(baseline, 'nested')
  const managed = join(project, 'managed')
  await Promise.all(
    [nested, managed, join(project, '.ecos')].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  )
  const manifest = JSON.stringify({
    project_id: 'storage',
    name: 'Storage demo',
    qor_baseline: { workspace_id: 'base' },
    workspaces: [
      { workspace_id: 'base', workspace_path: 'baseline', name: 'Baseline' },
      { workspace_id: 'nested', workspace_path: nested },
      { workspace_id: 'missing', workspace_path: 'missing' },
    ],
  })
  const meta = JSON.stringify({ workspaceAnnotations: { nested: { pinned: true } } })
  await Promise.all([
    writeFile(join(project, 'project.json'), manifest),
    writeFile(join(project, '.ecos', 'studio_meta.json'), meta),
    writeFile(join(nested, 'routed.gds'), Buffer.alloc(120)),
    writeFile(join(managed, 'tool'), Buffer.alloc(20)),
  ])
  const storage = new StudioStorageService({ openPath, resourceRoot: managed })
  const result = await storage.inspect([
    project,
    nested,
    project,
    'relative',
    project + '/../project',
  ])
  const totalProjectBytes = 120 + Buffer.byteLength(manifest) + Buffer.byteLength(meta)
  expect(result).toMatchObject({
    totalProjectBytes,
    resourceCacheBytes: 20,
    totalBytes: totalProjectBytes + 20,
    truncated: false,
    projects: [
      {
        projectRoot: project,
        name: 'Storage demo',
        totalBytes: totalProjectBytes,
        workspaces: [
          {
            workspaceId: 'base',
            sizeBytes: 120,
            exists: true,
            isBaseline: true,
            pinned: false,
          },
          {
            workspaceId: 'nested',
            sizeBytes: 120,
            exists: true,
            isBaseline: false,
            pinned: true,
          },
          { workspaceId: 'missing', sizeBytes: 0, exists: false },
        ],
      },
      { projectRoot: nested, totalBytes: 120 },
    ],
  })
  expect(Number.isNaN(Date.parse(result.scannedAt))).toBe(false)
})

it('skips links and escaping workspace paths, and opens only inspected existing directories', async () => {
  const { base, openPath } = await fixture()
  const project = join(base, 'project')
  const outside = join(base, 'outside')
  const good = join(project, 'good')
  const link = join(project, 'link')
  const alias = join(base, 'alias')
  await Promise.all([mkdir(good, { recursive: true }), mkdir(outside)])
  await writeFile(join(outside, 'secret'), Buffer.alloc(10_000))
  await symlink(outside, link, 'dir')
  await symlink(project, alias, 'dir')
  await symlink(join(outside, 'secret'), join(good, 'file-link'))
  const manifest = JSON.stringify({
    workspaces: [
      { workspace_id: 'outside', workspace_path: '../outside' },
      { workspace_id: 'link', workspace_path: 'link' },
      { workspace_id: 'good', workspace_path: 'good' },
    ],
  })
  await writeFile(join(project, 'project.json'), manifest)
  const showItemInFolder = vi.fn()
  const storage = new StudioStorageService({ openPath, showItemInFolder })
  await expect(storage.openInFolder(good)).resolves.toBe(false)
  const result = await storage.inspect([project, alias, join(alias, 'good')])
  expect(result.projects).toHaveLength(1)
  expect(result.totalProjectBytes).toBe(Buffer.byteLength(manifest))
  expect(result.projects[0]?.workspaces.map(({ exists }) => exists)).toEqual([
    false,
    false,
    true,
  ])
  await expect(storage.openInFolder(outside)).resolves.toBe(false)
  await expect(storage.openInFolder(link)).resolves.toBe(false)
  await expect(storage.openInFolder(join(project, 'project.json'))).resolves.toBe(true)
  await expect(storage.openInFolder(join(good, 'file-link'))).resolves.toBe(false)
  expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(join(project, 'project.json'))
  await expect(storage.openInFolder(project + '/good/..')).resolves.toBe(false)
  await expect(storage.openInFolder(good)).resolves.toBe(true)
  expect(openPath).toHaveBeenCalledExactlyOnceWith(good)
  await mkdir(join(outside, 'good'))
  await rm(project, { recursive: true })
  await symlink(outside, project, 'dir')
  await expect(storage.openInFolder(good)).resolves.toBe(false)
})

it('marks depth and entry limits and ignores unsafe metadata files', async () => {
  const { base, openPath } = await fixture()
  const deep = join(base, 'one', 'two')
  await mkdir(deep, { recursive: true })
  await writeFile(join(deep, 'layout'), 'not visited')
  await expect(
    new StudioStorageService({ openPath, maxDepth: 1 }).inspect([base]),
  ).resolves.toMatchObject({ truncated: true, totalBytes: 0, resourceCacheBytes: null })
  await expect(
    new StudioStorageService({ openPath, maxEntries: 1 }).inspect([base]),
  ).resolves.toMatchObject({ truncated: true, totalBytes: 0 })
  await mkdir(join(base, '.ecos'))
  await symlink(join(deep, 'layout'), join(base, '.ecos', 'studio_meta.json'))
  await expect(
    new StudioStorageService({ openPath }).inspect([base]),
  ).resolves.toMatchObject({ truncated: true })
})

it('does not grant arbitrary folders through manifest-required scans', async () => {
  const { base, openPath } = await fixture()
  const storage = new StudioStorageService({ openPath, requireProjectManifest: true })
  await expect(storage.inspect([base])).resolves.toMatchObject({ projects: [] })
  await expect(storage.openInFolder(base)).resolves.toBe(false)
  expect(openPath).not.toHaveBeenCalled()
})

it('counts shared CAS inodes once across views, cache and project trees', async () => {
  const { base, openPath } = await fixture()
  const data = join(base, 'data'),
    cache = join(base, 'cache')
  await mkdir(data)
  await mkdir(cache)
  const file = join(data, 'object')
  await writeFile(file, '12345')
  for (const path of [
    join(data, 'view'),
    join(cache, 'copy'),
    join(base, 'project-link'),
  ])
    await link(file, path)
  await writeFile(join(cache, 'download'), 'ab')
  const storage = new StudioStorageService({
    openPath,
    sharedDataRoots: [data],
    resourceRoots: [cache],
  })
  expect(await storage.inspect([base])).toMatchObject({
    sharedDataBytes: 5,
    resourceCacheBytes: 2,
    totalProjectBytes: 0,
    totalBytes: 7,
    truncated: false,
  })
})
