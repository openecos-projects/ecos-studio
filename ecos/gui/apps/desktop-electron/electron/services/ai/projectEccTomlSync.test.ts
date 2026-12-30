import { displayRtlPaths } from './projectSources'
import { loadProjectRtlContext } from './projectRtlContext'
import { EccCliProcess } from '../eccCli/cliProcess'
import { sha256 } from '../rtlPatch'
import { writeStudioManifest } from './studioProjectFixture'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { planProjectEccTomlSync, syncProjectEccToml } from './projectEccTomlSync'

let root: string
const original =
  '# keep me\r\n[design]\r\ntop = "old" # name\r\nrtl = [\r\n"rtl/list.f", "old.v", "./old.v", "tb_old.sv"\r\n]\r\nclock_port="clk"\r\nname="studio"\r\n[pdk]\r\nroot="foundry"\r\n[params]\r\nWIDTH=8\r\n'
const files = [
  { path: 'rtl/a.v', content: 'module a(input x, output y); assign y = x; endmodule' },
  { path: 'rtl/b.sv', content: 'module b(input x, output y); assign y = ~x; endmodule' },
  { path: 'tb_new.v', content: 'module tb_new; initial $finish; endmodule' },
  { path: 'chip_tb.sv', content: 'module chip_tb; initial $finish; endmodule' },
  { path: 'defs.svh', content: '' },
  { path: 'p.vh', content: '' },
  {
    path: 'tester.v',
    content: 'module tester; initial begin $display("PASS"); $finish; end endmodule',
  },
]
const config = { topModule: 'chip', testbenchPath: 'tester.v', noClock: true }
async function reviewed() {
  const plan = await planProjectEccTomlSync(root, files, config)
  return {
    ...config,
    expectedEccTomlSha256: plan.eccTomlSha256 ?? undefined,
    expectedManifestSha256: plan.manifestSha256,
    expectedFilelistSha256s: plan.filelistSha256s,
  }
}
const read = (path = 'ecc.toml') => readFile(join(root, path), 'utf8')
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ecc-config-'))
  await writeStudioManifest(root)
  await mkdir(join(root, 'rtl'))
  await writeFile(join(root, 'rtl/list.f'), '# design\na.v\n')
  await writeFile(join(root, 'ecc.toml'), original)
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('deduplicates by resolved path, ignores benches and headers, and preserves unrelated formatting and filelists', async () => {
  const plan = await planProjectEccTomlSync(root, files, config)
  expect(plan).toMatchObject({
    currentTopModule: 'old',
    nextTopModule: 'chip',
    addedRtlFiles: ['rtl/b.sv'],
    nextRtlFiles: ['rtl/list.f', 'old.v', 'tb_old.sv', 'rtl/b.sv'],
    unsets: ['design.clock_port'],
  })
  const result = await syncProjectEccToml(root, files, await reviewed())
  const text = await read()
  expect(text).toContain('# keep me\r\n[design]\r\ntop = "chip" # name')
  expect(text).toContain('[pdk]\r\nroot="foundry"\r\n[params]\r\nWIDTH=8')
  expect(parse(text)).toMatchObject({
    design: { top: 'chip', rtl: plan.nextRtlFiles },
    flow: { no_clock: true },
  })
  expect(text).not.toContain('clock_port')
  expect(await read('rtl/list.f')).toBe('# design\na.v\n')
  expect((await syncProjectEccToml(root, files, await reviewed())).synced).toBe(false)
  await result.rollback()
  expect(await read()).toBe(original)
})
it('delegates to ECC and leaves both files under CLI ownership on failure', async () => {
  const run = vi.fn(async () => {
    await writeFile(join(root, 'ecc.toml'), 'partial')
    await writeFile(join(root, 'project.json'), 'partial')
    throw Error('ECC validation failed')
  })
  await expect(
    syncProjectEccToml(root, files, await reviewed(), { run }),
  ).rejects.toThrow(/ECC project apply failed/)
  expect(run).toHaveBeenCalledWith(
    [
      'project',
      'apply',
      '--project',
      root,
      '--set',
      'design.top=chip',
      '--set',
      'design.rtl=["rtl/list.f","old.v","tb_old.sv","rtl/b.sv"]',
      '--set',
      'flow.no_clock=true',
      '--unset',
      'design.clock_port',
      '--no-wait',
    ],
    { cwd: root, beforeSpawn: expect.any(Function) },
  )
  expect(await read()).toBe('partial')
  expect(await read('project.json')).toBe('partial')
})
it('only falls back for ENOENT, can add clock settings and skips disabled or absent configurations', async () => {
  const run = vi
    .fn()
    .mockRejectedValue(Object.assign(Error('missing'), { code: 'ENOENT' }))
  await syncProjectEccToml(root, files, { ...config, syncEccToml: false }, { run })
  expect(run).not.toHaveBeenCalled()
  await syncProjectEccToml(
    root,
    files,
    { ...(await reviewed()), noClock: false, clockPort: 'clock' },
    { run },
  )
  expect(parse(await read())).toMatchObject({
    design: { clock_port: 'clock' },
    flow: { no_clock: false },
  })
  await rm(join(root, 'ecc.toml'))
  expect((await syncProjectEccToml(root, files, await reviewed(), { run })).synced).toBe(
    false,
  )
  expect(run).toHaveBeenCalledOnce()
})
it('rejects invalid identifiers, unsafe metadata and a symlinked filelist', async () => {
  await expect(
    planProjectEccTomlSync(root, files, { topModule: 'a\nb' }),
  ).rejects.toThrow(/Invalid project sync/i)
  await rm(join(root, 'rtl/list.f'))
  await symlink('../ecc.toml', join(root, 'rtl/list.f'))
  await expect(planProjectEccTomlSync(root, files, config)).rejects.toThrow(
    'Cannot safely inspect RTL filelist',
  )
  await rm(join(root, 'ecc.toml'))
  await symlink('rtl/list.f', join(root, 'ecc.toml'))
  await expect(syncProjectEccToml(root, files, config)).rejects.toThrow(/regular/i)
})

