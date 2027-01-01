import { expect, it } from 'vitest'
import { activePlanStep, normalizeAutopilotStepToken } from './index.js'
import * as autopilot from './autopilot.js'

it('exports Studio plan and evidence helpers through both public entry points', () => {
  expect(autopilot.activePlanStep).toBe(activePlanStep)
  expect(autopilot.normalizeAutopilotStepToken).toBe(normalizeAutopilotStepToken)
  expect(normalizeAutopilotStepToken('11_timing_optimization_sizer')).toBe(
    'timing_optimization',
  )
  expect(normalizeAutopilotStepToken('07_diff_opt_dreamplace')).toBe('diff_opt')
})

it.each([
  ['preplace', 'placement'],
  ['07_diff_opt_dreamplace', 'placement'],
  ['diffSizing', 'placement'],
  ['dreamplace', 'placement'],
  ['legal', 'cts'],
  ['10_legalization_dreamplace', 'cts'],
  ['Timing optimization', 'routing'],
  ['sizer', 'routing'],
  ['floor', 'pre_floorplan'],
  ['lec@diff_opt', 'lec@placement'],
  ['lec@legalization', 'lec@cts'],
  ['LEC @ Timing optimization', 'lec@routing'],
  ['LEC@timing_opt', 'lec@routing'],
  ['lec@05_placement_placeopt', 'lec@placement'],
  ['06_cts_placeopt', 'cts'],
  ['emir', 'emir'],
])('translates %s to %s for new plans', (selector, expected) => {
  expect(activePlanStep(selector)).toBe(expected)
})
