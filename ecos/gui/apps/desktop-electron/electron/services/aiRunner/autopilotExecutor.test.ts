import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildIcs55_9tClosureRecipes, DEFAULT_RESOLVED_AGENT_PRIORS } from '@ecos/ai-core'
import { HOLD_RECIPE_ID } from './floorplanSettings'
import type { AutopilotStartRequest } from '@ecos-studio/shared'
import { EccCliCommandError } from '../eccCli/cliProcess'
import { outcome, rtl, TestRunner } from './runnerTestKit'
import { disconnectRunnerClients, RunnerClient } from './runnerClient'
import { systemdUserUnitText } from './runnerLifecycle'
import { validateRtlSourcePath, validateStart } from './runnerValidation'
import { tuningParameters } from './tuningParameters'

let h: TestRunner
beforeEach(() => {
  h = new TestRunner()
})
afterEach(async () => {
  await h.dispose()
})
const broken = rtl.replace('= a;', '= a')
function breakSource() {
  writeFileSync(h.file, broken)
  h.respond = () =>
    source() === broken
      ? { ...outcome, ok: false, failedStep: 'synthesis', category: 'rtl_syntax_or_port' }
      : outcome
}
function source() {
  return readFileSync(h.file, 'utf8')
}

it.each([
  {
    plannedCoreUtil: undefined,
    fixedOutline: false,
    initial: ['floorplan.core_util=0.45'],
  },
  { plannedCoreUtil: 0.15, fixedOutline: false, initial: [] },
  { plannedCoreUtil: 0.5, fixedOutline: false, initial: [] },
  { plannedCoreUtil: undefined, fixedOutline: true, initial: [] },
])(
  'initializes only a new free design before the first floorplan (%o)',
  async ({ plannedCoreUtil, fixedOutline, initial }) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      setupWns: null,
      holdWns: null,
      dieArea: null,
      coreUtilization: null,
      stdCellUtilization: null,
      drcCount: null,
    })
    await h.start({
      ecc: {
        ...h.ecc,
        configuredFloorplan: async () => ({ ics55: true, plannedCoreUtil, fixedOutline }),
      },
    })
    await h.client.startSession(h.auto())
    await h.wait('completed')
    expect(h.launched[0]).toMatchObject({ key: 'scout', sets: initial })
    expect(
      h.launched
        .slice(1)
        .flatMap((step) => step.sets)
        .join(' '),
    ).not.toContain('floorplan.')
  },
)

it.each([
  { setupWns: 0.13, holdWns: null, drcCount: null },
  { setupWns: -0.13, holdWns: null, drcCount: null },
  { setupWns: null, holdWns: 0.02, drcCount: null },
  { setupWns: null, holdWns: -0.02, drcCount: null },
  { setupWns: 0.1, holdWns: -0.02, drcCount: 1 },
])(
  'does not initialize an outline for measured timing %o even without a balanced preset',
  async (timing) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      dieArea: null,
      coreUtilization: null,
      stdCellUtilization: null,
      ...timing,
    })
    await h.start()
    await h.client.startSession(h.auto())
    await h.wait('completed')
    expect(h.launched[0]).toMatchObject({ key: 'scout', sets: [] })
  },
)

it('does not relax a configured Hold margin when a Hold repair lacks its dedicated preset', async () => {
  await h.start({
    ecc: {
      ...h.ecc,
      configuredFloorplan: async () => ({
        ics55: true,
        fixedOutline: false,
        plannedCoreUtil: 0.5,
        holdMargin: 0.22,
      }),
    },
  })
  h.respond = (s) =>
    s.key === 'first_pass'
      ? {
          ...outcome,
          ok: false,
          category: 'hold_timing',
          metrics: { ...outcome.metrics, holdWns: null },
        }
      : outcome
  await h.client.startSession(h.auto())
  const { repairHistory } = (await h.wait('completed')).autopilot!
  expect(repairHistory[0].appliedSets).toContain('cts.skew_bound=0.05')
  expect(repairHistory[0].appliedSets.join(' ')).not.toMatch(/hold_margin|core_util/)
})

it('repairs IR without relying on an omitted congestion preset', async () => {
  await h.start()
  h.respond = (s) =>
    s.key === 'first_pass'
      ? {
          ...outcome,
          ok: false,
          category: 'emir_ir_drop',
          metrics: { ...outcome.metrics, holdWns: -0.1 },
        }
      : outcome
  await h.client.startSession(h.auto())
  const { repairHistory } = (await h.wait('completed')).autopilot!
  expect(repairHistory[0].appliedSets).toContain('synthesis.strategy=AREA 6')
  expect(repairHistory[0].appliedSets.join(' ')).not.toMatch(/hold_margin|core_util/)
})

