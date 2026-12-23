import * as transport from '../copilot/providerTransport'
import { beforeEach, afterEach, it, vi, expect } from 'vitest'
import { TestRunner, outcome } from './runnerTestKit'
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
    h.ecc.baseline.mockResolvedValue({ ...outcome.metrics, coreUtilization: null })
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
      expect(proposal.sets).toContainEqual(
        expect.stringMatching(/^floorplan\.core_util=/),
      )
      for (const set of proposal.sets) expect(proposal.rationale).toContain(set)
    }
  },
)

it('screens synthesis, prunes congestion, stops on stagnation and hardens a retained candidate', async () => {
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
    pruneDetails: { reason: 'pruned_pre_route_congestion' },
    cleanedUp: true,
  })
  expect(h.launched.filter((s) => s.toStep === 'synthesis')).toHaveLength(6)
  expect(h.launched.filter((s) => s.toStep === 'sta')).toHaveLength(3)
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
  await h.client.approveTuningRound('tune', [proposal])
  await expect(h.client.approveTuningRound('tune', [proposal])).rejects.toThrow(
    'No pending approval',
  )
  const done = (await h.wait('completed', 'tune')).tuning!
  expect(done.rounds[0].plannerUsed).toBe('user_approved')
  expect(h.launched).toHaveLength(1)
  expect(h.launched[0].sets).toEqual(proposal.sets)
})
it('stops at L1 for an impossible area goal', async () => {
  await h.start()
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

it.each([true, false])(
  'only accepts schema-checked, bounded model knobs (valid %s)',
  async (valid) => {
    const sets = valid
      ? [
          'floorplan.core_util=0.53',
          'placement:place.cell_padding_sites=1',
          'placement:place.routability_opt_flag=1',
          'placement:place.timing_objective_lane=timing_slew_cap',
          'route.RT.-enable_timing=1',
          'synthesis.strategy=DELAY 6',
          'timing_opt.hold_margin=0.05',
          'qor.profile=timing_critical',
        ]
      : ['floorplan.core_util=800']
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
  },
)

it('resolves skipped emir target step cleanly so candidates succeed and harden uses resolved revision', async () => {
  const completedWithoutEmir = outcome.completed.filter((step) => step !== 'emir')
  const resolveTargetStep = vi.fn(
    async (_root: string, _workspaceId: string, preferred: string) =>
      preferred === 'emir' ? 'power_analysis' : preferred,
  )
  await h.start({ ecc: { ...h.ecc, resolveTargetStep } })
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

it('prunes timing_optimization candidates on ECC preRouteEarlyWarning PRUNE and forwards path-free qorContext to the planner', async () => {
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
        param_patch: { 'floorplan.core_util': 0.42 },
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
    status: 'pruned',
    pruneDetails: {
      reason: 'pruned_pre_route_congestion',
      summary: 'Lower floorplan.core_util before route',
    },
  })
})
