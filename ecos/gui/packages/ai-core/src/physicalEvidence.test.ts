import { expect, it } from 'vitest'
import {
  buildIcs55_9tClosureRecipes,
  classifyAvailablePpaKnobs,
  estimateBackendInflationSafetyWindow,
  evaluatePreRouteCongestionGate,
  isConfirmedCongestion,
  isForbiddenTuningParam,
  mergeTuningTargets,
  nextCoreUtilForCongestion,
  pickBestClosureCandidate,
  rankTuningCandidates,
  readPpaPhysicalMetrics,
  readPreRouteWarning,
  supportsTuningProposal,
  utilizationRescue,
  type TuningCandidateRecord,
} from './index.js'

const util = 'floorplan.core_util'
const congestion = { routeLaTotalOverflow: 14, drcCount: 3 }
const cores = (
  current?: number,
  metrics?: Parameters<typeof buildIcs55_9tClosureRecipes>[1],
) =>
  buildIcs55_9tClosureRecipes({ coreUtil: current }, metrics).map((p) => p.params[util])

it('uses the new-design default only before the first layout and preserves existing or fixed outlines', () => {
  expect(cores()).toEqual([0.45, 0.45, 0.45])
  expect(cores(undefined, { setupWnsNs: null, holdWnsNs: null })).toEqual([
    0.45, 0.45, 0.45,
  ])
  for (const current of [0.1, 0.15, 0.2, 0.4, 0.45, 0.5, 0.67]) {
    expect(cores(current, { drcCount: 1, setupWnsNs: -1 })).toEqual(
      Array(3).fill(undefined),
    )
    expect(cores(current, { ...congestion, fixedOutline: true })).toEqual(
      Array(3).fill(undefined),
    )
  }
  for (const metrics of [
    { fixedOutline: true },
    { coreUtilization: 0.68 },
    { stdCellUtilization: 0.85 },
    congestion,
  ]) {
    expect(cores(undefined, metrics)).toEqual(Array(3).fill(undefined))
  }
})

it.each(['setupWnsNs', 'holdWnsNs'] as const)(
  'does not infer a new project from missing floorplan metrics when %s was measured',
  (field) => {
    for (const slack of [-0.1, 0, 0.1]) {
      const recipes = buildIcs55_9tClosureRecipes({}, { [field]: slack })
      expect(recipes.length).toBeGreaterThan(0)
      for (const recipe of recipes) {
        expect(recipe.params).not.toHaveProperty([util])
        expect(recipe.fromStep).not.toBe('pre_floorplan')
      }
    }
  },
)

it('requires independent layer overflow and multiple DRC failures before exactly one 0.05 step', () => {
  for (const metrics of [
    null,
    { drcCount: 1, routeLaTotalOverflow: 8 },
    { drcCount: 32 },
    { drcCount: 819, routeDrTotalViolationCount: 2000 },
    { drcCount: 44, routeLaTotalOverflow: 0 },
    { drcCount: 2.1, routeLaTotalOverflow: 34 },
    { drcCount: 2, routeLaTotalOverflow: Infinity },
  ]) {
    expect(isConfirmedCongestion(metrics)).toBe(false)
  }
  expect(cores(0.5, congestion)).toEqual([undefined, undefined, 0.45])
  expect(cores(0.45, congestion)).toEqual([undefined, undefined, 0.4])
  for (const current of [0.1, 0.15, 0.2, 0.4, 0.42, null, NaN]) {
    expect(nextCoreUtilForCongestion(current, congestion)).toBeNull()
    expect(utilizationRescue(current)).toBeNull()
  }
  expect(nextCoreUtilForCongestion(0.7, congestion)).toBe(0.65)
  expect(nextCoreUtilForCongestion(0.456, congestion)).toBe(0.406)
  expect(nextCoreUtilForCongestion(0.5, congestion, true)).toBeNull()
})

