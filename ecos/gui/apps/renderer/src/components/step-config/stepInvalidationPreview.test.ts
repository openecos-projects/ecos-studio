import { expect, it } from 'vitest'
import { getStepMetadata, StepEnum } from '@/api/type'
import { createStepConfigSession } from './stepConfigSession'
import { toStepParameterMeta } from './stepConfigMetadata'
import {
  computeDownstreamInvalidation,
  needsInvalidationConfirmation,
  sortEditedSteps,
} from './stepInvalidationPreview'

const active = [
  'synthesis',
  'pre_floorplan',
  'macro_placement',
  'post_floorplan',
  'placement',
  'cts',
  'routing',
  'filler',
  'lvs',
  'drc',
  'antenna_check',
  'post_route_lec',
  'rcx',
  'sta',
  'power_analysis',
  'emir',
  'harden',
].map((stepId) => ({
  stepId,
  path: getStepMetadata(stepId)!.path,
  label: stepId,
  state: 'succeeded',
  tool: ['placement', 'cts', 'routing'].includes(stepId) ? 'placeopt' : 'ecc',
}))

it.each([
  ['place.target_density', 'placement', 'placement'],
  ['cts.max_fanout', 'cts', 'cts'],
  ['place.target_density', 'routing', 'placement'],
  ['place.target_density', 'diff_opt', 'placement'],
  ['timing_opt.hold_margin', 'timing_optimization', 'routing'],
])('invalidates the active suffix for %s', (key, owner, expected) => {
  const change = edit(key, owner, owner)
  const preview = computeDownstreamInvalidation([change], active)
  expect(preview.earliestStepId).toBe(expected)
  expect(preview.affectedSteps).toEqual(
    active.slice(active.findIndex((s) => s.stepId === expected)),
  )
})
it('routes a stale timing reader to the last available PlaceOpt phase', () => {
  const change = {
    ...edit('timing_opt.hold_margin', 'timing_optimization'),
    firstAffected: 'timing_optimization',
  }
  expect(computeDownstreamInvalidation([change], active).earliestStepId).toBe('routing')
  expect(computeDownstreamInvalidation([change], active.slice(0, 6)).earliestStepId).toBe(
    'cts',
  )
})

const stages = [
  'synthesis',
  'pre_floorplan',
  'macro_placement',
  'post_floorplan',
  'preplace',
  'placement',
  'diff_opt',
  'diff_sizing',
  'timing_optimization',
  'legalization',
  'routing',
  'rcx',
  'sta',
  'drc',
].map((stepId) => ({
  stepId,
  path: getStepMetadata(stepId)?.path ?? stepId,
  label: stepId,
  state: 'succeeded',
  tool: [
    'macro_placement',
    'placement',
    'diff_opt',
    'diff_sizing',
    'legalization',
  ].includes(stepId)
    ? 'dreamplace'
    : ['preplace', 'timing_optimization'].includes(stepId)
      ? 'sizer'
      : stepId === 'synthesis'
        ? 'yosys'
        : 'ecc',
}))

function edit(param: string, applies: string, persistedStepId = 'routing') {
  return {
    step: StepEnum.ROUTING,
    stepLabel: 'Route',
    persistedStepId,
    param,
    applies,
    baseRevision: 1,
    committedValue: 1,
    after: 2,
  }
}

it('resets the executed suffix for a top-layer edit made before Routing runs', () => {
  const flow = stages.map((stage, index) => ({
    ...stage,
    state: index < 4 ? 'succeeded' : 'not-started',
  }))
  const change = edit('route.top_layer', 'placement,routing')
  const preview = computeDownstreamInvalidation([change], flow)
  expect(preview.changes).toEqual([change])
  expect(preview.earliestStepId).toBe('macro_placement')
  expect(preview.affectedSteps.map(({ stepId }) => stepId)).toEqual([
    'macro_placement',
    'post_floorplan',
  ])
})

it('carries the actual Sizer reader through draft edits and refreshes while preserving the edited value', () => {
  const session = createStepConfigSession()
  const param = 'timing_opt.hold_margin'
  const step = StepEnum.TIMING_OPT
  const load = (firstAffected?: string) =>
    session.load(
      step,
      'timing_optimization',
      1,
      { [param]: 0.1 },
      {
        [param]: toStepParameterMeta({
          param,
          value: 0.1,
          type: 'float',
          description: 'Hold',
          default: 0.1,
          applies: 'timing_optimization',
          support: {
            schemaVersion: 1,
            catalogued: true,
            native: 'supported',
            consumption: 'unknown',
            recommendable: true,
          },
          firstAffected,
        }),
      },
    )
  const preview = () => computeDownstreamInvalidation(session.changesFor(step), stages)
  load('timing_optimization')
  session.updateDraft(step, { [param]: 0.05 })
  expect(preview().earliestStepId).toBe('timing_optimization')
  expect(preview().affectedSteps.map((stage) => stage.stepId)).not.toContain('preplace')
  load('preplace')
  expect(session.draftFor(step)).toEqual({ [param]: 0.05 })
  expect(preview().earliestStepId).toBe('preplace')
  for (const unknown of ['missing_step', undefined]) {
    load(unknown)
    expect(preview().impactUnknown).toBe(true)
    expect(needsInvalidationConfirmation(preview())).toBe(true)
  }
})

