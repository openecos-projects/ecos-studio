import { describe, expect, it } from 'vitest'
import { buildPpaRecipes, intensities, type RecipeParameter } from './ppaRecipes'
const parameters: RecipeParameter[] = [
  { key: 'cts.max_fanout', current: 32, step: 'CTS', range: [6, 100], integer: true },
  { key: 'place.stop_overflow', current: 0.12, step: 'placement' },
  { key: 'place.target_density', current: 0.65, step: 'placement' },
  { key: 'floorplan.core_util', current: 0.42, step: 'preFloorplan' },
  { key: 'place.cell_padding_sites', current: 0, step: 'placement', integer: true },
  { key: 'cts.skew_bound', current: 0.1, step: 'CTS' },
]
describe('PPA recipes', () => {
  it('rejects unavailable options and uses the earliest confirmed consumer from the runtime catalog', () => {
    const support = {
      schemaVersion: 1,
      catalogued: true,
      recommendable: true,
      native: 'supported',
      consumption: 'unknown',
    }
    const current = [
      { ...parameters[0], support, firstAffected: 'cts' },
      { ...parameters[1], support, firstAffected: 'placement' },
      {
        ...parameters[2],
        support: { ...support, native: 'unsupported' },
        firstAffected: 'placement',
      },
      {
        ...parameters[3],
        current: 0.5,
        support: { ...support, recommendable: false },
        firstAffected: 'pre_floorplan',
      },
      { ...parameters[4], support, firstAffected: 'unknown' },
      { ...parameters[5], support },
    ]
    const recipes = buildPpaRecipes(current, {
      routeLaTotalOverflow: 40,
      drcCount: 18,
      setupWns: -0.1,
    })
    expect(recipes[0].earliestAffectedStep).toBe('place')
    expect(new Set(recipes.flatMap((r) => r.changes.map((c) => c.key)))).toEqual(
      new Set(['cts.max_fanout', 'place.stop_overflow']),
    )
    expect(
      buildPpaRecipes([current[0], current[0]], { setupWns: -0.1 })[0],
    ).toMatchObject({ recommended: false, changes: [] })
  })
  it('keeps negative setup and early overflow independent of a floorplan decision', () => {
    const recipes = buildPpaRecipes(parameters, {
      setupWns: -0.05,
      overflow: 1,
      utilization: 0.42,
    })
    expect(
      recipes.map(({ id, recommended, earliestAffectedStep }) => [
        id,
        recommended,
        earliestAffectedStep,
      ]),
    ).toEqual([
      ['timing', true, 'place'],
      ['congestion', false, 'place'],
      ['area', false, 'place'],
    ])
    expect(recipes[0]?.changes.find(({ key }) => key === 'cts.max_fanout')).toMatchObject(
      { proposed: 16, current: 32, step: 'CTS' },
    )
    expect(recipes[0]?.changes.find(({ key }) => key === 'cts.skew_bound')).toMatchObject(
      { proposed: 0.05, current: 0.1, step: 'CTS' },
    )
    expect(
      recipes[1]?.changes.find(({ key }) => key === 'place.cell_padding_sites'),
    ).toMatchObject({ proposed: 1, current: 0 })
    expect(
      recipes[2]?.changes.find(({ key }) => key === 'place.target_density')?.proposed,
    ).toBeLessThanOrEqual(0.68)
  })
  it.each(intensities)(
    'retains the same verified 0.05 floorplan increment at %s intensity',
    (intensity) => {
      const current = parameters.map((p) =>
        p.key === 'floorplan.core_util' ? { ...p, current: 0.5 } : p,
      )
      const metrics = { routeLaTotalOverflow: 10, drcCount: 2 }
      expect(buildPpaRecipes(current, metrics, intensity)[1].changes[0]).toMatchObject({
        key: 'floorplan.core_util',
        proposed: 0.45,
        earliestAffectedStep: 'preFloorplan',
      })
      for (const update of [
        { fixedOutline: true },
        { dieMode: 'die_size' },
        { dieMode: 'mpc-frame' },
        { drcCount: 1 },
        { routeLaTotalOverflow: null, overflow: 3000 },
      ]) {
        expect(
          buildPpaRecipes(current, { ...metrics, ...update }, intensity).flatMap((r) =>
            r.changes.map((c) => c.key),
          ),
        ).not.toContain('floorplan.core_util')
      }
    },
  )
  it('stops at the utilization floor and requires an eligible CTS reader for hold-only proposals', () => {
    const confirmed = { drcCount: 10, routeLaTotalOverflow: 3 }
    const core = parameters.find(({ key }) => key === 'floorplan.core_util')!
    expect(
      buildPpaRecipes([{ ...core, current: 0.45 }], confirmed)[1].changes[0].proposed,
    ).toBe(0.4)
    expect(buildPpaRecipes([core], confirmed)[1].changes).toEqual([])
    const support = {
      schemaVersion: 1,
      native: 'supported',
      catalogued: true,
      recommendable: true,
      consumption: 'unknown',
    }
    const margin = parameters.find(({ key }) => key === 'cts.skew_bound')!
    const holdOnly = { setupWns: 0.3, holdWns: -0.04, drcCount: 0 }
    const enabled = { ...margin, support, firstAffected: 'cts' }
    expect(buildPpaRecipes([enabled], holdOnly)[0].changes).toHaveLength(1)
    for (const item of [
      { ...enabled, support: { ...support, recommendable: false } },
      { ...enabled, support: { ...support, native: 'unsupported' } },
      { ...enabled, firstAffected: undefined },
      { ...enabled, firstAffected: 'unknown' },
      { ...enabled, firstAffected: 'timing_optimization' },
      { ...enabled, key: 'timing_opt.hold_margin' },
    ])
      expect(buildPpaRecipes([item], holdOnly)[0].changes).toEqual([])
  })
  it('scales intensity monotonically while respecting schema bounds and 9T density caps', () => {
    const fanout = intensities.map(
      (intensity) =>
        buildPpaRecipes(parameters, {}, intensity)[0].changes.find(
          ({ key }) => key === 'cts.max_fanout',
        )?.proposed,
    )
    expect(fanout).toEqual([22, 16, 8])
    expect(
      buildPpaRecipes(parameters, { dieMode: 'die_size' })[2].changes.map(
        ({ key }) => key,
      ),
    ).toEqual(['place.target_density'])
    expect(
      buildPpaRecipes([
        { key: 'floorplan.core_util', current: 0.65, step: 'preFloorplan' },
        { key: 'place.target_density', current: 0.68, step: 'placement' },
      ])[2].changes,
    ).toEqual([])
    expect(buildPpaRecipes([{ ...parameters[0], current: 6 }])[0].changes).toEqual([])
    expect(buildPpaRecipes([]).every(({ changes }) => changes.length === 0)).toBe(true)
  })
})

it.each(intensities)(
  'only tightens CTS skew for hold-only failures at %s intensity',
  (intensity) => {
    const recipes = buildPpaRecipes(
      parameters,
      { setupWns: 0.402, holdWns: -0.023, drcCount: 0 },
      intensity,
    )
    expect(recipes.flatMap((r) => r.changes)).toMatchObject([{ key: 'cts.skew_bound' }])
    expect(recipes[0].changes[0].proposed).toBeLessThan(0.1)
  },
)