it.each([
  { drcCount: 0, routeLaTotalOverflow: null, fixedOutline: false, expected: null },
  { drcCount: 1, routeLaTotalOverflow: 42, fixedOutline: false, expected: null },
  { drcCount: 57, routeLaTotalOverflow: 0, fixedOutline: false, expected: null },
  { drcCount: 57, routeLaTotalOverflow: 42, fixedOutline: true, expected: null },
  { drcCount: 57, routeLaTotalOverflow: 42, fixedOutline: false, expected: 0.45 },
])(
  'applies only confirmed routed congestion in managed repair, DRC $drcCount, LA $routeLaTotalOverflow and fixed $fixedOutline',
  async ({ drcCount, routeLaTotalOverflow, fixedOutline, expected }) => {
    await h.start({
      ecc: {
        ...h.ecc,
        configuredFloorplan: async () => ({
          ics55: true,
          fixedOutline,
          plannedCoreUtil: 0.5,
        }),
      },
    })
    h.respond = (s) =>
      s.key === 'first_pass'
        ? {
            ...outcome,
            cellCount: 20792,
            metrics: {
              ...outcome.metrics,
              drcCount,
              routeLaTotalOverflow,
              routeDrTotalViolationCount: drcCount,
              congestionSeverity: 1,
              plannedCoreUtil: 0.5,
              stdCellUtilization: 0.93,
            },
          }
        : outcome
    await h.client.startSession(h.auto({ goalMode: 'min_area' }))
    const a = (await h.wait('completed')).autopilot!
    expect(a.delivery?.readyForTapeout).toBe(true)
    const first = h.launched.find((s) => s.key === 'first_pass')
    expect(first?.sets.join(' ')).not.toContain('floorplan.')
    const sets = h.launched
      .flatMap((s) => s.sets)
      .filter((s) => s.startsWith('floorplan.core_util='))
    expect(sets).toEqual(expected == null ? [] : ['floorplan.core_util=' + expected])
    if (!drcCount) expect(a.repairHistory).toEqual([])
  },
)

it.each([
  ['Success', 'cts'],
  ['Failed', 'placement'],
])(
  'starts at the actual first reader after %s placement, preserving only the completed prefix',
  async (placement, expected) => {
    const support = {
      schemaVersion: 1,
      catalogued: true,
      recommendable: true,
      native: 'unknown',
      consumption: 'unknown',
    }
    const flow = [
      'synthesis',
      'pre_floorplan',
      'placement',
      'cts',
      'routing',
      'filler',
      'sta',
      'emir',
    ].map((name) => ({ name, state: name === 'placement' ? placement : 'Success' }))
    const parameters = tuningParameters(
      [
        {
          param: 'cts.skew_bound',
          firstAffected: 'cts',
          support,
        },
      ],
      flow,
    )
    await h.start({ ecc: { ...h.ecc, tuningParameters: async () => parameters } })
    h.respond = (step) =>
      step.key === 'first_pass'
        ? { ...outcome, ok: false, metrics: { ...outcome.metrics, holdWns: -0.1 } }
        : outcome
    await h.client.startSession(h.auto())
    const done = (await h.wait('completed')).autopilot!
    const skew = 'cts.skew_bound=0.05'
    expect(done.repairHistory[0]).toMatchObject({
      fromStep: expected,
      appliedSets: [skew],
    })
    expect(h.launched.find((step) => step.key === 'repair-1')).toMatchObject({
      fromStep: expected,
      sets: [skew],
    })
  },
)

