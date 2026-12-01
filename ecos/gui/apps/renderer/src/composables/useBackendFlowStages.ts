import { computed, watch } from 'vue'
import type {
  FlowStepState,
  WorkspaceFlowActiveRun,
  WorkspaceTopologyStatus,
} from '@ecos-studio/shared'
import { getStepMetadata, STEP_METADATA } from '@/api/type'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useWorkspace } from './useWorkspace'
import {
  clearStepAttempt,
  projectBackendFlowSteps,
  projectRuntimeFlowSteps,
} from './backendFlowProjection'
import {
  backendOptimisticRunValue,
  clearBackendOptimisticRun,
  setBackendOptimisticRun,
} from './backendFlowOptimisticRun'
import { formatRuntime } from '@/components/workbench/flowStatus'

export interface BackendFlowStage {
  label: string
  path: string
  icon: string
  group: 'setup' | 'run'
  tool: string
  state: string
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
  if (state === 'failed' || state === 'cancelled') return 'Incomplete'
  if (state === 'blocked') return 'Blocked'
  if (state === 'skipped') return 'Skipped'
  if (state === 'unknown') return 'Invalid'
  return 'Unstart'
}

export function useBackendFlowStages() {
  const session = useBackendWorkspaceSession()
  const backgroundOperations = useBackgroundOperationStore()
  const { backendRuntimeEvents, currentProject } = useWorkspace()

  const flowSection = computed(() => session.projection.data?.flow)
  const flowSummary = computed(() => {
    const section = flowSection.value
    return section?.status === 'ready' || section?.status === 'partial'
      ? section.data
      : undefined
  })
  const committedSteps = computed(() => {
    return flowSummary.value?.steps ?? []
  })
  const authoritativeActiveRun = computed(() => flowSummary.value?.activeRun)
  const activeOperation = computed(() => {
    const revision = session.projection.data?.revision
    const workspacePath = currentProject.value?.path
    return workspacePath && revision?.status === 'ready'
      ? backgroundOperations.operationForWorkspace(
          workspacePath,
          revision.data.workspaceId,
        )
      : undefined
  })
  const activeRun = computed<WorkspaceFlowActiveRun | null>(() => {
    const summaryRun = authoritativeActiveRun.value
    if (summaryRun !== undefined) return summaryRun

    const operation = activeOperation.value
    if (operation?.kind !== 'flow' && operation?.kind !== 'step') return null
    if (operation?.state !== 'queued' && operation?.state !== 'running') return null

    const currentStep = operation.currentStep || operation.step
    return {
      operationId: operation.operationId,
      runId: operation.operationId,
      state: operation.cancelRequested ? 'cancelling' : operation.state,
      ...(currentStep ? { currentStep } : {}),
      ...(operation.currentTool ? { currentTool: operation.currentTool } : {}),
      ...(operation.flowScope ? { flowScope: { ...operation.flowScope } } : {}),
      cancellable: !operation.cancelRequested,
    }
  })
  const topologyStatus = computed<WorkspaceTopologyStatus>(
    () => flowSummary.value?.topologyStatus ?? 'planned',
  )
  const topologyMessage = computed(() => flowSummary.value?.topologyMessage)
  const workspaceRevision = computed(() => {
    const revision = session.projection.data?.revision
    return revision?.status === 'ready' ? revision.data.workspaceRevision : undefined
  })
  const latestRuntimeEvent = computed(
    () => backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1] ?? null,
  )

  watch(activeRun, (run, previousRun) => {
    if (run || previousRun) clearBackendOptimisticRun()
  })
  watch([workspaceRevision, latestRuntimeEvent], () => {
    const request = backendOptimisticRunValue()
    if (!request) return

    const revisionAdvanced =
      request.workspaceRevision !== undefined &&
      workspaceRevision.value !== request.workspaceRevision
    const runtimeAdvanced = latestRuntimeEvent.value !== request.runtimeEventCursor
    if (revisionAdvanced || runtimeAdvanced) clearBackendOptimisticRun()
  })

  const projectedSteps = computed(() => {
    const authoritative = authoritativeActiveRun.value !== undefined
    let steps = committedSteps.value

    if (!authoritative) {
      const operation = activeOperation.value
      if (operation?.flow) {
        return projectRuntimeFlowSteps(operation.flow.steps, committedSteps.value)
      }
      steps = projectBackendFlowSteps(committedSteps.value, backendRuntimeEvents.value)
      const operationStep = operation?.currentStep || operation?.step
      if (operationStep) {
        const key = operationStep.trim().toLowerCase()
        const activeStep = steps.find(
          (step) =>
            step.stepId.trim().toLowerCase() === key ||
            step.name.trim().toLowerCase() === key ||
            (getStepMetadata(step.stepId)?.path ?? '').toLowerCase() === key,
        )
        if (activeStep && !steps.some((step) => step.state === 'running')) {
          activeStep.state = 'running'
          clearStepAttempt(activeStep)
          if (operation.currentTool) activeStep.toolId = operation.currentTool
        }
      }
    }

    const request = backendOptimisticRunValue()
    if (
      !request ||
      request.projectPath !== normalizedPath(currentProject.value?.path ?? '')
    ) {
      return steps
    }
    if (activeRun.value !== null) return steps
    if (
      (request.workspaceRevision !== undefined &&
        workspaceRevision.value !== request.workspaceRevision) ||
      latestRuntimeEvent.value !== request.runtimeEventCursor
    ) {
      return steps
    }
    if (steps.some((step) => step.state === 'running')) return steps
    const next = steps.map((step) => ({
      ...step,
      ...(request.resetAll ? { state: 'not-started' as const } : {}),
    }))
    if (request.resetAll) next.forEach(clearStepAttempt)
    const target = request.stepPath
      ? next.find(
          (step) =>
            step.stepId.toLowerCase() === request.stepPath.toLowerCase() ||
            (getStepMetadata(step.stepId)?.path ?? '').toLowerCase() ===
              request.stepPath.toLowerCase(),
        )
      : next.find((step) => step.state !== 'succeeded')
    if (target) {
      target.state = 'running'
      clearStepAttempt(target)
    }
    return next
  })
  const dynamicFlowStages = computed<BackendFlowStage[]>(() =>
    projectedSteps.value.map((step) => {
      const metadata = getStepMetadata(step.stepId)
      return {
        label: metadata?.label ?? step.name,
        path: metadata?.path ?? step.stepId,
        icon: metadata?.icon ?? 'ri-checkbox-blank-circle-line',
        group: 'run',
        tool: step.toolId ?? '',
        state: displayFlowState(step.state),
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

  function setFirstRunStepOngoing(options: { resetAll?: boolean } = {}): void {
    setBackendOptimisticRun({
      projectPath: normalizedPath(currentProject.value?.path ?? ''),
      workspaceRevision: workspaceRevision.value,
      resetAll: Boolean(options.resetAll),
      runtimeEventCursor:
        backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1] ?? null,
      stepPath: '',
    })
  }

  function setRunStepOngoingByPath(stepPath: string): void {
    setBackendOptimisticRun({
      projectPath: normalizedPath(currentProject.value?.path ?? ''),
      workspaceRevision: workspaceRevision.value,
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
    activeRun,
    activeOperation,
    clearFlowStages: session.clear,
    dynamicFlowStages,
    error,
    flowStages,
    hasOngoingRunStage,
    isLoading,
    projectedSteps,
    loadFlowStages: session.load,
    refreshFlowStages,
    setFirstRunStepOngoing,
    setRunStepOngoingByPath,
    topologyMessage,
    topologyStatus,
  }
}
