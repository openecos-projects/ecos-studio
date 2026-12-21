import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EccCliProcess } from '../eccCli/cliProcess'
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
const ecc = new EccCliAdapter(cli)
function write(path: string, value: unknown) {
  writeFileSync(join(root, path), JSON.stringify(value))
}
function manifest(path: string, runtimeProcesses?: Record<string, unknown>) {
  write('project.json', {
    schema_version: 1,
    project_id: 'sample',
    design_name: 'core',
    name: 'sample',
    root_path: root,
    base_design: { top_module: 'core', rtl_list: ['rtl/core.v'], pdk: 'ics55' },
    objectives: {},
    workspaces: [{ workspace_id: 'main', workspace_path: path, status: 'ready' }],
    ...(runtimeProcesses ? { runtime_processes: runtimeProcesses } : {}),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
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
    'Candidate changed',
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
    outcome: { ok: false, completed: ['synthesis'] },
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
