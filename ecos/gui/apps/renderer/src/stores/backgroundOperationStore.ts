import type {
  RunnerActiveOperationSummary,
  EccBackgroundFinalization,
  EccBackgroundOperation,
  EccBackgroundOperationRecovery,
  EccBackgroundWorkspaceCreation,
  EccBackgroundOperationOutcome,
  DesktopShutdownStatus,
} from '@ecos-studio/shared'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { aiRunnerApi } from '@/api/aiRunner'
import { getDesktopApi } from '@/platform/desktop'
import { useNotificationStore } from '@/stores/notificationStore'
import {
  setBackendFlowProjectionReady,
  setBackendFlowProjectionUnknown,
  updateAuthoritativeBackendFlowState,
} from '@/composables/flowExecutionState'

export function isShutdownInProgress(state: DesktopShutdownStatus['state']): boolean {
  return [
    'draining',
    'force-eligible',
    'cleaning-renderers',
    'forcing',
    'error',
  ].includes(state)
}

export const useBackgroundOperationStore = defineStore('backgroundOperations', () => {
  const operations = ref<EccBackgroundOperation[]>([])
  const outcomes = ref<EccBackgroundOperationOutcome[]>([])
  const finalizations = ref<EccBackgroundFinalization[]>([])
  const creations = ref<EccBackgroundWorkspaceCreation[]>([])
  const generation = ref(-1)
  const issue = ref<string | null>(null)
  const loading = ref(false)
  const shutdownStatus = ref<DesktopShutdownStatus>(idleShutdownStatus())
  const hiddenProjectRoots = ref<string[]>([])
  let requestSequence = 0
  let unsubscribe: (() => void) | null = null
  let unsubscribeShutdown: (() => void) | null = null
  const seenOutcomes = new Set<string>()
  const seenRecoveryFailures = new Set<string>()
  const seenCreationRecoveries = new Set<string>()
  const notifications = useNotificationStore()

  // The detached runner owns these jobs. Never include them in ECC or shutdown counts.
  const runnerSessions = ref<RunnerActiveOperationSummary[]>([])
  let runnerTimer: ReturnType<typeof setInterval> | undefined
  let runnerSequence = 0
  async function refreshRunnerSessions() {
    const version = ++runnerSequence
    try {
      const sessions = await aiRunnerApi.getActiveOperationSummaries()
      if (version === runnerSequence)
        runnerSessions.value = sessions.filter((s) => !belongsToHiddenProject(s))
    } catch {
      // Keep the last projection during a temporary daemon disconnect.
    }
  }

  const activeCount = computed(() => operations.value.length)

  async function refresh(): Promise<void> {
    const runtime = getDesktopApi().ecc?.runtime
    if (!runtime) return
    const sequence = ++requestSequence
    loading.value = true
    try {
      const projection = await runtime.operationProjection()
      if (sequence !== requestSequence || projection.generation < generation.value) return
      const visibleOperations = projection.operations.filter(
        (operation) => !belongsToHiddenProject(operation),
      )
      const visibleFinalizations = projection.finalizations.filter(
        (finalization) => !belongsToHiddenProject(finalization),
      )
      const visibleCreations = projection.creations.filter(
        (creation) => !belongsToHiddenProject(creation),
      )
      const visibleOutcomes = projection.outcomes.filter(
        (outcome) => !belongsToHiddenProject(outcome),
      )
      const visibleRecoveries = (projection.recoveries ?? []).filter(
        (recovery) => !belongsToHiddenProject(recovery),
      )
      generation.value = projection.generation
      operations.value = visibleOperations
      outcomes.value = visibleOutcomes
      finalizations.value = visibleFinalizations
      creations.value = visibleCreations
      setBackendFlowProjectionUnknown(
        visibleRecoveries.map((recovery) => recovery.workspaceDirectory),
      )
      publishCreationRecoveries(visibleCreations)
      publishOutcomes(visibleOutcomes)
      publishRecoveryFailures(visibleRecoveries)
      updateAuthoritativeBackendFlowState(
        [
          ...visibleOperations.map((operation) => operation.workspaceDirectory),
          ...visibleOutcomes.map((operation) => operation.workspaceDirectory),
          ...visibleFinalizations.map((finalization) => finalization.workspaceDirectory),
        ],
        visibleOperations.map((operation) => operation.workspaceDirectory),
      )
      setBackendFlowProjectionReady(true)
      const failedRecovery = visibleRecoveries.find(
        (recovery) => recovery.state === 'failed',
      )
      issue.value = failedRecovery
        ? `${workspaceName(failedRecovery.workspaceDirectory)}: recovery after an interrupted run failed. Reopen the Workspace to retry.`
        : null
    } catch (error) {
      if (sequence !== requestSequence) return
      issue.value = error instanceof Error ? error.message : String(error)
      setBackendFlowProjectionReady(false)
    } finally {
      if (sequence === requestSequence) loading.value = false
    }
  }

  function start(): Promise<void> {
    const desktopApi = getDesktopApi()
    if (desktopApi.aiRunner && !runnerTimer) {
      void refreshRunnerSessions()
      runnerTimer = setInterval(refreshRunnerSessions, 10000)
    }
    const runtime = desktopApi.ecc?.runtime
    if (runtime) {
      unsubscribe ??= runtime.onOperationProjectionInvalidated((event) => {
        if (event.generation > generation.value) {
          void refresh()
          if (runnerSessions.value.length) void refreshRunnerSessions()
        }
      })
    }
    if (desktopApi.shutdown) {
      unsubscribeShutdown ??= desktopApi.shutdown.onStatusChanged((status) => {
        shutdownStatus.value = status
      })
    }
    return Promise.all([
      runtime ? refresh() : Promise.resolve(),
      desktopApi.shutdown
        ? desktopApi.shutdown.getStatus().then((status) => {
            shutdownStatus.value = status
          })
        : Promise.resolve(),
    ]).then(() => undefined)
  }

  function dispose(): void {
    runnerSequence++
    clearInterval(runnerTimer)
    runnerTimer = undefined
    runnerSessions.value = []
    requestSequence += 1
    unsubscribe?.()
    unsubscribe = null
    unsubscribeShutdown?.()
    unsubscribeShutdown = null
    setBackendFlowProjectionReady(true)
    setBackendFlowProjectionUnknown([])
    generation.value = -1
    operations.value = []
    outcomes.value = []
    finalizations.value = []
    creations.value = []
    hiddenProjectRoots.value = []
    issue.value = null
    loading.value = false
    shutdownStatus.value = idleShutdownStatus()
  }

  function operationForWorkspace(workspaceId: string, workspaceRevision?: number) {
    return operations.value.find(
      (operation) =>
        operation.workspaceId === workspaceId &&
        (workspaceRevision === undefined ||
          operation.workspaceRevision === workspaceRevision),
    )
  }

  function forgetProject(projectRoot: string): void {
    const normalized = normalizeProjectRoot(projectRoot)
    if (!normalized) return
    if (!hiddenProjectRoots.value.includes(normalized)) {
      hiddenProjectRoots.value = [...hiddenProjectRoots.value, normalized]
    }
    runnerSessions.value = runnerSessions.value.filter((s) => !belongsToHiddenProject(s))
    operations.value = operations.value.filter(
      (operation) => !belongsToHiddenProject(operation),
    )
    outcomes.value = outcomes.value.filter((outcome) => !belongsToHiddenProject(outcome))
    finalizations.value = finalizations.value.filter(
      (finalization) => !belongsToHiddenProject(finalization),
    )
    creations.value = creations.value.filter(
      (creation) => !belongsToHiddenProject(creation),
    )
  }

  function rememberProject(projectRoot: string): void {
    const normalized = normalizeProjectRoot(projectRoot)
    if (!normalized) return
    hiddenProjectRoots.value = hiddenProjectRoots.value.filter(
      (hidden) => hidden !== normalized,
    )
  }

  function belongsToHiddenProject(task: {
    projectRoot?: string
    targetDirectory?: string
    workspaceDirectory?: string
  }): boolean {
    const projectRoot = normalizeProjectRoot(task.projectRoot ?? '')
    if (projectRoot) return hiddenProjectRoots.value.includes(projectRoot)
    const directory = normalizeProjectRoot(
      task.workspaceDirectory ?? task.targetDirectory ?? '',
    )
    return (
      Boolean(directory) &&
      hiddenProjectRoots.value.some(
        (hidden) => directory === hidden || directory.startsWith(`${hidden}/`),
      )
    )
  }

  function markCancellationRequested(workspaceHandle: string, operationId: string): void {
    operations.value = operations.value.map((operation) =>
      operation.workspaceHandle === workspaceHandle &&
      operation.operationId === operationId
        ? { ...operation, cancelRequested: true }
        : operation,
    )
  }

  async function cancelOperation(
    operation: Pick<EccBackgroundOperation, 'operationId' | 'workspaceHandle'>,
  ): Promise<void> {
    const result = await getDesktopApi().productCommands.execute({
      command: 'workspace.cancel',
      payload: {
        operationId: operation.operationId,
        workspaceHandle: operation.workspaceHandle,
      },
    })
    if (!('accepted' in result) || !result.accepted) {
      throw new Error('The Runtime did not accept the cancellation request.')
    }
    markCancellationRequested(operation.workspaceHandle, operation.operationId)
  }

  async function retryFinalSnapshot(workspaceHandle: string): Promise<void> {
    const result = await getDesktopApi().productCommands.execute({
      command: 'workspace.retrySnapshot',
      payload: { workspaceHandle },
    })
    if (!('recovered' in result) || !result.recovered) {
      throw new Error('The final Workspace snapshot is still unavailable.')
    }
    await refresh()
  }

  async function continueCreation(creationId: string): Promise<void> {
    const result = await getDesktopApi().productCommands.execute({
      command: 'workspace.continueCreation',
      payload: { creationId },
    })
    if (!('recovered' in result) || !result.recovered) {
      throw new Error(
        'issue' in result && result.issue
          ? result.issue
          : 'Workspace initialization could not continue.',
      )
    }
    await refresh()
  }

  async function abandonCreation(creationId: string): Promise<void> {
    const result = await getDesktopApi().productCommands.execute({
      command: 'workspace.abandonCreation',
      payload: { creationId },
    })
    if (!('abandoned' in result) || !result.abandoned) {
      throw new Error('Workspace recovery record could not be abandoned.')
    }
    await refresh()
  }

  async function cancelShutdown(): Promise<void> {
    await getDesktopApi().shutdown?.cancel()
  }

  async function reviewShutdownOptions(): Promise<void> {
    await getDesktopApi().shutdown?.reviewOptions()
  }

  function publishOutcomes(outcomes: EccBackgroundOperationOutcome[]): void {
    for (const outcome of outcomes) {
      const key = `${outcome.runtimeInstanceId ?? ''}\0${outcome.workspaceId}\0${outcome.operationId}\0${outcome.state}`
      if (seenOutcomes.has(key)) continue
      seenOutcomes.add(key)
      while (seenOutcomes.size > 256) {
        seenOutcomes.delete(seenOutcomes.values().next().value!)
      }
      notifications.addNotification({
        ...(outcome.flowBlock
          ? { detail: outcome.flowBlock.failedItems.join('\n') }
          : {}),
        key: `runtime-outcome:${key}`,
        message: outcomeMessage(outcome),
        severity: outcome.flowBlock
          ? 'warn'
          : outcome.state === 'succeeded'
            ? 'info'
            : outcome.state === 'cancelled'
              ? 'warn'
              : 'error',
        title: outcome.flowBlock
          ? 'Flow blocked'
          : outcome.state === 'succeeded'
            ? 'Flow completed'
            : outcome.state === 'cancelled'
              ? 'Flow cancelled'
              : outcome.state === 'interrupted'
                ? 'Flow interrupted'
                : 'Flow failed',
      })
    }
  }

  function outcomeMessage(outcome: EccBackgroundOperationOutcome): string {
    if (outcome.flowBlock) {
      const reasons = outcome.flowBlock.failedItems.length
        ? `: ${outcome.flowBlock.failedItems.join(', ')}`
        : ''
      return `${workspaceName(outcome.workspaceDirectory)}: ${outcome.flowBlock.step} blocked${reasons}.`
    }
    return (
      outcome.error?.message ??
      `${workspaceName(outcome.workspaceDirectory)}: ${outcome.currentStep || outcome.step || 'Flow'} ${outcome.state}.`
    )
  }

  function publishRecoveryFailures(recoveries: EccBackgroundOperationRecovery[]): void {
    for (const recovery of recoveries) {
      if (recovery.state !== 'failed') continue
      const key = `${recovery.workspaceHandle}\0${recovery.operationId ?? ''}`
      if (seenRecoveryFailures.has(key)) continue
      seenRecoveryFailures.add(key)
      while (seenRecoveryFailures.size > 256) {
        seenRecoveryFailures.delete(seenRecoveryFailures.values().next().value!)
      }
      notifications.addNotification({
        key: `runtime-recovery-failed:${key}`,
        message: `${workspaceName(recovery.workspaceDirectory)}: recovery after an interrupted run failed. Reopen the Workspace to retry.`,
        severity: 'error',
        title: 'Flow recovery failed',
      })
    }
  }

  function publishCreationRecoveries(entries: EccBackgroundWorkspaceCreation[]): void {
    for (const entry of entries) {
      if (entry.status !== 'recovered' || seenCreationRecoveries.has(entry.creationId)) {
        continue
      }
      seenCreationRecoveries.add(entry.creationId)
      notifications.addNotification({
        key: `workspace-creation-recovered:${entry.creationId}`,
        message:
          entry.issue ??
          `${entry.targetDirectory ?? 'Workspace'} registration is complete.`,
        severity: 'info',
        title: 'Workspace creation recovered',
      })
    }
  }

  return {
    activeCount,
    runnerSessions,
    refreshRunnerSessions,
    abandonCreation,
    cancelOperation,
    cancelShutdown,
    creations,
    dispose,
    finalizations,
    forgetProject,
    generation,
    issue,
    continueCreation,
    loading,
    markCancellationRequested,
    operationForWorkspace,
    operations,
    outcomes,
    refresh,
    rememberProject,
    retryFinalSnapshot,
    reviewShutdownOptions,
    shutdownStatus,
    start,
  }
})

function idleShutdownStatus(): DesktopShutdownStatus {
  return {
    activeFlows: 0,
    attemptId: null,
    finalizations: 0,
    forceEligible: false,
    pendingCreations: 0,
    scope: null,
    snapshotFailures: 0,
    state: 'idle',
  }
}

function workspaceName(directory: string): string {
  return (
    directory
      .replace(/[\\/]+$/g, '')
      .split(/[\\/]/)
      .pop() || directory
  )
}

function normalizeProjectRoot(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}
