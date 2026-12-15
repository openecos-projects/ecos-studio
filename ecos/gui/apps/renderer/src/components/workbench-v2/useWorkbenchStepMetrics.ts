import { shallowRef, watch } from 'vue'
import type { EccEngineeringMetric } from '@ecos-studio/shared'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { sectionData } from './useWorkbenchOverview'

// Load primary metrics against the same committed revision as the DAG.
export function useWorkbenchStepMetrics(step: () => string | undefined) {
  const session = useBackendWorkspaceSession()
  const metrics = shallowRef<EccEngineeringMetric[]>([])
  watch(
    () =>
      [
        step(),
        session.workspaceContextId,
        sectionData(session.projection.data?.revision)?.workspaceRevision,
      ] as const,
    async ([stepId, workspaceContextId, workspaceRevision], _, onCleanup) => {
      metrics.value = []
      const api = getOptionalDesktopApi()?.backendWorkspace
      if (!api || !stepId || !workspaceContextId || workspaceRevision === undefined)
        return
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
        if (
          !current ||
          result.workspaceContextId !== workspaceContextId ||
          result.workspaceRevision !== workspaceRevision
        )
          return
        metrics.value = (sectionData(result.detail)?.analysis.metrics ?? [])
          .filter(
            (metric) => metric.step_role === 'primary' && Number.isFinite(metric.value),
          )
          .slice(0, 10)
      } catch {
        /* When a step has no saved metrics, keep its current status and log. */
      }
    },
    { immediate: true },
  )
  return metrics
}
