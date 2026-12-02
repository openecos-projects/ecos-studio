import { expect, it } from 'vitest'
import { StepEnum } from '@/api/type'
import {
  configurableFlowStep,
  consumeRequestedStepConfigStep,
  openStepConfigDialog,
  stepConfigDialogRequestCount,
} from './stepConfigDialogState'

it('maps floorplan substeps and consumes only the latest request once', () => {
  const initial = stepConfigDialogRequestCount.value
  openStepConfigDialog(StepEnum.CTS)
  openStepConfigDialog(StepEnum.POST_FLOORPLAN)
  expect(stepConfigDialogRequestCount.value).toBe(initial + 2)
  expect(consumeRequestedStepConfigStep()).toBe(StepEnum.FLOORPLAN)
  expect(consumeRequestedStepConfigStep()).toBeUndefined()
  expect(configurableFlowStep('custom')).toBeUndefined()
  expect(configurableFlowStep('signoff-package-review')).toBeUndefined()
  openStepConfigDialog()
  expect(stepConfigDialogRequestCount.value).toBe(initial + 3)
})