it('never undoes a successful CLI transaction', async () => {
  const run = vi.fn(async () => {
    await writeFile(
      join(root, 'ecc.toml'),
      '[design]\ntop="chip"\nrtl=["rtl/list.f","old.v","tb_old.sv","rtl/b.sv"]\n[flow]\nno_clock=true',
    )
    await writeFile(join(root, 'project.json'), '{}')
    return { exitCode: 0, stdout: '', stderr: '' }
  })
  const result = await syncProjectEccToml(root, files, await reviewed(), { run })
  expect(result.synced).toBe(true)
  expect(await read('project.json')).toBe('{}')
  await result.rollback()
  expect(await read()).toContain('top="chip"')
  expect(await read('project.json')).toBe('{}')
})

it.each(['project_busy', 'workspace_busy'])(
  'leaves the lock owner’s files untouched on %s',
  async (code) => {
    const run = vi.fn(async () => {
      await writeFile(join(root, 'ecc.toml'), 'owner')
      await writeFile(join(root, 'project.json'), 'owner manifest')
      const failure = { exitCode: 20, stdout: JSON.stringify({ code }), stderr: '' }
      if (code === 'workspace_busy') throw Object.assign(Error('busy'), failure)
      return failure
    })
    await expect(
      syncProjectEccToml(root, files, await reviewed(), { run }),
    ).rejects.toThrow(code)
    expect(await read()).toBe('owner')
    expect(await read('project.json')).toBe('owner manifest')
  },
)

it('refuses to roll back direct edits when another writer changed the configuration', async () => {
  const result = await syncProjectEccToml(root, files, await reviewed())
  await writeFile(join(root, 'ecc.toml'), 'another change')
  await expect(result.rollback()).rejects.toThrow('FILE_CONTENT_CHANGED')
  expect(await read()).toBe('another change')
})

it('preserves explicitly listed headers and sim modules and excludes new filelist-covered RTL', async () => {
  const entries = [
    'rtl/sim_ctrl.v',
    'defs.svh',
    'rtl/list.f',
    './rtl/sim_ctrl.v',
    '/vendor/chips/model.v',
  ]
  await writeFile(join(root, 'ecc.toml'), '[design]\nrtl=' + JSON.stringify(entries))
  const result = await syncProjectEccToml(root, files, await reviewed())
  const expected = [
    'rtl/sim_ctrl.v',
    'defs.svh',
    'rtl/list.f',
    '/vendor/chips/model.v',
    'rtl/b.sv',
  ]
  expect(parse(await read()).design).toMatchObject({ rtl: expected })
  expect(result.rtlFiles).toContain('<external>/model.v')
})

it.each(['unsubmitted.v', 'defs.svh', '../tester.v', '/tester.v', './tester.v', ''])(
  'rejects invalid testbench path %s',
  async (testbenchPath) => {
    await expect(
      planProjectEccTomlSync(root, files, { ...config, testbenchPath }),
    ).rejects.toThrow(/Invalid project sync/)
    expect(await read()).toBe(original)
  },
)

it('checks reviewed ecc.toml bytes before invoking the CLI or writing directly', async () => {
  const run = vi.fn()
  const preview = await planProjectEccTomlSync(root, files, config)
  expect(preview.eccTomlSha256).toBe(sha256(original))
  const expectedEccTomlSha256 = preview.eccTomlSha256!.toUpperCase()
  const expectedManifestSha256 = preview.manifestSha256.toUpperCase()
  await expect(syncProjectEccToml(root, files, config, { run })).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  await expect(
    syncProjectEccToml(root, files, { ...config, expectedEccTomlSha256: 'bad' }, { run }),
  ).rejects.toThrow('FILE_CONTENT_CHANGED')
  await writeFile(join(root, 'ecc.toml'), original + '# changed')
  await expect(
    syncProjectEccToml(
      root,
      files,
      { ...config, expectedEccTomlSha256, expectedManifestSha256 },
      { run },
    ),
  ).rejects.toThrow('FILE_CONTENT_CHANGED')
  await rm(join(root, 'ecc.toml'))
  await expect(
    syncProjectEccToml(
      root,
      files,
      { ...config, expectedEccTomlSha256, expectedManifestSha256 },
      { run },
    ),
  ).rejects.toThrow('FILE_CONTENT_CHANGED')
  expect(run).not.toHaveBeenCalled()
  await writeFile(join(root, 'ecc.toml'), original)
  expect(
    (
      await syncProjectEccToml(root, files, {
        ...config,
        expectedEccTomlSha256,
        expectedManifestSha256,
        expectedFilelistSha256s: preview.filelistSha256s,
      })
    ).synced,
  ).toBe(true)
})

it.each([
  {
    rtl_list: ['lib.v', 'rtl/list.f'],
    origin_verilog: 'unused.v',
    additions: ['rtl/b.sv'],
  },
  { rtl_list: [], origin_verilog: 'origin.v', additions: ['rtl/a.v', 'rtl/b.sv'] },
])(
  'materializes inherited RTL from $rtl_list or $origin_verilog',
  async ({ rtl_list, origin_verilog, additions }) => {
    await writeStudioManifest(root, [], {
      base_design: { rtl_list, origin_verilog, top_module: 'chip' },
    })
    await writeFile(join(root, 'ecc.toml'), '[design]\nname="chip"')
    const inherited = rtl_list.length ? rtl_list : [origin_verilog]
    const next = [...inherited, ...additions]
    const plan = await planProjectEccTomlSync(root, files, config)
    expect(plan).toMatchObject({
      currentTopModule: 'chip',
      currentRtlFiles: inherited,
      nextRtlFiles: next,
    })
    const run = vi.fn().mockResolvedValue({ exitCode: 0 })
    await syncProjectEccToml(root, files, await reviewed(), { run })
    expect(run.mock.calls[0][0]).toEqual([
      'project',
      'apply',
      '--project',
      root,
      '--set',
      'design.top=chip',
      '--set',
      'design.rtl=' + JSON.stringify(next),
      '--set',
      'flow.no_clock=true',
      '--no-wait',
    ])
  },
)

