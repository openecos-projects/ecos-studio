import { computed, onMounted, ref, shallowRef, type Ref } from 'vue'
import { loadWorkspaceParameterCatalog } from '@/api/workspaceParameterCatalog'
import {
  catalogAppliesToFlowStep,
  formatStepToolName,
  sameFlowStepName,
  StepEnum,
} from '@/api/type'
import { runtimeConfigurationStep } from '@/components/step-config/stepConfigSession'
import { isHiddenStepParameter } from '@/utils/stepConfigParameterVisibility'
import { supportsGeometryMode } from '@/utils/workspaceGeometry'
import { configurableFlowStep } from './stepConfigDialogState'
import type { BackendFlowStage } from './useBackendFlowStages'

export function useConfigurableFlowSteps(stages: Readonly<Ref<BackendFlowStage[]>>) {
  const catalog = shallowRef<Awaited<ReturnType<typeof loadWorkspaceParameterCatalog>>>()
  const parameterCatalog = computed(() => catalog.value?.entries ?? [])
  const knobToParamIndex = computed(() => catalog.value?.knobToParamIndex ?? {})
  const catalogError = ref<string | null>(null)
  const catalogLoading = ref(true)
  const configurableSteps = computed(() => {
    const seen = new Set<StepEnum>()
    const hasGeometryMode = supportsGeometryMode(parameterCatalog.value)
    return stages.value.flatMap((stage, index) => {
      const step = configurableFlowStep(stage.path)
      if (!step || seen.has(step)) return []
      const floorplan = step === StepEnum.FLOORPLAN
      const runtimeStep = runtimeConfigurationStep(step)
      const persistedStepId = floorplan
        ? stages.value.find(({ path }) => sameFlowStepName(path, runtimeStep))?.stepId
        : stage.stepId
      const entries = parameterCatalog.value.filter((entry) => {
        if (isHiddenStepParameter(entry.id, hasGeometryMode)) return false
        const target = entry.appliesTo ?? entry.applies
        return (
          typeof target === 'string' &&
          (target === 'all'
            ? index === 0
            : catalogAppliesToFlowStep(target, persistedStepId ?? runtimeStep))
        )
      })
      const parameterCount = entries.length
      seen.add(step)
      if (parameterCount === 0) return []
      return [
        {
          step,
          persistedStepId,
          label: floorplan ? 'Floorplan' : stage.label,
          icon: floorplan ? 'ri-layout-4-line' : stage.icon,
          tool: floorplan ? 'ECC' : formatStepToolName(stage.tool),
          parameterCount,
          entries,
        },
      ]
    })
  })

  onMounted(async () => {
    try {
      catalog.value = await loadWorkspaceParameterCatalog()
    } catch (cause) {
      catalogError.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      catalogLoading.value = false
    }
  })

  return {
    configurableSteps,
    catalogLoading,
    catalogError,
    parameterCatalog,
    knobToParamIndex,
  }
}
