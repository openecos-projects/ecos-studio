import { computed, type Ref } from 'vue'
import { sameFlowStepName } from '@/api/type'
import { useBackendFlowLogs, type FlowLogSegment } from '@/composables/useBackendFlowLogs'

export function useWorkbenchLogView(
  workspacePath: Readonly<Ref<string | undefined>>,
  stepId: Readonly<Ref<string | undefined>>,
) {
  const {
    currentWorkspaceFlowExecutionActive,
    flowLogStepName,
    flowLogContentByKey,
    ensureFlowLogSegmentContentLoaded,
    flowLogError,
    flowLogLoading,
    flowLogSegments,
  } = useBackendFlowLogs()
  const flowLogView = computed(() => ({
    workspacePath: workspacePath.value,
    activeStepName: flowLogStepName.value,
    contentByKey: flowLogContentByKey.value,
    ensureContent: ensureFlowLogSegmentContentLoaded,
    error: flowLogError.value,
    executionActive: currentWorkspaceFlowExecutionActive.value,
    loading: flowLogLoading.value,
    segments: flowLogSegments.value,
  }))
  function logMatches(segment: FlowLogSegment, id: string) {
    return sameFlowStepName(segment.stepName, id)
  }
  const logSteps = computed(() => [
    ...new Set([
      ...(stepId.value ? [stepId.value] : []),
      ...flowLogSegments.value.map(({ stepName }) => stepName),
    ]),
  ])
  const selectedLogView = computed(() =>
    stepId.value
      ? {
          ...flowLogView.value,
          activeStepName: stepId.value,
          segments: flowLogSegments.value.filter((segment) =>
            logMatches(segment, stepId.value!),
          ),
        }
      : flowLogView.value,
  )
  function logText(step: string, tool?: string): string {
    return flowLogSegments.value
      .filter((segment) => logMatches(segment, step) && (!tool || segment.tool === tool))
      .map(
        (segment) =>
          flowLogContentByKey.value[`${segment.stepName}\u001f${segment.tool}`] ?? '',
      )
      .join('\n')
  }
  const logTail = computed(() => {
    const text = logText(flowLogStepName.value)
    const lines: string[] = []
    let end = text.length
    while (end > 0 && lines.length < 3) {
      const start = text.lastIndexOf('\n', end - 1) + 1
      if (start < end) lines.push(text.slice(start, end))
      end = start - 1
    }
    return lines.reverse().join('\n')
  })

  function loadFailedLog(step: string) {
    for (const segment of flowLogSegments.value.filter(
      (item) =>
        logMatches(item, step) &&
        !item.contentLoading &&
        !item.contentComplete &&
        !item.live &&
        !item.missing,
    )) {
      void ensureFlowLogSegmentContentLoaded(segment)
    }
  }
  return {
    flowLogView,
    selectedLogView,
    logSteps,
    logText,
    logTail,
    currentWorkspaceFlowExecutionActive,
    loadFailedLog,
  }
}
