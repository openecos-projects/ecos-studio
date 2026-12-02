import { useWorkspaceJsonFile } from '@/composables/useWorkspaceJsonFile'
import { parsePowerSummaryStep } from '@/components/flow-insights/powerSummary'

export function usePowerSummary() {
  const { data, loading, error, refresh } = useWorkspaceJsonFile(
    { stepId: 'power_analysis' },
    parsePowerSummaryStep,
    'Power analysis result is invalid.',
  )
  return { summary: data, loading, error, refresh }
}
