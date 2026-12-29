import { computed, ref, shallowRef, watch } from 'vue'
import {
  normalizeLocalPath,
  type RunnerJobSnapshot,
  type RunnerSessionRef,
} from '@ecos-studio/shared'
import { aiRunnerApi } from '@/api/aiRunner'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'

function sameProjectRoot(left: string | undefined, right: string | undefined) {
  return Boolean(left && right && normalizeLocalPath(left) === normalizeLocalPath(right))
}

function sameRunnerState(previous: RunnerJobSnapshot, next: RunnerJobSnapshot) {
  if (previous.updatedAt !== next.updatedAt || previous.status !== next.status)
    return false
  if ('currentStage' in previous && 'currentStage' in next) {
    return (
      previous.currentStage === next.currentStage &&
      previous.repairRound === next.repairRound
    )
  }
  return (
    'currentRound' in previous &&
    'currentRound' in next &&
    previous.currentRound === next.currentRound
  )
}

export function useRunnerSessions<T extends RunnerJobSnapshot>(
  root: () => string | undefined,
  accepts: (s: RunnerJobSnapshot) => s is T,
  active: (s: T) => boolean,
  requested: () => string | undefined,
  fallbackToHistory = false,
) {
  const background = useBackgroundOperationStore()
  const projectSessions = shallowRef<RunnerJobSnapshot[]>([])
  const sessions = computed(() => projectSessions.value.filter(accepts))
  const requestedSession = computed(() =>
    projectSessions.value.find((s) => s.sessionId === requested()),
  )
  const selectedId = ref<string | null>(null)
  const selected = computed(() =>
    sessions.value.find((s) => s.sessionId === selectedId.value),
  )
  const sessionRef = computed<RunnerSessionRef | undefined>(
    () =>
      selected.value && {
        projectRoot: selected.value.projectRoot,
        sessionId: selected.value.sessionId,
      },
  )
  const busy = ref(false)
  const error = ref('')
  const loading = ref(false)
  let generation = 0
  let readSequence = 0
  let scheduleFollowUpSync: (() => void) | undefined
  function select() {
    const id = requested()
    selectedId.value =
      id === undefined
        ? ((
            sessions.value.find(active) ??
            (fallbackToHistory ? sessions.value[0] : undefined)
          )?.sessionId ?? null)
        : id || null
  }
  watch(requested, (id) => {
    error.value = ''
    select()
    if (id && !selected.value) void refresh()
  })
  function update(snapshot: RunnerJobSnapshot) {
    if (!accepts(snapshot) || !sameProjectRoot(snapshot.projectRoot, root())) return
    const previous = sessions.value.find((s) => s.sessionId === snapshot.sessionId)
    if (
      previous &&
      (previous.updatedAt > snapshot.updatedAt || sameRunnerState(previous, snapshot))
    )
      return
    projectSessions.value = [
      snapshot,
      ...projectSessions.value.filter((s) => s.sessionId !== snapshot.sessionId),
    ]
    void background.refreshRunnerSessions?.()
  }
  async function refresh() {
    const projectRoot = root()
    if (!projectRoot) return
    const seq = ++readSequence
    try {
      const rows = await aiRunnerApi.listSessions({ projectRoot })
      if (seq !== readSequence) return
      projectSessions.value = rows
        .filter((s) => sameProjectRoot(s.projectRoot, projectRoot))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      if (!selected.value) select()
    } catch (e) {
      if (seq === readSequence) error.value = String(e)
    } finally {
      if (seq === readSequence) loading.value = false
    }
  }
  watch(
    root,
    (path, _, cleanup) => {
      generation++
      readSequence++
      error.value = ''
      projectSessions.value = []
      busy.value = false
      selectedId.value = null
      loading.value = !!path
      if (!path) return
      void refresh()
      cleanup(() => {
        generation++
        readSequence++
      })
    },
    { immediate: true, flush: 'sync' },
  )
  // Watch the identity, not each replacement snapshot. Register before replay to avoid a gap.
  watch(
    [root, () => selected.value?.sessionId],
    ([projectRoot, sessionId], _, cleanup) => {
      if (!projectRoot || !sessionId || !selected.value) return
      const input = { projectRoot, sessionId }
      const isAutopilot = 'goalMode' in selected.value
      let disposed = false
      let sequence = 0
      let cursor = 0
      let timer: ReturnType<typeof setTimeout>
      const followUps = new Set<ReturnType<typeof setTimeout>>()
      const clearFollowUps = () => {
        for (const id of followUps) clearTimeout(id)
        followUps.clear()
      }
      const retrieve = async () => {
        const version = ++sequence
        try {
          const snapshot = await (isAutopilot
            ? aiRunnerApi.getAutopilot(input)
            : aiRunnerApi.getTuning(input))
          if (
            !disposed &&
            version === sequence &&
            snapshot &&
            snapshot.sessionId === sessionId
          )
            update(snapshot)
        } catch (e) {
          if (!disposed) error.value = String(e)
        }
      }
      scheduleFollowUpSync = () => {
        clearFollowUps()
        for (const delayMs of [250, 1500]) {
          const id = setTimeout(() => {
            followUps.delete(id)
            if (!disposed && selected.value && active(selected.value)) void retrieve()
          }, delayMs)
          followUps.add(id)
        }
      }
      const off = aiRunnerApi.onEvent((event) => {
        if (
          !sameProjectRoot(event.projectRoot, projectRoot) ||
          event.sessionId !== sessionId ||
          event.seq <= cursor
        )
          return
        cursor = event.seq
        clearFollowUps()
        clearTimeout(timer)
        timer = setTimeout(retrieve, 50)
      })
      void aiRunnerApi.subscribe({ ...input, afterSeq: 0 }).catch((e) => {
        if (!disposed) error.value = String(e)
      })
      // Recover missed events after a transport reconnect or daemon restart.
      const poll = setInterval(() => {
        if (selected.value && active(selected.value)) void retrieve()
      }, 3000)
      cleanup(() => {
        disposed = true
        scheduleFollowUpSync = undefined
        clearFollowUps()
        clearTimeout(timer)
        clearInterval(poll)
        off()
        void aiRunnerApi.unsubscribe(input).catch(() => {})
      })
    },
  )
  async function perform(
    task: () => Promise<RunnerJobSnapshot | void>,
    sensitive = false,
  ) {
    if (busy.value) return
    const version = generation
    busy.value = true
    error.value = ''
    try {
      const result = await task()
      if (
        version === generation &&
        result &&
        accepts(result) &&
        sameProjectRoot(result.projectRoot, root())
      ) {
        update(result)
        selectedId.value = result.sessionId
        if (active(result)) scheduleFollowUpSync?.()
        return result
      }
    } catch (e) {
      if (version === generation)
        error.value = sensitive
          ? '临时凭据提交失败，请确认原模型服务和会话密钥。'
          : String(e)
    } finally {
      if (version === generation) busy.value = false
    }
  }
  function cancel() {
    const input = sessionRef.value
    if (input) void perform(() => aiRunnerApi.cancelSession(input))
  }
  function openLayout(workspaceId: string) {
    const input = sessionRef.value
    if (input) void perform(() => aiRunnerApi.openLayout({ ...input, workspaceId }))
  }
  return {
    sessions,
    requestedSession,
    selectedId,
    selected,
    sessionRef,
    busy,
    error,
    loading,
    refresh,
    perform,
    cancel,
    openLayout,
  }
}
