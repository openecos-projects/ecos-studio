import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { normalizeLocalPath, type EccRuntimeOperation } from '@ecos-studio/shared'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useWorkspace } from '@/composables/useWorkspace'
import { getDesktopApi, getOptionalDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'

export type CliFlowSelector =
  | ['--resume']
  | ['--only', string, '--force']
  | ['--from' | '--to', string]
  | ['--from', string, '--to', string]

export function buildCliRunCommand(path: string, selector: CliFlowSelector): string {
  const args = ['run', '--workspace', path, ...selector]
  if (
    args.some((arg) =>
      Array.from(arg).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ),
    )
  )
    throw new Error('Invalid workspace path or step name.')
  return `exec ecc ${args.map((arg) => "'" + arg.replace(/'/g, "'\\''") + "'").join(' ')}`
}

export function useWorkbenchRuns(path: Readonly<Ref<string | undefined>>) {
  const store = useBackgroundOperationStore()
  const { workspaceSession, backendRuntimeEvents, showToast } = useWorkspace()
  const { label } = useWorkbenchI18n()
  const recent = ref<EccRuntimeOperation[]>([])
  const canceling = ref(false)
  const selectedRun = ref<EccRuntimeOperation>()
  const historyLog = ref('')
  const logLoading = ref(false)
  let historyGeneration = 0
  const current = (operation: { workspaceDirectory: string; workspaceHandle: string }) =>
    Boolean(path.value) &&
    normalizeLocalPath(operation.workspaceDirectory) ===
      normalizeLocalPath(path.value ?? '') &&
    (!workspaceSession.value.workspaceId ||
      operation.workspaceHandle === workspaceSession.value.workspaceId)
  const active = computed(() =>
    store.operations.find(
      (operation) =>
        current(operation) && ['running', 'queued'].includes(operation.state),
    ),
  )
  const latest = computed(() => active.value ?? recent.value[0])
  const runs = computed(() =>
    active.value
      ? [
          active.value,
          ...recent.value.filter((run) => run.operationId !== active.value?.operationId),
        ]
      : recent.value,
  )
  const stoppable = computed(() =>
    Boolean(
      active.value &&
      active.value.interruptibility !== 'forbidden' &&
      !canceling.value &&
      !active.value.cancelRequested,
    ),
  )
  function report(error: unknown) {
    showToast({
      severity: 'error',
      summary: label('Flow action failed', '流程操作失败'),
      detail: error instanceof Error ? error.message : String(error),
      life: 6500,
    })
  }
  async function refresh() {
    const generation = ++historyGeneration
    const runtime = getOptionalDesktopApi()?.ecc?.runtime
    if (!runtime?.operationProjection || !path.value) return
    try {
      const projection = await runtime.operationProjection()
      if (generation === historyGeneration)
        recent.value = projection.outcomes
          .filter(current)
          .sort((a, b) => b.updatedAt - a.updatedAt)
    } catch {
      // The active runtime projection and workspace steps remain available.
    }
  }
  function clearLog() {
    selectedRun.value = undefined
    historyLog.value = ''
    logLoading.value = false
  }
  watch(
    [path, () => workspaceSession.value.workspaceId],
    () => {
      recent.value = []
      clearLog()
      void refresh()
    },
    { immediate: true },
  )
  watch(
    () => store.generation,
    () => {
      void refresh()
    },
  )
  watch(
    () => backendRuntimeEvents.value.length,
    () => {
      const events = backendRuntimeEvents.value
      const latest = events[events.length - 1]
      if (
        latest?.type === 'runtime.protocol' &&
        /completed|failed|cancelled|finished/.test(
          String(latest.event.payload.sourceType),
        )
      )
        void refresh()
    },
  )
  onScopeDispose(() => {
    historyGeneration++
  })
  async function log(run: EccRuntimeOperation) {
    if (run.operationId === active.value?.operationId) {
      clearLog()
      return
    }
    selectedRun.value = run
    historyLog.value = ''
    logLoading.value = true
    const target = path.value
    const handle = workspaceSession.value.workspaceId
    const stillSelected = () =>
      target === path.value &&
      handle === workspaceSession.value.workspaceId &&
      selectedRun.value?.operationId === run.operationId
    try {
      const runtime = getDesktopApi().ecc.runtime
      if (!runtime || !handle)
        throw new Error(label('Run logs are unavailable.', '运行日志不可用。'))
      const result = await runtime.operationLog({
        workspaceHandle: handle,
        operationId: run.operationId,
      })
      if (stillSelected()) historyLog.value = result.content
    } catch (error) {
      if (stillSelected()) report(error)
    } finally {
      if (stillSelected()) logLoading.value = false
    }
  }
  async function stop() {
    if (!active.value || !stoppable.value) return
    canceling.value = true
    try {
      await store.cancelOperation(active.value)
    } catch (error) {
      report(error)
    } finally {
      canceling.value = false
    }
  }
  return {
    active,
    latest,
    runs,
    stoppable,
    selectedRun,
    historyLog,
    logLoading,
    refresh,
    stop,
    log,
    clearLog,
    report,
  }
}
