import * as transport from '../copilot/providerTransport'
import { beforeEach, afterEach, it, vi, expect } from 'vitest'
import { TestRunner, outcome } from './runnerTestKit'
import { tuningParameters } from './tuningParameters'
import { buildIcs55_9tClosureRecipes } from '@ecos/ai-core'
import { HOLD_RECIPE_ID } from './floorplanSettings'
import {
  estimateBackendInflationSafetyWindow,
  selectParetoFrontier,
} from '@ecos/ai-core/ppa'

let h: TestRunner
beforeEach(() => {
  h = new TestRunner()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await h.dispose()
})

it.each([0.4997, undefined])(
  'plans approval from configured utilization %s when placement metrics are missing',
  async (configured) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      setupWns: null,
      holdWns: null,
      dieArea: null,
      coreUtilization: null,
      stdCellUtilization: null,
      drcCount: null,
    })
    await h.start({ ecc: { ...h.ecc, configuredCoreUtil: async () => configured } })
    await h.client.startSession(
      h.tune({ plannerMode: 'step_approval', budget: { candidatesPerRound: 4 } }),
    )
    const job = await h.wait('awaiting_approval', 'tune')
    const t = job.tuning!
    const round = t.rounds[0]
    expect(t.inflationEstimate).toEqual(
      estimateBackendInflationSafetyWindow({
        priors: job.priors,
        plannedCoreUtil: configured,
        timingTight: false,
      }),
    )
    if (configured) expect(round.analysisSummary).not.toContain('默认先验')
    else expect(round.analysisSummary).toContain('默认先验')
    expect(round.pendingProposals).toHaveLength(4)
    for (const proposal of round.pendingProposals!) {
      expect(
        proposal.sets.filter((set) => set.startsWith('floorplan.core_util=')),
      ).toEqual(configured == null ? ['floorplan.core_util=0.45'] : [])
      for (const set of proposal.sets) expect(proposal.rationale).toContain(set)
    }
  },
)

it.each([
  {
    setupWns: -0.1,
    holdWns: null,
    drcCount: null,
    routeLaTotalOverflow: null,
    expected: 'cts.skew_bound=0.06',
  },
  {
    setupWns: null,
    holdWns: 0.1,
    drcCount: null,
    routeLaTotalOverflow: null,
    expected: 'placement:place.stop_overflow=0.08',
  },
  {
    setupWns: -0.1,
    holdWns: 0.1,
    drcCount: 10,
    routeLaTotalOverflow: 3,
    expected: 'placement:place.routability_opt_flag=1',
  },
])(
  'chooses the first supported strategy by ID, with $expected',
  async ({ expected, ...metrics }) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      dieArea: null,
      coreUtilization: null,
      stdCellUtilization: null,
      ...metrics,
    })
    await h.start()
    await h.client.startSession(
      h.tune({ plannerMode: 'step_approval', budget: { candidatesPerRound: 1 } }),
    )
    const [proposal] = (await h.wait('awaiting_approval', 'tune')).tuning!.rounds[0]
      .pendingProposals!
    expect(proposal.sets).toContain(expected)
    expect(proposal.sets.join(' ')).not.toContain('floorplan.')
  },
)

