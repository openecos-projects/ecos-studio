import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AutoClosureService } from './autoClosureService'
import { buildIcs55_9tClosureRecipes } from '@ecos/ai-core/closure'
import { HOLD_RECIPE_ID } from '../aiRunner/floorplanSettings'
import type { EccStep } from '../aiRunner/eccExecutionAdapter'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'closure-'))
  await writeFile(join(root, 'VERSION'), 'ics55-v2')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
function report(workspace: string, score: number, status = 'PASS') {
  return JSON.stringify({
    schema_version: 3,
    scoring_engine: 'qor-v3',
    design: 'test',
    workspace,
    timestamp: 'now',
    profile: 'balanced',
    tclk_ns: 20,
    feasibility: { status, gates: [] },
    evidence: { index: 100, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    qor_record: Object.fromEntries(
      ['timing', 'area', 'interconnect', 'power', 'robustness'].map((key) => [
        key,
        { key, value: 80, state: 'PASS', features: [] },
      ]),
    ),
    scalar_summary: { score, status: 'GREEN', profile: 'balanced', weights: {} },
    diagnoses: [],
    inflation: {
      i_place: null,
      i_route: null,
      i_total: null,
      congestion_severity: null,
      compatibility_status: 'INCOMPATIBLE',
    },
    flow_steps: {},
    config_warnings: [],
  })
}
async function setup() {
  const workspaces: {
    workspace_id: string
    workspace_path: string
    status: string
    metrics_summary: { wns: number }
  }[] = []
  const manifest = {
    schema_version: 1,
    project_id: 'test',
    name: 'test',
    design_name: 'test',
    root_path: root,
    base_design: { pdk: 'ics55', pdk_root: root },
    objectives: {},
    workspaces,
    qor_baseline: null as { workspace_id: string } | null,
  }
  const save = () => writeFile(join(root, 'project.json'), JSON.stringify(manifest))
  await save()
  const runner = {
    fork: vi.fn(async (_step: EccStep) => {}),
    create: vi.fn(async (_root: string, id: string, _settings: string[] = []) => {
      const path = join(root, id)
      await mkdir(join(path, 'home'), { recursive: true })
      workspaces.push({
        workspace_id: id,
        workspace_path: path,
        status: 'running',
        metrics_summary: { wns: 1 },
      })
      await save()
    }),
    start: vi.fn(async () => {}),
    open: vi.fn(async () => ({
      geometryManifestPath: 'layout',
      workspaceStepDirectory: 'home',
      spawned: true,
    })),
    baseline: vi.fn(async (_root: string, id: string) => {
      manifest.qor_baseline = { workspace_id: id }
      await save()
    }),
  }
  return { runner, service: new AutoClosureService(runner), workspaces, save }
}
it('checks the requested release even when the root contains 9T data', async () => {
  const { runner, service } = await setup()
  const file = join(root, 'project.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  const request = { projectRoot: root, prefix: 'check_pdk', policy: 'candidate' as const }
  manifest.base_design.pdk = 'ICsprout55-PDK'
  manifest.base_design.pdk_requirement = {
    familyId: 'ICS-55',
    version: 'unknown',
    manualConfig: null,
  }
  await writeFile(file, JSON.stringify(manifest))
  await expect(service.launch(request)).rejects.toThrow(/ICS55 9T/)
  expect(runner.create).not.toHaveBeenCalled()

  manifest.base_design.pdk_requirement.version = '2.0.0'
  await writeFile(file, JSON.stringify(manifest))
  await service.launch(request)
  expect(runner.create).toHaveBeenCalledTimes(3)
})

it.each(['candidate', 'workspace-write'] as const)(
  'persists %s recipe mappings across reload and ranks feasible reports',
  async (policy) => {
    const { service, runner, workspaces, save } = await setup()
    const prefix = policy === 'candidate' ? 'cand_closure_9t' : 'closure_9t'
    const launched = await service.launch({
      projectRoot: root,
      policy,
      prefix: 'closure_9t',
    })
    expect(launched.bestWorkspaceId).toBeNull()
    expect(runner.start).toHaveBeenCalledTimes(3)
    expect(runner.create).toHaveBeenCalledWith(
      root,
      prefix + '_balanced',
      expect.arrayContaining(['floorplan.core_util=0.45']),
    )
    for (const [, , settings] of runner.create.mock.calls)
      expect(settings?.filter((s) => s.startsWith('floorplan.core_util='))).toEqual([
        'floorplan.core_util=0.45',
      ])
    expect(await readFile(join(root, '.ecos', 'auto-closure.json'), 'utf8')).toContain(
      prefix + '_relaxed',
    )
    for (const [i, w] of workspaces.entries()) {
      w.status = 'success'
      await writeFile(
        join(w.workspace_path, 'home/qor_report.json'),
        report(w.workspace_path, 80 + i, i === 2 ? 'PHYSICAL_FAIL' : 'PASS'),
      )
    }
    await save()
    const reload = new AutoClosureService(runner)
    const status = await reload.status(root)
    expect(status.candidates[0]).toMatchObject({ wns: 1, score: 80, recipe: 'balanced' })
    const best = prefix + '_relaxed'
    expect(status.bestWorkspaceId).toBe(best)
    expect((await reload.selectBaseline(root, best)).baselineWorkspaceId).toBe(best)
    await reload.openCandidate(root, best)
    expect(runner.open).toHaveBeenCalledWith(join(root, best))
    await expect(reload.selectBaseline(root, prefix + '_compact')).rejects.toThrow(
      /passing/,
    )
    await expect(reload.openCandidate(root, '../x')).rejects.toThrow(/Unknown/)
    await expect(
      reload.launch({ projectRoot: root, policy, prefix: 'closure_9t' }),
    ).rejects.toThrow(/already exists/)
  },
)
it('supports two variants and leaves absent or corrupt QoR unranked', async () => {
  const { service, workspaces } = await setup()
  await service.launch({
    projectRoot: root,
    prefix: 'cand_test',
    policy: 'candidate',
    recipes: ['balanced', 'compact'],
  })
  expect(workspaces).toHaveLength(2)
  expect(workspaces[0].workspace_id).toBe('cand_test_balanced')
  await writeFile(join(workspaces[0].workspace_path, 'home/qor_report.json'), '{')
  expect((await service.status(root)).bestWorkspaceId).toBeNull()
})
it('rejects path traversal, non-9T projects and redirected metadata', async () => {
  const { service, runner } = await setup()
  const input = { projectRoot: root, prefix: 'closure', policy: 'candidate' } as const
  await expect(service.launch({ ...input, prefix: '../danger' })).rejects.toThrow(
    /prefix/,
  )
  await symlink(root, join(root, '.ecos'))
  await expect(service.launch(input)).rejects.toThrow(/ENOTDIR|ELOOP|symlink/i)
  await writeFile(join(root, 'VERSION'), 'unknown-pdk')
  await expect(service.launch(input)).rejects.toThrow(/9T/)
  expect(runner.create).not.toHaveBeenCalled()
})

it('checks even the last preset against the project catalog before creating the first workspace', async () => {
  const { runner } = await setup()
  const tuningParameters = vi.fn(async () => ({
    select: (sets: readonly string[]) =>
      sets.filter((set) => !set.startsWith('placement:place.routability_opt_flag=')),
    restart: (_: readonly string[], from: string) => from,
    includes: () => true,
  }))
  const service = new AutoClosureService({ ...runner, tuningParameters })
  await expect(
    service.launch({
      projectRoot: root,
      policy: 'candidate',
      prefix: 'batch',
      recipes: ['timing_9t', 'congestion_9t'],
    }),
  ).rejects.toThrow('parameters unavailable')
  expect(tuningParameters).toHaveBeenCalledWith(root, undefined)
  expect(runner.create).not.toHaveBeenCalled()
})

it('rebuilds the exact 9T presets in main with an already-mapped candidate prefix', async () => {
  const { service, runner } = await setup()
  await service.launch({
    projectRoot: root,
    policy: 'candidate',
    prefix: 'cand_closure_9t',
    recipes: ['timing_9t', 'congestion_9t'],
    coreUtil: 0.3,
  })
  expect(runner.create).toHaveBeenCalledWith(root, 'cand_closure_9t_timing_9t', [
    'floorplan.core_util=0.3',
    'placement:place.target_density=0.65',
    'timing_opt.hold_margin=0.05',
    'cts.skew_bound=0.06',
    'cts.max_fanout=16',
    'placement:place.stop_overflow=0.08',
  ])
  expect(runner.create).toHaveBeenCalledWith(
    root,
    'cand_closure_9t_congestion_9t',
    expect.arrayContaining([
      'floorplan.core_util=0.3',
      'placement:place.routability_opt_flag=1',
      'placement:place.timing_objective_lane=timing_slew_cap',
    ]),
  )
  expect(runner.start).toHaveBeenCalledTimes(2)
})

it.each([
  { mode: 'die_util', drc: 1, overflow: 120, expected: null },
  { mode: 'die_util', drc: 100, overflow: 0, expected: null },
  { mode: 'die_size', drc: 100, overflow: 120, expected: null },
  { mode: 'die_util', drc: 100, overflow: 120, expected: 0.45 },
])(
  'forks the registered source with its completed prefix and measured evidence: $mode DRC $drc LA $overflow',
  async ({ mode, drc, overflow, expected }) => {
    const { service, runner } = await setup()
    await runner.create(root, 'source')
    runner.create.mockClear()
    const home = join(root, 'source/home')
    await writeFile(
      join(home, 'params.toml'),
      '[params.core]\nutilitization = 0.5\n[params.config_overrides.floorplan.die_builder]\nmode = "' +
        mode +
        '"\n',
    )
    await writeFile(
      join(home, 'flow.json'),
      JSON.stringify({
        schema_version: 1,
        steps: [
          'synthesis',
          'pre_floorplan',
          'post_floorplan',
          'placement',
          'routing',
          'drc',
        ].map((name) => ({ name, state: 'Success' })),
      }),
    )
    await writeFile(
      join(home, 'engineering-snapshot.json'),
      JSON.stringify({
        workspaceId: 'source',
        workspaceRevision: 15,
        metrics: [
          { id: 'route_la_total_overflow', scope: 'final_route', value: overflow },
          { id: 'drc_count', scope: 'final_drc', value: drc },
        ],
      }),
    )
    const request = {
      projectRoot: root,
      prefix: 'batch',
      sourceWorkspaceId: 'source',
      policy: 'candidate' as const,
    }
    await expect(
      service.launch({ ...request, sourceWorkspaceId: 'missing' }),
    ).rejects.toThrow('unavailable')
    await expect(
      service.launch({ ...request, sourceWorkspaceId: '../outside' }),
    ).rejects.toThrow('Invalid runner input')
    const obsoleteRecipe = new AutoClosureService({
      ...runner,
      tuningParameters: async () => ({
        select: (sets) =>
          sets.filter((set) => !set.startsWith('placement:place.routability_opt_flag=')),
        restart: (_, from) => from,
        includes: () => true,
      }),
    })
    await expect(
      obsoleteRecipe.launch({
        ...request,
        recipes: ['timing_9t', 'congestion_9t'],
      }),
    ).rejects.toThrow('parameters unavailable')
    expect(runner.fork).not.toHaveBeenCalled()
    await service.launch({
      ...request,
      coreUtil: 0.15,
      recipes: ['timing_9t', 'congestion_9t'],
    })
    expect(runner.create).not.toHaveBeenCalled()
    expect(runner.fork).toHaveBeenCalledTimes(2)
    const [timing, congestion] = runner.fork.mock.calls.map(([input]) => input)
    expect(timing).toMatchObject({
      sourceWorkspaceId: 'source',
      fromStep: 'placement',
      expectedSourceRevision: 15,
    })
    expect(timing.sets.join(' ')).not.toContain('floorplan.')
    expect([...timing.sets, ...congestion.sets].join(' ')).not.toContain('qor.profile')
    expect(congestion.fromStep).toBe(expected == null ? 'placement' : 'pre_floorplan')
    expect(congestion.sets.filter((s) => s.startsWith('floorplan.core_util='))).toEqual(
      expected == null ? [] : ['floorplan.core_util=' + expected],
    )
  },
)

it('resolves Hold defaults from the current source and rejects an obsolete selection before any fork', async () => {
  const { service, runner } = await setup()
  await runner.create(root, 'source')
  const home = join(root, 'source/home')
  await writeFile(
    join(home, 'params.toml'),
    '[params.config_overrides.sizer.hold_stage]\nhold_margin = 0.2\n',
  )
  await writeFile(
    join(home, 'flow.json'),
    JSON.stringify({
      schema_version: 1,
      steps: [
        'synthesis',
        'pre_floorplan',
        'placement',
        'cts',
        'timing_optimization',
        'sta',
        'drc',
      ].map((name) => ({ name, state: 'Success' })),
    }),
  )
  const metrics = { setupWnsNs: 0.3, holdWnsNs: -0.01, drcCount: 0 }
  await writeFile(
    join(home, 'engineering-snapshot.json'),
    JSON.stringify({
      workspaceId: 'source',
      workspaceRevision: 42,
      metrics: [
        { id: 'sta_setup_wns', scope: 'sta', value: metrics.setupWnsNs },
        { id: 'sta_hold_wns', scope: 'sta', value: metrics.holdWnsNs },
        { id: 'drc_count', scope: 'final_drc', value: 0 },
      ],
    }),
  )
  const request = {
    projectRoot: root,
    prefix: 'batch',
    sourceWorkspaceId: 'source',
    policy: 'candidate' as const,
  }
  const dedicated = buildIcs55_9tClosureRecipes({}, metrics).find(
    (r) => r.id === HOLD_RECIPE_ID,
  )
  if (dedicated) {
    await expect(
      service.launch({ ...request, recipes: ['timing_9t', 'congestion_9t'] }),
    ).rejects.toThrow('Invalid closure recipe')
    expect(runner.fork).not.toHaveBeenCalled()
  }
  await service.launch(request)
  const forks = runner.fork.mock.calls.map(([step]) => step)
  expect(forks).toHaveLength(3)
  expect(forks.flatMap((s) => s.sets).join(' ')).not.toContain('floorplan.')
  if (dedicated) {
    expect(forks[0]).toMatchObject({
      fromStep: 'cts',
      expectedSourceRevision: 42,
      sets: ['timing_opt.hold_margin=0.28', 'cts.skew_bound=0.05'],
    })
  } else expect(forks[0].workspaceId).toBe('cand_batch_balanced')
})

it('preserves a project-level die_size outline when no source is selected', async () => {
  const { service, runner } = await setup()
  const path = join(root, 'project.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  manifest.base_design.parameters = { 'floorplan.die_builder.mode': 'die_size' }
  await writeFile(path, JSON.stringify(manifest))
  await service.launch({ projectRoot: root, prefix: 'locked', policy: 'candidate' })
  expect(JSON.stringify(runner.create.mock.calls)).not.toContain('floorplan.core_util=')
})

it('uses completed ECC steps when project.json is stale and rejects stale passing reports on failure or rerun', async () => {
  const { service, workspaces, save } = await setup()
  await service.launch({ projectRoot: root, prefix: 'closure', policy: 'candidate' })
  for (const [i, w] of workspaces.entries()) {
    w.status = i ? 'success' : 'not_started'
    const home = join(w.workspace_path, 'home')
    await writeFile(join(home, 'qor_report.json'), report(w.workspace_path, 80 + i))
    await writeFile(
      join(home, 'flow.json'),
      JSON.stringify({
        schema_version: 1,
        steps: [
          { name: 'synthesis', state: 'Success' },
          { name: 'harden', state: ['Success', 'Failed', 'Ongoing'][i] },
        ],
      }),
    )
  }
  await save()
  const status = await service.status(root)
  expect(status.candidates.map((row) => row.status)).toEqual([
    'success',
    'failed',
    'running',
  ])
  expect(status.bestWorkspaceId).toBe(workspaces[0].workspace_id)
  await expect(service.selectBaseline(root, workspaces[1].workspace_id)).rejects.toThrow(
    /passing/,
  )
})

it('resolves PDK root from ecc.toml or defaultPdk when manifest base_design.pdk_root is empty', async () => {
  const pdkDir = await mkdtemp(join(tmpdir(), 'closure-pdk-'))
  try {
    await writeFile(join(pdkDir, 'VERSION'), 'ics55-v2')
    const workspaces: {
      workspace_id: string
      workspace_path: string
      status: string
      metrics_summary: { wns: number }
    }[] = []
    const manifest: Record<string, unknown> = {
      schema_version: 1,
      project_id: 'test',
      name: 'test',
      design_name: 'test',
      root_path: root,
      base_design: { pdk: 'ics55', pdk_root: '' },
      objectives: {},
      workspaces,
      qor_baseline: null,
    }
    const save = () => writeFile(join(root, 'project.json'), JSON.stringify(manifest))
    const runner = {
      create: vi.fn(async (_root: string, id: string) => {
        const path = join(root, id)
        await mkdir(join(path, 'home'), { recursive: true })
        workspaces.push({
          workspace_id: id,
          workspace_path: path,
          status: 'running',
          metrics_summary: { wns: 1 },
        })
        await save()
      }),
      start: vi.fn(async () => {}),
      open: vi.fn(async () => ({
        geometryManifestPath: 'layout',
        workspaceStepDirectory: 'home',
        spawned: true,
      })),
      baseline: vi.fn(async () => {}),
    }

    // 1. manifest base_design.pdk === 'ics55' with empty pdk_root -> fallback to ecc.toml
    await save()
    await writeFile(
      join(root, 'ecc.toml'),
      `[pdk]\nname = "ics55"\nroot = ${JSON.stringify(pdkDir)}\n`,
    )
    const fromToml = new AutoClosureService(runner)
    await fromToml.launch({
      projectRoot: root,
      policy: 'candidate',
      prefix: 'toml_pdk',
      recipes: ['balanced', 'compact'],
    })
    expect(runner.create).toHaveBeenCalledTimes(2)

    // 2. manifest pdk_requirement.familyId === 'ics55' without pdk/pdk_root or ecc.toml -> fallback to defaultPdk()
    await rm(join(root, 'ecc.toml'))
    manifest.base_design = {
      pdk_requirement: { familyId: 'ics55', version: null, manualConfig: null },
    }
    await save()
    const tech = join(pdkDir, 'techfile/tech/ICsprout55_TYP.tech')
    await mkdir(join(pdkDir, 'techfile/tech'), { recursive: true })
    await writeFile(tech, '')
    const defaultPdk = vi.fn(async () => pdkDir)
    const fromDefault = new AutoClosureService({ ...runner, defaultPdk })
    await fromDefault.launch({
      projectRoot: root,
      policy: 'candidate',
      prefix: 'default_pdk',
      recipes: ['balanced', 'compact'],
    })
    expect(defaultPdk).toHaveBeenCalledOnce()
    expect(runner.create).toHaveBeenLastCalledWith(
      root,
      expect.any(String),
      expect.arrayContaining(['emir.technology_file_path=' + tech]),
    )

    // 3. Rejects non-9T fallback PDK
    await writeFile(join(pdkDir, 'VERSION'), 'unknown-pdk')
    await expect(
      fromDefault.launch({
        projectRoot: root,
        policy: 'candidate',
        prefix: 'unknown_pdk',
        recipes: ['balanced', 'compact'],
      }),
    ).rejects.toThrow(/9T/)
  } finally {
    await rm(pdkDir, { recursive: true, force: true })
  }
})

it('supports non-flat workspace_path layouts and canonicalized qor_report workspace paths', async () => {
  const workspaces: {
    workspace_id: string
    workspace_path: string
    status: string
    metrics_summary: { wns: number }
  }[] = []
  const manifest = {
    schema_version: 1,
    project_id: 'test',
    name: 'test',
    design_name: 'test',
    root_path: root,
    base_design: { pdk: 'ics55', pdk_root: root },
    objectives: {},
    workspaces,
    qor_baseline: null as { workspace_id: string } | null,
  }
  const save = () => writeFile(join(root, 'project.json'), JSON.stringify(manifest))
  await save()
  const runner = {
    create: vi.fn(async (_root: string, id: string) => {
      const rel = join('runs', id)
      await mkdir(join(root, rel, 'home'), { recursive: true })
      workspaces.push({
        workspace_id: id,
        workspace_path: rel,
        status: 'running',
        metrics_summary: { wns: 0.25 },
      })
      await save()
    }),
    start: vi.fn(async () => {}),
    open: vi.fn(async () => ({
      geometryManifestPath: 'layout',
      workspaceStepDirectory: 'home',
      spawned: true,
    })),
    baseline: vi.fn(async (_root: string, id: string) => {
      manifest.qor_baseline = { workspace_id: id }
      await save()
    }),
  }
  const service = new AutoClosureService(runner)
  await service.launch({
    projectRoot: root,
    policy: 'candidate',
    prefix: 'nested',
    recipes: ['balanced', 'relaxed'],
  })
  expect(runner.start).toHaveBeenCalledWith(join(root, 'runs', 'cand_nested_balanced'))
  expect(runner.start).toHaveBeenCalledWith(join(root, 'runs', 'cand_nested_relaxed'))

  const linkDir = await mkdtemp(join(tmpdir(), 'closure-link-'))
  try {
    const rootLink = join(linkDir, 'proj-link')
    await symlink(root, rootLink)
    workspaces[0].status = 'success'
    workspaces[1].status = 'success'
    // First report uses relative workspace path; second uses symlink alias with trailing slash
    await writeFile(
      join(root, workspaces[0].workspace_path, 'home', 'qor_report.json'),
      report(workspaces[0].workspace_path, 82),
    )
    await writeFile(
      join(root, workspaces[1].workspace_path, 'home', 'qor_report.json'),
      report(join(rootLink, workspaces[1].workspace_path) + '/', 91),
    )
    await save()

    const status = await service.status(root)
    expect(status.candidates.map((c) => c.score)).toEqual([82, 91])
    expect(status.bestWorkspaceId).toBe('cand_nested_relaxed')

    const promoted = await service.selectBaseline(root + '/', 'cand_nested_relaxed')
    expect(promoted.baselineWorkspaceId).toBe('cand_nested_relaxed')
    expect(runner.baseline).toHaveBeenCalledWith(root, 'cand_nested_relaxed')

    await service.openCandidate(root + '/', 'cand_nested_relaxed')
    expect(runner.open).toHaveBeenCalledWith(join(root, 'runs', 'cand_nested_relaxed'))
  } finally {
    await rm(linkDir, { recursive: true, force: true })
  }
})