it('pins priors, repairs hold offline, then requires all six signoff gates', async () => {
  const getActivePriors = vi.fn(async () => ({
    ...DEFAULT_RESOLVED_AGENT_PRIORS,
    sourceReleaseId: 'r3',
  }))
  await h.start({ priorsLoader: { getActivePriors } })
  h.respond = (s) =>
    s.key === 'first_pass'
      ? { ...outcome, ok: false, metrics: { ...outcome.metrics, holdWns: -1 } }
      : outcome
  await h.client.startSession(h.auto())
  const a = (await h.wait('completed')).autopilot!
  expect(a.budget).toEqual({ maxRepairRounds: 5, maxWallSec: 14400 })
  expect(getActivePriors).toHaveBeenCalledOnce()
  expect(a.priorsVersion).toBe('r3')
  expect([...new Set(a.timeline.map((e) => e.stage))]).toEqual([
    'preflight',
    'scout',
    'first_pass',
    'repair',
    'harden',
    'delivery',
  ])
  expect(a.scout?.recommendedSafeMhz).toBe(127)
  expect(a.repairHistory[0]).toMatchObject({
    category: 'hold_timing',
    status: 'succeeded',
  })
  expect(a.delivery?.gates.map((g) => g.id)).toEqual([
    'syntax',
    'lec',
    'timing',
    'drc',
    'lvs',
    'emir',
  ])
  expect(a.delivery?.readyForTapeout).toBe(true)
})
it('closes the active repair in the durable receipt on cancellation', async () => {
  await h.start()
  h.respond = (s) =>
    s.key === 'first_pass'
      ? { ...outcome, ok: false, metrics: { ...outcome.metrics, holdWns: -1 } }
      : s.key === 'repair-1'
        ? 'running'
        : outcome
  await h.client.startSession(h.auto())
  await vi.waitFor(() => expect(h.launched.at(-1)?.key).toBe('repair-1'))
  await h.client.cancelSession('auto')
  const a = (await h.wait('cancelled')).autopilot!
  expect(h.ecc.cancel).toHaveBeenCalledWith(h.launched.at(-1))
  expect(a.activeJobId).toBeNull()
  expect(a.finishedAt).toBeTruthy()
  expect(a.repairHistory).toMatchObject([
    { round: 1, status: 'cancelled', finishedAt: a.finishedAt },
  ])
  await h.server!.close()
  await h.start()
  expect((await h.wait('cancelled')).autopilot?.repairHistory).toEqual(a.repairHistory)
})
it.each([
  ...['placement', 'cts', 'routing', 'filler', 'sta'].map((failedStep) => ({
    failedStep,
    completed: ['synthesis', 'placement', 'cts'],
    skippedSteps: [],
  })),
  { failedStep: 'filler', completed: outcome.completed, skippedSteps: [] },
  { failedStep: 'sta', completed: outcome.completed, skippedSteps: ['filler'] },
])(
  'never starts signoff repair without reliable filler completion ($failedStep failure, case $index)',
  async ({ failedStep, completed, skippedSteps }) => {
    await h.start()
    h.respond = (s) =>
      s.key === 'first_pass'
        ? {
            ...outcome,
            ok: false,
            failedStep,
            completed,
            skippedSteps,
            category: 'hold_timing',
          }
        : outcome
    await h.client.startSession(h.auto())
    const a = (await h.wait('failed')).autopilot!
    expect(a.repairHistory).toEqual([])
    expect(a.timeline.some((e) => e.stage === 'repair')).toBe(false)
    expect(h.launched.map((s) => s.key)).toEqual(['scout', 'first_pass'])
  },
)
it('keeps missing gate evidence out of successful tapeout', async () => {
  await h.start()
  h.respond = () => ({ ...outcome, completed: ['synthesis', 'harden'] })
  await h.client.startSession(h.auto())
  expect((await h.wait('failed')).autopilot?.delivery?.readyForTapeout).toBe(false)
})
it('never edits RTL or produces a backup under never_edit', async () => {
  breakSource()
  await h.start()
  await h.client.startSession(h.auto())
  const a = (await h.wait('awaiting_decision')).autopilot!
  expect(a.pendingDecision?.options.map((option) => option.label)).toEqual([
    '停止托管并打开专家工作区',
    '已修改源码，重新综合',
  ])
  expect(h.launched.map(({ key }) => key)).toEqual(['scout'])
  expect(a.rtlBackups).toEqual([])
  expect(source()).toBe(broken)
})
it.each([true, false])(
  'confirms a validated diff and checks SHA drift %s',
  async (drift) => {
    breakSource()
    await h.start()
    await h.client.startSession(h.auto({ rtlPolicy: 'confirm_before_edit' }))
    const a = (await h.wait('awaiting_decision')).autopilot!
    expect(a.pendingDecision?.kind).toBe('rtl_patch')
    expect(a.pendingDecision?.options[0].rtlPatches?.[0].unifiedDiff).toContain(
      '+assign b = a;',
    )
    expect(source()).toBe(broken)
    if (drift) writeFileSync(h.file, 'changed')
    await h.client.submitDecision('auto', 'apply_rtl_patch')
    const done = (await h.wait(drift ? 'failed' : 'completed')).autopilot!
    expect(source()).toBe(drift ? 'changed' : rtl)
    if (!drift)
      expect(readFileSync(join(h.root, done.rtlBackups[0].backupRelPath), 'utf8')).toBe(
        broken,
      )
  },
)
it.each([true, false])(
  'only applies an automatic patch after Fastcheck passes %s',
  async (ok) => {
    breakSource()
    await h.start()
    if (!ok) h.ecc.fastcheck.mockResolvedValue(false)
    await h.client.startSession(h.auto({ rtlPolicy: 'auto_fix_with_fastcheck' }))
    const a = (await h.wait(ok ? 'completed' : 'awaiting_decision')).autopilot!
    expect(source()).toBe(ok ? rtl : broken)
    expect(a.rtlBackups).toHaveLength(ok ? 1 : 0)
  },
)
it.each([true, false])(
  'recovers a finished ECC run and requests memory credentials, offline fallback %s',
  async (offline) => {
    breakSource()
    await h.start()
    h.respond = (s) =>
      s.key === 'scout'
        ? 'running'
        : s.key === 'first_pass'
          ? { ...outcome, ok: false, category: 'hold_timing' }
          : outcome
    const intent = h.auto({ rtlPolicy: 'auto_fix_with_fastcheck' })
    intent.profile = {
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'mock',
      sourceKind: 'local-discovered',
      egressPolicy: 'local_only',
      byokProvider: 'openai-compatible',
      localCliTool: 'codex',
      credentialKind: 'session_memory',
    }
    await h.client.startSession(intent, 'sk-test-memory-123')
    await vi.waitFor(() => expect(h.launched).toHaveLength(1))
    await h.server!.close()
    h.completeFlow(h.launched[0])
    await h.start()
    expect((await h.wait('awaiting_credentials')).autopilot?.pendingDecision?.kind).toBe(
      'credentials_needed',
    )
    if (offline) await h.client.submitDecision('auto', 'fallback_offline')
    else await h.client.resumeWithCredentials('auto', 'sk-resumed-memory-456')
    const a = (await h.wait('completed')).autopilot!
    expect(a.rtlBackups).toHaveLength(0)
    expect(h.launched.map((s) => s.key)).toEqual([
      'scout',
      'first_pass',
      'repair-1',
      'harden',
    ])
    for (const dir of [h.paths.receiptDir, join(h.paths.stateDir, 'receipts')])
      for (const file of readdirSync(dir))
        expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(
          /sk-test|sk-resumed|ephemeralKey/,
        )
  },
)
it('reattaches to live ECC and replays missed events across window close', async () => {
  await h.start()
  h.respond = (s) => (s.key === 'scout' ? 'running' : outcome)
  const initial = await h.client.startSession(h.auto())
  await vi.waitFor(() => expect(h.launched).toHaveLength(1))
  await h.server!.close()
  await h.start()
  await vi.waitFor(() => expect(h.ecc.inspect.mock.calls.length).toBeGreaterThan(3))
  disconnectRunnerClients({ kind: 'window', windowId: 101 })
  const other = new RunnerClient(h.paths.socketPath, 202)
  h.results.set(h.launched[0].runId, outcome)
  await other.connect()
  await vi.waitFor(async () =>
    expect((await other.getSnapshot('auto')).status).toBe('completed'),
  )
  const seq: number[] = []
  const final = await other.subscribe('auto', initial.seq, (e) => seq.push(e.seq))
  expect(seq).toEqual(
    Array.from({ length: final - initial.seq }, (_, i) => initial.seq + i + 1),
  )
  expect(h.launched).toHaveLength(3)
  expect(h.ecc.cancel).not.toHaveBeenCalled()
})
it('escapes unit paths and rejects newline injection', () => {
  const unit = systemdUserUnitText({
    executable: '/opt/Electron bin',
    entry: '/a/%x.js',
    paths: h.paths,
  })
  expect(unit).toContain('ExecStart=:"/opt/Electron bin" "/a/%%x.js"')
  expect(unit).toContain('UMask=0077')
  expect(() =>
    systemdUserUnitText({ executable: '/bin/node', entry: '/a\nExecStart=xyz' }),
  ).toThrow('Expected absolute unit path')
})