it('prefers a dedicated Hold trial if available without blocking an explicitly approved experiment', async () => {
  h.ecc.baseline.mockResolvedValue({ ...outcome.metrics, holdWns: -0.04 })
  await h.start({
    ecc: {
      ...h.ecc,
      configuredFloorplan: async () => ({
        ics55: true,
        plannedCoreUtil: 0.55,
        fixedOutline: false,
        holdMargin: 0.2,
      }),
    },
  })
  await h.client.startSession(
    h.tune({
      plannerMode: 'step_approval',
      budget: { maxRounds: 1, candidatesPerRound: 1, enableStagePruning: false },
    }),
  )
  const [proposal] = (await h.wait('awaiting_approval', 'tune')).tuning!.rounds[0]
    .pendingProposals!
  if (buildIcs55_9tClosureRecipes().some((r) => r.id === HOLD_RECIPE_ID)) {
    expect(proposal.sets).toEqual(['timing_opt.hold_margin=0.28', 'cts.skew_bound=0.05'])
  } else {
    expect(proposal.sets).toContain('placement:place.stop_overflow=0.08')
    expect(proposal.sets.join(' ')).not.toMatch(/hold_margin|floorplan\./)
  }
  const sets = ['timing_opt.hold_margin=0.05']
  await h.client.approveTuningRound('tune', [
    { label: 'control', rationale: 'explicit trial', sets },
  ])
  await h.wait('completed', 'tune')
  expect(h.launched.map((s) => s.sets)).toEqual([sets])
})

it('screens synthesis, records congestion without pruning, stops on stagnation and hardens a retained candidate', async () => {
  await h.start()
  h.respond = (s) =>
    s.workspaceId.endsWith('_2') && s.toStep === 'timing_optimization'
      ? { ...outcome, metrics: { ...outcome.metrics, congestionSeverity: 0.95 } }
      : outcome
  const input = h.tune({
    budget: {
      mode: 'deep_pareto',
      maxRounds: 4,
      candidatesPerRound: 2,
      stagnationLimit: 2,
    },
  })
  await h.client.startSession(input)
  await h.client.reconcileSessions(h.root)
  await h.client.startSession(input)
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(t.orchestratorBackend).toBe('ecc_cli')
  expect(t.budget.maxWallSec).toBe(14400)
  expect(t.status).toBe('stopped_stagnation')
  expect(t.rounds).toHaveLength(3)
  expect(t.rounds[0].proposedCandidates[1]).toMatchObject({
    status: 'succeeded',
    preRouteWarning: {
      reason: 'pre_route_risk',
      autoStop: false,
      congestionSeverity: 0.95,
    },
  })
  expect(h.launched.filter((s) => s.toStep === 'synthesis')).toHaveLength(6)
  expect(h.launched.filter((s) => s.toStep === 'sta')).toHaveLength(6)
  expect(
    h.launched.every((s) => /^cand_tune_[a-f0-9]+_r\d+_\d+$/.test(s.workspaceId)),
  ).toBe(true)
  expect(t.rtlRecommendations?.[0].readOnly).toBe(true)
  expect(t.paretoFrontier?.[0].workspaceId).toBe(t.bestCandidateWorkspaceId)
  await expect(h.client.hardenTuningCandidate('tune', 'main')).rejects.toThrow('Pareto')
  await h.client.hardenTuningCandidate('tune', t.bestCandidateWorkspaceId!)
  await h.wait('completed', 'tune')
  expect(h.launched.at(-1)).toMatchObject({
    toStep: 'harden',
    workspaceId: t.bestCandidateWorkspaceId,
  })
  await expect(h.client.hardenTuningCandidate('tune')).rejects.toThrow('Pareto')
})
it('persists editable approvals across restart, rejects unsafe knobs and applies the edited round once', async () => {
  await h.start()
  await h.client.startSession(
    h.tune({
      plannerMode: 'step_approval',
      budget: { maxRounds: 1, enableStagePruning: false },
    }),
  )
  const t = (await h.wait('awaiting_approval', 'tune')).tuning!
  expect(t.rounds[0].pendingProposals).toHaveLength(2)
  expect(h.launched).toHaveLength(0)
  await h.server!.close()
  await h.start()
  const proposal = {
    label: 'test',
    rationale: 'smaller',
    sets: ['floorplan.core_util=0.42'],
  }
  await expect(
    h.client.approveTuningRound('tune', [{ ...proposal, sets: ['design.rtl=../../x'] }]),
  ).rejects.toThrow('Invalid runner input')
  await expect(
    h.client.approveTuningRound('tune', [
      { ...proposal, sets: ['route.RT.-enable_timing=1'] },
    ]),
  ).rejects.toThrow('Invalid runner input')
  await h.client.approveTuningRound('tune', [proposal])
  await expect(h.client.approveTuningRound('tune', [proposal])).rejects.toThrow(
    'No pending approval',
  )
  const done = (await h.wait('completed', 'tune')).tuning!
  expect(done.rounds[0].plannerUsed).toBe('user_approved')
  expect(h.launched).toHaveLength(1)
  expect(h.launched[0].sets).toEqual(proposal.sets)
})

