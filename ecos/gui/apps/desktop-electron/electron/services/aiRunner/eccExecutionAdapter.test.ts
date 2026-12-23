import { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliProcess } from '../eccCli/cliProcess'
import { EccCliAdapter, type EccStep } from './eccExecutionAdapter'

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
it('reads configured utilization separately from absent placement metrics', async () => {
  writeFileSync(
    join(root, 'build/home/params.toml'),
    '[params]\n"floorplan.core_util" = 0.4997\n',
  )
  expect((await ecc.baseline(root, 'main')).coreUtilization).toBeNull()
  expect(await ecc.configuredCoreUtil(root, 'main')).toBe(0.4997)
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
  await ecc.prepare(step)
  expect(cli.run.mock.calls[1][0]).toContain('floorplan.core_util=0.5')
  expect(cli.run.mock.calls[2][0].slice(-4)).toEqual([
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
      'timing_optimization',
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
