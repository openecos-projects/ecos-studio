import { expect, it } from 'vitest'
import {
  activePlanStep,
  mergeTuningTargets,
  createTuningParameterFilter,
  isForbiddenTuningParam,
  isProtectedTuningKey,
  resolveTuningParameter,
  supportsTuningProposal,
} from './index.js'

const key = 'route.RT.-enable_timing'
const alias = 'route.enable_timing'
const support = {
  schemaVersion: 1,
  catalogued: true,
  native: 'supported',
  basis: 'source',
  sourceVersion: 'future',
  consumption: 'unknown',
  improved: null,
  recommendable: true,
}
const route = { param: key, knob_id: alias, firstAffected: 'routing', support }

it('allows future audited support without rewriting the old routing fallback', () => {
  const eligible = createTuningParameterFilter([route])
  for (const name of [key, alias, 'routing:' + key]) {
    expect(eligible(name)).toBe(true)
    expect(isProtectedTuningKey(name)).toBe(false)
    expect(isForbiddenTuningParam(name)).toBe(true)
    expect(isForbiddenTuningParam(name, route)).toBe(false)
  }
  for (const reason of [
    { recommendable: false },
    { native: 'unsupported' },
    { native: 'unknown' },
    { consumption: 'not_consumed' },
    { schemaVersion: 2 },
    { catalogued: false },
  ]) {
    const row = { ...route, support: { ...support, ...reason } }
    expect(resolveTuningParameter([row], alias)).toBeUndefined()
    expect(isForbiddenTuningParam(key, row)).toBe(true)
  }
})

it('keeps model inputs, output switches and budget controls out of older catalogs', () => {
  for (const param of [
    'timing_opt.vt_suffixes',
    'timing_opt.setup_global_routing_rc',
    'timing_opt.global_routing_rc',
    'timing_opt.placement_wire_rc_corner',
    'timing_opt.placement_wire_capacitance_pf_per_um',
    'timing_opt.placement_wire_resistance_ohm_per_um',
  ]) {
    expect(supportsTuningProposal({ param })).toBe(false)
    expect(
      supportsTuningProposal({ param, support: { ...support, recommendable: false } }),
    ).toBe(false)
  }
  for (const param of [
    'qor.profile',
    'qor.power_budget_w',
    'flow.skip_display_plots',
    'sta.max_parallel_corners',
    'place.num_threads',
    'route.RT.-output_csv',
    'routing:route.RT.-thread_number',
    'floorplan.die_builder.mode',
    'pdk.gds',
  ]) {
    expect(supportsTuningProposal({ param })).toBe(false)
    expect(supportsTuningProposal({ param, support })).toBe(false)
  }
  const row = { param: 'cts.skew_bound', support }
  expect(supportsTuningProposal(row)).toBe(true)
  expect(supportsTuningProposal({ ...row, output_only: true })).toBe(false)
  expect(supportsTuningProposal({ ...row, support: null })).toBe(false)
  expect(createTuningParameterFilter([])(row.param)).toBe(false)
})

it('disambiguates exact readers and rejects unknown or conflicting declarations', () => {
  const a = { param: 'placement:place.random_seed', firstAffected: 'placement', support }
  const b = {
    param: 'macro_placement:place.random_seed',
    firstAffected: 'macro_placement',
    support: { ...support, recommendable: false },
  }
  for (const rows of [
    [a, b],
    [b, a],
  ]) {
    expect(resolveTuningParameter(rows, a.param)).toEqual(a)
    expect(resolveTuningParameter(rows, b.param)).toBeUndefined()
    expect(resolveTuningParameter(rows, 'place.random_seed')).toBeUndefined()
    expect(resolveTuningParameter(rows, 'other:place.random_seed')).toBeUndefined()
  }
  expect(resolveTuningParameter([route, { param: alias }], alias)).toBeUndefined()
  expect(resolveTuningParameter([route, route], key)).toBeUndefined()
})

it.each([
  ['preplace', 'placement'],
  ['diff_opt', 'placement'],
  ['diff_sizing', 'placement'],
  ['legalization', 'cts'],
  ['timing_optimization', 'routing'],
])(
  'keeps %s out of new tuning runs even for a historical supported row',
  (step, active) => {
    expect(mergeTuningTargets(null, { fromStep: step }).fromStep).toBe(active)
    expect(
      supportsTuningProposal({ param: step + ':place.target_density', support }),
    ).toBe(false)
    expect(
      supportsTuningProposal({
        param: 'place.target_density',
        firstAffected: step,
        support,
      }),
    ).toBe(false)
    expect(
      supportsTuningProposal({
        param: 'place.target_density',
        firstAffected: 'placement',
        tool: 'placeopt',
        support,
      }),
    ).toBe(true)
    for (const param of [
      'timing_opt.hold_margin',
      'sizer.hold_stage.hold_margin',
      'dreamplace.target_density',
    ]) {
      expect(isForbiddenTuningParam(param, { param, support })).toBe(true)
    }
  },
)

it('translates historical selectors only at plan construction', () => {
  expect(activePlanStep('11_timing_optimization_sizer')).toBe('routing')
  expect(activePlanStep('lec@diff_sizing')).toBe('lec@placement')
  expect(activePlanStep('06_cts_placeopt')).toBe('cts')
  expect(
    supportsTuningProposal({
      param: 'place.target_density',
      stepId: '08_diff_sizing_dreamplace',
      support,
    }),
  ).toBe(false)
})
