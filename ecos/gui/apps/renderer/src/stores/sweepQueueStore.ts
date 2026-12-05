import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { normalizeLocalPath, type SweepBatchRecord } from '@ecos-studio/shared'
import { startFlowOperationApi } from '@/api/flow'
import { closeWorkspaceApi, loadWorkspaceApi } from '@/api/workspace'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { getDesktopApi } from '@/platform/desktop'
import { useBackgroundOperationStore } from './backgroundOperationStore'

export type SweepConcurrency = 1 | 2
export type SweepQueueStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface SweepQueueTask {
  batchId: string
  projectRoot: string
  workspaceId: string
  workspacePath: string
  fromStep: string
  status: SweepQueueStatus
  operationId?: string
  error?: string
}

type SweepVariant = {
  id: string
  workspacePath: string
  status: 'pending' | 'queued' | 'running' | 'succeeded' | 'failed'
}

type BatchRun = {
  batchId: string
  projectRoot: string
  concurrency: SweepConcurrency
  tasks: SweepQueueTask[]
  currentWorkspacePath?: () => string | undefined
}

type Operation = Parameters<
  ReturnType<typeof useBackgroundOperationStore>['cancelOperation']
>[0]

function active(task: SweepQueueTask) {
  return task.status === 'pending' || task.status === 'running'
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export const useSweepQueueStore = defineStore('sweepQueue', () => {
  const tasks = ref<SweepQueueTask[]>([])
  const progressTotal = ref(0)
  const activeCount = computed(() => tasks.value.filter(active).length)
  const progressDone = computed(() => progressTotal.value - activeCount.value)
  const background = useBackgroundOperationStore()
  const { session } = useWorkspaceLifecycle()
  const batches: BatchRun[] = []
  const operations = new Map<SweepQueueTask, Operation>()
  const cancellations = new Set<SweepQueueTask>()
  const refreshCallbacks = new Set<(projectRoot: string) => void | Promise<void>>()

  function onBatchComplete(refresh: (projectRoot: string) => void | Promise<void>) {
    refreshCallbacks.add(refresh)
    return () => {
      refreshCallbacks.delete(refresh)
    }
  }

  function tasksForBatch(batchId: string, projectRoot: string) {
    return tasks.value.filter(
      (task) => task.batchId === batchId && task.projectRoot === projectRoot,
    )
  }

  function pendingVariants(batch: SweepBatchRecord, variants: readonly SweepVariant[]) {
    return variants.filter(
      (variant) =>
        batch.workspaceIds.includes(variant.id) &&
        variant.workspacePath &&
        ['pending', 'queued'].includes(variant.status) &&
        !tasks.value.some(
          (task) =>
            normalizeLocalPath(task.workspacePath) ===
              normalizeLocalPath(variant.workspacePath) &&
            (active(task) || task.status === 'succeeded'),
        ),
    )
  }

  function runBatch(
    batch: SweepBatchRecord,
    projectRoot: string,
    variants: readonly SweepVariant[],
    concurrency: SweepConcurrency = 1,
    currentWorkspacePath?: BatchRun['currentWorkspacePath'],
  ) {
    if (
      batches.some((run) => run.batchId === batch.id && run.projectRoot === projectRoot)
    )
      return
    const candidates = new Map(
      pendingVariants(batch, variants).map((variant) => [variant.id, variant]),
    )
    const paths = new Set<string>()
    const queued = [...new Set(batch.workspaceIds)].flatMap((workspaceId) => {
      const variant = candidates.get(workspaceId)
      if (!variant) return []
      const path = normalizeLocalPath(variant.workspacePath)
      if (paths.has(path)) return []
      paths.add(path)
      return [
        reactive<SweepQueueTask>({
          batchId: batch.id,
          projectRoot,
          workspaceId,
          workspacePath: variant.workspacePath,
          fromStep: batch.fromStep,
          status: 'pending',
        }),
      ]
    })
    if (!queued.length) return
    if (!activeCount.value) progressTotal.value = 0
    progressTotal.value += queued.length
    const prior = tasksForBatch(batch.id, projectRoot)
    tasks.value = [
      ...tasks.value.filter(
        (task) =>
          !prior.includes(task) || !paths.has(normalizeLocalPath(task.workspacePath)),
      ),
      ...queued,
    ]
    batches.push({
      batchId: batch.id,
      projectRoot,
      concurrency,
      tasks: queued,
      currentWorkspacePath,
    })
    pump()
  }

  async function requestCancellation(task: SweepQueueTask) {
    const operation = operations.get(task)
    if (!operation) return
    try {
      await background.cancelOperation(operation)
    } catch (error) {
      if (task.status === 'running') task.error = errorText(error)
      cancellations.delete(task)
    }
  }

  async function cancelWhere(matches: (task: SweepQueueTask) => boolean) {
    const requests = tasks.value
      .filter((task) => matches(task) && active(task))
      .map((task) => {
        if (task.status === 'pending') {
          task.status = 'cancelled'
          return
        }
        if (cancellations.has(task)) return
        cancellations.add(task)
        task.error = undefined
        return requestCancellation(task)
      })
    pump()
    await Promise.all(requests)
  }

  function cancelBatch(batchId: string, projectRoot?: string) {
    return cancelWhere(
      (task) =>
        task.batchId === batchId &&
        (projectRoot === undefined || task.projectRoot === projectRoot),
    )
  }

  function cancelVariant(workspaceId: string, projectRoot?: string) {
    return cancelWhere(
      (task) =>
        task.workspaceId === workspaceId &&
        (projectRoot === undefined || task.projectRoot === projectRoot),
    )
  }

  function clearCompleted() {
    tasks.value = tasks.value.filter(active)
  }

  async function execute(task: SweepQueueTask, batch: BatchRun) {
    let handle: string | undefined
    let directory = task.workspacePath
    let reused = false
    let status: SweepQueueStatus = 'failed'
    try {
      if (cancellations.has(task)) {
        status = 'cancelled'
        return
      }
      const runtime = getDesktopApi().ecc?.runtime
      if (!runtime?.waitForOperation)
        throw new Error('ECC runtime operation tracking is unavailable.')
      const { data, response, message } = await loadWorkspaceApi(
        task.workspacePath,
        'backend',
      )
      handle = data?.workspaceHandle ?? data?.workspace_handle
      directory = data?.directory || directory
      reused = data?.reused === true
      if (response !== 'success' || !handle || data.workspaceRevision === undefined)
        throw new Error(
          message?.join('\n') || 'The workspace could not be opened for a sweep.',
        )
      if (cancellations.has(task)) {
        status = 'cancelled'
        return
      }

      // ECC runs from the fork's saved flow configuration, which already has the batch start step.
      const started = await startFlowOperationApi({
        workspaceHandle: handle,
        expectedWorkspaceRevision: data.workspaceRevision,
        idempotencyKey: crypto.randomUUID(),
      })
      const operation = { workspaceHandle: handle, operationId: started.operationId }
      task.operationId = operation.operationId
      operations.set(task, operation)
      if (cancellations.has(task)) void requestCancellation(task)
      void background.refresh().catch(() => undefined)
      const outcome = await runtime.waitForOperation(operation)
      status =
        outcome.state === 'succeeded' || outcome.state === 'cancelled'
          ? outcome.state
          : 'failed'
      task.error =
        status === 'failed'
          ? (outcome.error?.message ?? `ECC operation ${outcome.state}.`)
          : undefined
    } catch (error) {
      task.error = errorText(error)
    } finally {
      const openPath = normalizeLocalPath(batch.currentWorkspacePath?.() ?? '')
      const current = session.value
      if (
        handle &&
        !reused &&
        current.workspaceId !== handle &&
        normalizeLocalPath(current.projectRoot) !== normalizeLocalPath(directory) &&
        normalizeLocalPath(current.projectRoot) !==
          normalizeLocalPath(task.workspacePath) &&
        openPath !== normalizeLocalPath(directory) &&
        openPath !== normalizeLocalPath(task.workspacePath)
      ) {
        try {
          await closeWorkspaceApi(handle, 'backend')
        } catch (error) {
          task.error ??= errorText(error)
        }
      }
      operations.delete(task)
      cancellations.delete(task)
      task.status = status
      void background.refresh().catch(() => undefined)
      pump()
    }
  }

  function pump() {
    for (const batch of batches.filter((run) => !run.tasks.some(active))) {
      batches.splice(batches.indexOf(batch), 1)
      for (const refresh of refreshCallbacks) {
        void Promise.resolve()
          .then(() => {
            if (refreshCallbacks.has(refresh)) return refresh(batch.projectRoot)
          })
          .catch((error: unknown) =>
            console.warn('Failed to refresh sweep results.', error),
          )
      }
    }
    const batch = batches[0]
    if (!batch) return
    const slots =
      batch.concurrency - batch.tasks.filter(({ status }) => status === 'running').length
    for (const task of batch.tasks
      .filter(({ status }) => status === 'pending')
      .slice(0, slots)) {
      task.status = 'running'
      void Promise.resolve().then(() => execute(task, batch))
    }
  }

  return {
    tasks,
    activeCount,
    progressDone,
    progressTotal,
    tasksForBatch,
    pendingVariants,
    runBatch,
    cancelBatch,
    cancelVariant,
    clearCompleted,
    onBatchComplete,
  }
})
