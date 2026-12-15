import { readonly, ref } from 'vue'
import { getStepMetadata, StepEnum } from '@/api/type'

const requestCount = ref(0)
let requestedStep: StepEnum | undefined

export const stepConfigDialogRequestCount = readonly(requestCount)

export function configurableFlowStep(name: string): StepEnum | undefined {
  const path = getStepMetadata(name)?.path
  if (
    path === StepEnum.PRE_FLOORPLAN ||
    path === StepEnum.MACRO_PLACEMENT ||
    path === StepEnum.POST_FLOORPLAN
  )
    return StepEnum.FLOORPLAN
  return Object.values(StepEnum).find((step) => step === path)
}

export function openStepConfigDialog(step?: StepEnum): void {
  requestedStep = step && configurableFlowStep(step)
  requestCount.value++
}

export function consumeRequestedStepConfigStep(): StepEnum | undefined {
  const step = requestedStep
  requestedStep = undefined
  return step
}
