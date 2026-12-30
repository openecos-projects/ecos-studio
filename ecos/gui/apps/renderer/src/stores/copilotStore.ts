import {
  DEFAULT_RESOLVED_AGENT_PRIORS,
  type AiExperienceMode,
  type AiActionSuggestion,
  type AiJobTrackerItemData,
  type ResolvedAgentPriors,
} from '@ecos/ai-core'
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
  CopilotThread,
  CopilotEccProposal,
  DesktopCopilotApi,
  CopilotSendMessageRequest,
  CopilotStatus,
  CopilotPriorsStatus,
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
  ppa?: import('@ecos-studio/shared').PpaSummary
  runId: string | null
  prompt: string
  text: string
  context: CopilotWindowContext | null
  traces: CopilotToolTrace[]
  captures: Array<Omit<CopilotVisualCapture, 'dataUrl'> & { dataUrl?: string }>
  actions: CopilotVisualAction[]
  projectConfigProposals?: CopilotEccProposal[]
  tuningLaunchProposals?: CopilotEccProposal[]
  suggestedActions?: AiActionSuggestion[]
  jobs?: AiJobTrackerItemData[]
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
  const launchedTuningId = ref<string>()
  const draft = ref('')
  const role = ref<'chat' | 'coding_repair'>('chat')
  const threads = ref<CopilotThread[]>([])
  function api() {
    const bridge = getOptionalDesktopApi()?.copilot
    if (!bridge) throw Error('Copilot unavailable')
    return bridge
  }
  async function discoverLocalModels() {
    const models = await api().discoverLocalModels()
    if (status.value) status.value.localModels = models
    return models
  }
  async function discoverLocalConfigs() {
    const configs = await api().discoverLocalConfigs()
    if (status.value) status.value.localConfigs = configs
    return configs
  }
  async function pickLocalConfigFile() {
    return api().pickLocalConfigFile()
  }
  async function importLocalConfig(
    input: import('@ecos-studio/shared').ImportLocalConfigInput,
  ) {
    const config = await api().importLocalConfig(input)
    if (status.value) {
      status.value = {
        ...status.value,
        config,
        capabilities: undefined,
        hints: undefined,
      }
      if (!config.roleBindings?.coding_repair) role.value = 'chat'
    }
    await refresh()
    return config
  }
  async function probeCapabilities(input?: CopilotConfigSaveInput) {
    const result = await api().probeCapabilities(input)
    const c = status.value?.config
    if (
      status.value &&
      (!input ||
        (c &&
          c.baseUrl === input.baseUrl &&
          c.byokProvider === input.byokProvider &&
          c.model === input.model &&
          c.egressPolicy === input.egressPolicy &&
          c.roleBindings?.chat === input.roleBindings?.chat))
    ) {
      status.value.capabilities = result.capabilities
      status.value.hints = result.hints
    }
    return result
  }
  async function changeThread(action: (api: DesktopCopilotApi) => Promise<unknown>) {
    if (busy.value || refreshing.value || clearing.value || resolvingProposal.value)
      return
    const source = workspace
    clearing.value = true
    try {
      await action(api())
      if (source !== workspace) return
      draft.value = ''
      turns.value = []
      historyLoaded = false
      await refresh()
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally {
      if (workspace === source) clearing.value = false
    }
  }
  const resolvingProposal = ref(false)
  async function resolveProposal(
    p: CopilotEccProposal,
    method:
      | 'confirmProjectConfigProposal'
      | 'confirmTuningLaunchProposal'
      | 'dismissProposal',
  ) {
    if (p.status !== 'pending' || busy.value || resolvingProposal.value || clearing.value)
      return
    resolvingProposal.value = true
    const source = workspace
    error.value = ''
    try {
      const sessionId = await api()[method](p.id)
      if (method === 'confirmTuningLaunchProposal' && sessionId && source === workspace)
        launchedTuningId.value = sessionId
      p.status = method === 'dismissProposal' ? 'dismissed' : 'applied'
    } catch (cause) {
      if (source === workspace) error.value = errorMessage(cause)
    } finally {
      resolvingProposal.value = false
    }
  }
  async function setSessionApiKey(key: string, endpoint?: string) {
    const config = await api().setSessionApiKey(key, endpoint)
    if (status.value) status.value.config = config
  }
  async function clearSessionApiKey() {
    const config = await api().clearSessionApiKey()
    if (status.value) status.value.config = config
  }

  const diagnosisStatus = ref<CopilotPriorsStatus>()
  const experienceMode = computed(
    () =>
      status.value?.config.experienceMode ??
      diagnosisStatus.value?.experienceMode ??
      'beginner',
  )
  const priors = computed<ResolvedAgentPriors>(() => {
    const current = status.value?.priorsStatus ?? diagnosisStatus.value
    const defaults = DEFAULT_RESOLVED_AGENT_PRIORS
    if (!current?.active || !current.diagnosis) return defaults
    const { hints, stdUtGuard, sampleCount } = current.diagnosis
    return {
      ...defaults,
      ...current,
      playbookHints: { ...defaults.playbookHints, ...hints },
      preRoutePruneGates: { ...defaults.preRoutePruneGates, stdUtGuard, sampleCount },
    }
  })
  async function loadDiagnosisPriors() {
    const version = refreshVersion
    try {
      const next = await getOptionalDesktopApi()?.copilot?.getPriorsStatus?.()
      if (version !== refreshVersion) return
      diagnosisStatus.value = next
      if (status.value && next) status.value.priorsStatus = next
    } catch {
      // Offline triage still works with the kit defaults.
      if (version === refreshVersion) diagnosisStatus.value = undefined
    }
  }
  const switchingMode = ref(false)
  async function setExperienceMode(mode: AiExperienceMode) {
    if (!status.value || switchingMode.value || mode === experienceMode.value) return
    const current = status.value
    switchingMode.value = true
    try {
      const saved = await api().saveConfig({ experienceMode: mode })
      if (current === status.value) current.config.experienceMode = saved.experienceMode
    } catch (cause) {
      if (current === status.value) error.value = errorMessage(cause)
    } finally {
      switchingMode.value = false
    }
  }

  const showConfig = ref(false)
  const settingsView = ref<'simple' | 'advanced'>('simple')
  function openSettings(view?: 'simple' | 'advanced') {
    if (view) settingsView.value = view
    showConfig.value = true
  }
  function closeSettings() {
    showConfig.value = false
  }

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
  const agentReady = computed(() => {
    const agent = status.value?.eccMcp
    return (
      agent?.availability === 'ready' && agent.prerequisitesReady && agent.mcpSupported
    )
  })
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
      case 'ppa.estimate':
        turn.ppa = event.estimate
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
      case 'project_config.proposal':
        ;(turn.projectConfigProposals ??= []).push(event.proposal)
        break
      case 'tuning_launch.proposal':
        ;(turn.tuningLaunchProposals ??= []).push(event.proposal)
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
        if (event.type === 'turn.error') {
          turn.error = event.message
          if (event.missingPrerequisites) void refresh()
        }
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
        const [previous, list] = await Promise.all([
          api.getHistory(workspace),
          api.listThreads?.(),
        ])
        if (version === refreshVersion) threads.value = list ?? []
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
    threads.value = []
    receiving = undefined
    historyLoaded = false
    clearing.value = false
    turns.value = []
    status.value = null
    diagnosisStatus.value = undefined
    error.value = ''
    refreshVersion++
    refreshing.value = false
    if (open.value) void refresh()
  }

  async function clearHistory(): Promise<boolean> {
    const api = getOptionalDesktopApi()?.copilot
    const source = workspace
    const version = refreshVersion
    if (
      !api ||
      !source ||
      busy.value ||
      clearing.value ||
      refreshing.value ||
      resolvingProposal.value
    )
      return false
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
    if (status.value) {
      status.value.config = config
      if (!config.roleBindings?.coding_repair) role.value = 'chat'
      await refresh()
    } else await refresh()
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
    if (
      !api ||
      !agentReady.value ||
      busy.value ||
      refreshing.value ||
      clearing.value ||
      !prompt.trim()
    )
      return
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
        ...(role.value === 'coding_repair' ? { role: role.value } : {}),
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
      if (
        current.activeContext.workspacePath !== context.workspacePath ||
        (workspace && workspace !== context.workspacePath)
      )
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

  const pendingProposalActions = new Set<string>()
  async function runProposalAction(key: string, action: () => Promise<void>) {
    if (pendingProposalActions.has(key)) return
    const source = workspace
    pendingProposalActions.add(key)
    try {
      await action()
    } catch (cause) {
      if (source === workspace) error.value = errorMessage(cause)
    } finally {
      pendingProposalActions.delete(key)
    }
  }

  async function applyRtlProposal(p: CopilotRtlDiffProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || p.status !== 'pending') return
    await runProposalAction(`rtl:${p.id}`, async () => {
      const result = await api.applyRtlProposal(p.id)
      p.status = result.ok ? 'applied' : 'conflict'
      if (!result.ok) p.conflictMessage = result.message
    })
  }
  async function runFastcheck(p: CopilotRtlDiffProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api) return
    await runProposalAction(`fastcheck:${p.id}`, async () => {
      p.fastcheck = await api.runFastcheck(p.id)
    })
  }
  async function applyMacroProposal(p: CopilotMacroPlacementProposal) {
    const api = getOptionalDesktopApi()?.copilot
    if (!api || p.status !== 'pending' || p.validation.blockingCount) return
    await runProposalAction(`macro:${p.id}`, async () => {
      await api.applyMacroProposal(p.id)
      p.status = 'applied'
    })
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
    launchedTuningId,
    draft,
    openWithPrompt,
    settingsView,
    openSettings,
    closeSettings,
    showConfig,
    role,
    threads,
    discoverLocalModels,
    discoverLocalConfigs,
    pickLocalConfigFile,
    importLocalConfig,
    diagnoseAiProvider: (input: CopilotConfigSaveInput) =>
      api().diagnoseAiProvider(input),
    probeCapabilities,
    setSessionApiKey,
    clearSessionApiKey,
    fetchModels: (input?: CopilotConfigSaveInput) => api().fetchModels(input),
    listThreads: () => api().listThreads(),
    createThread: (title?: string) => changeThread((a) => a.createThread(title)),
    selectThread: (id: string) => changeThread((a) => a.selectThread(id)),
    deleteThread: (id: string) => changeThread((a) => a.deleteThread(id)),
    priors,
    experienceMode,
    switchingMode,
    setExperienceMode,
    loadDiagnosisPriors,
    resolvingProposal,
    confirmProjectConfigProposal: (p: CopilotEccProposal) =>
      resolveProposal(p, 'confirmProjectConfigProposal'),
    confirmTuningLaunchProposal: (p: CopilotEccProposal) =>
      resolveProposal(p, 'confirmTuningLaunchProposal'),
    dismissProposal: (p: CopilotEccProposal) => resolveProposal(p, 'dismissProposal'),
    focusLayoutTarget: (...args: Parameters<DesktopCopilotApi['focusLayoutTarget']>) =>
      api().focusLayoutTarget(...args),
    getPriorsStatus: () => api().getPriorsStatus(),
    width,
    status,
    turns,
    error,
    refreshing,
    clearing,
    busy,
    agentReady,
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