it('replays the 20,792-cell blake2s checkpoint without double-estimating growth or stopping the route', () => {
  const raw = [
    ['pre_floorplan', 'core_utilization', 0.49761140157647493],
    ['pre_floorplan', 'effective_std_cell_utilization', 0.49761140157647493],
    ['placement', 'place_congestion_egr_overflow_total', 7218],
    ['placement', 'effective_std_cell_utilization', 0.5716084710375348],
    ['timing_optimization', 'core_utilization', 0.6676477613524775],
    ['timing_optimization', 'effective_std_cell_utilization', 0.6901799505609223],
  ] as const
  const rows = raw.map(([scope, id, value]) => ({ scope, id, value, unit: 'ratio' }))
  const physical = readPpaPhysicalMetrics(rows.reverse())
  expect(physical).toMatchObject({
    coreUtilization: 0.49761140157647493,
    stdCellUtilization: 0.6901799505609223,
    stdCellUtilizationStage: 'timing_optimization',
    routeLaTotalOverflow: null,
  })
  const window = estimateBackendInflationSafetyWindow({
    ...physical,
    plannedCoreUtil: 0.5,
    cellCount: 20792,
  })
  expect(window).toMatchObject({
    source: 'measured',
    plannedCoreUtil: 0.5,
    predictedFinalStdUt: physical.stdCellUtilization,
    shouldAdjust: false,
  })
  const input = {
    ...physical,
    completedSteps: ['placement', 'timing_optimization'],
    currentStep: 'routing',
    clockPeriodNs: 10,
    congestionSeverity: 1,
  }
  expect(readPreRouteWarning(input)).toMatchObject({
    autoStop: false,
    stage: 'timing_optimization',
  })
  expect(evaluatePreRouteCongestionGate(input)).toBeNull()
  expect(
    evaluatePreRouteCongestionGate({
      ...input,
      setupWnsNs: -9,
      stdCellUtilization: 0.99,
    }),
  ).toBeNull()
  expect(
    readPreRouteWarning({
      ...input,
      completedSteps: [...input.completedSteps, 'routing'],
    }),
  ).toBeNull()
  expect(cores(0.5, { setupWnsNs: 0.038, holdWnsNs: 0.088, drcCount: 0 })).toEqual(
    Array(3).fill(undefined),
  )
})

it('prefers final routing provenance and rejects conflicting routing evidence', () => {
  const rows = [
    { scope: 'placement', id: 'route_la_total_overflow', value: 81 },
    { scope: 'final_route', id: 'route_la_total_overflow', value: 0 },
    { scope: 'final_route', id: 'route_dr_total_violation_count', value: 3 },
    { scope: 'timing_optimization', id: 'effective_std_cell_utilization', value: 0.88 },
    { scope: 'final_route', id: 'effective_std_cell_utilization', value: 75, unit: '%' },
    { scope: 'filler', id: 'effective_std_cell_utilization', value: 0.995 },
  ]
  expect(readPpaPhysicalMetrics(rows)).toMatchObject({
    routeLaTotalOverflow: 0,
    routeDrTotalViolationCount: 3,
    stdCellUtilizationStage: 'final_route',
    stdCellUtilization: 0.75,
  })
  expect(
    readPpaPhysicalMetrics([...rows, { ...rows[1], value: 2 }]).routeLaTotalOverflow,
  ).toBeNull()
})

it('never counts failed high-scoring trials as an improvement', () => {
  const failed = {
    workspaceId: 'failed',
    status: 'failed',
    signoffPassed: true,
    qorScore: 100,
  }
  expect(pickBestClosureCandidate([failed])).toBeNull()
  for (const status of ['running', 'not_started', 'in_progress', 'queued']) {
    expect(pickBestClosureCandidate([{ ...failed, status }])).toBeNull()
  }
  const candidate: TuningCandidateRecord = {
    ...failed,
    status: 'failed',
    sets: [],
    jobId: null,
    label: 'trial',
    rationale: 'test',
  }
  expect(rankTuningCandidates([candidate], mergeTuningTargets())).toEqual([])
})

