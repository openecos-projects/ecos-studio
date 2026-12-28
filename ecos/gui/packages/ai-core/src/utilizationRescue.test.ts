import { expect, it } from 'vitest'
import { buildFailureTriageSummary, utilizationRescue } from './diagnosis.js'

it.each(['input_error', 'tool_error'])('reclassifies historical Sizer %s', (category) => {
  const triage = buildFailureTriageSummary({
    category,
    failedStep: 'placement',
    errorText: 'Sizer utilization 103.44% is larger than 99%',
    currentParams: { 'floorplan.core_util': 0.78 },
  })
  expect(triage).toMatchObject({
    category: 'utilization_overflow',
    rerunFromStep: 'pre_floorplan',
    repairFields: [{ key: 'floorplan.core_util', recommendedValue: 0.73 }],
  })
  expect(utilizationRescue(0.78)).toEqual({ target: 0.73, expansion: 7 })
})

it.each([
  '05_placement_placeopt',
  '06_cts_placeopt',
  'preplace',
  'diff_opt',
  'diff_sizing',
  'legalization',
  'timing_optimization',
])('classifies capacity failures at %s', (failedStep) => {
  const tool = failedStep.includes('placeopt') ? 'PlaceOpt' : 'DreamPlace'
  const triage = buildFailureTriageSummary({
    failedStep,
    errorText: tool + ' utilization: 103.44%',
    currentParams: { 'floorplan.core_util': 0.78 },
  })
  expect(triage.category).toBe('utilization_overflow')
  expect(triage.rerunFromStep).toBe('pre_floorplan')
})