it('binds the raw manifest at review and again before direct fallback', async () => {
  const settings = await reviewed()
  const manifest = await read('project.json')
  expect(settings.expectedManifestSha256).toBe(sha256(manifest))
  const run = vi.fn(async () => {
    await writeFile(join(root, 'project.json'), manifest + '\n')
    throw Object.assign(Error('missing'), { code: 'ENOENT' })
  })
  for (const expectedManifestSha256 of [undefined, 'bad']) {
    await expect(
      syncProjectEccToml(root, files, { ...settings, expectedManifestSha256 }, { run }),
    ).rejects.toThrow('FILE_CONTENT_CHANGED')
  }
  expect(run).not.toHaveBeenCalled()
  await expect(syncProjectEccToml(root, files, settings, { run })).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  expect(run).toHaveBeenCalledOnce()
  await expect(syncProjectEccToml(root, files, settings)).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  expect(await read()).toBe(original)
})

it('materializes inherited RTL for a clock-only edit and leaves a hybrid no-op alone', async () => {
  await writeStudioManifest(root, [], { base_design: { rtl_list: ['rtl/a.v', 'lib.v'] } })
  await writeFile(join(root, 'ecc.toml'), '[design]\nname="chip"\ntop="chip"')
  await writeFile(join(root, 'rtl/a.v'), 'module chip; endmodule')
  const edit = [{ path: 'rtl/a.v', content: 'module chip(input clk); endmodule' }]
  const unchanged = await planProjectEccTomlSync(root, edit, { topModule: 'chip' })
  expect(unchanged).toMatchObject({ willSync: false, sets: [] })
  const plan = await planProjectEccTomlSync(root, edit, {
    topModule: 'chip',
    clockPort: 'clk',
  })
  expect(plan.addedRtlFiles).toEqual([])
  expect(plan.sets).toEqual(['design.rtl=["rtl/a.v","lib.v"]', 'design.clock_port=clk'])
})

it('materializes an unchanged inherited top when appending to explicit RTL', async () => {
  await writeStudioManifest(root, [], { base_design: { top_module: 'chip' } })
  await writeFile(join(root, 'ecc.toml'), '[design]\nname="chip"\nrtl=["rtl/a.v"]')
  const draft = [{ path: 'rtl/b.sv', content: 'module b; endmodule' }]
  const plan = await planProjectEccTomlSync(root, draft, { topModule: 'chip' })
  expect(plan.sets).toContain('design.top=chip')
  const run = vi.fn().mockResolvedValue({ exitCode: 0 })
  await syncProjectEccToml(
    root,
    draft,
    {
      topModule: 'chip',
      expectedEccTomlSha256: plan.eccTomlSha256!,
      expectedManifestSha256: plan.manifestSha256,
    },
    { run },
  )
  expect(run.mock.calls[0][0]).toEqual([
    'project',
    'apply',
    '--project',
    root,
    '--set',
    'design.top=chip',
    '--add-rtl',
    'rtl/b.sv',
    '--no-wait',
  ])
})

it('reconciles direct entries covered by a later filelist and keeps unrelated declarations', async () => {
  await writeFile(
    join(root, 'ecc.toml'),
    '[design]\nrtl=["rtl/a.v","rtl/sim_ctrl.v","rtl/list.f","lib.v"]',
  )
  const settings = await reviewed()
  const run = vi.fn().mockResolvedValue({ exitCode: 0 })
  await syncProjectEccToml(root, files, settings, { run })
  const expected = ['rtl/sim_ctrl.v', 'rtl/list.f', 'lib.v', 'rtl/b.sv']
  expect(run.mock.calls[0][0]).toContain('design.rtl=' + JSON.stringify(expected))
  await syncProjectEccToml(root, files, settings)
  expect(parse(await read()).design).toMatchObject({ rtl: expected })
})

it.each(['rtl/alu.v', 'tb/alu.v', 'rtl/sim_ctrl.v'])(
  'rejects design RTL labeled as a testbench at %s',
  async (path) => {
    const alu = {
      path,
      content: 'module alu(input a, output y); assign y = a; endmodule',
    }
    await expect(
      syncProjectEccToml(root, [...files, alu], {
        ...(await reviewed()),
        testbenchPath: alu.path,
      }),
    ).rejects.toThrow('Invalid project sync settings')
  },
)

it.each([
  'module harness(); initial $finish; endmodule',
  'module harness; wire a; alu dut(.a(a)); endmodule',
])('accepts a complete portless testbench with harness behavior: %s', async (content) => {
  const path = 'rtl/verify.sv'
  const plan = await planProjectEccTomlSync(root, [...files, { path, content }], {
    ...config,
    testbenchPath: path,
  })
  expect(plan.nextRtlFiles).not.toContain(path)
})

it('uses one additive flag per RTL file when an explicit source list only grows', async () => {
  await writeStudioManifest(root, [], { base_design: { rtl_list: ['ignored.v'] } })
  await writeFile(
    join(root, 'ecc.toml'),
    '[design]\nname="studio"\ntop="chip"\nrtl=[]\n[flow]\nno_clock=true',
  )
  const run = vi.fn().mockResolvedValue({ exitCode: 0 })
  await syncProjectEccToml(root, files, await reviewed(), { run })
  expect(run.mock.calls[0][0]).toEqual([
    'project',
    'apply',
    '--project',
    root,
    '--add-rtl',
    'rtl/a.v',
    '--add-rtl',
    'rtl/b.sv',
    '--no-wait',
  ])
})