it('rechecks the entire approved round against the current catalog before creating any candidates', async () => {
  const support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'supported',
    consumption: 'unknown',
    recommendable: true,
  }
  const parameters = tuningParameters([
    { param: 'timing_opt.hold_margin', support, firstAffected: 'timing_optimization' },
    {
      param: 'timing_opt.vt_suffixes',
      support: { ...support, recommendable: false },
      firstAffected: 'preplace',
    },
  ])
  await h.start({ ecc: { ...h.ecc, tuningParameters: async () => parameters } })
  await h.client.startSession(
    h.tune({
      targets: { objective: 'timing', fromStep: 'preplace', toStep: 'sta' },
      plannerMode: 'step_approval',
      budget: { maxRounds: 1, candidatesPerRound: 2 },
    }),
  )
  await h.wait('awaiting_approval', 'tune')
  const allowed = {
    label: 'hold',
    rationale: 'check hold margin',
    sets: ['timing_opt.hold_margin=0.05'],
  }
  await expect(
    h.client.approveTuningRound('tune', [{ ...allowed, fromStep: 'synthesis' }]),
  ).rejects.toThrow('Invalid runner input')
  await h.client.approveTuningRound('tune', [
    allowed,
    {
      label: 'calibration',
      rationale: 'old draft',
      sets: ['timing_opt.vt_suffixes=["_9TSVT"]'],
    },
  ])
  expect((await h.wait('failed', 'tune')).tuning?.errorMessage).toContain('最早生效步骤')
  expect(h.ecc.prepare).not.toHaveBeenCalled()
  expect(h.launched).toHaveLength(0)
})

it('prevents a stale plan from resizing a now-fixed frame before any edit', async () => {
  const settings = vi
    .fn()
    .mockResolvedValueOnce({
      ics55: true,
      fixedOutline: false,
      plannedCoreUtil: 0.5,
    })
    .mockResolvedValue({
      ics55: true,
      fixedOutline: true,
      plannedCoreUtil: 0.5,
    })
  h.ecc.baseline.mockResolvedValue({
    ...outcome.metrics,
    drcCount: 3,
    routeLaTotalOverflow: 31,
  })
  await h.start({ ecc: { ...h.ecc, configuredFloorplan: settings } })
  await h.client.startSession(h.tune({ budget: { maxRounds: 1, candidatesPerRound: 1 } }))
  const failed = (await h.wait('failed', 'tune')).tuning!
  expect(failed.errorMessage).toContain('布图配置')
  expect(h.ecc.prepare).not.toHaveBeenCalled()
  expect(h.launched).toHaveLength(0)
})

it('does not inject a default ratio on an existing design with only die area evidence', async () => {
  h.ecc.baseline.mockResolvedValue({
    ...outcome.metrics,
    coreUtilization: null,
    stdCellUtilization: null,
    drcCount: null,
  })
  await h.start()
  await h.client.startSession(h.tune({ budget: { maxRounds: 1, candidatesPerRound: 3 } }))
  await h.wait('completed', 'tune')
  expect(h.launched.flatMap((s) => s.sets).join(' ')).not.toContain('floorplan.')
})

