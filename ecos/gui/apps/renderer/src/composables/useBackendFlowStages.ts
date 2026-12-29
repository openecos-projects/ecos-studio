import { computed, toRaw } from 'vue'
import type { FlowStepState } from '@ecos-studio/shared'
import { getStepMetadata, STEP_METADATA } from '@/api/type'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useWorkspace } from './useWorkspace'
import { projectBackendFlowSteps, projectRuntimeFlowSteps } from './backendFlowProjection'
import {
  backendOptimisticRunValue,
  setBackendOptimisticRun,
} from './backendFlowOptimisticRun'
import { formatRuntime } from '@/components/workbench/flowStatus'

export interface BackendFlowStage {
  label: string
  path: string
  stepId?: string
  icon: string
  group: 'setup' | 'run'
  tool: string
  state: string
  runtimeState?: FlowStepState
  runtime: string
  'peak memory (mb)': number
}

const setupStages: BackendFlowStage[] = Object.values(STEP_METADATA)
  .filter((metadata) => metadata.group === 'setup' && metadata.showInSidebar)
  .map((metadata) => ({
    label: metadata.label,
    path: metadata.path,
    icon: metadata.icon,
    group: 'setup',
    tool: '',
    state: 'pending',
    runtime: '',
    'peak memory (mb)': 0,
  }))

function normalizedPath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/\/$/, '')
}

function displayFlowState(state: FlowStepState): string {
  if (state === 'succeeded') return 'Success'
  if (state === 'warning') return 'Warning'
  if (state === 'running') return 'Ongoing'
  if (state === 'failed') return 'Incomplete'
  if (state === 'cancelled') return 'Cancelled'
  if (state === 'blocked') return 'Blocked'
  if (state === 'skipped') return 'Skipped'
  if (state === 'unknown') return 'Invalid'
  return 'Unstart'
}

export function useBackendFlowStages() {
  const session = useBackendWorkspaceSession()
  const backgroundOperations = useBackgroundOperationStore()
  const { backendRuntimeEvents, backendNonLogEventVersion, currentProject } =
    useWorkspace()

  const siteWidthDbu = computed(() => {
    const configuration = session.projection.data?.configuration
    return configuration?.status === 'ready' || configuration?.status === 'partial'
      ? (configuration.data.siteWidthDbu ?? null)
      : null
  })
  const committedSteps = computed(() => {
    const section = session.projection.data?.flow
    return section?.status === 'ready' || section?.status === 'partial'
      ? section.data.steps
      : []
  })
  const operation = computed(() => {
    const revision = session.projection.data?.revision
    return revision?.status === 'ready'
      ? backgroundOperations.operationForWorkspace(
          revision.data.workspaceId,
          revision.data.workspaceRevision,
        )
      : undefined
  })
  const flowProjectionAvailable = computed(() => {
    if (session.projection.status !== 'ready') return false
    const status = session.projection.data?.flow?.status
    return Boolean(operation.value?.flow) || status === 'ready' || status === 'partial'
  })
  const projectedSteps = computed(() => {
    // Track buffer replacement and non-log pushes, not every array mutation.
    void backendNonLogEventVersion.value
    const events = toRaw(backendRuntimeEvents.value)
    const activeOperation = operation.value
    const steps = projectBackendFlowSteps(
      activeOperation?.flow
        ? projectRuntimeFlowSteps(activeOperation.flow.steps)
        : committedSteps.value,
      events,
    )
    const operationStep = activeOperation?.currentStep || activeOperation?.step
    if (operationStep) {
      const key = operationStep.trim().toLowerCase()
      for (const step of steps) {
        if (step.state === 'running') step.state = 'not-started'
      }
      const activeStep = steps.find(
        (step) =>
          step.stepId.trim().toLowerCase() === key ||
          step.name.trim().toLowerCase() === key ||
          (getStepMetadata(step.stepId)?.path ?? '').toLowerCase() === key,
      )
      if (activeStep) {
        activeStep.state = 'running'
        if (activeOperation.currentTool) activeStep.toolId = activeOperation.currentTool
      }
    }
    const request = backendOptimisticRunValue()
    if (
      !request ||
      request.projectPath !== normalizedPath(currentProject.value?.path ?? '')
    ) {
      return steps
    }
    const latestRuntimeEvent = events.at(-1)
    if (latestRuntimeEvent && latestRuntimeEvent !== toRaw(request.runtimeEventCursor)) {
      return steps
    }
    if (steps.some((step) => step.state === 'running')) return steps
    const next = steps.map((step) => ({
      ...step,
      ...(request.resetAll ? { state: 'not-started' as const } : {}),
    }))
    const target = request.stepPath
      ? next.find(
          (step) =>
            step.stepId.toLowerCase() === request.stepPath.toLowerCase() ||
            (getStepMetadata(step.stepId)?.path ?? '').toLowerCase() ===
              request.stepPath.toLowerCase(),
        )
      : next.find((step) => step.state !== 'succeeded')
    if (target) target.state = 'running'
    return next
  })
  const dynamicFlowStages = computed<BackendFlowStage[]>(() =>
    projectedSteps.value.map((step) => {
      const metadata = getStepMetadata(step.stepId)
      return {
        label: metadata?.label ?? step.name,
        path: metadata?.path ?? step.stepId,
        stepId: step.stepId,
        icon: metadata?.icon ?? 'ri-checkbox-blank-circle-line',
        group: 'run',
        tool: step.toolId ?? '',
        state: displayFlowState(step.state),
        runtimeState: step.state,
        runtime: formatRuntime(step.runtimeSeconds),
        'peak memory (mb)': step.peakMemoryMb ?? 0,
      }
    }),
  )
  const flowStages = computed(() => [...setupStages, ...dynamicFlowStages.value])
  const hasOngoingRunStage = computed(() =>
    dynamicFlowStages.value.some((stage) => stage.state === 'Ongoing'),
  )
  const isLoading = computed(
    () =>
      session.projection.status === 'idle' ||
      session.projection.status === 'loading' ||
      session.projection.status === 'refreshing',
  )
  const error = computed(() =>
    session.projection.status === 'error' || session.projection.status === 'stale'
      ? (session.projection.issue.detail ?? session.projection.issue.code)
      : null,
  )

  function setFirstRunStepOngoing(options: { resetAll?: boolean } = {}) {
    return setBackendOptimisticRun({
      projectPath: normalizedPath(currentProject.value?.path ?? ''),
      resetAll: Boolean(options.resetAll),
      runtimeEventCursor:
        backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1] ?? null,
      stepPath: '',
    })
  }

  function setRunStepOngoingByPath(stepPath: string) {
    return setBackendOptimisticRun({
      projectPath: normalizedPath(currentProject.value?.path ?? ''),
      resetAll: false,
      runtimeEventCursor:
        backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1] ?? null,
      stepPath,
    })
  }

  async function refreshFlowStages(): Promise<void> {
    await session.refresh()
    setBackendOptimisticRun(null)
  }

  return {
    clearFlowStages: session.clear,
    dynamicFlowStages,
    error,
    flowProjectionAvailable,
    flowStages,
    hasOngoingRunStage,
    isLoading,
    projectedSteps,
    siteWidthDbu,
    loadFlowStages: session.load,
    refreshFlowStages,
    setFirstRunStepOngoing,
    setRunStepOngoingByPath,
  }
}