it('requires reviewed fingerprints for every nested filelist and rejects edits or deletion', async () => {
  await writeFile(join(root, 'rtl/list.f'), 'nested.fl')
  await writeFile(join(root, 'rtl/nested.fl'), 'more.filelist')
  await writeFile(join(root, 'rtl/more.filelist'), 'a.v')
  const settings = await reviewed()
  expect(settings.expectedFilelistSha256s).toEqual({
    'rtl/list.f': sha256('nested.fl'),
    'rtl/nested.fl': sha256('more.filelist'),
    'rtl/more.filelist': sha256('a.v'),
  })
  const run = vi.fn()
  await expect(
    syncProjectEccToml(
      root,
      files,
      { ...settings, expectedFilelistSha256s: undefined },
      { run },
    ),
  ).rejects.toThrow('FILE_CONTENT_CHANGED')
  await writeFile(join(root, 'rtl/more.filelist'), 'b.sv')
  await expect(syncProjectEccToml(root, files, settings, { run })).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  await writeFile(join(root, 'rtl/list.f'), 'a.v')
  await expect(syncProjectEccToml(root, files, settings)).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  await rm(join(root, 'rtl/list.f'))
  await expect(syncProjectEccToml(root, files, settings)).rejects.toThrow(
    'FILE_CONTENT_CHANGED',
  )
  expect(run).not.toHaveBeenCalled()
  expect(await read()).toBe(original)
})

async function expectUnsafeSync(error = 'Cannot safely inspect RTL filelist') {
  const toml = await read()
  const settings = {
    ...config,
    expectedEccTomlSha256: sha256(toml),
    expectedManifestSha256: sha256(await read('project.json')),
  }
  await expect(planProjectEccTomlSync(root, files, config)).rejects.toThrow(error)
  const run = vi.fn()
  await expect(syncProjectEccToml(root, files, settings, { run })).rejects.toThrow(error)
  expect(run).not.toHaveBeenCalled()
  await expect(syncProjectEccToml(root, files, settings)).rejects.toThrow(error)
}

it.each([
  'config/sources.f',
  '../outside.f',
  'ws/outputs.fl',
  'rtl/list.f',
  'nonexistent/../list.f',
  'ecc.toml/../list.f',
])('rejects uninspectable filelists in %s before planning or applying', async (entry) => {
  await writeStudioManifest(root, ['ws'])
  await writeFile(join(root, 'list.f'), 'a.v')
  await writeFile(join(root, 'rtl/list.f'), '../config/hidden.filelist')
  const toml = '[design]\nrtl=' + JSON.stringify([entry])
  await writeFile(join(root, 'ecc.toml'), toml)
  await expectUnsafeSync()
  expect(await read()).toBe(toml)
})

it.each([
  { rtl: ['alias/../chip.v', 'chip.v'], add: 'extra.v' },
  { rtl: ['alias/../chip.v'], add: 'chip.v' },
])('preserves distinct sources in $rtl when adding $add', async ({ rtl, add }) => {
  await mkdir(join(root, 'vendor/sub'), { recursive: true })
  await symlink('vendor/sub', join(root, 'alias'))
  await writeFile(join(root, 'chip.v'), 'module chip; endmodule')
  await writeFile(join(root, 'vendor/chip.v'), 'module vendor; endmodule')
  const draft = [{ path: add, content: 'module chip; endmodule' }]
  const expected = [...rtl, add]
  for (const replace of [false, true]) {
    // A redundant spelling forces the CLI's full --set path.
    const entries = replace ? [...rtl, 'old.v', './old.v'] : rtl
    const next = replace ? [...rtl, 'old.v', add] : expected
    await writeFile(join(root, 'ecc.toml'), '[design]\nrtl=' + JSON.stringify(entries))
    const plan = await planProjectEccTomlSync(root, draft, { topModule: 'chip' })
    expect(plan.nextRtlFiles).toEqual(next)
    const settings = {
      topModule: 'chip',
      expectedEccTomlSha256: plan.eccTomlSha256!,
      expectedManifestSha256: plan.manifestSha256,
    }
    const run = vi.fn().mockResolvedValue({ exitCode: 0 })
    await syncProjectEccToml(root, draft, settings, { run })
    const args = run.mock.calls[0][0] as string[]
    expect(args.filter((_, i) => args[i - 1] === '--add-rtl')).toEqual(
      replace ? [] : [add],
    )
    expect(args.filter((arg) => arg.startsWith('design.rtl='))).toEqual(
      replace ? ['design.rtl=' + JSON.stringify(next)] : [],
    )
    await syncProjectEccToml(root, draft, settings)
    expect(parse(await read()).design).toMatchObject({ rtl: next })
  }
})

it('keeps ambiguous parent traversal distinguishable in project previews', () => {
  expect(
    displayRtlPaths(root, [
      'alias/../chip.v',
      'chip.v',
      './alias/../chip.v',
      '../chip.v',
    ]),
  ).toEqual(['alias/../chip.v', 'chip.v', 'alias/../chip.v', '<external>/chip.v'])
})

it('only folds clean spellings through existing, link-free parents', async () => {
  await symlink('rtl', join(root, 'alias'))
  const opaque = [
    'alias/a.v',
    './alias/a.v',
    'missing/a.v',
    './missing/a.v',
    'ecc.toml/a.v',
    './ecc.toml/a.v',
  ]
  const rtl = [...opaque, 'rtl/a.v', './rtl/a.v', join(root, 'rtl/a.v')]
  await writeFile(join(root, 'ecc.toml'), '[design]\nrtl=' + JSON.stringify(rtl))
  const plan = await planProjectEccTomlSync(root, [files[0]], { topModule: 'chip' })
  expect(plan.nextRtlFiles).toEqual([...opaque, 'rtl/a.v'])
})