it('stops at L1 for an impossible area goal', async () => {
  await h.start()
  h.respond = () => ({ ...outcome, cellArea: 2000 })
  await h.client.startSession(
    h.tune({
      targets: {
        objective: 'area',
        fromStep: 'synthesis',
        toStep: 'sta',
        maxDieAreaUm2: 1,
      },
      budget: { maxRounds: 1 },
    }),
  )
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(t.rounds[0].proposedCandidates[0].pruneDetails?.reason).toBe(
    'synthesis_screen_eliminated',
  )
  expect(h.launched.map((s) => s.toStep)).toEqual(['synthesis', 'synthesis'])
})
it('cancels the exact in-flight run and starts no further candidates', async () => {
  await h.start()
  h.respond = () => 'running'
  await h.client.startSession(h.tune())
  await vi.waitFor(() => expect(h.launched).toHaveLength(1))
  await h.client.cancelSession('tune')
  const t = (await h.wait('cancelled', 'tune')).tuning!
  expect(t.status).toBe('cancelled')
  expect(h.ecc.cancel).toHaveBeenCalledWith(h.launched[0])
  expect(h.launched).toHaveLength(1)
})
it('pins delegation to one orchestrator and never enters the CLI loop', async () => {
  const agent = { available: vi.fn(async () => true), runOrAttach: vi.fn(async () => {}) }
  await h.start({ agent })
  await h.client.startSession(h.tune())
  await h.client.startSession(h.tune())
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(t.orchestratorBackend).toBe('ecc_agent_tuning')
  expect(agent.runOrAttach).toHaveBeenCalledOnce()
  expect(h.launched).toHaveLength(0)
})
it('excludes dominated results and distinguishes four Pareto tradeoffs', () => {
  const candidates = [
    [200, 12, 12],
    [100, 8, 12],
    [100, 12, 8],
    [130, 10, 10],
    [99, 16, 16],
  ].map(([frequencyMaxMhz, dieArea, powerTotalUw], i) => ({
    workspaceId: String(i),
    sets: [],
    label: String(i),
    score: 1,
    goalSatisfied: true,
    metrics: { ...outcome.metrics, frequencyMaxMhz, dieArea, powerTotalUw },
  }))
  expect(selectParetoFrontier(candidates, 4).map((p) => p.tradeoffTag)).toEqual([
    'max_frequency',
    'min_area',
    'min_power',
    'balanced',
  ])
})

it('adopts a completed synthesis screen after restart without forking again', async () => {
  await h.start()
  h.respond = (s) => (s.toStep === 'synthesis' ? 'running' : outcome)
  await h.client.startSession(h.tune({ budget: { maxRounds: 1, candidatesPerRound: 1 } }))
  await vi.waitFor(() => expect(h.launched).toHaveLength(1))
  await h.server!.close()
  const first = h.launched[0]
  h.completeFlow(first)
  await h.start()
  await h.client.reconcileSessions(h.root)
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(t.bestCandidateWorkspaceId).toBe(first.workspaceId)
  expect(h.launched.map((s) => s.toStep)).toEqual([
    'synthesis',
    'timing_optimization',
    'sta',
  ])
  expect(h.ecc.prepare.mock.calls.filter(([s]) => s.fromStep)).toHaveLength(1)
})
it('accepts an unedited deterministic proposal after approval', async () => {
  await h.start()
  await h.client.startSession(
    h.tune({
      plannerMode: 'step_approval',
      budget: { maxRounds: 1, candidatesPerRound: 4 },
    }),
  )
  const t = (await h.wait('awaiting_approval', 'tune')).tuning!
  await h.client.approveTuningRound('tune')
  await h.wait('completed', 'tune')
  expect(h.launched.filter((s) => s.toStep === 'synthesis').map((s) => s.sets)).toEqual(
    t.rounds[0].pendingProposals?.map((p) => p.sets),
  )
})

