import { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliProcess } from '../eccCli/cliProcess'
import { EccCliAdapter, type EccStep } from './eccExecutionAdapter'
import { allowsHoldRepair, floorplanSettings } from './floorplanSettings'
import { tuningParameters } from './tuningParameters'

let root: string
let step: EccStep
const cli = {
  run: vi.fn<EccCliProcess['run']>(async () => ({
    stdout: '{"ecc":"3.0","build_commit":"abcd"}',
    stderr: '',
    exitCode: 0,
  })),
  spawnDetached: vi.fn<EccCliProcess['spawnDetached']>(),
}
let ecc: EccCliAdapter
function write(path: string, value: unknown) {
  writeFileSync(join(root, path), JSON.stringify(value))
}
function manifest(
  path: string,
  runtimeProcesses?: Record<string, unknown>,
  skip_steps?: string[],
  child?: string,
) {
  write('project.json', {
    schema_version: 1,
    project_id: 'sample',
    design_name: 'core',
    name: 'sample',
    root_path: root,
    base_design: { top_module: 'core', rtl_list: ['rtl/core.v'], pdk: 'ics55' },
    objectives: {},
    workspaces: [
      { workspace_id: 'main', workspace_path: path, status: 'ready', skip_steps },
      ...(child
        ? [
            {
              workspace_id: child,
              workspace_path: child,
              source_workspace_id: 'main',
              status: 'ready',
            },
          ]
        : []),
    ],
    ...(runtimeProcesses ? { runtime_processes: runtimeProcesses } : {}),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  cli.spawnDetached.mockImplementation(async () => new ChildProcess())
  ecc = new EccCliAdapter(cli)
  root = mkdtempSync(join(tmpdir(), 'ecc-adapter-'))
  step = {
    projectRoot: root,
    workspaceId: 'main',
    key: 'test',
    runId: 'r1',
    sets: ['floorplan.core_util=0.5', 'placement:place.target_density=0.6'],
    fromStep: 'synthesis',
    toStep: 'emir',
  }
  manifest('build')
  mkdirSync(join(root, 'build/home'), { recursive: true })
  mkdirSync(join(root, 'build/log'))
  write('build/home/engineering-snapshot.json', {
    workspaceId: 'main',
    workspaceRevision: 3,
    metrics: [
      { id: 'sta_frequency_mhz', value: 140 },
      { id: 'emir_ir_drop_ratio', value: 0.03 },
      { id: 'emir_em_violation_count', value: 0 },
    ],
  })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
it('resolves the project PDK for a fresh Autopilot workspace', async () => {
  mkdirSync(join(root, 'pdk/techfile/tech'), { recursive: true })
  const tech = join(root, 'pdk/techfile/tech/ICsprout55_TYP.tech')
  writeFileSync(tech, '')
  writeFileSync(join(root, 'ecc.toml'), '[pdk]\nname = "ics55"\nroot = "pdk"\n')
  cli.run.mockImplementationOnce(async () => {
    manifest('build', undefined, undefined, 'fresh')
    mkdirSync(join(root, 'fresh/home'), { recursive: true })
    return { stdout: '', stderr: '', exitCode: 0 }
  })
  await ecc.prepare({ ...step, workspaceId: 'fresh', sets: [] })
  expect(cli.run.mock.calls[0][0]).toContain('emir.technology_file_path=' + tech)
})

it.each([
  ['', 'Unstart', true],
  ['/prior/config/ics55_synthetic.tech', 'Unstart', true],
  ['/user/custom.tech', 'Unstart', false],
  ['', 'Success', false],
] as const)(
  'protects inherited EMIR settings on a fork (%s, %s)',
  async (path, state, applies) => {
    mkdirSync(join(root, 'pdk/techfile/tech'), { recursive: true })
    const tech = join(root, 'pdk/techfile/tech/ICsprout55_TYP.tech')
    writeFileSync(tech, '')
    cli.run.mockImplementationOnce(async () => {
      manifest('build', undefined, undefined, 'child')
      mkdirSync(join(root, 'child/home'), { recursive: true })
      write('child/home/engineering-snapshot.json', {
        workspaceId: 'child',
        workspaceRevision: 1,
        cause: 'workspace.derived',
        flow: { steps: [{ name: 'emir', state }] },
        workspaceSpec: {
          pdk: { familyId: 'ics55' },
          parameters: { 'emir.technology_file_path': path },
        },
        workspaceBindings: { pdk: { root: join(root, 'pdk') } },
      })
      return { stdout: '', stderr: '', exitCode: 0 }
    })
    await ecc.prepare({
      ...step,
      workspaceId: 'child',
      sourceWorkspaceId: 'main',
      sets: [],
    })
    expect(cli.run).toHaveBeenCalledTimes(applies ? 2 : 1)
    if (applies)
      expect(cli.run.mock.calls[1][0]).toEqual([
        'param',
        'apply',
        '--project',
        root,
        '--workspace',
        'child',
        '--expected-revision',
        '1',
        '--command-id',
        'r1-emir',
        '--no-wait',
        '--set',
        'emir.technology_file_path=' + tech,
      ])
  },
)

it('preserves historical evidence while blocking mutations before any ECC command', async () => {
  write('build/home/flow.json', {
    steps: [
      { name: 'preplace', tool: 'sizer', state: 'Success' },
      { name: 'diff_sizing', state: 'Success' },
      { name: 'timing_optimization', state: 'failed' },
    ],
  })
  expect(await ecc.workspaceOutcome(root, 'main', 'timing_optimization')).toMatchObject({
    state: 'failed',
    outcome: {
      completed: ['preplace', 'diff_sizing'],
      failedStep: 'timing_optimization',
    },
  })
  await expect(ecc.prepare(step)).rejects.toThrow('read-only')
  await expect(ecc.launch(step)).rejects.toThrow('read-only')
  expect(cli.run).not.toHaveBeenCalled()
  expect(cli.spawnDetached).not.toHaveBeenCalled()
})

it('checks the project catalog against the active workspace flow, including precise firstAffected', async () => {
  const support = {
    schemaVersion: 1,
    catalogued: true,
    recommendable: true,
    native: 'unknown',
    consumption: 'unknown',
  }
  const rows = [
    {
      param: 'place.openroad_vt_suffixes',
      firstAffected: 'pre_floorplan',
      applies: 'cts',
      support,
    },
    { param: 'cts.skew_bound', firstAffected: 'cts', support },
    { param: 'placement:place.stop_overflow', firstAffected: 'placement', support },
    {
      param: 'cts.max_fanout',
      firstAffected: 'cts',
      support: { ...support, consumption: 'not_consumed' },
    },
    { param: 'route.RT.-enable_timing', firstAffected: 'routing', support },
    {
      param: 'route.RT.-output_csv',
      firstAffected: 'routing',
      support: { ...support, native: 'unsupported' },
    },
    {
      param: 'qor.profile',
      firstAffected: null,
      support: { ...support, recommendable: false },
    },
  ]
  write('build/home/flow.json', {
    steps: [
      'synthesis',
      'lec@synthesis',
      'pre_floorplan',
      'placement',
      'cts',
      'routing',
      'filler',
      'sta',
    ].map((name) => ({ name, state: name === 'filler' ? 'Skipped' : 'Success' })),
  })
  cli.run.mockResolvedValueOnce({ stdout: JSON.stringify(rows), stderr: '', exitCode: 0 })
  const { select, restart, includes } = await ecc.tuningParameters(root, 'main')
  expect(includes('filler')).toBe(false)
  expect(includes('cts')).toBe(true)
  expect(cli.run).toHaveBeenCalledWith(
    ['param', 'list', '--all', '--project', root, '--json'],
    expect.objectContaining({ cwd: root }),
  )
  const sets = rows.map((row) => row.param + '=1')
  expect(select(sets, 'place', 'sta')).toEqual([
    'cts.skew_bound=1',
    'placement:place.stop_overflow=1',
  ])
  expect(select(sets, 'routing', 'sta')).toEqual([])
  expect(select(sets, 'placement', 'placement')).toEqual([
    'placement:place.stop_overflow=1',
  ])
  expect(() => select(sets, 'missing', 'sta')).toThrow('flow_range_invalid')
  expect(tuningParameters(rows).select(['cts.max_fanout=16'], 'cts', 'sta')).toEqual([])
  expect(restart(['cts.skew_bound=0.05'], 'synthesis')).toBe('cts')
  expect(
    restart(['place.openroad_vt_suffixes=[]', 'cts.skew_bound=0.05'], 'synthesis'),
  ).toBe('pre_floorplan')
  expect(
    tuningParameters(rows, undefined, ['cts']).select(
      ['cts.skew_bound=0.05'],
      'synthesis',
      'sta',
    ),
  ).toEqual([])
})

it('allows old catalog metadata on a full run only and rejects malformed catalogs', async () => {
  const row = { param: 'cts.max_fanout', applies: 'cts' }
  const { select } = tuningParameters([row])
  expect(select(['cts.max_fanout=16'], 'synthesis', 'sta')).toEqual(['cts.max_fanout=16'])
  expect(select(['cts.max_fanout=16'], 'placement', 'sta')).toEqual([])
  expect(() => tuningParameters([row, row])).toThrow('missing_tuning_catalog')
  cli.run.mockResolvedValueOnce({ stdout: 'invalid', stderr: '', exitCode: 0 })
  await expect(ecc.tuningParameters(root, 'main')).rejects.toThrow(
    'missing_tuning_catalog',
  )
})

it.each(['route.RT.-enable_timing', 'routing:route.enable_timing'])(
  'prevents replay of retired %s before any mutation',
  async (key) => {
    cli.run.mockResolvedValueOnce({
      stdout: JSON.stringify([{ param: key }]),
      stderr: '',
      exitCode: 0,
    })
    await expect(ecc.prepare({ ...step, sets: [key + '=1'] })).rejects.toThrow(
      'unsupported_tuning_setting',
    )
    expect(cli.run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([
      ['param', 'list'],
    ])
  },
)
it('uses the active catalog for future native support and quarantines ambiguous or disabled settings', async () => {
  const supported = {
    schemaVersion: 1,
    catalogued: true,
    native: 'supported',
    recommendable: true,
    consumption: 'unknown',
  }
  const routing = {
    param: 'route.RT.-enable_timing',
    support: supported,
    firstAffected: 'routing',
  }
  const calibration = {
    param: 'place.openroad_vt_suffixes',
    support: { ...supported, recommendable: false },
    firstAffected: 'pre_floorplan',
  }
  const rows = [routing, calibration]
  const sets = [
    'routing:route.RT.-enable_timing=1',
    'place.openroad_vt_suffixes=["_9TSVT"]',
  ]
  expect(tuningParameters(rows).select(sets, 'synthesis', 'sta')).toEqual([sets[0]])
  expect(
    tuningParameters([
      ...rows,
      {
        param: 'route.alias',
        display_key: routing.param,
        firstAffected: 'routing',
        support: calibration.support,
      },
    ]).select(sets, 'synthesis', 'sta'),
  ).toEqual([])
  cli.run.mockResolvedValueOnce({ stdout: JSON.stringify(rows), stderr: '', exitCode: 0 })
  await expect(
    ecc.prepare({ ...step, workspaceId: 'child', sourceWorkspaceId: 'main', sets }),
  ).rejects.toThrow('unsupported_tuning_setting')
  expect(cli.run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([
    ['param', 'list'],
  ])
  cli.run.mockResolvedValueOnce({ stdout: JSON.stringify(rows), stderr: '', exitCode: 0 })
  await ecc.prepare({ ...step, sets: [sets[0]] })
  expect(cli.run.mock.calls.at(-1)?.[0].slice(-4)).toEqual([
    '--step',
    'routing',
    '--set',
    'route.RT.-enable_timing=1',
  ])
})

it('limits explicit clock and scoring settings to initial or approved configuration, honoring explicit native vetoes', async () => {
  const support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'unknown',
    recommendable: false,
    consumption: 'unknown',
  }
  const param = 'design.frequency_mhz'
  const clock = param + '=80'
  const scoring = 'qor.profile=balanced'
  const catalog = (native = 'unknown') =>
    cli.run.mockResolvedValueOnce({
      stdout: JSON.stringify([
        { param, support: { ...support, native } },
        { param: 'qor.profile', support },
      ]),
      stderr: '',
      exitCode: 0,
    })
  catalog('unsupported')
  await expect(
    ecc.prepare({ ...step, key: 'first_pass', sets: [clock, scoring] }),
  ).rejects.toThrow('unsupported_tuning_setting')
  catalog()
  await expect(
    ecc.prepare({ ...step, key: 'repair-1', sets: [clock, scoring] }),
  ).rejects.toThrow('unsupported_tuning_setting')
  catalog()
  await expect(
    ecc.prepare({ ...step, key: 'first_pass', sets: [clock, scoring] }),
  ).resolves.toBeUndefined()
  catalog()
  await expect(
    ecc.prepare({ ...step, key: 'repair-1', sets: [clock] }),
  ).resolves.toBeUndefined()
  expect(cli.run.mock.calls.filter(([args]) => args[1] === 'apply')).toHaveLength(2)
})

it('refuses to fork from a changed revision without invoking ECC', async () => {
  await expect(
    ecc.prepare({
      ...step,
      sourceWorkspaceId: 'main',
      workspaceId: 'candidate',
      expectedSourceRevision: 2,
    }),
  ).rejects.toThrow('revision_conflict')
  expect(cli.run).not.toHaveBeenCalled()
})

it('keeps the effective step margin during an automatic Hold repair', () => {
  const current = floorplanSettings(undefined, {
    'timing_opt.hold_margin': 0.05,
    step_params: { cts: { 'timing_opt.hold_margin': 0.2 } },
  })
  expect(current.holdMargin).toBe(0.2)
  for (const key of [
    'timing_opt.hold_margin',
    'cts:timing_opt.hold_margin',
    'routing:timing_opt.hold_margin',
    'timing_optimization:timing_opt.hold_margin',
    'sizer.hold_stage.hold_margin',
  ]) {
    expect(allowsHoldRepair(key + '=0.14', current.holdMargin)).toBe(false)
    expect(allowsHoldRepair(key + '=0.25', current.holdMargin)).toBe(true)
    expect(allowsHoldRepair(key + '=', 0)).toBe(false)
    expect(allowsHoldRepair(key + '=0.25=0.05', current.holdMargin)).toBe(false)
  }
})

it.each([
  ['placeopt', 0],
  ['placeopt', 0.2],
  ['sizer', 0.2],
])('reads a configured %s hold margin of %s from the workspace', async (tool, margin) => {
  writeFileSync(
    join(root, 'build/home/params.toml'),
    '[params.config_overrides.' + tool + '.hold_stage]\nhold_margin = ' + margin + '\n',
  )
  expect((await ecc.configuredFloorplan(root, 'main')).holdMargin).toBe(margin)
})

it.each([
  ['size = [253.0,253.8]', true],
  ['size = []', false],
  ['size = [253.0]', true],
])(
  'uses the persisted die outline %s and ignores computed core dimensions',
  async (size, fixedOutline) => {
    writeFileSync(
      join(root, 'build/home/params.toml'),
      '[params.die]\n' +
        size +
        '\n[params.core]\nsize = [200,220]\nutilitization = 0.5\n',
    )
    expect(await ecc.configuredFloorplan(root, 'main')).toEqual({
      ics55: true,
      fixedOutline,
      plannedCoreUtil: 0.5,
    })
  },
)

it.each(['Interrupted', 'Cancelled', 'Invalid', 'Unstart'])(
  'excludes stale %s verification rows even after routing completed',
  async (state) => {
    write('build/home/engineering-snapshot.json', {
      workspaceId: 'main',
      flow: {
        steps: [
          { name: 'routing', state: 'Success' },
          { name: 'drc', state },
          { name: 'lvs', state },
        ],
      },
      metrics: [
        { scope: 'final_route', id: 'route_la_total_overflow', value: 123 },
        { scope: 'final_drc', id: 'drc_count', value: 147 },
        { scope: 'final_lvs', id: 'lvs_count', value: 779 },
      ],
    })
    expect(await ecc.baseline(root, 'main')).toMatchObject({
      routeLaTotalOverflow: 123,
      drcCount: null,
      lvsCount: null,
    })
  },
)

it.each([
  ['die_size', 'die_util'],
  ['die_util', 'die_size'],
])(
  'preserves either active %s or pending %s explicit die mode',
  async (active, pending) => {
    write('build/home/engineering-snapshot.json', {
      workspaceId: 'main',
      parameters: {
        'floorplan.die_builder.mode': active,
        config_overrides: { floorplan: { die_builder: { mode: pending } } },
      },
    })
    expect((await ecc.configuredFloorplan(root, 'main')).fixedOutline).toBe(true)
  },
)

it('reads configured utilization separately from absent placement metrics', async () => {
  writeFileSync(
    join(root, 'build/home/params.toml'),
    '[params]\n"floorplan.core_util" = 0.4997\n',
  )
  expect((await ecc.baseline(root, 'main')).coreUtilization).toBeNull()
  expect(await ecc.configuredCoreUtil(root, 'main')).toBe(0.4997)
})

it('separates the planned ratio, synthesis population and effective pre-route utilization', async () => {
  writeFileSync(
    join(root, 'build/home/params.toml'),
    '[params.core]\nutilitization = 0.5\n[params.config_overrides.floorplan.die_builder]\nmode = "die_size"\n',
  )
  write('build/home/engineering-snapshot.json', {
    workspaceId: 'main',
    workspaceRevision: 3,
    workspaceSpec: { parameters: { 'floorplan.core_util': 0.5 } },
    flow: {
      steps: ['synthesis', 'pre_floorplan', 'placement', 'cts', 'routing', 'drc'].map(
        (name, index) => ({ name, state: index < 4 ? 'Success' : 'Unstart' }),
      ),
    },
    metrics: [
      { scope: 'synthesis', id: 'synthesis_cell_count', value: 20792 },
      {
        scope: 'pre_floorplan',
        id: 'core_utilization',
        value: 0.49761140157647493,
        unit: 'ratio',
      },
      {
        scope: 'cts',
        id: 'core_utilization',
        value: 0.6676477613524775,
        unit: 'ratio',
      },
      { scope: 'cts', id: 'std_cell_count', value: 25509 },
      {
        scope: 'cts',
        id: 'effective_std_cell_utilization',
        value: 0.6901799505609223,
        unit: 'ratio',
      },
      { scope: 'placement', id: 'effective_std_cell_utilization', value: 85, unit: '%' },
      { scope: 'placement', id: 'place_congestion_egr_overflow_total', value: 7218 },
      {
        scope: 'final_route',
        id: 'effective_std_cell_utilization',
        value: 0.92,
        unit: 'ratio',
      },
      { scope: 'final_route', id: 'route_la_total_overflow', value: 123 },
      { scope: 'final_drc', id: 'drc_count', value: 1000 },
    ],
  })
  expect(await ecc.configuredFloorplan(root, 'main')).toEqual({
    plannedCoreUtil: 0.5,
    fixedOutline: true,
    ics55: true,
  })
  expect(await ecc.baseline(root, 'main')).toMatchObject({
    plannedCoreUtil: 0.5,
    coreUtilization: 0.49761140157647493,
    stdCellUtilization: 0.6901799505609223,
    stdCellUtilizationStage: 'cts',
    routeLaTotalOverflow: null,
    drcCount: null,
  })
  write('build/home/flow.json', {
    run_id: step.runId,
    steps: ['synthesis', 'pre_floorplan', 'placement', 'cts'].map((name) => ({
      name,
      state: 'Success',
    })),
  })
  expect(await ecc.inspect({ ...step, toStep: 'cts' })).toMatchObject({
    cellCount: 20792,
    metrics: { stdCellUtilization: 0.6901799505609223, drcCount: null },
  })
})

it('reads final independent DRC/LVS totals and routing overflow without mixing placement or preview counts', async () => {
  const metrics = [
    { scope: 'placement', id: 'drc_count', value: 50000 },
    { scope: 'placement', id: 'place_congestion_egr_overflow_total', value: 7218 },
    { scope: 'final_route', id: 'route_la_total_overflow', value: 8 },
    { scope: 'final_route', id: 'route_dr_total_violation_count', value: 33198 },
    { scope: 'final_route', id: 'effective_std_cell_utilization', value: 77, unit: '%' },
    { scope: 'final_lvs', id: 'lvs_count', value: 8272 },
    { scope: 'final_drc', id: 'drc_count', value: 11089 },
  ]
  write('build/home/engineering-snapshot.json', { workspaceId: 'main', metrics })
  expect(await ecc.baseline(root, 'main')).toMatchObject({
    drcCount: 11089,
    lvsCount: 8272,
    routeLaTotalOverflow: 8,
    routeDrTotalViolationCount: 33198,
    coreUtilization: null,
    plannedCoreUtil: null,
    stdCellUtilization: 0.77,
    stdCellUtilizationStage: 'final_route',
  })
  write('build/home/engineering-snapshot.json', {
    workspaceId: 'main',
    metrics: [
      ...metrics,
      { scope: 'final_drc', id: 'drc_count', value: 0 },
      { scope: 'final_lvs', id: 'lvs_count', value: 100 },
    ],
  })
  expect(await ecc.baseline(root, 'main')).toMatchObject({
    drcCount: null,
    lvsCount: null,
  })
})

it('uses the workspace spec when params.toml is absent and rejects linked parameters', async () => {
  write('build/home/engineering-snapshot.json', {
    workspaceId: 'main',
    workspaceSpec: { parameters: { 'floorplan.core_util': 0.42 } },
  })
  expect(await ecc.configuredCoreUtil(root, 'main')).toBe(0.42)
  symlinkSync(join(root, 'project.json'), join(root, 'build/home/params.toml'))
  await expect(ecc.configuredCoreUtil(root, 'main')).rejects.toThrow(/regular/)
})

it('pins the design and runtime, batches overrides, then launches the expected revision', async () => {
  expect(await ecc.project(root, true)).toMatchObject({
    id: 'sample',
    top: 'core',
    rtlFiles: ['rtl/core.v'],
    runtime: { pdkId: 'ics55', eccVersion: '3.0', buildCommit: 'abcd' },
  })
  cli.run.mockResolvedValueOnce({
    stdout: JSON.stringify(step.sets.map((set) => ({ param: set.split('=')[0] }))),
    stderr: '',
    exitCode: 0,
  })
  await ecc.prepare(step)
  expect(cli.run.mock.calls[2][0]).toContain('floorplan.core_util=0.5')
  expect(cli.run.mock.calls[3][0].slice(-4)).toEqual([
    '--step',
    'placement',
    '--set',
    'place.target_density=0.6',
  ])
  await expect(ecc.launch({ ...step, expectedRevision: 2 })).rejects.toThrow(
    'revision_conflict',
  )
  await ecc.launch(step)
  expect(cli.spawnDetached).toHaveBeenCalledOnce()
  expect(cli.spawnDetached.mock.calls[0][0]).toEqual(
    expect.arrayContaining([
      'run',
      '--no-wait',
      '--run-id',
      'r1',
      '--expected-revision',
      '3',
    ]),
  )
})
it('requires run-scoped evidence, accepts registered paths and recognizes inserted LEC', async () => {
  write('build/home/flow.json', {
    steps: ['synthesis', 'lec@synthesis', 'emir'].map((name) => ({
      name,
      state: 'success',
    })),
  })
  expect(await ecc.inspect(step)).toBeUndefined()
  const file = 'build/log/r1.run.json'
  write(file, { run_id: 'r1', workspace_id: 'build', state: 'succeeded' })
  await expect(ecc.inspect(step)).rejects.toThrow('identity mismatch')
  write(file, { run_id: 'r1', workspace_id: 'main', state: 'succeeded' })
  expect(await ecc.inspect(step)).toMatchObject({
    ok: true,
    completed: ['synthesis', 'lec@synthesis', 'emir'],
    metrics: { frequencyMaxMhz: 140 },
    irDropRatio: 0.03,
    emViolations: 0,
  })
})
it('refuses workspace and report symlinks', async () => {
  symlinkSync(join(root, 'build'), join(root, 'alias'))
  manifest('alias')
  await expect(ecc.prepare(step)).rejects.toThrow('Invalid ECC workspace')
  manifest('build')
  symlinkSync(join(root, 'project.json'), join(root, 'build/home/qor_report.json'))
  await expect(ecc.baseline(root, 'main')).rejects.toThrow(/link|file|path|loop/i)
  expect(cli.run).not.toHaveBeenCalled()
})

it('reads the active ECC run registry and refuses invalid process registry entries', async () => {
  expect(await ecc.activeRun(root, 'main')).toBeNull()
  const runId = '11111111-1111-4111-8111-111111111111'
  manifest('build', {
    main: {
      schema_version: 1,
      run_id: runId,
      pid: 4242,
      pgid: 4242,
      process_start_id: 'start-1',
      boot_id: 'boot-1',
      host_id: 'host-1',
      workspace_path: join(root, 'build'),
      started_at: 1,
      runtime_id: 'runtime-1',
      log_path: `log/${runId}.log`,
    },
  })
  expect(await ecc.activeRun(root, 'main')).toEqual({ runId })
  expect(
    await ecc.inspect({
      ...step,
      runId,
      attach: true,
      launched: true,
      sets: [],
    }),
  ).toBe('running')
  manifest('build', {
    main: {
      schema_version: 1,
      run_id: '../escape',
      pid: 4242,
      pgid: 4242,
      process_start_id: 'start-1',
      boot_id: 'boot-1',
      host_id: 'host-1',
      workspace_path: join(root, 'build'),
      started_at: 1,
      runtime_id: 'runtime-1',
      log_path: 'log/escape.log',
    },
  })
  await expect(ecc.activeRun(root, 'main')).rejects.toThrow(
    'Invalid ECC process registry',
  )
})

it('classifies existing workspace flow outcomes for resume decisions', async () => {
  expect(await ecc.workspaceOutcome(root, 'main', 'emir')).toEqual({
    state: 'idle_empty',
  })
  write('build/home/flow.json', {
    steps: [
      { name: 'synthesis', state: 'unstart' },
      { name: 'emir', state: 'unstart' },
    ],
  })
  expect(await ecc.workspaceOutcome(root, 'main', 'emir')).toEqual({
    state: 'idle_empty',
  })
  write('build/home/flow.json', {
    steps: [
      { name: 'synthesis', state: 'success' },
      { name: 'emir', state: 'success' },
    ],
  })
  const completed = await ecc.workspaceOutcome(root, 'main', 'emir')
  expect(completed).toMatchObject({
    state: 'completed',
    outcome: { ok: true },
  })
  write('build/home/flow.json', {
    steps: [
      { name: 'synthesis', state: 'success' },
      { name: 'emir', state: 'unstart' },
    ],
  })
  const partial = await ecc.workspaceOutcome(root, 'main', 'emir')
  expect(partial).toMatchObject({
    state: 'partial',
    outcome: {
      ok: false,
      completed: ['synthesis'],
      signoff: undefined,
      failedStep: undefined,
    },
  })
  write('build/home/flow.json', {
    steps: [
      { name: 'synthesis', state: 'success' },
      { name: 'timing_optimization', state: 'failed' },
      { name: 'emir', state: 'unstart' },
    ],
  })
  const failed = await ecc.workspaceOutcome(root, 'main', 'emir')
  expect(failed).toMatchObject({
    state: 'failed',
    outcome: { ok: false, failedStep: 'timing_optimization' },
  })
})

it('evaluates an attached manual run that targeted a wider step range', async () => {
  const runId = 'manual-run-1'
  write('build/home/flow.json', {
    run_id: runId,
    steps: [
      'synthesis',
      'lec@synthesis',
      'post_floorplan',
      'cts',
      'routing',
      'filler',
      'drc',
      'lvs',
      'sta',
      'emir',
      'harden',
    ].map((name) => ({ name, state: 'success' })),
  })
  write(`build/log/${runId}.run.json`, {
    run_id: runId,
    workspace_id: 'main',
    state: 'succeeded',
    through_step: 'harden',
  })
  const result = await ecc.inspect({
    ...step,
    key: 'first_pass',
    runId,
    fromStep: undefined,
    toStep: 'emir',
    sets: [],
    attach: true,
    launched: true,
  })
  expect(result).toMatchObject({ ok: true })
  expect(result && typeof result !== 'string' ? result.completed : []).toEqual(
    expect.arrayContaining(['emir', 'harden']),
  )
})

it('uses --resume for restarts without fromStep and --from for explicit stage starts', async () => {
  await ecc.launch({ ...step, fromStep: undefined })
  const resumeArgs = cli.spawnDetached.mock.calls[0][0]
  expect(resumeArgs).toContain('--resume')
  expect(resumeArgs).not.toContain('--from')
  await ecc.launch(step)
  const fromArgs = cli.spawnDetached.mock.calls[1][0]
  expect(fromArgs).toEqual(expect.arrayContaining(['--from', 'synthesis']))
  expect(fromArgs).not.toContain('--resume')
})

it('uses the completed receipt if inspect and reconcile both miss the exited process', async () => {
  const runId = '11111111-1111-4111-8111-111111111111'
  manifest('build', {
    main: {
      schema_version: 1,
      run_id: runId,
      pid: 4242,
      pgid: 4242,
      process_start_id: 'start-1',
      boot_id: 'boot-1',
      host_id: 'host-1',
      workspace_path: join(root, 'build'),
      started_at: 1,
      runtime_id: 'runtime-1',
      log_path: `log/${runId}.log`,
    },
  })
  cli.run.mockRejectedValueOnce(new EccCliCommandError(22, '', ''))
  cli.run.mockRejectedValueOnce(new EccCliCommandError(1, 'process_not_found', ''))
  write('build/home/flow.json', { steps: [{ name: 'emir', state: 'Success' }] })
  write(`build/log/${runId}.run.json`, {
    run_id: runId,
    workspace_id: 'main',
    state: 'succeeded',
  })
  await expect(ecc.inspect({ ...step, runId })).resolves.toMatchObject({ ok: true })
  expect(cli.run.mock.calls.map(([args]) => args[1])).toEqual(['inspect', 'reconcile'])
})

it('reports and consumes an early failed child exit with a bounded redacted launch log', async () => {
  const child = new ChildProcess()
  const logFile = join(root, 'build/log/r1.launch.log')
  cli.spawnDetached.mockResolvedValueOnce(child)
  await ecc.launch(step)
  expect(cli.spawnDetached.mock.calls[0][1]).toEqual({ cwd: root, logFile })
  writeFileSync(
    logFile,
    'x'.repeat(8192) + '\nkind=error error=flow_range_invalid token=private-token',
  )
  child.emit('exit', 1, null)
  await expect(ecc.inspect(step)).rejects.toMatchObject({
    exitCode: 1,
    code: 'flow_range_invalid',
  })
  await expect(ecc.inspect(step)).resolves.toBeUndefined()

  cli.spawnDetached.mockResolvedValueOnce(child)
  await ecc.launch(step)
  child.emit('exit', 1, null)
  await expect(ecc.inspect(step)).rejects.toThrow('[REDACTED]')
})

it('resolves targets using manifest skips, explicit skipped steps and the available topology', async () => {
  manifest('build', undefined, ['emir', 'post_floorplan'])
  await expect(ecc.resolveTargetStep(root, 'main', 'emir')).resolves.toBe(
    'power_analysis',
  )
  await expect(ecc.resolveTargetStep(root, 'main', 'post_floorplan')).resolves.toBe(
    'pre_floorplan',
  )
  write('build/home/flow.json', {
    steps: [
      { name: 'synthesis', state: 'Unstart' },
      { name: 'pre_floorplan', state: 'Pending' },
      { name: 'macro_placement', state: 'Unstart' },
      { name: 'post_floorplan', state: 'Skipped' },
      { name: 'sta', state: 'Unstart' },
    ],
  })
  await expect(ecc.resolveTargetStep(root, 'main', 'post_floorplan')).resolves.toBe(
    'pre_floorplan',
  )
  await expect(ecc.resolveTargetStep(root, 'main', 'emir')).resolves.toBe('sta')
})

it.each([false, true])(
  'preserves QoR PASS through advisory signoff unless blocked (%s)',
  async (blocked) => {
    manifest('build', undefined, ['emir'])
    write('build/home/engineering-snapshot.json', {
      workspaceId: 'main',
      signoffAssessment: {
        status: 'attention',
        groups: [
          {
            status: blocked ? 'blocked' : 'attention',
            summary: 'Review the advisory EMIR report',
          },
        ],
        risks: [],
      },
    })
    write('build/home/qor_report.json', {
      schema_version: 3,
      scoring_engine: 'qor-v3',
      design: 'core',
      workspace: 'main',
      timestamp: '2026-09-09T00:00:00.000Z',
      profile: 'balanced',
      tclk_ns: 20,
      feasibility: { status: 'PASS', gates: [] },
      evidence: { index: 100, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
      qor_record: Object.fromEntries(
        ['timing', 'interconnect', 'area', 'power', 'robustness'].map((key) => [
          key,
          { key, value: 99, state: 'PASS', features: [] },
        ]),
      ),
      scalar_summary: { score: 99, status: 'GREEN', profile: 'balanced', weights: {} },
      diagnoses: [],
      inflation: {
        i_place: null,
        i_route: null,
        i_total: null,
        congestion_severity: 0,
        compatibility_status: 'INCOMPATIBLE',
      },
      flow_steps: {},
      config_warnings: [],
    })
    write('build/home/flow.json', {
      run_id: 'r1',
      steps: [{ name: 'harden', state: 'Success' }],
    })
    const outcome = await ecc.inspect({ ...step, toStep: 'harden' })
    expect(outcome).toMatchObject({
      ok: true,
      signoff: blocked ? 'PHYSICAL_FAIL' : 'PASS',
      feasibilityVerdict: blocked ? 'PHYSICAL_FAIL' : 'PASS',
      signoffAssessmentStatus: 'attention',
      attentionNotes: blocked ? [] : ['Review the advisory EMIR report'],
      skippedSteps: ['emir'],
    })
  },
)

it('extracts additive ECC-QoR V5 evidence from qor_report.json into EccOutcome', async () => {
  write('build/home/qor_report.json', {
    schema_version: 3,
    scoring_engine: 'qor-v4',
    design: 'core',
    workspace: 'main',
    timestamp: '2026-12-23T00:00:00.000Z',
    profile: 'timing_critical',
    tclk_ns: 10,
    feasibility: {
      status: 'PHYSICAL_FAIL',
      verdict: 'TIMING_FAIL',
      failure_domain: 'timing_only',
      closure_gap: 'Setup WNS -0.35 ns on ss_125',
      gates: [],
    },
    evidence: { index: 95, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    qor_record: Object.fromEntries(
      ['timing', 'interconnect', 'area', 'power', 'robustness'].map((key) => [
        key,
        { key, value: 82, state: 'PASS', features: [] },
      ]),
    ),
    scalar_summary: { score: 0, status: 'FAIL', profile: 'timing_critical', weights: {} },
    quality_potential_summary: {
      score: 81.2,
      status: 'GREEN',
      profile: 'timing_critical',
      weights: {},
    },
    critical_path_anatomy: {
      analysis_type: 'setup',
      worst_corner: 'ss_125',
      slack_ns: -0.35,
      arrival_ns: 10.35,
      required_ns: 10.0,
      start_point: 'u_a/Q',
      end_point: 'u_b/D',
      logic_levels: 16,
      buffer_count: 4,
      cell_delay_ns: 7.0,
      net_delay_ns: 3.0,
      total_data_delay_ns: 10.0,
      cell_delay_pct: 70,
      net_delay_pct: 30,
      is_io_path: false,
      bottleneck_class: 'logic_dominated',
    },
    pre_route_early_warning: {
      triggered: true,
      severity: 'WATCH',
      reasons: ['std_ut near guard'],
      std_ut_guard: 0.7,
      congestion_limit: 0.8,
      setup_wns_period_ratio_guard: 0.15,
      recommended_action: 'Check cell density',
      rerun_from_step: 'placement',
    },
    diagnoses: [],
    prescriptions: [
      {
        priority_rank: 1,
        priority_tier: 1,
        root_cause_code: 'setup.rtl_logic_depth_bound',
        title: 'Reduce critical-path delay',
        summary: 'Use DELAY 6 synthesis strategy.',
        rerun_from_step: 'synthesis',
        recommended_recipe: 'timing_9t',
        param_patch: { 'synthesis.strategy': 'DELAY 6' },
        cli_command: 'ecc run --from synthesis',
        expected_impact: '+0.30 ns setup WNS',
        guardrails: ['Keep std_ut <= 0.70'],
        escalation: null,
        confidence: 'HIGH',
      },
    ],
    inflation: {
      i_place: null,
      i_route: null,
      i_total: null,
      congestion_severity: 0.15,
      compatibility_status: 'INCOMPATIBLE',
    },
    flow_steps: {},
    config_warnings: [],
  })
  write('build/home/flow.json', {
    run_id: 'r1',
    steps: [{ name: 'emir', state: 'Success' }],
  })
  const outcome = await ecc.inspect(step)
  expect(outcome).toMatchObject({
    ok: true,
    signoff: 'PHYSICAL_FAIL',
    feasibilityVerdict: 'TIMING_FAIL',
    failureDomain: 'timing_only',
    closureGap: 'Setup WNS -0.35 ns on ss_125',
    qualityPotentialScore: 81.2,
    criticalPathAnatomy: { bottleneck_class: 'logic_dominated', logic_levels: 16 },
    preRouteEarlyWarning: { triggered: true, severity: 'WATCH' },
    prescriptions: [{ root_cause_code: 'setup.rtl_logic_depth_bound' }],
  })
})

it.each([
  'EMIR technology file is unset.',
  'EMIR technology file requires an absolute path, got process.tech.',
  'EMIR technology file does not exist or is not a file at /missing.tech.',
])('keeps EMIR configuration evidence from the run receipt: %s', async (message) => {
  write('build/home/flow.json', {
    steps: [{ name: 'emir', state: 'Incomplete', failure: { code: 'step_failed' } }],
  })
  write('build/log/r1.run.json', {
    run_id: 'r1',
    workspace_id: 'main',
    state: 'failed',
    error: { code: 'workspace_invalid', message },
  })
  expect(await ecc.inspect(step)).toMatchObject({
    ok: false,
    emirTechnologyProblem: true,
  })
})

it('recognizes configuration errors before preflight creates a receipt', async () => {
  const child = new ChildProcess()
  cli.spawnDetached.mockResolvedValueOnce(child)
  await ecc.launch(step)
  writeFileSync(
    join(root, 'build/log/r1.launch.log'),
    'kind=error message="EMIR technology file is unset."',
  )
  child.emit('exit', 1, null)
  expect(await ecc.inspect(step)).toMatchObject({
    ok: false,
    completed: [],
    emirTechnologyProblem: true,
  })
})

it.each(['emir_technology_is_synthetic', 'emir_exploratory'])(
  'keeps both rails and the %s evidence flag',
  async (id) => {
    write('build/home/flow.json', {
      run_id: 'r1',
      steps: [{ name: 'emir', state: 'success' }],
    })
    write('build/home/engineering-snapshot.json', {
      workspaceId: 'main',
      metrics: [
        { id, value: 1 },
        { id: 'emir_ir_drop_ratio', value: 0.06 },
        { id: 'emir_vdd_worst_drop_ratio', value: 0.01 },
        { id: 'emir_vss_worst_bounce_ratio', value: 0.06 },
      ],
    })
    expect(await ecc.inspect(step)).toMatchObject({
      irDropRatio: 0.06,
      vddDropRatio: 0.01,
      vssBounceRatio: 0.06,
      emirTestOnly: true,
    })
  },
)