it('cancels the in-flight ECC run when the wall budget expires', async () => {
  await h.start()
  h.respond = () => 'running'
  await h.client.startSession(h.auto({ budget: { maxWallSec: 1 } }))
  const a = (await h.wait('completed')).autopilot!
  expect(a.status).toBe('stopped_budget')
  expect(a.stopReason).toBe('wall_budget_exceeded')
  expect(h.ecc.cancel).toHaveBeenCalledWith(h.launched[0])
})
it('respects zero allowed repair rounds', async () => {
  await h.start()
  h.respond = (s) =>
    s.key === 'first_pass' ? { ...outcome, ok: false, category: 'hold_timing' } : outcome
  await h.client.startSession(h.auto({ budget: { maxRepairRounds: 0 } }))
  const a = (await h.wait('completed')).autopilot!
  expect(a.stopReason).toBe('max_repair_rounds')
  expect(h.launched).toHaveLength(2)
})
it('waits for consent to accept a scout frequency compromise', async () => {
  await h.start()
  await h.client.startSession(
    h.auto({ goalMode: 'target_frequency', targetFrequencyMhz: 400 }),
  )
  const a = (await h.wait('awaiting_decision')).autopilot!
  expect(a.pendingDecision?.kind).toBe('frequency_compromise')
  expect(h.launched).toHaveLength(1)
  await h.client.submitDecision('auto', 'relax_frequency')
  const done = (await h.wait('completed')).autopilot!
  expect(done.targetFrequencyMhz).toEqual(a.scout?.recommendedSafeMhz)
  expect(h.launched[1].sets).toContain('design.frequency_mhz=' + done.targetFrequencyMhz)
})
it('only hardens the selected Pareto workspace', async () => {
  await h.start()
  h.respond = (s) =>
    s.key === 'pareto'
      ? {
          ...outcome,
          metrics: { ...outcome.metrics, frequencyMaxMhz: 180, dieArea: 6000 },
        }
      : outcome
  await h.client.startSession(h.auto({ searchMode: 'deep_pareto' }))
  const a = (await h.wait('awaiting_decision')).autopilot!
  expect(a.pendingDecision?.kind).toBe('pareto_choice')
  const candidate = a.paretoSolutions!.find((p) => p.workspaceId !== 'main')!
  await h.client.submitDecision('auto', candidate.workspaceId)
  await h.wait('completed')
  expect(h.launched.at(-1)?.workspaceId).toBe(candidate.workspaceId)
  expect(h.launched.filter((s) => s.key === 'pareto')).toHaveLength(1)
})

it('records optional PPA warnings and proceeds to all physical gates', async () => {
  const assess = vi.fn(async () => ({
    estimate: {
      hints: ['unmapped_memory'],
      levels: 23,
    } as import('@ecos-studio/shared').PpaSummary,
  }))
  await h.start({ assess })
  await h.client.startSession(h.auto({ ppaPreflight: true }))
  const a = (await h.wait('completed')).autopilot!
  expect(a.pendingDecision).toBeNull()
  expect(a.timeline).toContainEqual(
    expect.objectContaining({
      level: 'warn',
      detail: expect.stringContaining('unmapped_memory'),
    }),
  )
  expect(a.delivery?.gates).toHaveLength(6)
  expect(assess).toHaveBeenCalledOnce()
})
it('allows PPA preflight opt out', async () => {
  const assess = vi.fn()
  await h.start({ assess })
  await h.client.startSession(h.auto())
  await h.wait('completed')
  expect(assess).not.toHaveBeenCalled()
})

