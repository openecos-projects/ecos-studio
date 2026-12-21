import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_RESOLVED_AGENT_PRIORS } from '@ecos/ai-core'
import { outcome, rtl, TestRunner } from './runnerTestKit'
import { disconnectRunnerClients, RunnerClient } from './runnerClient'
import { systemdUserUnitText } from './runnerLifecycle'
import { validateRtlSourcePath } from './runnerValidation'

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
}
function source() {
  return readFileSync(h.file, 'utf8')
}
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
  expect(a.rtlRecommendations?.[0].readOnly).toBe(true)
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
    expect(a.rtlBackups).toHaveLength(1)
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

it('holds scout for PPA warnings until acknowledged, without skipping physical gates', async () => {
  const assess = vi.fn(async () => ({
    estimate: {
      hints: ['unmapped_memory'],
      levels: 23,
    } as import('@ecos-studio/shared').PpaSummary,
  }))
  await h.start({ assess })
  await h.client.startSession(h.auto())
  const a = (await h.wait('awaiting_decision')).autopilot!
  expect(a.pendingDecision?.summary).toContain('unmapped_memory')
  expect(h.launched).toEqual([])
  await h.client.submitDecision('auto', 'continue_ppa')
  expect((await h.wait('completed')).autopilot?.delivery?.gates).toHaveLength(6)
  expect(assess).toHaveBeenCalledOnce()
})
it('allows PPA preflight opt out', async () => {
  const assess = vi.fn()
  await h.start({ assess })
  await h.client.startSession(h.auto({ ppaPreflight: false }))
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
  expect(paused.rtlRecommendations?.[0].readOnly).toBe(true)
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
