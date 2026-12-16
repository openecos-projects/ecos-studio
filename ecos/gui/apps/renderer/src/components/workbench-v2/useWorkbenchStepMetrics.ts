import { computed, ref, shallowRef, watch } from 'vue'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { getOptionalDesktopApi } from '@/platform/desktop'
import {
  type StepMeasurements,
  stepMeasurements,
  staleStepEvidence,
} from '../step-dashboard/qorMetricPresentation'
import { sectionData } from './useWorkbenchOverview'

// Keep the full list and tables on the same committed revision as the DAG.
export function useWorkbenchStepMetrics(step: () => string | undefined) {
  const session = useBackendWorkspaceSession()
  const attempt = ref(0)
  const measurements = shallowRef<StepMeasurements>({
    status: 'unavailable',
    metrics: [],
    tables: [],
  })
  const previousRevision = ref<number>()
  const stale = computed(
    () =>
      previousRevision.value ??
      (session.projection.status === 'stale'
        ? sectionData(session.projection.data.revision)?.workspaceRevision
        : undefined),
  )
  watch(
    () =>
      [
        step(),
        session.workspaceContextId,
        sectionData(session.projection.data?.revision)?.workspaceRevision,
        // A same-revision refresh may advance the main-process generation before
        // this session receives it. Use it to invalidate reads, not as a revision.
        session.generation,
        attempt.value,
      ] as const,
    async ([stepId, workspaceContextId, workspaceRevision], _, onCleanup) => {
      previousRevision.value = undefined
      const api = getOptionalDesktopApi()?.backendWorkspace
      if (!api || !stepId || !workspaceContextId || workspaceRevision === undefined) {
        measurements.value = { status: 'unavailable', metrics: [], tables: [] }
        return
      }
      measurements.value = { status: 'loading', metrics: [], tables: [] }
      let current = true
      onCleanup(() => {
        current = false
      })
      try {
        const result = await api.getStepDetail({
          stepId,
          workspaceContextId,
          workspaceRevision,
        })
        if (!current) return
        const { detail } = result
        if (detail.status !== 'ready' && detail.status !== 'partial') {
          measurements.value = { status: detail.status, metrics: [], tables: [] }
          return
        }
        if (
          result.workspaceContextId !== workspaceContextId ||
          result.workspaceRevision !== workspaceRevision ||
          detail.data.step.stepId.trim().toLowerCase() !== stepId.trim().toLowerCase()
        ) {
          measurements.value = { status: 'unavailable', metrics: [], tables: [] }
          return
        }
        const previous = staleStepEvidence(detail.data)
        previousRevision.value = previous?.workspaceRevision
        measurements.value = stepMeasurements(
          (previous ?? detail.data).analysis,
          detail.status,
        )
      } catch {
        if (current) measurements.value = { status: 'error', metrics: [], tables: [] }
      }
    },
    { immediate: true },
  )
  return {
    measurements,
    contextId: computed(() => session.workspaceContextId),
    stale,
    retry: () => attempt.value++,
  }
}