it.each([
  ['route.bottom_layer', 'placement,routing', 'routing', 'pre_floorplan'],
  ['sta.max_paths', 'sta', 'sta', 'sta'],
  ['sta.liberty', 'sta', 'sta', 'preplace'],
  ['sta.max_parallel_corners', 'sta', 'sta', 'placement'],
  [
    'timing_opt.hold_margin',
    'timing_optimization',
    'timing_optimization',
    'timing_optimization',
  ],
  ['rcx.thread_num', 'rcx', 'sta', 'rcx'],
  ['place.target_density', 'placement,diff_opt', 'placement', 'placement'],
  ['place.target_density', 'placement,diff_opt', 'diff_opt', 'diff_opt'],
  ['flow.run_analysis', 'all', 'synthesis', 'synthesis'],
  ['example.shared', ' placement, routing ', 'routing', 'placement'],
])(
  'finds the earliest persisted reader for %s (%s, %s)',
  (param, applies, stepId, expected) => {
    expect(
      computeDownstreamInvalidation([edit(param, applies, stepId)], stages)
        .earliestStepId,
    ).toBe(expected)
  },
)

it.each([
  'geometry.mode',
  'geometry.snapshot',
  'geometry.clock_tree',
  'replay.enabled',
  'flow.skip_display_plots',
])('never resets for %s', (param) => {
  const preview = computeDownstreamInvalidation([edit(param, 'all')], stages)
  expect(preview.earliestStepId).toBeUndefined()
  expect(preview.affectedSteps).toEqual([])
  const unavailable = computeDownstreamInvalidation([edit(param, 'all')], [], {
    flowProjectionAvailable: false,
  })
  expect(unavailable.impactUnknown).toBe(false)
  expect(needsInvalidationConfirmation(unavailable)).toBe(false)
})

it('requires confirmation when an invalidating edit has no verified flow state', () => {
  const change = edit('route.bottom_layer', 'placement,routing')
  const preview = computeDownstreamInvalidation([change], stages, {
    flowProjectionAvailable: false,
  })
  expect(preview).toEqual({
    changes: [change],
    affectedSteps: [],
    earliestStepId: null,
    earliestStepLabel: null,
    startsWithFirstStep: false,
    impactUnknown: true,
  })
  expect(needsInvalidationConfirmation(preview)).toBe(true)
})

it('verifies zero executed impact for an available, unstarted flow', () => {
  const preview = computeDownstreamInvalidation(
    [edit('route.bottom_layer', 'placement,routing')],
    stages.map((stage) => ({ ...stage, state: 'not-started' })),
    { flowProjectionAvailable: true },
  )
  expect(preview.impactUnknown).toBe(false)
  expect(preview.affectedSteps).toEqual([])
  expect(needsInvalidationConfirmation(preview)).toBe(false)
})

it('uses the earliest root across edits, filtering the suffix to executed steps', () => {
  const flow = stages.slice(-4).map((stage, index) => ({
    ...stage,
    state: ['not-started', 'skipped', 'warning', 'failed'][index]!,
  }))
  const preview = computeDownstreamInvalidation(
    [edit('sta.max_paths', 'sta'), edit('route.top_layer', 'placement,routing')],
    flow,
  )
  expect(preview.earliestStepId).toBe('routing')
  expect(preview.startsWithFirstStep).toBe(true)
  expect(preview.affectedSteps.map(({ stepId }) => stepId)).toEqual(['sta', 'drc'])
  expect(sortEditedSteps([StepEnum.ROUTING, StepEnum.FLOORPLAN], stages)).toEqual([
    StepEnum.FLOORPLAN,
    StepEnum.ROUTING,
  ])
})

it('uses the executing tool for overlapping config reads', () => {
  const flow = stages
    .filter(({ stepId }) => !['preplace', 'diff_opt', 'diff_sizing'].includes(stepId))
    .map((stage) => (stage.stepId === 'placement' ? { ...stage, tool: 'ecc' } : stage))
  expect(
    computeDownstreamInvalidation([edit('sta.max_parallel_corners', 'sta')], flow)
      .earliestStepId,
  ).toBe('sta')
  expect(
    computeDownstreamInvalidation([edit('sta.liberty', 'sta')], flow).earliestStepId,
  ).toBe('timing_optimization')
})