it('runs autopilot for ECC projects referencing external filelists without failing validation', async () => {
  const project = vi.fn(async () => ({
    id: 'proj_minidemo',
    top: 'asic_top',
    clock: 'clk',
    frequencyMhz: 50,
    rtlFiles: ['/external/share/origin/filelist.f'],
    runtime: { pdkId: 'ics55' },
  }))
  await h.start({ ecc: { ...h.ecc, project } })
  const intent = h.auto({ config: undefined })
  await h.client.startSession(intent)
  const done = (await h.wait('completed')).autopilot!
  expect(done.projectId).toBe('proj_minidemo')
  expect(done.config.topModule).toBe('asic_top')
  expect(done.config.clockPort).toBe('clk')
  expect(done.config.frequencyMhz).toBe(50)
  expect(done.config.rtlFiles).toEqual(['/external/share/origin/filelist.f'])
  expect(h.ecc.fastcheck).not.toHaveBeenCalled()
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('pauses read-only when synthesis fails on external filelists and resumes on retry', async () => {
  const project = vi.fn(async () => ({
    id: 'proj_ext',
    top: 'asic_top',
    clock: 'clk',
    rtlFiles: ['/external/share/origin/filelist.f'],
    runtime: { pdkId: 'ics55' },
  }))
  await h.start({ ecc: { ...h.ecc, project } })
  h.respond = (s) =>
    s.key === 'scout'
      ? { ...outcome, ok: false, failedStep: 'synthesis', category: 'rtl_syntax_or_port' }
      : outcome
  await h.client.startSession(
    h.auto({ config: undefined, rtlPolicy: 'confirm_before_edit' }),
  )
  const paused = (await h.wait('awaiting_decision')).autopilot!
  expect(paused.pendingDecision?.kind).toBe('preflight_fix')
  expect(paused.pendingDecision?.summary).toContain('ECC 综合未通过')
  await h.client.submitDecision('auto', 'retry')
  const done = (await h.wait('completed')).autopilot!
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('surfaces safe actionable message on busy workspace and rejects unsafe RTL source paths', async () => {
  expect(() => validateRtlSourcePath(h.root, '../escape.v')).toThrow(
    'Invalid runner input',
  )
  expect(() => validateRtlSourcePath(h.root, '/etc/passwd')).toThrow(
    'Invalid runner input',
  )
  expect(() => validateRtlSourcePath(h.root, '/external/origin/filelist.f')).not.toThrow()
  expect(() => validateRtlSourcePath(h.root, 'origin/filelist.f')).not.toThrow()

  await h.start({
    ecc: {
      ...h.ecc,
      prepare: vi.fn(async () => {
        throw Error('Workspace busy with another run')
      }),
    },
  })
  await h.client.startSession(h.auto())
  const failed = (await h.wait('failed')).autopilot!
  expect(failed.errorMessage).toContain('工作区正有其他 ECC 任务在运行')
})

it('validates startMode and attachRunId strictly in the autopilot whitelist', () => {
  const request: AutopilotStartRequest = {
    projectRoot: h.root,
    workspaceId: 'main',
    goalMode: 'safe_pass',
    rtlPolicy: 'never_edit',
  }
  for (const startMode of ['fresh', 'resume_existing', 'attach_active'] as const)
    expect(() => validateStart({ ...request, startMode }, 'autopilot')).not.toThrow()
  expect(() =>
    validateStart(
      { ...request, startMode: 'attach_active', attachRunId: 'manual_run-1' },
      'autopilot',
    ),
  ).not.toThrow()
  expect(() =>
    validateStart({ ...request, startMode: 'bogus' as never }, 'autopilot'),
  ).toThrow('Invalid runner input')
  for (const attachRunId of ['', '../escape', 'bad/run', 'run id', 'x'.repeat(97)])
    expect(() =>
      validateStart({ ...request, startMode: 'attach_active', attachRunId }, 'autopilot'),
    ).toThrow('Invalid runner input')
  expect(() =>
    validateStart(
      { ...request, extra: true } as unknown as AutopilotStartRequest,
      'autopilot',
    ),
  ).toThrow('Invalid runner input')
})

it('attaches to a running manual ECC job without launching or preparing it, then repairs and delivers', async () => {
  const assess = vi.fn()
  const attachRunId = 'manual_attach_1'
  h.results.set(attachRunId, 'running')
  await h.start({ assess })
  await h.client.startSession(h.auto({ startMode: 'attach_active', attachRunId }))
  await vi.waitFor(() =>
    expect(h.ecc.inspect).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'first_pass',
        runId: attachRunId,
        attach: true,
        launched: true,
        sets: [],
        toStep: 'emir',
      }),
    ),
  )
  expect(h.ecc.prepare).not.toHaveBeenCalled()
  expect(h.ecc.launch).not.toHaveBeenCalled()
  expect(h.ecc.fastcheck).not.toHaveBeenCalled()
  expect(assess).not.toHaveBeenCalled()
  h.results.set(attachRunId, {
    ...outcome,
    ok: false,
    metrics: { ...outcome.metrics, holdWns: -1 },
  })
  const done = (await h.wait('completed')).autopilot!
  expect(done.startMode).toBe('attach_active')
  expect(done.attachedFromManualJob).toBe(true)
  expect(done.timeline[0]).toMatchObject({
    stage: 'first_pass',
    level: 'action',
    title: '已接管当前运行中的 ECC 任务',
  })
  expect([...new Set(done.timeline.map((e) => e.stage))]).toEqual(
    expect.arrayContaining(['first_pass', 'repair', 'harden', 'delivery']),
  )
  expect(h.ecc.prepare.mock.calls.every(([s]) => s.key !== 'first_pass')).toBe(true)
  expect(h.launched.map((s) => s.key)).toEqual(['repair-1', 'harden'])
  expect(done.repairHistory[0]).toMatchObject({
    round: 1,
    category: 'hold_timing',
    status: 'succeeded',
  })
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('resolves attach_active from the ECC active run registry and resumes already hardened output', async () => {
  const activeRun = vi.fn(async () => ({ runId: 'manual_live_1' }))
  const attachRunId = 'manual_live_1'
  h.results.set(attachRunId, outcome)
  await h.start({ ecc: { ...h.ecc, activeRun } })
  await h.client.startSession(h.auto({ startMode: 'attach_active' }))
  const done = (await h.wait('completed')).autopilot!
  expect(activeRun).toHaveBeenCalledWith(h.root, 'main')
  expect(h.ecc.inspect).toHaveBeenCalledWith(
    expect.objectContaining({
      key: 'first_pass',
      runId: attachRunId,
      attach: true,
      launched: true,
    }),
  )
  expect(h.ecc.launch.mock.calls.every(([s]) => s.key !== 'first_pass')).toBe(true)
  expect(h.launched).toHaveLength(0)
  expect(done.startMode).toBe('attach_active')
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('reports a friendly error when attach_active finds no running ECC job', async () => {
  const activeRun = vi.fn(async () => null)
  await h.start({ ecc: { ...h.ecc, activeRun } })
  await h.client.startSession(h.auto({ startMode: 'attach_active' }))
  const failed = (await h.wait('failed')).autopilot!
  expect(activeRun).toHaveBeenCalledWith(h.root, 'main')
  expect(failed.startMode).toBe('attach_active')
  expect(failed.attachedFromManualJob).toBe(true)
  expect(failed.timeline[0]).toMatchObject({
    title: '已接管当前运行中的 ECC 任务',
  })
  expect(failed.errorMessage).toBe(
    '当前工作区没有正在运行的 ECC 任务可供接管，请改用「从当前进度续接」或「全新托管」。',
  )
  expect(h.ecc.prepare).not.toHaveBeenCalled()
  expect(h.ecc.launch).not.toHaveBeenCalled()
})

it('resumes a partial workspace with --resume and skips preflight and scout', async () => {
  const assess = vi.fn()
  const workspaceOutcome = vi.fn(async () => ({
    state: 'partial' as const,
    outcome: { ...outcome, ok: false, completed: ['synthesis', 'lec'] },
  }))
  await h.start({ assess, ecc: { ...h.ecc, workspaceOutcome } })
  await h.client.startSession(h.auto({ startMode: 'resume_existing' }))
  const done = (await h.wait('completed')).autopilot!
  expect(workspaceOutcome).toHaveBeenCalledWith(h.root, 'main', 'emir')
  expect(assess).not.toHaveBeenCalled()
  expect(h.ecc.fastcheck).not.toHaveBeenCalled()
  expect(h.ecc.prepare.mock.calls[0][0]).toMatchObject({
    key: 'first_pass',
    toStep: 'emir',
    sets: [],
  })
  expect(h.launched[0]).toMatchObject({ key: 'first_pass', toStep: 'emir', sets: [] })
  expect(h.launched[0].fromStep).toBeUndefined()
  expect(done.startMode).toBe('resume_existing')
  expect(done.attachedFromManualJob).toBe(false)
  expect(done.timeline[0]).toMatchObject({
    stage: 'first_pass',
    level: 'info',
    title: '已从当前工作区进度续接托管',
  })
  expect(done.timeline.some((e) => e.stage === 'preflight' || e.stage === 'scout')).toBe(
    false,
  )
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('enters repair directly when resume_existing finds a failed existing flow outcome', async () => {
  const existing = {
    ...outcome,
    ok: false,
    metrics: { ...outcome.metrics, holdWns: -1 },
  }
  const workspaceOutcome = vi.fn(async () => ({
    state: 'failed' as const,
    outcome: existing,
  }))
  await h.start({ ecc: { ...h.ecc, workspaceOutcome } })
  await h.client.startSession(h.auto({ startMode: 'resume_existing' }))
  const done = (await h.wait('completed')).autopilot!
  expect(done.timeline).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        stage: 'first_pass',
        title: '检测到工作区已有流程结果，直接进入 AI 诊断与签核评估',
        detail: '将直接针对已记录的失败步骤进行诊断与修复。',
      }),
    ]),
  )
  expect(h.ecc.inspect).not.toHaveBeenCalledWith(
    expect.objectContaining({ key: 'first_pass' }),
  )
  expect(h.launched.map((s) => s.key)).toEqual(['repair-1', 'harden'])
  expect(done.repairHistory).toHaveLength(1)
  expect(done.repairHistory[0]).toMatchObject({
    round: 1,
    category: 'hold_timing',
    status: 'succeeded',
  })
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('enters diagnosis and delivery directly when resume_existing finds a completed flow outcome', async () => {
  const workspaceOutcome = vi.fn(async () => ({
    state: 'completed' as const,
    outcome,
  }))
  await h.start({ ecc: { ...h.ecc, workspaceOutcome } })
  await h.client.startSession(h.auto({ startMode: 'resume_existing' }))
  const done = (await h.wait('completed')).autopilot!
  expect(done.timeline).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        stage: 'first_pass',
        title: '检测到工作区已有流程结果，直接进入 AI 诊断与签核评估',
        detail: '沿用工作区已完成的流程进度。',
      }),
    ]),
  )
  expect(done.repairHistory).toEqual([])
  expect(h.ecc.inspect).not.toHaveBeenCalledWith(
    expect.objectContaining({ key: 'first_pass' }),
  )
  expect(h.launched).toHaveLength(1)
  expect(h.launched[0]).toMatchObject({ fromStep: 'harden', toStep: 'harden' })
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('resumes remaining steps when an attached partial manual run finishes cleanly before emir', async () => {
  const attachRunId = 'manual_partial_1'
  const activeRun = vi.fn(async () => ({ runId: attachRunId }))
  const partialOutcome = {
    ...outcome,
    ok: false,
    completed: ['synthesis'],
    failedStep: 'emir',
  }
  h.results.set(attachRunId, partialOutcome)
  const workspaceOutcome = vi.fn(async () => ({
    state: 'partial' as const,
    outcome: partialOutcome,
  }))
  await h.start({ ecc: { ...h.ecc, activeRun, workspaceOutcome } })
  await h.client.startSession(
    h.auto({ startMode: 'attach_active', attachRunId: 'stale_operation_id' }),
  )
  const done = (await h.wait('completed')).autopilot!
  expect(h.ecc.inspect).toHaveBeenCalledWith(
    expect.objectContaining({
      key: 'first_pass',
      runId: attachRunId,
      attach: true,
    }),
  )
  expect(h.launched.map((s) => s.key)).toEqual(['first_pass_resume'])
  expect(h.launched[0].fromStep).toBeUndefined()
  expect(done.timeline).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ title: '已接管的阶段任务完成，继续执行剩余流程' }),
    ]),
  )
  expect(done.delivery?.readyForTapeout).toBe(true)
})

