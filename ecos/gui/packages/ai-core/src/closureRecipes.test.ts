import { expect, it } from 'vitest'
import {
  buildIcs55_9tClosureRecipes,
  buildIcs55_9tSweepRequest,
} from './closureRecipes.js'

it.each([
  [0, 0, 0, 'balanced_9t'],
  [-0.1, 0, 0, 'timing_9t'],
  [-0.1, -0.01, 0, 'timing_9t'],
  [0.402, -0.023, 0, 'hold_closure_9t'],
  [0, 0, 1, undefined],
  [0, 0, 12, undefined],
] as const)(
  'selects by setup %s, hold %s and DRC %s',
  (setupWnsNs, holdWnsNs, drcCount, id) => {
    const recipes = buildIcs55_9tClosureRecipes(
      { coreUtil: 0.52 },
      { setupWnsNs, holdWnsNs, drcCount },
    )
    expect(recipes.length).toBeLessThanOrEqual(3)
    expect(recipes.filter((r) => r.recommended).map((r) => r.id)).toEqual(id ? [id] : [])
    if (drcCount > 0) {
      expect(recipes.flatMap((item) => item.sets).join()).not.toContain(
        'floorplan.core_util',
      )
    }
    if (setupWnsNs < 0 || holdWnsNs < 0) expect(recipes[0].id).toBe(id)
  },
)

it('registers Hold and preserves the floorplan when rerunning from placement', () => {
  expect(buildIcs55_9tClosureRecipes().some((r) => r.id === 'hold_closure_9t')).toBe(true)
  for (const [holdMargin, target] of [
    [undefined, 0.14],
    [0.123, 0.2],
  ]) {
    const [recipe] = buildIcs55_9tClosureRecipes(
      { holdMargin, coreUtil: 0.52 },
      { holdWnsNs: -0.01 },
    )
    expect(recipe.params).toEqual({
      'timing_opt.hold_margin': target,
      'cts.skew_bound': '0.05',
    })
    expect(recipe.tradeoff).toContain('禁止降低 floorplan.core_util')
    expect(buildIcs55_9tSweepRequest([recipe]).from).toBe('placement')
  }
})

it('keeps hold-only comparison candidates off the floorplan and placement density', () => {
  const recipes = buildIcs55_9tClosureRecipes(
    { coreUtil: 0.52, targetDensity: 0.75 },
    { setupWnsNs: 0.402, holdWnsNs: -0.023, drcCount: 0 },
  )
  expect(recipes.flatMap((recipe) => recipe.sets).join()).not.toMatch(
    /core_util|target_density/,
  )
  expect(recipes[0].params['timing_opt.hold_margin']).toBe(0.14)
  expect(buildIcs55_9tSweepRequest(recipes).from).toBe('placement')
})