it.each([
  null,
  'floorplan.core_util=800',
  'floorplan.core_util=0.15',
  'pre_floorplan:floorplan.core_util=0.15',
  'floorplan.aspect_ratio=2',
  'route.RT.-enable_timing=1',
  'route.enable_timing=true',
  'timing_opt.vt_suffixes=["_9THVT","_9TSVT"]',
  'timing_opt.placement_wire_capacitance_pf_per_um=0.1',
  'qor.profile=timing_critical',
])(
  'only accepts bounded model knobs without floorplan or unsupported overrides (%s)',
  async (forbidden) => {
    const valid = forbidden == null
    const sets = [
      'placement:place.cell_padding_sites=1',
      'placement:place.routability_opt_flag=1',
      'placement:place.timing_objective_lane=timing_slew_cap',
      'synthesis.strategy=DELAY 6',
      'timing_opt.hold_margin=0.05',
    ]
    if (forbidden) sets.unshift(forbidden)
    const content = JSON.stringify([{ label: 'test', rationale: 'spacing', sets }])
    const request = vi
      .spyOn(transport, 'providerRequest')
      .mockResolvedValue(Response.json({ choices: [{ message: { content } }] }))
    await h.start()
    const input = h.tune({
      plannerMode: 'managed_llm',
      budget: { maxRounds: 1, candidatesPerRound: 1, enableStagePruning: false },
    })
    input.profile = {
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'local',
      sourceKind: 'local-discovered',
      egressPolicy: 'local_only',
      byokProvider: 'openai-compatible',
      localCliTool: 'codex',
      credentialKind: 'none',
    }
    await h.client.startSession(input)
    const round = (await h.wait('completed', 'tune')).tuning!.rounds[0]
    expect(request).toHaveBeenCalledOnce()
    expect(round.plannerUsed).toBe(valid ? 'managed_llm' : 'deterministic')
    expect(h.launched[0].sets.includes(sets[0])).toBe(valid)
    if (valid) {
      expect(h.launched[0].sets).toEqual(sets)
    }
    expect(request.mock.calls[0][2].body).not.toContain(h.root)
    expect(request.mock.calls[0][2].body).not.toContain('enable_timing')
    expect(request.mock.calls[0][2].body).not.toContain('vt_suffixes')
  },
)

it.each([
  { util: 0.5, routeLaTotalOverflow: null, drcCount: 11089, expected: null },
  { util: 0.5, routeLaTotalOverflow: 0, drcCount: 11089, expected: null },
  { util: 0.5, routeLaTotalOverflow: 200, drcCount: 1, expected: null },
  { util: 0.5, routeLaTotalOverflow: 200, drcCount: 2, expected: 0.45 },
  { util: 0.45, routeLaTotalOverflow: 12, drcCount: 3, expected: 0.4 },
  { util: 0.42, routeLaTotalOverflow: 12, drcCount: 3, expected: null },
  { util: 0.4, routeLaTotalOverflow: 12, drcCount: 3, expected: null },
  { util: 0.2, routeLaTotalOverflow: 12, drcCount: 3, expected: null },
])(
  'carries a measured, single-step congestion decision through execution: $util, LA $routeLaTotalOverflow, DRC $drcCount',
  async ({ util, routeLaTotalOverflow, drcCount, expected }) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      setupWns: -1,
      congestionSeverity: 1,
      plannedCoreUtil: util,
      coreUtilization: 0.844,
      stdCellUtilization: 0.867,
      routeLaTotalOverflow,
      drcCount,
      routeDrTotalViolationCount: 500,
    })
    await h.start({ ecc: { ...h.ecc, configuredCoreUtil: async () => util } })
    await h.client.startSession(
      h.tune({ budget: { maxRounds: 1, candidatesPerRound: 3 } }),
    )
    const t = (await h.wait('completed', 'tune')).tuning!
    expect(t.inflationEstimate).toMatchObject({
      plannedCoreUtil: util,
      source: 'measured',
      predictedFinalStdUt: 0.867,
      shouldAdjust: false,
    })
    const overrides = h.launched
      .flatMap((s) => s.sets)
      .filter((s) => s.startsWith('floorplan.core_util='))
    expect(overrides).toEqual(expected == null ? [] : ['floorplan.core_util=' + expected])
  },
)