it('resolves scout and signoff ranges and publishes advisory delivery notes for skipped EMIR', async () => {
  const resolveTargetStep = vi.fn(async (_root, _id, preferred) =>
    preferred === 'post_floorplan' ? 'pre_floorplan' : 'power_analysis',
  )
  await h.start({ ecc: { ...h.ecc, resolveTargetStep } })
  h.respond = () => ({
    ...outcome,
    completed: outcome.completed.filter((step) => step !== 'emir'),
    metrics: { ...outcome.metrics, irDropMv: null },
    skippedSteps: ['emir'],
    attentionNotes: ['复核所用电源分析模型'],
  })
  h.ecc.fastcheck.mockRejectedValue(new Error('Verilator unavailable'))
  await h.client.startSession(h.auto())
  const a = (await h.wait('completed')).autopilot!
  expect(h.ecc.fastcheck).not.toHaveBeenCalled()
  expect(h.launched.map((step) => step.toStep)).toEqual([
    'pre_floorplan',
    'power_analysis',
    'harden',
  ])
  expect(a.delivery).toMatchObject({ readyForTapeout: true, signoffGateStatus: 'pass' })
  expect(a.delivery?.gates).toContainEqual(
    expect.objectContaining({ id: 'emir', status: 'na' }),
  )
  expect(a.delivery?.nextSteps).toContain('复核所用电源分析模型')
})

