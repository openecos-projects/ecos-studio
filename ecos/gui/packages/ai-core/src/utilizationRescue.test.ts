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
    repairFields: [{ key: 'floorplan.core_util', recommendedValue: 0.55 }],
  })
  expect(utilizationRescue(0.78)).toEqual({ target: 0.55, expansion: 42 })
})