it.each(['relative', 'absolute', 'nested'])(
  'checks links before parent traversal in %s declarations',
  async (kind) => {
    const nested = kind === 'nested'
    const base = nested ? join(root, 'rtl') : root
    const name = nested ? 'sub.f' : 'list.f'
    await mkdir(join(base, 'vendor/sub'), { recursive: true })
    await symlink('vendor/sub', join(base, 'alias'))
    await writeFile(join(base, name), 'a.v')
    await writeFile(join(base, 'vendor', name), 'b.sv')
    const entry = (kind === 'absolute' ? root + '/' : '') + 'alias/../' + name
    const toml = nested ? original : '[design]\nrtl=' + JSON.stringify([entry])
    if (nested) await writeFile(join(root, 'rtl/list.f'), entry)
    else await writeFile(join(root, 'ecc.toml'), toml)
    await expectUnsafeSync()
    expect(await read()).toBe(toml)
  },
)

it('rejects an absolute prefix outside the root even when it folds back into the project', async () => {
  const entry = dirname(root) + '/other/../' + basename(root) + '/rtl/list.f'
  const toml = '[design]\nrtl=' + JSON.stringify([entry])
  await writeFile(join(root, 'ecc.toml'), toml)
  await expectUnsafeSync()
  expect(await read()).toBe(toml)
})

it.each([
  ['CLI', 'filelist'],
  ['direct', 'filelist'],
  ['CLI', 'declaration'],
  ['direct', 'declaration'],
])(
  'aborts %s publication when a %s RTL binding changes without a byte edit',
  async (mode, kind) => {
    await mkdir(join(root, 'sub'))
    await mkdir(join(root, 'vendor/sub'), { recursive: true })
    await writeFile(join(root, 'chip.v'), 'module chip; endmodule')
    await writeFile(join(root, 'vendor/chip.v'), 'module vendor; endmodule')
    const list = 'sub/../chip.v'
    await writeFile(join(root, 'list.f'), list)
    const toml =
      kind === 'filelist'
        ? '[design]\nrtl=["chip.v","list.f"]'
        : '[design]\nrtl=["sub/chip.v","./sub/chip.v"]'
    await writeFile(join(root, 'ecc.toml'), toml)
    const settings = await reviewed()
    const stages = async () =>
      (await readdir(root)).filter((name) => name.startsWith('.studio-source-'))
    const swap = async () => {
      expect(await stages()).toHaveLength(mode === 'CLI' ? 0 : 1)
      await rename(join(root, 'sub'), join(root, 'original-sub'))
      await symlink('vendor/sub', join(root, 'sub'))
    }
    const cli = new EccCliProcess({
      async resolveLaunch() {
        await swap()
        return {
          command: process.execPath,
          args: ['-e', "require('node:fs').writeFileSync('spawned','yes')", '--'],
        }
      },
    })
    await expect(
      syncProjectEccToml(root, files, settings, mode === 'CLI' ? cli : undefined, {
        afterStage: swap,
      }),
    ).rejects.toThrow('FILE_CONTENT_CHANGED')
    await expect(read('spawned')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await read('list.f')).toBe(list)
    expect(await read()).toBe(toml)
    expect(await stages()).toEqual([])
  },
)

it.each(['CLI', 'direct'])(
  'rechecks real directories traversed before .. during %s apply',
  async (mode) => {
    await mkdir(join(root, 'rtl/sub'))
    const toml = '[design]\nrtl=["rtl/sub/../list.f"]'
    await writeFile(join(root, 'ecc.toml'), toml)
    const settings = await reviewed()
    expect(settings.expectedFilelistSha256s).toEqual({
      'rtl/list.f': sha256(await read('rtl/list.f')),
    })
    const swap = async () => {
      await rename(join(root, 'rtl/sub'), join(root, 'rtl/real'))
      await symlink('real', join(root, 'rtl/sub'))
    }
    const cli = new EccCliProcess({
      async resolveLaunch() {
        await swap()
        return { command: process.execPath, args: ['-e', 'process.exit(0)', '--'] }
      },
    })
    await expect(
      syncProjectEccToml(root, files, settings, mode === 'CLI' ? cli : undefined, {
        afterStage: swap,
      }),
    ).rejects.toThrow('Cannot safely inspect RTL filelist')
    expect(await read()).toBe(toml)
  },
)

it.each([
  '\r\n',
  '\n',
  '\r',
  '\v',
  '\f',
  '\x1c',
  '\x1d',
  '\x1e',
  '\x85',
  '\u2028',
  '\u2029',
])('checks dynamic paths after ECC line separator %j', async (separator) => {
  await writeFile(join(root, 'rtl/list.f'), ['a.v', '$NESTED_LIST', ''].join(separator))
  await expectUnsafeSync('Cannot safely inspect dynamic RTL path declaration')
  expect(await read()).toBe(original)
})

it.each(['\ufeffa.v', 'a.v\x1f# comment', '\x1fsub.f'])(
  'rejects ambiguous filelist whitespace in %j before either sync path',
  async (line) => {
    await writeFile(join(root, 'rtl/list.f'), line)
    await expectUnsafeSync()
    expect(await read()).toBe(original)
  },
)

it('keeps BOMs and strips Python whitespace during non-strict discovery', async () => {
  await writeFile(join(root, 'ecc.toml'), '[design]\nrtl=["sources.f"]')
  await writeFile(join(root, 'sources.f'), '\ufeffa.v\n\x1fb.v\x1f# comment')
  for (const path of ['a.v', '\ufeffa.v', 'b.v'])
    await writeFile(join(root, path), 'module a; endmodule')
  expect((await loadProjectRtlContext(root)).files.map((file) => file.path)).toEqual([
    '\ufeffa.v',
    'b.v',
  ])
})

it.each(['-f other.f', '-F other.f', '-v other.v', '-y dir', '../../outside.f'])(
  'rejects unsafe CR-only filelist entry %s',
  async (entry) => {
    await writeFile(join(root, 'rtl/list.f'), 'a.v\r' + entry + '\r')
    await expectUnsafeSync()
    expect(await read()).toBe(original)
  },
)

