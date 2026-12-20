import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { previewSlim, slimIntermediates, slimCandidates } from './workspaceSlimService'
import { readProjectManifest } from './eccCli/persistedState'
import { withExclusiveFlock } from './eccCli/workspaceReadLock.testUtils'

const step = '01_routing_ecc'
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'slim-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const scope = {
    projectRoot: root,
    currentDirectory: join(root, 'current'),
    isActive: () => false,
  }
  const old = join(root, 'runs', 'old')
  const at = (path: string) => join(old, path)
  async function put(path: string, content = 'keep') {
    await mkdir(dirname(at(path)), { recursive: true })
    await writeFile(at(path), content)
  }
  const manifest = (status = 'success', workspace_path = 'runs/old') =>
    writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'p',
        name: 'p',
        design_name: 'top',
        root_path: root,
        base_design: {},
        objectives: {},
        workspaces: [
          { workspace_id: 'current', workspace_path: 'current' },
          { workspace_id: 'old', workspace_path, status },
        ],
      }),
    )
  const flow = (state = 'success') =>
    put(
      'home/flow.json',
      JSON.stringify({
        schema_version: 3,
        steps: [{ name: 'routing', directory: step, state }],
      }),
    )
  await manifest()
  await flow()
  return {
    root,
    old,
    scope,
    at,
    put,
    manifest,
    flow,
    preview: () => previewSlim(scope, 'old'),
    execute: (id: string) => slimIntermediates(scope, 'old', id),
  }
}

it('previews exact relative targets, preserves RTL, reports and receipts, and only unlinks confirmed intermediates', async () => {
  const f = await fixture()
  const targets = [
    'tmp/nested/cache',
    'work/restart',
    'output/geometry/epoch/chunk.bin',
    'output/layout.ODB',
    'output/final.gds.gz',
    'output/nets.spef',
  ]
    .map((path) => step + '/' + path)
    .sort()
  for (const path of targets) await f.put(path, '12345')
  const kept = [
    'origin/top.sv',
    'ecc.toml',
    'config/params.toml',
    'project.json',
    'home/checklist.json',
    'unknown/output/top.odb',
    'log/tmp/cache',
    ...[
      'tmp/rtl.v',
      'tmp/header.svh',
      'work/source.vhd',
      'work/rtl/top.bin',
      'work/receipt.bin',
      'tmp/timing.rpt',
      'tmp/area.csv',
      'tmp/params.toml',
      'output/qor_summary.json',
      'output/geometry/preview.png',
      'output/geometry/thumbnail.bin',
      'output/nested/design.odb',
      'tmp/unknown.xyz',
    ].map((path) => step + '/' + path),
  ]
  for (const path of kept) await f.put(path)
  expect(await slimCandidates(await readProjectManifest(f.root), f.scope)).toEqual([
    { id: 'old', name: 'old' },
  ])
  const preview = await f.preview()
  expect(preview).toMatchObject({
    targetPaths: targets,
    reclaimableBytes: 30,
    preservedSummary: { files: kept.length + 1 },
  })
  for (const path of targets) expect(await readFile(f.at(path), 'utf8')).toBe('12345')
  const result = await f.execute(preview.previewId)
  expect(result.freedBytes).toBe(30)
  expect(result.preservedFiles.sort()).toEqual([...kept, 'home/flow.json'].sort())
  for (const path of kept) expect(await readFile(f.at(path), 'utf8')).toBe('keep')
  for (const path of targets)
    await expect(lstat(f.at(path))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await f.preview()).reclaimableBytes).toBe(0)
})

it('skips file, directory and hard links, refuses linked roots and escaped registrations', async () => {
  const f = await fixture()
  const outside = join(f.root, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'cache'), 'keep')
  await f.put(step + '/tmp/local.bin')
  await symlink(outside, f.at(step + '/work'))
  await symlink(join(outside, 'cache'), f.at(step + '/tmp/alias.bin'))
  await link(join(outside, 'cache'), f.at(step + '/tmp/shared.bin'))
  const preview = await f.preview()
  expect(preview.targetPaths).toEqual([step + '/tmp/local.bin'])
  await f.execute(preview.previewId)
  expect(await readFile(join(outside, 'cache'), 'utf8')).toBe('keep')
  expect((await lstat(f.at(step + '/work'))).isSymbolicLink()).toBe(true)
  await symlink(f.old, join(f.root, 'alias'))
  for (const path of ['alias', '../escape', '/tmp']) {
    await f.manifest('success', path)
    await expect(f.preview()).rejects.toThrow(/ENOTDIR|ELOOP|invalid|inside the project/i)
    await expect(f.execute(preview.previewId)).rejects.toThrow(
      /ENOTDIR|ELOOP|invalid|inside the project/i,
    )
  }
})

it('refuses current, open, running, or externally locked workspaces even after preview', async () => {
  const f = await fixture()
  await f.put(step + '/tmp/cache')
  const { previewId } = await f.preview()
  const refuse = async () => {
    await expect(f.preview()).rejects.toThrow(/active|unavailable|running|lock/i)
    await expect(f.execute(previewId)).rejects.toThrow(/active|unavailable|running|lock/i)
  }
  await expect(previewSlim(f.scope, 'current')).rejects.toThrow(/Active/)
  f.scope.isActive = () => true
  await refuse()
  f.scope.isActive = () => false
  await f.manifest('running')
  await refuse()
  await f.manifest()
  await f.flow('Ongoing')
  await refuse()
  await f.flow()
  await withExclusiveFlock(f.old + '.lock', refuse)
  expect(await readFile(f.at(step + '/tmp/cache'), 'utf8')).toBe('keep')
})
it('rejects a stale plan before removing anything', async () => {
  const f = await fixture()
  await f.put(step + '/tmp/cache')
  const { previewId } = await f.preview()
  await f.put(step + '/output/new.odb')
  await expect(f.execute(previewId)).rejects.toThrow(/changed/)
  expect((await f.preview()).reclaimableBytes).toBe(8)
})

it('honors workspace pins applied between preview and execution', async () => {
  const f = await fixture()
  await f.put(step + '/tmp/cache')
  const { previewId } = await f.preview()
  await mkdir(join(f.root, '.ecos'))
  await writeFile(
    join(f.root, '.ecos', 'studio_meta.json'),
    JSON.stringify({ schemaVersion: 1, workspaceAnnotations: { old: { pinned: true } } }),
  )
  expect(await slimCandidates(await readProjectManifest(f.root), f.scope)).toEqual([])
  await expect(f.execute(previewId)).rejects.toThrow(/Unlock workspace/)
  expect(await readFile(f.at(step + '/tmp/cache'), 'utf8')).toBe('keep')
})