it.each(['fixed', 'other_pdk'] as const)(
  'preserves %s even with confirmed congestion',
  async (mode) => {
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      routeLaTotalOverflow: 150,
      drcCount: 10,
      plannedCoreUtil: 0.55,
    })
    await h.start({
      ecc: {
        ...h.ecc,
        configuredFloorplan: async () => ({
          ics55: mode !== 'other_pdk',
          fixedOutline: mode === 'fixed',
          plannedCoreUtil: 0.55,
        }),
      },
    })
    await h.client.startSession(
      h.tune({
        targets: { objective: 'area', fromStep: 'synthesis', toStep: 'sta' },
        budget: { maxRounds: 1, candidatesPerRound: 3 },
      }),
    )
    await h.wait('completed', 'tune')
    expect(h.launched.flatMap((s) => s.sets).join(' ')).not.toContain('floorplan.')
  },
)

it.each(['routing', 'timing_optimization'] as const)(
  'protects the committed prefix at %s and skips output-only trials',
  async (fromStep) => {
    const support = {
      schemaVersion: 1,
      catalogued: true,
      recommendable: true,
      native: 'unknown',
      consumption: 'unknown',
    }
    const select = tuningParameters([
      { param: 'placement:place.target_density', firstAffected: 'placement', support },
      { param: 'floorplan.core_util', firstAffected: 'pre_floorplan', support },
      { param: 'cts.max_fanout', firstAffected: 'cts', support },
      { param: 'timing_opt.hold_margin', firstAffected: 'timing_optimization', support },
      {
        param: 'qor.profile',
        firstAffected: null,
        support: { ...support, recommendable: false },
      },
    ])
    h.ecc.baseline.mockResolvedValue({
      ...outcome.metrics,
      routeLaTotalOverflow: 150,
      drcCount: 10,
      plannedCoreUtil: 0.55,
    })
    await h.start({ ecc: { ...h.ecc, tuningParameters: async () => select } })
    await h.client.startSession(
      h.tune({
        targets: { objective: 'timing', fromStep, toStep: 'sta' },
        budget: { maxRounds: 1, candidatesPerRound: 3 },
      }),
    )
    if (fromStep === 'routing') {
      expect((await h.wait('failed', 'tune')).tuning?.errorMessage).toContain(
        '最早生效步骤',
      )
      expect(h.ecc.prepare).not.toHaveBeenCalled()
      expect(h.launched).toHaveLength(0)
      return
    }
    await h.wait('completed', 'tune')
    expect(h.launched.flatMap((step) => step.sets)).toEqual([
      'timing_opt.hold_margin=0.05',
    ])
    expect(h.launched[0]).toMatchObject({ fromStep, sourceWorkspaceId: 'main' })
  },
)

