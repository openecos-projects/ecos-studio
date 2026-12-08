import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  parseSweepComparison,
  sweepCandidateSucceeded,
  sweepComparisonFromTrace,
} from '@ecos-studio/shared'
import type {
  CopilotRtlDiffProposal,
  CopilotMacroPlacementProposal,
  CopilotCandidateCard,
  CopilotConfigSaveInput,
  CopilotSendMessageRequest,
  CopilotStatus,
  CopilotStreamEvent,
  CopilotSweepCandidate,
  CopilotSweepComparison,
  CopilotToolTrace,
  CopilotVisualCapture,
  CopilotVisualAction,
  CopilotWindowContext,
} from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

export interface CopilotTurnView {
  runId: string | null
  prompt: string
  text: string
  context: CopilotWindowContext | null
  traces: CopilotToolTrace[]
  captures: Array<Omit<CopilotVisualCapture, 'dataUrl'> & { dataUrl?: string }>
  actions: CopilotVisualAction[]
  rtlProposals?: CopilotRtlDiffProposal[]
  macroProposals?: CopilotMacroPlacementProposal[]
  candidates: CopilotCandidateCard[]
  sweepComparisons?: CopilotSweepComparison[]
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
  const clearing = ref(false)
  const busy = computed(() => Boolean(active.value || status.value?.activeRunId))
  let unsubscribe: (() => void) | undefined
  let refreshVersion = 0
  let workspace: string | null | undefined
  let historyLoaded = false
  let receiving: { turn: CopilotTurnView; events: CopilotStreamEvent[] } | undefined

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
    if (!turn.runId && receiving?.turn === turn) {
      if (receiving.events.length < 256) receiving.events.push(event)
      return
    }
    switch (event.type) {
      case 'turn.started':
        turn.context = event.context
        if (event.prompt !== undefined) turn.prompt = event.prompt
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
        if (trace && !trace.result) {
          const comparison = sweepComparisonFromTrace({ call: trace.call, result: event })
          if (comparison) (turn.sweepComparisons ??= []).push(comparison)
          trace.result = event
        }
        break
      }
      case 'visual.action':
        turn.actions.push(event.action)
        break
      case 'visual.capture':
        turn.captures.push(event.capture)
        break
      case 'rtl.proposal':
        ;(turn.rtlProposals ??= []).push(event.proposal)
        break
      case 'macro.proposal':
        ;(turn.macroProposals ??= []).push(event.proposal)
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
      if (version !== refreshVersion) return
      if (workspace && next.activeContext.workspacePath && !historyLoaded) {
        const previous = await api.getHistory(workspace)
        if (version !== refreshVersion) return
        turns.value = previous.map((turn) => ({
          ...turn,
          sweepComparisons: (
            turn.sweepComparisons?.map(parseSweepComparison) ??
            turn.traces.map(sweepComparisonFromTrace)
          ).filter((comparison) => comparison !== null),
          candidates: turn.candidates.map((candidate) => ({
            ...candidate,
            requiresConfirmation: false,
          })),
        }))
        historyLoaded = true
      }
      status.value = next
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
    if (workspace !== undefined) draft.value = ''
    if (active.value?.runId) void stop()
    workspace = path
    receiving = undefined
    historyLoaded = false
    clearing.value = false
    turns.value = []
    status.value = null
    error.value = ''
    refreshVersion++
    refreshing.value = false
    if (open.value) void refresh()
  }

  async function clearHistory(): Promise<boolean> {
    const api = getOptionalDesktopApi()?.copilot
    const source = workspace
    const version = refreshVersion
    if (!api || !source || busy.value || clearing.value || refreshing.value) return false
    clearing.value = true
    error.value = ''
    try {
      await api.clearHistory(source)
      if (version !== refreshVersion) return false
      turns.value = []
      return true
    } catch (cause) {
      if (version === refreshVersion) error.value = errorMessage(cause)
      return false
    } finally {
      if (workspace === source) clearing.value = false
    }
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
    adoption?: Pick<
      CopilotSendMessageRequest,
      'previewCandidateAdopt' | 'confirmedCandidateAdopt'
    >,
  ): Promise<void> {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || busy.value || refreshing.value || clearing.value || !prompt.trim()) return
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
      captures: [],
      actions: [],
      candidates: [],
      state: 'running',
    })
    const turn = turns.value[turns.value.length - 1]!
    const sourceWorkspace = workspace
    const request = { turn, events: [] as CopilotStreamEvent[] }
    receiving = request
    try {
      const { runId } = await api.sendMessage({
        prompt,
        history: adoption ? undefined : history,
        activeStep,
        ...adoption,
      })
      turn.runId = runId
      if (receiving !== request || workspace !== sourceWorkspace) {
        await api.abort(runId)
      } else {
        for (const event of request.events) reduce(event)
      }
    } catch (cause) {
      turn.state = 'error'
      turn.error = errorMessage(cause)
    } finally {
      if (receiving === request) receiving = undefined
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

  async function openCapture(
    capture: Pick<CopilotVisualCapture, 'id' | 'step'>,
    context: CopilotWindowContext | null,
  ): Promise<void> {
    const api = getOptionalDesktopApi()
    if (!api?.copilot || !context?.workspacePath || visualBusy.value) return
    visualBusy.value = capture.id
    error.value = ''
    const source = workspace
    try {
      const current = await api.copilot.getStatus()
      if (
        source !== workspace ||
        current.activeContext.workspacePath !== context.workspacePath
      )
        throw new Error('Open the workspace that produced this capture.')
      await api.chipViewer.open({
        projectPath: context.workspacePath,
        step: capture.step,
        mode: 'view',
      })
    } catch (cause) {
      if (source === workspace) error.value = errorMessage(cause)
    } finally {
      visualBusy.value = null
    }
  }

  async function applyRtlProposal(p: CopilotRtlDiffProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || p.status !== 'pending') return
    try {
      const result = await api.applyRtlProposal(p.id)
      p.status = result.ok ? 'applied' : 'conflict'
      if (!result.ok) p.conflictMessage = result.message
    } catch (cause) {
      error.value = errorMessage(cause)
    }
  }
  async function runFastcheck(p: CopilotRtlDiffProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api) return
    try {
      p.fastcheck = await api.runFastcheck(p.id)
    } catch (cause) {
      error.value = errorMessage(cause)
    }
  }
  async function applyMacroProposal(p: CopilotMacroPlacementProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || p.status !== 'pending' || p.validation.blockingCount) return
    try {
      await api.applyMacroProposal(p.id)
      p.status = 'applied'
    } catch (cause) {
      error.value = errorMessage(cause)
    }
  }
  async function confirmAdoptCandidate(
    candidate: CopilotCandidateCard,
    activeStep?: string | null,
  ): Promise<void> {
    if (!candidate.requiresConfirmation || candidate.adopted) return
    await sendMessage(`采用候选参数 ${candidate.candidateId}`, activeStep, {
      confirmedCandidateAdopt: {
        workspaceId: candidate.workspaceId,
        candidateId: candidate.candidateId,
        keys: candidate.keys ? [...candidate.keys] : undefined,
        expectedRevision: candidate.expectedRevision,
      },
    })
  }

  async function previewSweepCandidate(
    baselineWorkspaceId: string,
    candidate: CopilotSweepCandidate,
    context: CopilotWindowContext | null,
    activeStep?: string | null,
  ): Promise<void> {
    if (
      !sweepCandidateSucceeded(candidate) ||
      baselineWorkspaceId === candidate.workspaceId ||
      !context?.workspacePath ||
      context.workspacePath !== status.value?.activeContext.workspacePath ||
      baselineWorkspaceId !== status.value.activeContext.workspaceId ||
      status.value.config.mode !== 'byok' ||
      status.value.config.policy !== 'workspace-write'
    )
      return
    await sendMessage(`预览采纳 ${candidate.workspaceId}`, activeStep, {
      previewCandidateAdopt: {
        workspaceId: baselineWorkspaceId,
        candidateId: candidate.workspaceId,
      },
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
    clearing,
    busy,
    visualBusy,
    setWidth,
    connect,
    disconnect,
    refresh,
    setWorkspace,
    saveConfig,
    clearApiKey,
    clearHistory,
    sendMessage,
    stop,
    executeVisualAction,
    openCapture,
    applyRtlProposal,
    applyMacroProposal,
    runFastcheck,
    confirmAdoptCandidate,
    previewSweepCandidate,
  }
})