it('detects a missing root-level filelist after a CR-only line break', async () => {
  await writeFile(join(root, 'rtl/list.f'), 'a.v\r../outside.f\r')
  await expectUnsafeSync('FILE_CONTENT_CHANGED')
  expect(await read()).toBe(original)
})

it('expands unquoted spaces, apostrophes and quoted comment characters in nested lists', async () => {
  await mkdir(join(root, 'rtl/sub dir'))
  const outer = 'sub dir/nested.f // source list\r"mark#1.f" # note\ro\'hare.f # note'
  const nested = '../a.v'
  await writeFile(join(root, 'rtl/list.f'), outer)
  await writeFile(join(root, 'rtl/sub dir/nested.f'), nested)
  await writeFile(join(root, 'rtl/mark#1.f'), 'b.sv')
  await writeFile(join(root, "rtl/o'hare.f"), 'extra.sv')
  const settings = await reviewed()
  expect(settings.expectedFilelistSha256s).toEqual({
    'rtl/list.f': sha256(outer),
    'rtl/sub dir/nested.f': sha256(nested),
    'rtl/mark#1.f': sha256('b.sv'),
    "rtl/o'hare.f": sha256('extra.sv'),
  })
  await syncProjectEccToml(root, files, settings)
  expect(parse(await read()).design).toMatchObject({
    rtl: ['rtl/list.f', 'old.v', 'tb_old.sv'],
  })
})

