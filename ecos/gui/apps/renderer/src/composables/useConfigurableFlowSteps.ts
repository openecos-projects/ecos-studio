import { computed, onMounted, ref, type Ref } from 'vue'
import {
  buildWorkspaceKnobIndex,
  workspaceParameterCatalogEntries,
  type WorkspaceParameterCatalogEntry,
} from '@ecos-studio/shared'
import {
  catalogAppliesToFlowStep,
  formatStepToolName,
  sameFlowStepName,
  StepEnum,
} from '@/api/type'
import { runtimeConfigurationStep } from '@/components/step-config/stepConfigSession'
import { getDesktopApi } from '@/platform/desktop'
import { hasDedicatedWorkspaceEditor } from '@/utils/stepConfigParameterVisibility'
import { configurableFlowStep } from './stepConfigDialogState'
import type { BackendFlowStage } from './useBackendFlowStages'

export function useConfigurableFlowSteps(stages: Readonly<Ref<BackendFlowStage[]>>) {
  const catalog = ref<WorkspaceParameterCatalogEntry[] | null>(null)
  const parameterCatalog = computed(() => catalog.value ?? [])
  const knobToParamIndex = computed(() => buildWorkspaceKnobIndex(parameterCatalog.value))
  const catalogError = ref<string | null>(null)
  const catalogLoading = computed(() => catalog.value === null)
  const configurableSteps = computed(() => {
    const seen = new Set<StepEnum>()
    return stages.value.flatMap((stage, index) => {
      const step = configurableFlowStep(stage.path)
      if (!step || seen.has(step)) return []
      const floorplan = step === StepEnum.FLOORPLAN
      const runtimeStep = runtimeConfigurationStep(step)
      const persistedStepId = floorplan
        ? stages.value.find(({ path }) => sameFlowStepName(path, runtimeStep))?.stepId
        : stage.stepId
      const entries = parameterCatalog.value.filter((entry) => {
        if (hasDedicatedWorkspaceEditor(entry.id)) return false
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
      const model = await getDesktopApi().workspaceCreationModel.get()
      catalog.value = workspaceParameterCatalogEntries(model.discovery).filter(
        (entry) => typeof entry.id === 'string',
      )
    } catch (cause) {
      catalogError.value = cause instanceof Error ? cause.message : String(cause)
      catalog.value = []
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