it('replays pre-route risk with the measured checkpoint and retains the later signoff evidence', async () => {
  const measured = 0.6901799505609223
  const baseline = {
    ...outcome.metrics,
    setupWns: -0.1,
    coreUtilization: 0.49761140157647493,
    plannedCoreUtil: 0.5,
  }
  h.ecc.baseline.mockResolvedValue(baseline)
  h.respond = (s) =>
    s.toStep === 'timing_optimization'
      ? {
          ...outcome,
          cellCount: 20792,
          completed: ['synthesis', 'placement', 'timing_optimization'],
          metrics: {
            ...baseline,
            stdCellUtilization: measured,
            stdCellUtilizationStage: 'timing_optimization',
            congestionSeverity: 1,
            drcCount: null,
            lvsCount: null,
          },
          preRouteEarlyWarning: {
            triggered: true,
            severity: 'PRUNE',
            reasons: ['congestion severity 1.000 exceeds limit 0.350'],
            std_ut_guard: 0.909,
            congestion_limit: 0.35,
            setup_wns_period_ratio_guard: -0.25,
            recommended_action: 'Prune candidate early',
            rerun_from_step: 'pre_floorplan',
          },
        }
      : { ...outcome, metrics: { ...outcome.metrics, setupWns: 0.038, holdWns: 0.088 } }
  await h.start()
  await h.client.startSession(h.tune({ budget: { maxRounds: 1, candidatesPerRound: 1 } }))
  const c = (await h.wait('completed', 'tune')).tuning!.rounds[0].proposedCandidates[0]
  expect(c.status).toBe('succeeded')
  expect(c.pruneDetails).toBeFalsy()
  expect(c.preRouteWarning).toMatchObject({
    reason: 'pre_route_risk',
    autoStop: false,
    stdCellUtilization: measured,
  })
  expect(c.metrics).toMatchObject({
    setupWns: 0.038,
    holdWns: 0.088,
    drcCount: 0,
    lvsCount: 0,
  })
  expect(h.launched.map((s) => s.toStep)).toEqual([
    'synthesis',
    'timing_optimization',
    'sta',
  ])
  expect(h.launched.flatMap((s) => s.sets).join(' ')).not.toContain('floorplan.')
})

it('resolves skipped emir target step cleanly so candidates succeed and harden uses resolved revision', async () => {
  const completedWithoutEmir = outcome.completed.filter((step) => step !== 'emir')
  const resolveTargetStep = vi.fn(
    async (_root: string, _workspaceId: string, preferred: string) =>
      preferred === 'emir' ? 'power_analysis' : preferred,
  )
  const flow = [
    'synthesis',
    'placement',
    'timing_optimization',
    'routing',
    'sta',
    'power_analysis',
  ].map((name) => ({ name, state: 'Success' }))
  const parameters = tuningParameters(
    [{ param: 'synthesis.strategy', firstAffected: 'synthesis' }],
    flow,
  )
  await h.start({
    ecc: { ...h.ecc, resolveTargetStep, tuningParameters: async () => parameters },
  })
  h.respond = (s) =>
    s.toStep === 'emir'
      ? {
          ...outcome,
          ok: false,
          failedStep: 'emir',
          completed: completedWithoutEmir,
          skippedSteps: ['emir'],
        }
      : {
          ...outcome,
          ok: true,
          completed: completedWithoutEmir,
          skippedSteps: ['emir'],
          revision: 7,
        }
  await h.client.startSession(
    h.tune({
      targets: {
        objective: 'balanced',
        fromStep: 'synthesis',
        toStep: 'emir',
        targetFrequencyMhz: 100,
      },
      budget: { maxRounds: 1, candidatesPerRound: 1 },
    }),
  )
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(resolveTargetStep).toHaveBeenCalledWith(h.root, 'main', 'emir')
  expect(h.launched.map((s) => s.toStep)).toEqual([
    'synthesis',
    'timing_optimization',
    'power_analysis',
  ])
  expect(t.status).toBe('succeeded')
  expect(t.rounds[0].proposedCandidates[0]).toMatchObject({
    status: 'succeeded',
    toStep: 'power_analysis',
  })
  expect(t.bestCandidateWorkspaceId).toBeTruthy()
  await h.client.hardenTuningCandidate('tune', t.bestCandidateWorkspaceId!)
  await h.wait('completed', 'tune')
  expect(h.launched.at(-1)).toMatchObject({
    toStep: 'harden',
    workspaceId: t.bestCandidateWorkspaceId,
    expectedRevision: 7,
  })
})