it.each([
  ['flow_range_invalid', '流程范围无效'],
  ['revision_conflict', '工作区版本已变化'],
  ['workspace_busy', '工作区正有其他 ECC 任务'],
  ['parameter failed token=secret-value', '[REDACTED]'],
])('surfaces operational ECC errors (%s)', async (error, message) => {
  h.ecc.launch.mockRejectedValue(
    new EccCliCommandError(1, '', 'kind=error error=' + error),
  )
  await h.start()
  await h.client.startSession(h.auto())
  const job = await h.wait('failed')
  expect(job.autopilot?.errorMessage).toContain(message)
  expect(job.autopilot?.errorMessage).not.toContain('secret-value')
})

it('clears attached partial evidence before a failed resume launch', async () => {
  const runId = 'manual_part'
  h.results.set(runId, {
    ...outcome,
    ok: false,
    completed: ['synthesis'],
    failedStep: 'emir',
    signoff: 'PHYSICAL_FAIL',
  })
  h.ecc.launch.mockRejectedValue(new EccCliCommandError(1, '', 'flow_range_invalid'))
  await h.start({
    ecc: {
      ...h.ecc,
      workspaceOutcome: async () => ({ state: 'partial' }),
    },
  })
  await h.client.startSession(h.auto({ startMode: 'attach_active', attachRunId: runId }))
  const job = await h.wait('failed')
  expect(job.outcomes.first_pass).toBeUndefined()
  expect(job.step?.key).toBe('first_pass_resume')
  expect(job.autopilot?.errorMessage).toContain('流程范围无效')
})

it('uses an Anthropic planner proposal from fenced text after a thinking block', async () => {
  const set = 'cts.skew_bound=0.04'
  const planner = createServer((request, response) => {
    request.resume()
    response.end(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'private reasoning' },
          {
            type: 'text',
            text:
              '```json\n' +
              JSON.stringify([
                { label: 'Check hold', rationale: 'Allow hold buffers', sets: [set] },
              ]) +
              '\n```',
          },
        ],
      }),
    )
  }).listen(0, '127.0.0.1')
  await once(planner, 'listening')
  try {
    const address = planner.address()
    if (!address || typeof address === 'string') throw Error()
    await h.start()
    h.respond = (step) =>
      step.key === 'first_pass'
        ? { ...outcome, ok: false, category: 'hold_timing' }
        : outcome
    const intent = h.auto()
    intent.profile = {
      sourceKind: 'local-discovered',
      model: 'reasoner',
      localCliTool: 'codex',
      byokProvider: 'anthropic',
      baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
      credentialKind: 'none',
      egressPolicy: 'local_only',
    }
    await h.client.startSession(intent)
    const job = await h.wait('completed')
    expect(job.autopilot?.repairHistory[0].appliedSets).toEqual([set])
    expect(JSON.stringify(job)).not.toContain('private reasoning')
  } finally {
    planner.close()
  }
})

it('continues past an opt-in assessment transport error', async () => {
  const assess = vi.fn().mockRejectedValue(new Error('assessment transport unavailable'))
  await h.start({ assess })
  await h.client.startSession(h.auto({ ppaPreflight: true }))
  const { autopilot } = await h.wait('completed')
  expect(autopilot?.timeline).toContainEqual(
    expect.objectContaining({
      title: '快速 PPA 估算',
      level: 'warn',
    }),
  )
})

