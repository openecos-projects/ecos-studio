import { computed, onMounted, ref, type Ref } from 'vue'
import { workspaceParameterCatalogEntries } from '@ecos-studio/shared'
import { catalogAppliesToFlowStep, formatStepToolName, StepEnum } from '@/api/type'
import { getDesktopApi } from '@/platform/desktop'
import { isWorkspaceFlowSetupParameter } from '@/utils/stepConfigParameterVisibility'
import { configurableFlowStep } from './stepConfigDialogState'
import type { BackendFlowStage } from './useBackendFlowStages'

export function useConfigurableFlowSteps(stages: Readonly<Ref<BackendFlowStage[]>>) {
  const catalogApplies = ref<string[] | null>(null)
  const catalogError = ref<string | null>(null)
  const catalogLoading = computed(() => catalogApplies.value === null)
  const configurableSteps = computed(() => {
    const applies = catalogApplies.value ?? []
    const seen = new Set<StepEnum>()
    return stages.value.flatMap((stage, index) => {
      const step = configurableFlowStep(stage.path)
      if (!step || seen.has(step)) return []
      const floorplan = step === StepEnum.FLOORPLAN
      // Must stay aligned with useStepConfigInfo runtimeStep (PRE_FLOORPLAN for Floorplan).
      const runtimeStep = floorplan ? StepEnum.PRE_FLOORPLAN : stage.path
      const parameterCount = applies.filter((target) =>
        target === 'all' ? index === 0 : catalogAppliesToFlowStep(target, runtimeStep),
      ).length
      seen.add(step)
      if (parameterCount === 0) return []
      return [
        {
          step,
          label: floorplan ? 'Floorplan' : stage.label,
          icon: floorplan ? 'ri-layout-4-line' : stage.icon,
          tool: floorplan ? 'ECC' : formatStepToolName(stage.tool),
          parameterCount,
        },
      ]
    })
  })

  onMounted(async () => {
    try {
      const model = await getDesktopApi().workspaceCreationModel.get()
      catalogApplies.value = workspaceParameterCatalogEntries(model.discovery)
        .filter((entry) => !isWorkspaceFlowSetupParameter(entry.id))
        .flatMap(({ appliesTo }) => (typeof appliesTo === 'string' ? [appliesTo] : []))
    } catch (cause) {
      catalogError.value = cause instanceof Error ? cause.message : String(cause)
      catalogApplies.value = []
    }
  })

  return { configurableSteps, catalogLoading, catalogError }
}
