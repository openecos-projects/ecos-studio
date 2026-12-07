import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
  CopilotCandidateCard,
  CopilotConfigSaveInput,
  CopilotSendMessageRequest,
  CopilotStatus,
  CopilotStreamEvent,
  CopilotVisualAction,
  CopilotWindowContext,
} from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

type ToolCall = Extract<CopilotStreamEvent, { type: 'tool.call' }>
type ToolResult = Extract<CopilotStreamEvent, { type: 'tool.result' }>
export interface CopilotTrace {
  call: ToolCall
  result?: ToolResult
}
export interface CopilotTurnView {
  runId: string | null
  prompt: string
  text: string
  context: CopilotWindowContext | null
  traces: CopilotTrace[]
  actions: CopilotVisualAction[]
  candidates: CopilotCandidateCard[]
  state: 'running' | 'completed' | 'aborted' | 'error'
  error?: string
}

export const COPILOT_MIN_WIDTH = 340
export const COPILOT_MAX_WIDTH = 640

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useCopilotStore = defineStore('copilot', () => {
  const open = ref(false)
  const draft = ref('')
  const width = ref(420)
  const status = ref<CopilotStatus | null>(null)
  const turns = ref<CopilotTurnView[]>([])
  const error = ref('')
  const refreshing = ref(false)
  const visualBusy = ref<string | null>(null)
  const active = computed(() => {
    const turn = turns.value[turns.value.length - 1]
    return turn?.state === 'running' ? turn : undefined
  })
  const busy = computed(() => Boolean(active.value || status.value?.activeRunId))
  let unsubscribe: (() => void) | undefined
  let refreshVersion = 0
  let workspace: string | null = null

  function setWidth(value: number): void {
    width.value = Math.round(
      Math.max(COPILOT_MIN_WIDTH, Math.min(COPILOT_MAX_WIDTH, value)),
    )
  }

  function connect(): void {
    unsubscribe ??= getOptionalDesktopApi()?.copilot?.onEvent(reduce)
  }

  function disconnect(): void {
    unsubscribe?.()
    unsubscribe = undefined
  }

  function reduce(event: CopilotStreamEvent): void {
    const turn = active.value
    if (!turn || (turn.runId && turn.runId !== event.runId)) {
      if (
        status.value?.activeRunId === event.runId &&
        ['turn.completed', 'turn.aborted', 'turn.error'].includes(event.type)
      ) {
        status.value.activeRunId = null
      }
      return
    }
    turn.runId = event.runId
    switch (event.type) {
      case 'turn.started':
        turn.context = event.context
        if (status.value) status.value.activeContext = event.context
        break
      case 'text.delta':
        turn.text += event.text
        break
      case 'tool.call':
        turn.traces.push({ call: event })
        break
      case 'tool.result': {
        const trace = turn.traces.find((item) => item.call.id === event.id)
        if (trace) trace.result = event
        break
      }
      case 'visual.action':
        turn.actions.push(event.action)
        break
      case 'candidate.summary':
        turn.candidates.push(event.candidate)
        if (event.candidate.adopted) {
          for (const item of turns.value) {
            for (const candidate of item.candidates) {
              if (
                candidate.workspaceId === event.candidate.workspaceId &&
                candidate.candidateId === event.candidate.candidateId
              ) {
                candidate.adopted = true
                candidate.requiresConfirmation = false
              }
            }
          }
        }
        break
      case 'turn.completed':
      case 'turn.aborted':
      case 'turn.error':
        turn.state =
          event.type === 'turn.error'
            ? 'error'
            : event.type === 'turn.aborted'
              ? 'aborted'
              : 'completed'
        if (event.type === 'turn.error') turn.error = event.message
        if (status.value) status.value.activeRunId = null
        break
    }
  }

  async function refresh(): Promise<void> {
    const api = getOptionalDesktopApi()?.copilot
    if (!api) return
    const version = ++refreshVersion
    refreshing.value = true
    try {
      const next = await api.getStatus()
      if (version === refreshVersion) status.value = next
    } catch (cause) {
      if (version === refreshVersion) error.value = errorMessage(cause)
    } finally {
      if (version === refreshVersion) refreshing.value = false
    }
  }

  function openWithPrompt(prompt: string, sourceWorkspace?: string): void {
    if (sourceWorkspace && sourceWorkspace !== workspace) return
    draft.value = prompt.slice(0, 16_384)
    open.value = true
  }

  function setWorkspace(path: string | null): void {
    if (path === workspace) return
    draft.value = ''
    workspace = path
    if (active.value) void stop()
    turns.value = []
    status.value = null
    error.value = ''
    refreshVersion++
    refreshing.value = false
    if (open.value) void refresh()
  }

  async function saveConfig(input: CopilotConfigSaveInput): Promise<void> {
    const api = getOptionalDesktopApi()?.copilot
    if (!api) return
    const config = await api.saveConfig(input)
    if (status.value) status.value.config = config
    else await refresh()
  }

  async function clearApiKey(): Promise<void> {
    const api = getOptionalDesktopApi()?.copilot
    if (!api) return
    const config = await api.clearApiKey()
    if (status.value) status.value.config = config
    else await refresh()
  }

  async function sendMessage(
    prompt: string,
    activeStep?: string | null,
    confirmation?: CopilotSendMessageRequest['confirmedCandidateAdopt'],
  ): Promise<void> {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || busy.value || !prompt.trim()) return
    connect()
    error.value = ''
    const history = turns.value
      .filter((turn) => turn.state === 'completed' && turn.text.trim())
      .slice(-12)
      .flatMap((turn) => [
        { role: 'user' as const, content: turn.prompt.slice(0, 16_384) },
        { role: 'assistant' as const, content: turn.text.slice(0, 16_384) },
      ])
    turns.value.push({
      runId: null,
      prompt,
      text: '',
      context: null,
      traces: [],
      actions: [],
      candidates: [],
      state: 'running',
    })
    const turn = turns.value[turns.value.length - 1]!
    const sourceWorkspace = workspace
    try {
      const { runId } = await api.sendMessage({
        prompt,
        history,
        activeStep,
        confirmedCandidateAdopt: confirmation,
      })
      turn.runId = runId
      if (workspace !== sourceWorkspace) await api.abort(runId)
    } catch (cause) {
      turn.state = 'error'
      turn.error = errorMessage(cause)
    }
  }

  async function stop(): Promise<void> {
    try {
      await getOptionalDesktopApi()?.copilot?.abort(
        active.value?.runId ?? status.value?.activeRunId ?? undefined,
      )
    } catch (cause) {
      error.value = errorMessage(cause)
    }
  }

  async function executeVisualAction(
    action: CopilotVisualAction,
    context: CopilotWindowContext | null,
  ): Promise<void> {
    const api = getOptionalDesktopApi()
    if (!api?.copilot || !context?.workspacePath || visualBusy.value) return
    visualBusy.value = action.id
    error.value = ''
    try {
      const current = await api.copilot.getStatus()
      if (current.activeContext.workspacePath !== context.workspacePath)
        throw new Error('Open the workspace that produced this action.')
      const ref = {
        projectPath: context.workspacePath,
        step: action.step,
        mode: 'view' as const,
      }
      if (action.needsViewerOpen || !(await api.chipViewer.isOpen(ref)).open) {
        await api.chipViewer.open(ref)
      }
      switch (action.kind) {
        case 'setOverlay':
          await api.chipViewer.setOverlay({ ...ref, ...action.args })
          break
        case 'focusTarget':
          await api.chipViewer.visualFocusTarget({ ...ref, ...action.args })
          break
        case 'captureViewport': {
          const result = await api.chipViewer.captureViewport({ ...ref, ...action.args })
          action.capturedPath = result.path
          break
        }
      }
      action.executed = true
      action.needsViewerOpen = false
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally {
      visualBusy.value = null
    }
  }

  async function confirmAdoptCandidate(
    candidate: CopilotCandidateCard,
    activeStep?: string | null,
  ): Promise<void> {
    if (!candidate.requiresConfirmation || candidate.adopted) return
    await sendMessage(`采用候选参数 ${candidate.candidateId}`, activeStep, {
      workspaceId: candidate.workspaceId,
      candidateId: candidate.candidateId,
      keys: candidate.keys ? [...candidate.keys] : undefined,
      expectedRevision: candidate.expectedRevision,
    })
  }

  return {
    open,
    draft,
    openWithPrompt,
    width,
    status,
    turns,
    error,
    refreshing,
    busy,
    visualBusy,
    setWidth,
    connect,
    disconnect,
    refresh,
    setWorkspace,
    saveConfig,
    clearApiKey,
    sendMessage,
    stop,
    executeVisualAction,
    confirmAdoptCandidate,
  }
})