it('leaves awaiting_decision immediately and records timeline entries across repair rounds and decision resume', async () => {
  await h.start()
  h.respond = (step) => {
    if (step.key === 'first_pass' || step.key === 'repair-1') {
      return {
        ...outcome,
        ok: false,
        failedStep: 'sta',
        category: 'setup_timing',
        metrics: { ...outcome.metrics, setupWns: -0.6, frequencyMaxMhz: 95 },
      }
    }
    return outcome
  }
  await h.client.startSession(h.auto())
  const paused = (await h.wait('awaiting_decision')).autopilot!
  expect(paused.pendingDecision?.kind).toBe('frequency_compromise')
  expect(paused.timeline).toContainEqual(
    expect.objectContaining({ title: '启动第 1 轮修复', stage: 'repair' }),
  )
  expect(paused.timeline).toContainEqual(
    expect.objectContaining({ title: '第 1 轮修复未通过', stage: 'repair' }),
  )
  expect(paused.timeline).toContainEqual(
    expect.objectContaining({ title: '暂停等待确认', stage: 'repair' }),
  )

  const resumed = (await h.client.submitDecision('auto', 'relax_frequency')).job!
    .autopilot!
  expect(resumed.status).not.toBe('awaiting_decision')
  expect(resumed.pendingDecision).toBeNull()
  expect(resumed.timeline).toContainEqual(
    expect.objectContaining({
      title: '已确认继续方案',
      detail: expect.stringContaining('85 MHz'),
    }),
  )

  const done = (await h.wait('completed')).autopilot!
  expect(done.targetFrequencyMhz).toBe(85)
  expect(done.repairHistory).toHaveLength(2)
  expect(done.timeline).toContainEqual(
    expect.objectContaining({
      title: '启动第 2 轮修复',
      detail: expect.stringContaining('design.frequency_mhz=85'),
    }),
  )
  expect(done.timeline).toContainEqual(
    expect.objectContaining({ title: '第 2 轮修复完成', stage: 'repair' }),
  )
})

it('emits live ECC calibrated setup/hold repair knobs without duplicate keys or invalid booleans', async () => {
  await h.start()
  h.respond = (step) => {
    if (step.key === 'first_pass') {
      return {
        ...outcome,
        ok: false,
        failedStep: 'sta',
        category: 'setup_timing',
        metrics: { ...outcome.metrics, setupWns: -0.35, holdWns: 0.08 },
      }
    }
    if (step.key === 'repair-1') {
      return {
        ...outcome,
        ok: false,
        failedStep: 'sta',
        category: 'hold_timing',
        metrics: { ...outcome.metrics, setupWns: 0.2, holdWns: -0.04 },
      }
    }
    return outcome
  }
  await h.client.startSession(h.auto({ goalMode: 'min_power' }))
  const done = (await h.wait('completed')).autopilot!
  const firstPass = h.launched.find((s) => s.key === 'first_pass')!
  expect(firstPass.sets).toContain('synthesis.strategy=AREA 2')
  expect(firstPass.sets).not.toContain('synthesis.strategy=AREA 6')

  const setupRepair = done.repairHistory[0]
  expect(setupRepair.category).toBe('setup_timing')
  expect(setupRepair.appliedSets).not.toContain('route.RT.-enable_timing=1')
  expect(setupRepair.appliedSets).toContain('cts.skew_bound=0.06')
  expect(setupRepair.appliedSets).not.toContain('route.enable_timing=true')
  expect(
    done.repairHistory
      .flatMap((repair) => repair.appliedSets)
      .filter((s) => s.startsWith('qor.profile=')),
  ).toEqual([])

  const holdRepair = done.repairHistory[1]
  expect(holdRepair.category).toBe('hold_timing')
  expect(
    holdRepair.appliedSets.filter((s) => s.startsWith('timing_opt.hold_margin=')),
  ).toEqual([])
  expect(holdRepair.appliedSets.filter((s) => s.startsWith('cts.skew_bound='))).toEqual([
    buildIcs55_9tClosureRecipes().some((r) => r.id === HOLD_RECIPE_ID)
      ? 'cts.skew_bound=0.05'
      : 'cts.skew_bound=0.04',
  ])
})

it('stops for an EMIR technology path before proposing electrical repairs', async () => {
  await h.start()
  h.respond = (s) =>
    s.key === 'first_pass'
      ? {
          ...outcome,
          ok: false,
          failedStep: 'emir',
          category: 'emir_ir_drop',
          emirTechnologyProblem: true,
        }
      : outcome
  await h.client.startSession(h.auto())
  const a = (await h.wait('failed')).autopilot!
  expect(a.errorMessage).toContain('emir.technology_file_path')
  expect(a.repairHistory).toEqual([])
  expect(h.launched.some((s) => s.key.startsWith('repair-'))).toBe(false)
})

it('shows both rails and withholds tapeout readiness for test-only EMIR evidence', async () => {
  await h.start()
  h.respond = () => ({
    ...outcome,
    emirTestOnly: true,
    vddDropRatio: 0.01,
    vssBounceRatio: 0.02,
    irDropRatio: 0.02,
  })
  await h.client.startSession(h.auto())
  const { delivery } = (await h.wait('failed')).autopilot!
  expect(delivery?.readyForTapeout).toBe(false)
  expect(delivery?.gates.find((g) => g.id === 'emir')).toMatchObject({
    status: 'warn',
    detail: expect.stringMatching(/VDD .*1\.00%.*VSS .*2\.00%/),
  })
})