it('fails tuning with an operational message when target step resolution produces an invalid range', async () => {
  const resolveTargetStep = vi.fn(async () => 'synthesis')
  await h.start({ ecc: { ...h.ecc, resolveTargetStep } })
  await h.client.startSession(
    h.tune({
      targets: {
        objective: 'balanced',
        fromStep: 'sta',
        toStep: 'emir',
      },
      budget: { maxRounds: 1, candidatesPerRound: 1 },
    }),
  )
  const failed = (await h.wait('failed', 'tune')).tuning!
  expect(failed.errorMessage).toContain('流程范围无效')
  expect(h.launched).toHaveLength(0)
})

it('continues after a legacy ECC preRouteEarlyWarning PRUNE and forwards path-free qorContext to the planner', async () => {
  const { buildPlannerQorContext } = await import('./runnerPlanner')
  const context = buildPlannerQorContext({
    ...outcome,
    feasibilityVerdict: 'TIMING_FAIL',
    failureDomain: 'timing_only',
    closureGap: 'Setup WNS -0.25 ns',
    qualityPotentialScore: 78.2,
    preRouteEarlyWarning: {
      triggered: true,
      severity: 'PRUNE',
      reasons: ['std_ut 0.74 > 0.70'],
      std_ut_guard: 0.7,
      congestion_limit: 0.8,
      setup_wns_period_ratio_guard: 0.15,
      recommended_action: 'Lower core_util',
      rerun_from_step: 'floorplan',
    },
    prescriptions: [
      {
        priority_rank: 1,
        priority_tier: 1,
        root_cause_code: 'setup.caused_by_congestion',
        title: 'Relax floorplan',
        summary: 'Reduce density',
        rerun_from_step: 'floorplan',
        recommended_recipe: 'congestion_9t',
        param_patch: { 'floorplan.core_util': 0.42, 'route.RT.-enable_timing': '1' },
        cli_command: 'ecc run --project /secret/path',
        expected_impact: '+0.20 ns',
        guardrails: ['Keep std_ut <= 0.70'],
        escalation: null,
        confidence: 'HIGH',
      },
    ],
  })
  expect(context).toMatchObject({
    feasibilityVerdict: 'TIMING_FAIL',
    closureGap: 'Setup WNS -0.25 ns',
    qualityPotentialScore: 78.2,
    preRouteEarlyWarning: { severity: 'PRUNE', rerunFromStep: 'floorplan' },
    prescriptions: [{ rootCauseCode: 'setup.caused_by_congestion' }],
  })
  expect(JSON.stringify(context)).not.toContain('/secret/path')
  expect(JSON.stringify(context)).not.toContain('cli_command')
  expect(JSON.stringify(context)).not.toContain('enable_timing')
  expect(JSON.stringify(context)).not.toContain('floorplan.core_util')
  expect(JSON.stringify(context)).not.toContain('Relax floorplan')
  expect(JSON.stringify(context)).not.toContain('recommendedRecipe')
  expect(context?.preRouteEarlyWarning?.automaticStop).toBe(false)

  await h.start()
  h.respond = (s) =>
    s.toStep === 'timing_optimization'
      ? {
          ...outcome,
          preRouteEarlyWarning: {
            triggered: true,
            severity: 'PRUNE',
            reasons: ['std_ut 0.74 > 0.70'],
            std_ut_guard: 0.7,
            congestion_limit: 0.8,
            setup_wns_period_ratio_guard: 0.15,
            recommended_action: 'Lower floorplan.core_util before route',
            rerun_from_step: 'floorplan',
          },
        }
      : outcome
  await h.client.startSession(
    h.tune({
      budget: { maxRounds: 1, candidatesPerRound: 1, enableStagePruning: true },
    }),
  )
  const t = (await h.wait('completed', 'tune')).tuning!
  expect(t.rounds[0].proposedCandidates[0]).toMatchObject({
    status: 'succeeded',
    preRouteWarning: {
      reason: 'pre_route_risk',
      autoStop: false,
      thresholdDetail: 'std_ut 0.74 > 0.70',
    },
  })
  expect(h.launched.at(-1)?.toStep).toBe('sta')
})
