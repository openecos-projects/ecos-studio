import { computed } from 'vue'
import { buildDrcRelatedMetrics } from '@/components/flow-insights/flowInsightsData'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { buildSnapshotFlowInsights } from './snapshotFlowInsights'

export function useFlowInsights() {
  const session = useBackendWorkspaceSession()
  const data = computed(() => buildSnapshotFlowInsights(session.projection.data))

  return {
    stepResources: computed(() => data.value?.stepResources ?? null),
    dbTrends: computed(() => data.value?.dbTrends ?? null),
    instanceComposition: computed(() => data.value?.instanceComposition ?? null),
    drc: computed(() => data.value?.drc ?? null),
    drcRelated: computed(() => data.value?.drcRelated ?? buildDrcRelatedMetrics()),
    sta: computed(() => data.value?.sta ?? null),
  }
}
