import type { MaybeRefOrGetter } from 'vue'
import { useWorkspaceJsonFile } from '@/composables/useWorkspaceJsonFile'
import { parseStepDetails } from '@/components/flow-insights/stepDetails'

function useStepDetails(
  stepId: string,
  invalidMessage: string,
  enabled?: MaybeRefOrGetter<boolean>,
) {
  const { data, loading, error, refresh } = useWorkspaceJsonFile(
    { stepId },
    parseStepDetails,
    invalidMessage,
    { enabled },
  )
  return { summary: data, loading, error, refresh }
}

export function useLvsSummary(enabled?: MaybeRefOrGetter<boolean>) {
  return useStepDetails('lvs', 'LVS analysis result is invalid.', enabled)
}

export function useAntennaSummary(enabled?: MaybeRefOrGetter<boolean>) {
  return useStepDetails('antenna_check', 'Antenna check result is invalid.', enabled)
}
