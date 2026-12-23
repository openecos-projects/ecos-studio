import { describe, expect, it } from 'vitest'
import { buildPpaRecipes, intensities, type RecipeParameter } from './ppaRecipes'
const parameters: RecipeParameter[] = [
  { key: 'cts.max_fanout', current: 32, step: 'CTS', range: [6, 100], integer: true },
  { key: 'place.stop_overflow', current: 0.12, step: 'placement' },
  { key: 'place.target_density', current: 0.65, step: 'placement' },
  { key: 'floorplan.core_util', current: 0.42, step: 'preFloorplan' },
  { key: 'place.cell_padding_sites', current: 0, step: 'placement', integer: true },
  { key: 'timing_opt.hold_margin', current: 0.1, step: 'timingOptimization' },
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
      { ...parameters[0], support, firstAffected: 'preplace' },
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
    expect(recipes[0].earliestAffectedStep).toBe('preplace')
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
    expect(
      recipes[0]?.changes.find(({ key }) => key === 'timing_opt.hold_margin'),
    ).toMatchObject({ proposed: 0.05, current: 0.1, step: 'timingOptimization' })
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
