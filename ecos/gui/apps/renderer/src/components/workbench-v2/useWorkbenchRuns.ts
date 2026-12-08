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
  const {
    workspaceSession,
    backendRuntimeEvents,
    showToast,
    invalidateWorkspaceResources,
  } = useWorkspace()
  const { label } = useWorkbenchI18n()
  const recent = ref<EccRuntimeOperation[]>([])
  const cliBusy = ref(false)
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
  async function executeCli(selector: CliFlowSelector) {
    const directory = path.value
    if (!directory || cliBusy.value || active.value) return
    const sessionId = workspaceSession.value.sessionId
    const stillCurrent = () =>
      directory === path.value && sessionId === workspaceSession.value.sessionId
    cliBusy.value = true
    try {
      const command = buildCliRunCommand(directory, selector)
      const shell = getDesktopApi().shell
      const session = await shell.createSession({
        cols: 100,
        rows: 24,
        cwd: directory,
        workspaceRun: true,
      })
      if (
        !stillCurrent() ||
        !/(?:^|[/\\])(?:bash|zsh|sh|dash|ksh)$/.test(session.shell)
      ) {
        await shell.kill(session.sessionId)
        if (stillCurrent())
          throw new Error(
            label('Range runs require a POSIX shell.', '区间运行需要 POSIX Shell。'),
          )
        return
      }
      const code = await new Promise<number>((resolve, reject) => {
        const unsubscribe = shell.onExit((event) => {
          if (event.sessionId !== session.sessionId) return
          unsubscribe()
          resolve(event.exitCode)
        })
        void shell.write(session.sessionId, command + '\r').catch((error: unknown) => {
          unsubscribe()
          void shell.kill(session.sessionId).catch(() => undefined)
          reject(error)
        })
      })
      if (stillCurrent()) {
        invalidateWorkspaceResources('all', { sessionId })
        if (code !== 0)
          report(
            label(
              `ECC exited with status ${code}. Check the run history and logs.`,
              `ECC 退出状态为 ${code}。请检查运行历史与日志。`,
            ),
          )
      }
    } catch (error) {
      if (stillCurrent()) report(error)
    } finally {
      cliBusy.value = false
      void refresh()
      void store.refresh?.()
    }
  }
  return {
    active,
    latest,
    runs,
    cliBusy,
    stoppable,
    selectedRun,
    historyLog,
    logLoading,
    refresh,
    stop,
    executeCli,
    log,
    clearLog,
    report,
  }
}
