import type { MaybeRefOrGetter } from 'vue'
import { useWorkspaceJsonFile } from '@/composables/useWorkspaceJsonFile'
import { parsePowerSummaryStep } from '@/components/flow-insights/powerSummary'

export function usePowerSummary(enabled?: MaybeRefOrGetter<boolean>) {
  const { data, loading, error, refresh } = useWorkspaceJsonFile(
    { stepId: 'power_analysis' },
    parsePowerSummaryStep,
    'Power analysis result is invalid.',
    { enabled },
  )
  return { summary: data, loading, error, refresh }
}