it.each(['directory', 'ecc.toml', 'rtl/list.f', 'project.json'])(
  'aborts before process creation if %s changes during launch',
  async (target) => {
    const moved = root + '-moved'
    if (target === 'project.json') {
      await writeStudioManifest(root, [], {
        base_design: { rtl_list: ['lib.v'], top_module: 'chip' },
      })
      await writeFile(join(root, 'ecc.toml'), '[design]\nname="chip"')
    }
    const settings = await reviewed()
    const cli = new EccCliProcess({
      async resolveLaunch() {
        if (target === 'directory') {
          await rename(root, moved)
          await mkdir(root)
          await writeFile(join(root, 'ecc.toml'), original)
        } else if (target === 'ecc.toml')
          await writeFile(join(root, target), original + '# changed')
        return {
          command: process.execPath,
          args: ['-e', "require('node:fs').writeFileSync('spawned','yes')", '--'],
        }
      },
      async envProvider() {
        if (target === 'project.json')
          await writeStudioManifest(root, [], {
            base_design: { rtl_list: ['other.v'], top_module: 'other' },
          })
        if (target === 'rtl/list.f') await writeFile(join(root, target), 'b.sv')
        return process.env
      },
    })
    try {
      await expect(syncProjectEccToml(root, files, settings, cli)).rejects.toThrow(
        target === 'directory' ? 'Project root changed' : 'FILE_CONTENT_CHANGED',
      )
      await expect(read('spawned')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(moved, { force: true, recursive: true })
    }
  },
)

it.each(['project.json', 'rtl/list.f', 'ecc.toml'])(
  'aborts direct fallback before rename if %s changes after staging',
  async (target) => {
    const stages = async () =>
      (await readdir(root)).filter((name) => name.startsWith('.studio-source-'))
    const changed = (await read(target)) + '\n'
    await expect(
      syncProjectEccToml(root, files, await reviewed(), undefined, {
        async afterStage() {
          expect(await stages()).toHaveLength(1)
          await writeFile(join(root, target), changed)
        },
      }),
    ).rejects.toThrow('FILE_CONTENT_CHANGED')
    expect(await read(target)).toBe(changed)
    expect(await read()).toBe(target === 'ecc.toml' ? changed : original)
    expect(await stages()).toEqual([])
  },
)

it.each([
  '$RTL_FILELIST',
  '$1/list.f',
  '~alice',
  '%RTL LIST%/list.f',
  '${RTL_DIR}/list.f',
  '$(RTL_DIR)/list.f',
  '%RTL_LIST%',
  '~/sources.f',
  '~alice/list.f',
  'rtl/list.f',
])('rejects dynamic RTL declarations before planning or applying %s', async (entry) => {
  await writeFile(join(root, 'rtl/list.f'), 'a.v\n$NESTED_LIST\n')
  const toml = '[design]\nrtl=' + JSON.stringify([entry])
  await writeFile(join(root, 'ecc.toml'), toml)
  await expectUnsafeSync('Cannot safely inspect dynamic RTL path declaration')
  expect(await read()).toBe(toml)
  await expect(
    planProjectEccTomlSync(root, files, { ...config, syncEccToml: false }),
  ).resolves.toMatchObject({ willSync: false })
})

it('adds new sim_ctrl RTL alongside designated and unlabeled testbenches', async () => {
  const draft = [
    {
      path: 'rtl/sim_ctrl.v',
      content:
        'module sim_ctrl(input clk, output reg en); always @(posedge clk) en <= ~en; endmodule',
    },
    { path: 'tb/tb_chip.v', content: 'module tb_chip; initial $finish; endmodule' },
    {
      path: 'verify_extra.sv',
      content: 'module verify_extra; initial $finish; endmodule',
    },
  ]
  const plan = await planProjectEccTomlSync(root, draft, {
    topModule: 'chip',
    testbenchPath: 'tb/tb_chip.v',
  })
  expect(plan.addedRtlFiles).toEqual(['rtl/sim_ctrl.v'])
  expect(plan.nextRtlFiles).toEqual([
    'rtl/list.f',
    'old.v',
    'tb_old.sv',
    'rtl/sim_ctrl.v',
  ])
})

const inherited = {
  top_module: 'chip',
  rtl_list: ['rtl/a.v'],
  clock: ' clk ',
  netlist: 'net/chip.v',
  golden_netlist: 'gold/chip.v',
  origin_def: 'chip.def',
  sdc: 'constraints/chip.sdc',
  spef: 'chip.spef',
  pdk: 'ics55',
  pdk_root: 'tech/pdk root',
}
it.each([
  { frequency_mhz: 125.5, parameters: { frequency_max: 1 } },
  { frequency_mhz: null, parameters: { frequency_max: '125.5' } },
])(
  'preserves every hybrid input in CLI and direct edits with $frequency_mhz MHz',
  async (timing) => {
    await writeStudioManifest(root, [], {
      design_name: ' soc ',
      base_design: { ...inherited, ...timing },
    })
    const toml = '[design]\r\n# existing\r\n[params]\r\nWIDTH=8\r\n'
    await writeFile(join(root, 'ecc.toml'), toml)
    const draft = [files[1]]
    const plan = await planProjectEccTomlSync(root, draft, { topModule: 'chip' })
    const settings = {
      topModule: 'chip',
      expectedEccTomlSha256: plan.eccTomlSha256!,
      expectedManifestSha256: plan.manifestSha256,
    }
    const run = vi.fn().mockResolvedValue({ exitCode: 0 })
    await syncProjectEccToml(root, draft, settings, { run })
    const args = run.mock.calls[0][0] as string[]
    const sets = args.filter((_, i) => args[i - 1] === '--set')
    expect(sets.sort()).toEqual(
      [
        'design.name=soc',
        'design.top=chip',
        'design.rtl=["rtl/a.v","rtl/b.sv"]',
        'design.clock_port=clk',
        'design.frequency_mhz=125.5',
        'design.netlist=net/chip.v',
        'design.golden_netlist=gold/chip.v',
        'design.def=chip.def',
        'design.sdc=constraints/chip.sdc',
        'design.spef=chip.spef',
        'pdk.name=ics55',
        'pdk.root=tech/pdk root',
      ].sort(),
    )
    await syncProjectEccToml(root, draft, settings)
    const updated = await read()
    expect(updated).toContain('# existing\r\n[params]\r\nWIDTH=8\r\n')
    expect(updated).not.toMatch(/(?<!\r)\n/)
    expect(parse(updated)).toEqual({
      design: {
        name: 'soc',
        top: 'chip',
        rtl: ['rtl/a.v', 'rtl/b.sv'],
        clock_port: 'clk',
        frequency_mhz: 125.5,
        netlist: 'net/chip.v',
        golden_netlist: 'gold/chip.v',
        def: 'chip.def',
        sdc: 'constraints/chip.sdc',
        spef: 'chip.spef',
      },
      pdk: { name: 'ics55', root: 'tech/pdk root' },
      params: { WIDTH: 8 },
    })
  },
)

it('normalizes inherited design paths before symlink traversal while preserving pdk.root', async () => {
  await mkdir(join(root, 'vendor/sub'), { recursive: true })
  await symlink('vendor/sub', join(root, 'alias'))
  const design = {
    netlist: 'gate.v',
    golden_netlist: 'gold.v',
    def: 'floor.def',
    sdc: 'constraints.sdc',
    spef: 'rc.spef',
  }
  const pdk = { root: 'alias/../pdk' }
  const base: Record<string, string> = { pdk_root: pdk.root }
  for (const [key, name] of Object.entries(design)) {
    await writeFile(join(root, name), 'project ' + name)
    await writeFile(join(root, 'vendor', name), 'vendor ' + name)
    base[key === 'def' ? 'origin_def' : key] = 'alias/../' + name
  }
  await writeStudioManifest(root, [], { base_design: base })
  await writeFile(join(root, 'ecc.toml'), '[design]\nrtl=[]')
  const settings = await reviewed()
  const run = vi.fn().mockResolvedValue({ exitCode: 0 })
  await syncProjectEccToml(root, files, settings, { run })
  const args = run.mock.calls[0][0] as string[]
  const sets = args.filter((_, index) => args[index - 1] === '--set')
  for (const [key, path] of Object.entries(design))
    expect(sets).toContain('design.' + key + '=' + path)
  expect(sets).toContain('pdk.root=' + pdk.root)
  await syncProjectEccToml(root, files, settings)
  expect(parse(await read())).toMatchObject({ design, pdk })
})

it.each([
  ['sdc', 'constraints.sdc'],
  ['netlist', 'gate.v'],
  ['golden_netlist', 'gold.v'],
  ['origin_def', 'floor.def'],
  ['spef', 'rc.spef'],
  ['pdk_root', 'pdk'],
])(
  'rejects whitespace-sensitive inherited %s before either sync path',
  async (key, name) => {
    await mkdir(join(root, 'alias'))
    for (const spelling of [name, ' ' + name, name + ' ']) {
      if (key === 'pdk_root') await mkdir(join(root, spelling))
      else await writeFile(join(root, spelling), spelling)
    }
    const toml = '[design]\nrtl=[]'
    await writeFile(join(root, 'ecc.toml'), toml)
    for (const path of [
      ' ' + name,
      name + ' ',
      './ ' + name,
      'alias/../ ' + name,
      './\x85' + name,
      name + '\x1f',
    ]) {
      await writeStudioManifest(root, [], { base_design: { [key]: path } })
      await expectUnsafeSync(
        'Cannot preserve inherited project configuration in ecc.toml',
      )
      expect(await read()).toBe(toml)
    }
  },
)

it('keeps absolute design inputs verbatim and anchors normalized external inputs', async () => {
  const sdc = root + '/alias/../timing.sdc'
  await writeStudioManifest(root, [], {
    base_design: { sdc, spef: '../outside/./rc.spef' },
  })
  const plan = await planProjectEccTomlSync(root, files, config)
  expect(plan.setValues).toMatchObject({
    'design.sdc': sdc,
    'design.spef': join(dirname(root), 'outside/rc.spef'),
  })
})

it('keeps explicit SDC timing and explicit empty overrides ahead of manifest values', async () => {
  await writeStudioManifest(root, [], {
    base_design: { ...inherited, frequency_mhz: 125 },
  })
  await writeFile(
    join(root, 'ecc.toml'),
    '[design]\nsdc="custom.sdc"\nnetlist=""\n[pdk]\nroot="custom"',
  )
  const draft = [files[1]]
  const plan = await planProjectEccTomlSync(root, draft, { topModule: 'chip' })
  expect(plan.clockPort).toBeNull()
  expect(plan.sets.join('\n')).not.toMatch(
    /design\.(sdc|netlist|clock_port|frequency_mhz)=|pdk\.root=/,
  )
  await syncProjectEccToml(root, draft, {
    topModule: 'chip',
    expectedEccTomlSha256: plan.eccTomlSha256!,
    expectedManifestSha256: plan.manifestSha256,
  })
  const doc = parse(await read())
  expect(doc).toMatchObject({
    design: { sdc: 'custom.sdc', netlist: '' },
    pdk: { root: 'custom' },
  })
  expect(doc.design).not.toHaveProperty('clock_port')
  expect(doc.design).not.toHaveProperty('frequency_mhz')
})

it('does not rewrite a hybrid no-op and retains inherited SDC on a no-clock edit', async () => {
  await writeStudioManifest(root, [], {
    base_design: { ...inherited, frequency_mhz: 125 },
  })
  const toml = '[design]\n# inherited'
  await writeFile(join(root, 'ecc.toml'), toml)
  const draft = [files[0]]
  const plan = await planProjectEccTomlSync(root, draft, { topModule: 'chip' })
  expect(plan).toMatchObject({ willSync: false, sets: [], clockPort: 'clk' })
  const settings = {
    topModule: 'chip',
    expectedEccTomlSha256: plan.eccTomlSha256!,
    expectedManifestSha256: plan.manifestSha256,
  }
  const run = vi.fn()
  await expect(syncProjectEccToml(root, draft, settings, { run })).resolves.toMatchObject(
    { synced: false },
  )
  expect(run).not.toHaveBeenCalled()
  expect(await read()).toBe(toml)
  const changed = await planProjectEccTomlSync(root, draft, {
    ...settings,
    noClock: true,
  })
  expect(changed.sets).toContain('design.sdc=constraints/chip.sdc')
  expect(changed.sets).not.toContain('design.clock_port=clk')
})

it.each([
  { sdc: 'bad\npath' },
  { golden_netlist: 'bad\0path' },
  { pdk_root: 'bad\r' },
  { spef: 42 },
  { clock: false },
  { sdc: '~/constraints.sdc' },
  { sdc: 'sub/../~hidden.sdc' },
  { sdc: 'sub/..' },
  { sdc: '$TIMING/chip.sdc' },
  { netlist: '~/gate.v' },
  { golden_netlist: '$REF/gold.v' },
  { origin_def: '~/floorplan.def' },
  { spef: '~alice/rc.spef' },
  { pdk_root: '~/pdk' },
  { pdk_root: '%PDK ROOT%/pdk' },
  { frequency_mhz: '0x64' },
  { frequency_mhz: '0b1100100' },
  { frequency_mhz: '0o144' },
  { frequency_mhz: '1_000' },
  { frequency_mhz: '-0' },
  { frequency_mhz: '-5' },
  { frequency_mhz: '1e400' },
  { frequency_mhz: {} },
  { parameters: { frequency_max: '0x64' } },
  { frequency_mhz: -1 },
  { frequency_mhz: 'NaN' },
  { frequency_mhz: true },
  { parameters: { frequency_max: 'Infinity' } },
])(
  'refuses unsafe inherited configuration %j before changing files',
  async (base_design) => {
    await writeStudioManifest(root, [], { base_design })
    const toml = '[design]\nrtl=[]'
    await writeFile(join(root, 'ecc.toml'), toml)
    await expectUnsafeSync('Cannot preserve inherited project configuration in ecc.toml')
    expect(await read()).toBe(toml)
  },
)

it.each([
  ['125.5', 125.5],
  ['1e2', 100],
  ['+.5', 0.5],
  ['0', null],
  [' ', null],
  [0, null],
] as const)(
  'materializes decimal frequency %j consistently via CLI and direct fallback',
  async (frequency_mhz, expected) => {
    await writeStudioManifest(root, [], { base_design: { frequency_mhz } })
    const settings = await reviewed()
    const run = vi.fn().mockResolvedValue({ exitCode: 0 })
    await syncProjectEccToml(root, files, settings, { run })
    const args = run.mock.calls[0][0] as string[]
    expect(args.filter((arg) => arg.startsWith('design.frequency_mhz='))).toEqual(
      expected === null ? [] : ['design.frequency_mhz=' + expected],
    )
    await syncProjectEccToml(root, files, settings)
    const design = parse(await read()).design
    if (expected === null) expect(design).not.toHaveProperty('frequency_mhz')
    else expect(design).toMatchObject({ frequency_mhz: expected })
  },
)

it('allows discovery, disabled sync and no-op plans without materializing dynamic inheritance', async () => {
  await writeStudioManifest(root, [], {
    base_design: { sdc: '~/constraints.sdc', frequency_mhz: '0x64' },
  })
  await writeFile(join(root, 'ecc.toml'), '[design]\ntop="chip"\nrtl=["rtl/a.v"]')
  await writeFile(join(root, 'rtl/a.v'), files[0].content)
  expect((await loadProjectRtlContext(root)).files).toMatchObject([
    { path: 'rtl/a.v', inEccToml: true },
  ])
  await expect(
    planProjectEccTomlSync(root, files, { ...config, syncEccToml: false }),
  ).resolves.toMatchObject({ willSync: false })
  await expect(
    planProjectEccTomlSync(root, [files[0]], { topModule: 'chip' }),
  ).resolves.toMatchObject({ willSync: false })
})
