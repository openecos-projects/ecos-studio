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
  it('recommends recipes for negative setup slack, congestion and area headroom', () => {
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
      ['congestion', true, 'preFloorplan'],
      ['area', true, 'preFloorplan'],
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
