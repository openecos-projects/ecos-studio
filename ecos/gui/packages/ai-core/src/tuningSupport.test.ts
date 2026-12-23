import { expect, it } from 'vitest'
import {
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
  const row = { param: 'timing_opt.hold_margin', support }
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