it('separates parameter visibility from recommendation eligibility, including older aliases', () => {
  for (const key of [
    'route.RT.-enable_timing',
    'routing:route.enable_timing',
    'routing.RT.-enable_timing',
    'route.RT.-output_csv',
    'routing:route.RT.-thread_number',
    'route.RT.-output_inter_result',
  ]) {
    expect(isForbiddenTuningParam(key)).toBe(true)
    expect(supportsTuningProposal({ param: key })).toBe(false)
    expect(classifyAvailablePpaKnobs([{ param: key }]).coreKeys).toEqual([])
  }
  const support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'unknown',
    consumption: 'unknown',
    recommendable: true,
  }
  expect(supportsTuningProposal({ param: 'cts.max_fanout', support })).toBe(true)
  for (const invalid of [
    { recommendable: false },
    { native: 'unsupported' },
    { consumption: 'not_consumed' },
    { schemaVersion: 2 },
  ]) {
    expect(
      supportsTuningProposal({
        param: 'cts.max_fanout',
        support: { ...support, ...invalid },
      }),
    ).toBe(false)
  }
})

it('keeps aliases in the same checkpoint and refuses ambiguous units or conflicting records', () => {
  const route = { id: 'effective_std_cell_utilization', scope: 'routing', value: 0.72 }
  const previous = [
    { ...route, scope: 'placement' },
    { ...route, id: 'final_std_util' },
  ]
  for (const extra of [
    { value: 48 },
    { unit: 'ns' },
    { value: NaN },
    { value: -0.1 },
    { scope: 'final_route', value: 0.65 },
  ]) {
    expect(
      readPpaPhysicalMetrics([...previous, route, { ...route, ...extra }])
        .stdCellUtilization,
    ).toBeNull()
  }
  expect(
    readPpaPhysicalMetrics([...previous, { ...route, value: 75 }]).stdCellUtilization,
  ).toBeNull()
  expect(readPpaPhysicalMetrics([{ ...route, scope: 'post_floorplan' }])).toMatchObject({
    stdCellUtilization: 0.72,
    stdCellUtilizationStage: 'post_floorplan',
  })
  const la = { id: 'route_la_total_overflow', scope: 'routing', value: 5 }
  for (const other of [
    { ...la, value: 1.75 },
    { ...la, unit: '%' },
    { ...la, scope: 'final_route', value: 0 },
  ])
    expect(readPpaPhysicalMetrics([la, other]).routeLaTotalOverflow).toBeNull()
})

it('reads PlaceOpt utilization through CTS and stops warning after routing', () => {
  const completedSteps = ['05_placement_placeopt', '06_cts_placeopt']
  const rows = completedSteps.map((scope, index) => ({
    scope,
    id: 'effective_std_cell_utilization',
    value: index ? 0.96 : 0.54,
  }))
  const metrics = readPpaPhysicalMetrics(rows)
  expect(metrics).toMatchObject({
    stdCellUtilization: 0.96,
    stdCellUtilizationStage: 'cts',
  })
  expect(readPreRouteWarning({ ...metrics, completedSteps })).toMatchObject({
    stage: 'cts',
    autoStop: false,
  })
  completedSteps.push('07_routing_placeopt')
  expect(readPreRouteWarning({ ...metrics, completedSteps })).toBeNull()
  expect(
    readPpaPhysicalMetrics([
      ...rows,
      { scope: '07_routing_placeopt', id: 'route_la_total_overflow', value: 2 },
    ]).routeLaTotalOverflow,
  ).toBe(2)
})

it('discovers only catalogued active timing controls', () => {
  const legacy = { param: 'timing_opt.hold_margin', firstAffected: 'timing_optimization' }
  expect(classifyAvailablePpaKnobs([legacy]).supportsHoldMargin).toBe(false)
  expect(
    classifyAvailablePpaKnobs([
      { param: 'cts:timing_opt.hold_margin', firstAffected: 'cts', tool: 'placeopt' },
      {
        param: 'routing:timing_opt.vt_suffixes',
        support: {
          schemaVersion: 1,
          catalogued: true,
          native: 'supported',
          consumption: 'unknown',
          recommendable: true,
        },
        firstAffected: 'routing',
        tool: 'placeopt',
      },
    ]),
  ).toMatchObject({
    supportsHoldMargin: true,
    supportsVtSuffixes: true,
    ppaKeys: ['timing_opt.hold_margin', 'timing_opt.vt_suffixes'],
  })
  expect(
    classifyAvailablePpaKnobs([
      legacy,
      { param: 'routing:placeopt.hold_margin', tool: 'placeopt' },
    ]),
  ).toMatchObject({ supportsHoldMargin: true, ppaKeys: ['placeopt.hold_margin'] })
})
