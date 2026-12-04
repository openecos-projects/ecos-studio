import { computed, onMounted, ref } from 'vue'
import {
  catalogAppliesToFlowStep,
  formatStepToolName,
  sameFlowStepName,
  StepEnum,
} from '@/api/type'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { getDesktopApi } from '@/platform/desktop'
import { isWorkspaceFlowSetupParameter } from '@/utils/stepConfigParameterVisibility'

const floorplanSteps = [
  StepEnum.FLOORPLAN,
  StepEnum.PRE_FLOORPLAN,
  StepEnum.MACRO_PLACEMENT,
  StepEnum.POST_FLOORPLAN,
]

function isFloorplanStep(path: string): boolean {
  return floorplanSteps.some((step) => sameFlowStepName(step, path))
}

export function workspaceStepConfigTarget(path: string): StepEnum | undefined {
  return isFloorplanStep(path)
    ? StepEnum.FLOORPLAN
    : Object.values(StepEnum).find((step) => sameFlowStepName(step, path))
}

export function useWorkspaceStepConfigCatalog() {
  const {
    dynamicFlowStages,
    error: flowError,
    isLoading: flowLoading,
  } = useBackendFlowStages()
  const catalogApplies = ref<string[] | null>(null)
  const catalogError = ref<string | null>(null)
  const loading = computed(() => flowLoading.value || catalogApplies.value === null)
  const error = computed(() => flowError.value ?? catalogError.value)
  const configurableSteps = computed(() => {
    const seen = new Set<StepEnum>()
    let floorplanAdded = false
    return dynamicFlowStages.value.flatMap((stage, index) => {
      const step = workspaceStepConfigTarget(stage.path)
      const applies = catalogApplies.value ?? []
      if (isFloorplanStep(stage.path)) {
        if (floorplanAdded) return []
        floorplanAdded = true
        const parameterCount = applies.filter((target) =>
          target === 'all'
            ? index === 0
            : catalogAppliesToFlowStep(target, StepEnum.FLOORPLAN),
        ).length
        return [
          {
            step: StepEnum.FLOORPLAN,
            label: 'Floorplan',
            icon: 'ri-layout-4-line',
            tool: 'ECC',
            parameterCount,
          },
        ]
      }
      const parameterCount = applies.filter((target) =>
        target === 'all' ? index === 0 : catalogAppliesToFlowStep(target, stage.path),
      ).length
      if (!step || seen.has(step) || parameterCount === 0) return []
      seen.add(step)
      return [
        {
          step,
          label: stage.label,
          icon: stage.icon,
          tool: formatStepToolName(stage.tool),
          parameterCount,
        },
      ]
    })
  })

  onMounted(async () => {
    try {
      const model = await getDesktopApi().workspaceCreationModel.get()
      const catalog = Array.isArray(model.discovery.parameterCatalog)
        ? model.discovery.parameterCatalog
        : []
      catalogApplies.value = catalog.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
        const record = entry as Record<string, unknown>
        if (isWorkspaceFlowSetupParameter(record.id)) return []
        const appliesTo = record.appliesTo
        return typeof appliesTo === 'string' ? [appliesTo] : []
      })
    } catch (cause) {
      catalogError.value = cause instanceof Error ? cause.message : String(cause)
      catalogApplies.value = []
    }
  })

  return { configurableSteps, loading, error }
}
