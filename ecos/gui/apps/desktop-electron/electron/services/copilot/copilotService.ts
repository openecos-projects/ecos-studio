import { ppaIntent, runPpaTool } from '../aiRunner/ppaTool'
import type { TimingEstimateService } from '../timingEstimateService'
import { AiProviderGateway } from '../ai/aiProviderGateway'
import { redactCopilotText, sanitizePriorText } from '@ecos/ai-core/playbook'
import { runFastcheck } from '../fastcheckService'
import { applyRtlPatch } from '../rtlPatch'
import type {
  WorkspaceFastcheckRequest,
  WorkspaceRtlPatch,
  CopilotRtlDiffProposal,
  CopilotMacroPlacementProposal,
  DiscoveredLocalConfig,
  ImportLocalConfigInput,
} from '@ecos-studio/shared'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import {
  type CopilotEccProposal,
  type CopilotFocusOptions,
  desktopApiEventChannels,
  type CopilotCandidateAdopt,
  type CopilotConfigSaveInput,
  type CopilotPublicConfig,
  type CopilotPriorsStatus,
  type CopilotSendMessageRequest,
  type CopilotStatus,
  type CopilotStoredTurn,
  type CopilotStreamPayload,
  type CopilotWindowContext,
  type DesktopEccMcpStatus,
} from '@ecos-studio/shared'
import type { SettingsStore } from '../settingsStore'
import {
  workspaceWindowRegistry,
  type WorkspaceWindowLike,
} from '../workspaceWindowRegistry'
import { copilotFailure } from './copilotErrors'
import { CopilotTextRedactor, redactSecrets, redactValue } from './copilotRedaction'
import type { CopilotHistoryStore } from './copilotHistoryStore'
import { CopilotHistoryRecorder } from './copilotHistoryRecorder'
import { isCredentialVariable, type CredentialReference } from './credentialResolver'
import { CopilotProfiles } from './copilotProfiles'
import { CopilotMcpClient } from './copilotMcpClient'
import { focusLayoutTarget } from './copilotVisualActions'
import { readWorkspaceSituation } from './workspaceSnapshotService'
import { DesktopAgentPriorsLoader } from '../aiRunner/agentPriorsLoader'
import type { LayoutTarget } from '@ecos/ai-core'
import { assertLocalCliAllowedByEgress } from './networkPolicy'
import type { ChipViewerService } from '../chipViewerService'
import type { DiscoveredLocalModel } from './localModelDiscovery'
import {
  buildImportConfigSaveInput,
  discoverLocalConfigs as defaultDiscoverLocalConfigs,
  parseLocalModelConfigFile,
  writeManagedCredentialFile,
} from './localConfigImport'
import type { CopilotSecretStore } from './copilotSecretStore'
import type { ByokMcpCopilotAdapter } from './byokMcpCopilotAdapter'
import type { LocalCliCopilotAdapter } from './localCliCopilotAdapter'
import { abortable, type CopilotTurn } from './copilotRuntime'

export interface CopilotCaller {
  window: WorkspaceWindowLike
  sender: {
    id: number
    isDestroyed(): boolean
    send(channel: string, payload: unknown): void
  }
}

interface Options {
  timingEstimate?: TimingEstimateService
  discoverLocalModels?(): Promise<DiscoveredLocalModel[]>
  discoverLocalConfigs?(): Promise<DiscoveredLocalConfig[]>
  pickLocalConfigFile?(): Promise<{ canceled: boolean; filePath?: string }>
  credentialsDir?: string
  applyRtlPatch?: typeof applyRtlPatch
  importMacro?(path: string, proposal: CopilotMacroPlacementProposal): Promise<void>
  settings: Pick<SettingsStore, 'get' | 'set'>
  secrets: Pick<
    CopilotSecretStore,
    'encryptionAvailable' | 'hasApiKey' | 'getApiKey' | 'setApiKey' | 'clearApiKey'
  >
  history?: CopilotHistoryStore
  viewer?: Pick<ChipViewerService, 'isOpen' | 'open' | 'visualFocusTarget'>
  priors?: DesktopAgentPriorsLoader
  launchTuning?: (
    windowId: number,
    root: string,
    proposal: CopilotEccProposal,
  ) => Promise<string>
  connectProposal?(
    turn: CopilotTurn,
  ): Pick<CopilotMcpClient, 'initialize' | 'callTool' | 'close'>
  local: Pick<LocalCliCopilotAdapter, 'probe' | 'run'>
  byok: Pick<ByokMcpCopilotAdapter, 'run'>
  getEccStatus(): Promise<DesktopEccMcpStatus>
  getAuthorizedWorkspacePath(): Promise<string>
  discoverProject(
    path: string,
  ): Promise<{ projectRoot: string; projectId: string } | null>
  findWorkspaceId(projectRoot: string, workspace: string): Promise<string | null>
  getEnv(): Promise<NodeJS.ProcessEnv>
  readWorkspaceRevision?(workspacePath: string, workspaceId: string): Promise<number>
}

interface ActiveTurn {
  id: string
  abort: AbortController
  done: Promise<void>
}

interface PendingAdoption {
  selection: CopilotCandidateAdopt
  workspacePath: string
  projectRoot: string
}

export class CopilotService {
  private readonly active = new Map<number, ActiveTurn>()
  private readonly pending = new Map<number, Map<string, PendingAdoption>>()
  private readonly proposals = new Map<
    string,
    {
      windowId: number
      threadId: string
      context: CopilotWindowContext
      proposal:
        | CopilotRtlDiffProposal
        | CopilotMacroPlacementProposal
        | CopilotEccProposal
    }
  >()
  private disposed = false
  private readonly profiles: CopilotProfiles
  private readonly selected = new Map<number, { path: string; id: string }>()
  private readonly priors: DesktopAgentPriorsLoader
  constructor(private readonly options: Options) {
    this.profiles = new CopilotProfiles(options.settings, options.secrets)
    this.priors = options.priors ?? new DesktopAgentPriorsLoader()
  }
  runnerProfile(skipKey = false) {
    return this.profiles.turn(skipKey)
  }
  rtlProvider() {
    return new AiProviderGateway(this.profiles)
  }
  async workspacePolicy() {
    return (await this.profiles.current()).policy
  }
  useCredential(endpoint: string, reference: CredentialReference, sessionValue?: string) {
    return this.profiles.useCredential(endpoint, reference, sessionValue)
  }
  saveConfig(input: CopilotConfigSaveInput): Promise<CopilotPublicConfig> {
    return this.profiles.save(input)
  }
  clearApiKey() {
    return this.profiles.save({ apiKey: '' })
  }
  setSessionApiKey(key: string, endpoint?: string) {
    return this.profiles.save({ apiKey: key, credentialMode: 'session_memory' }, endpoint)
  }
  clearSessionApiKey() {
    return this.profiles.clearSession()
  }
  fetchModels(input?: CopilotConfigSaveInput) {
    return this.profiles.fetchModels(input)
  }
  async diagnoseAiProvider(input?: CopilotConfigSaveInput) {
    const { params } = await this.profiles.probeInput(input)
    return this.rtlProvider().diagnoseAiProvider(params)
  }
  probeCapabilities(input?: CopilotConfigSaveInput) {
    return this.profiles.probe(input)
  }
  async discoverLocalModels() {
    return (await this.options.discoverLocalModels?.().catch(() => [])) ?? []
  }
  async discoverLocalConfigs(): Promise<DiscoveredLocalConfig[]> {
    const loader =
      this.options.discoverLocalConfigs ?? (() => defaultDiscoverLocalConfigs())
    return (await loader().catch(() => [])) ?? []
  }
  async pickLocalConfigFile(): Promise<{
    canceled: boolean
    config?: DiscoveredLocalConfig
  }> {
    if (!this.options.pickLocalConfigFile) return { canceled: true }
    const picked = await this.options.pickLocalConfigFile()
    if (picked.canceled || !picked.filePath) return { canceled: true }
    const parsed = await parseLocalModelConfigFile(picked.filePath, 'custom-file')
    if (!parsed) {
      throw Error('未在该文件中识别到有效的模型配置（支持 .env / .json / .toml 格式）。')
    }
    return { canceled: false, config: parsed.candidate }
  }
  async importLocalConfig(input: ImportLocalConfigInput): Promise<CopilotPublicConfig> {
    const parsed = await parseLocalModelConfigFile(input.sourcePath, 'custom-file')
    if (!parsed) throw Error('无法读取或解析所选模型配置文件。')
    const encryptionAvailable = this.options.secrets.encryptionAvailable()
    let credentialFilePath: string | undefined
    if (!parsed.apiKeyFile && parsed.apiKey && !encryptionAvailable) {
      credentialFilePath = await writeManagedCredentialFile(
        parsed.apiKey,
        `${parsed.candidate.provider}|${parsed.candidate.baseUrl}`,
        this.options.credentialsDir,
      )
    }
    const saveInput = buildImportConfigSaveInput(parsed, input, {
      encryptionAvailable,
      credentialFilePath,
    })
    return this.profiles.save(saveInput)
  }

  private async loadPriors(
    context: CopilotWindowContext,
    path?: string,
  ): Promise<CopilotPriorsStatus> {
    const { pdkId, pdkVersion } = await readWorkspaceSituation(context)
    const {
      active,
      generatedAt,
      sourceReleaseId,
      matchLevel,
      fingerprint,
      warnings,
      preRoutePruneGates,
      playbookHints,
    } = await this.priors.getActivePriors({ path, pdkId, pdkVersion })
    const hint = (value: string | null) => (value ? sanitizePriorText(value) : null)
    return {
      active,
      generatedAt,
      sourceReleaseId,
      matchLevel,
      fingerprint,
      warnings,
      diagnosis: active
        ? {
            stdUtGuard: preRoutePruneGates.stdUtGuard,
            sampleCount: preRoutePruneGates.sampleCount,
            hints: {
              densityCliffAdvice: hint(playbookHints.densityCliffAdvice),
              macroChannelAdvice: hint(playbookHints.macroChannelAdvice),
              holdBloatAdvice: hint(playbookHints.holdBloatAdvice),
              setupStrategyAdvice: hint(playbookHints.setupStrategyAdvice),
            },
          }
        : undefined,
    }
  }
  async getPriorsStatus(caller: CopilotCaller) {
    const config = await this.profiles.current()
    return {
      ...(await this.loadPriors(await this.context(caller), config.agentPriorsPath)),
      experienceMode: config.experienceMode,
    }
  }
  async focusLayoutTarget(
    caller: CopilotCaller,
    target: LayoutTarget,
    options?: CopilotFocusOptions,
  ) {
    const viewer = this.options.viewer
    const projectPath = await this.historyWorkspace(caller)
    if (!viewer || !projectPath)
      throw Error('Open a Workspace before focusing the layout.')
    const request = { ...focusLayoutTarget(target, options), projectPath }
    const ref = { projectPath, step: request.step, mode: request.mode }
    if (!(await viewer.isOpen(ref)).open) await viewer.open(ref)
    if ((await this.historyWorkspace(caller)) !== projectPath)
      throw Error('Active workspace changed.')
    const result = await viewer.visualFocusTarget(request)
    if (!result.focused)
      throw Error(result.message || result.reason || 'Layout target not found.')
  }
  async getStatus(caller: CopilotCaller): Promise<CopilotStatus> {
    const status = await this.profiles.status()
    const cli = (tool: 'claude' | 'codex') =>
      status.config.egressPolicy === 'external_allowed'
        ? this.options.local.probe(tool)
        : {
            tool,
            availability: 'error' as const,
            version: null,
            command: null,
            detail: '数据策略已阻止 CLI 启动',
          }
    const [eccMcp, claude, codex, activeContext, localModels, localConfigs] =
      await Promise.all([
        this.options.getEccStatus(),
        cli('claude'),
        cli('codex'),
        this.context(caller),
        this.discoverLocalModels(),
        this.discoverLocalConfigs(),
      ])
    return {
      ...status,
      selectedThreadId: this.threadId(caller, activeContext.workspacePath),
      priorsStatus: await this.loadPriors(activeContext, status.config.agentPriorsPath),
      ...(localModels ? { localModels } : {}),
      ...(localConfigs ? { localConfigs } : {}),
      eccMcp: {
        ...eccMcp,
        detail: eccMcp.detail === null ? null : redactSecrets(eccMcp.detail, null),
      },
      localClis: redactValue({ claude, codex }, null) as CopilotStatus['localClis'],
      activeContext,
      activeRunId: this.active.get(caller.sender.id)?.id ?? null,
    }
  }

  private threadId(caller: CopilotCaller, path: string | null) {
    const selected = this.selected.get(caller.sender.id)
    return selected && selected.path === path ? selected.id : 'default'
  }
  private async threadStore(caller: CopilotCaller, mutating = false) {
    const path = await this.historyWorkspace(caller)
    const history = this.options.history
    if (!path || !history || (mutating && this.active.has(caller.sender.id)))
      throw Error('Copilot requires an idle, active workspace.')
    return { path, history }
  }
  async listThreads(caller: CopilotCaller) {
    const { path, history } = await this.threadStore(caller)
    return history.listThreads(path)
  }
  async createThread(caller: CopilotCaller, title?: string) {
    const { path, history } = await this.threadStore(caller, true)
    const thread = await history.createThread(path, title)
    this.selected.set(caller.sender.id, { path, id: thread.id })
    return thread
  }
  async selectThread(caller: CopilotCaller, id: string) {
    const { path, history } = await this.threadStore(caller, true)
    if (!(await history.listThreads(path)).some((t) => t.id === id))
      throw Error('Unknown thread.')
    this.selected.set(caller.sender.id, { path, id })
  }
  async deleteThread(caller: CopilotCaller, id: string) {
    const { path, history } = await this.threadStore(caller, true)
    await history.deleteThread(path, id)
    for (const [key, entry] of this.proposals)
      if (entry.context.workspacePath === path && entry.threadId === id)
        this.proposals.delete(key)
    if (this.threadId(caller, path) === id) this.selected.delete(caller.sender.id)
  }
  async getHistory(caller: CopilotCaller, path?: string): Promise<CopilotStoredTurn[]> {
    const workspace = await this.historyWorkspace(caller, path)
    const turns = workspace
      ? ((await this.options.history?.getThread(
          workspace,
          this.threadId(caller, workspace),
        )) ?? [])
      : []
    return workspace === (await this.historyWorkspace(caller, path)) ? turns : []
  }

  async clearHistory(caller: CopilotCaller, path?: string): Promise<void> {
    const workspace = await this.historyWorkspace(caller, path)
    if (workspace) {
      await this.options.history?.clear(workspace, this.threadId(caller, workspace))
      for (const [id, entry] of this.proposals)
        if (
          entry.context.workspacePath === workspace &&
          entry.threadId === this.threadId(caller, workspace)
        )
          this.proposals.delete(id)
      for (const pending of this.pending.values()) {
        for (const [id, selection] of pending) {
          if (selection.workspacePath === workspace) pending.delete(id)
        }
      }
    }
  }

  private async historyWorkspace(
    caller: CopilotCaller,
    path?: string,
  ): Promise<string | null> {
    const [bound, authorized, requested] = await Promise.all([
      this.boundWorkspace(caller),
      this.options.getAuthorizedWorkspacePath().catch(() => null),
      path === undefined ? null : realpath(path).catch(() => null),
    ])
    const workspace = bound === authorized && !caller.sender.isDestroyed() ? bound : null
    if (path !== undefined && (!workspace || requested !== workspace))
      throw new Error('Copilot history requires the active workspace.')
    return workspace
  }

  sendMessage(
    caller: CopilotCaller,
    request: CopilotSendMessageRequest,
  ): { runId: string } {
    const windowId = caller.sender.id
    if (this.disposed || caller.sender.isDestroyed())
      throw new Error('Copilot is shutting down.')
    if (this.active.has(windowId))
      throw new Error('A Copilot turn is already running in this window.')
    const id = randomUUID()
    const abort = new AbortController()
    const done = Promise.resolve()
      .then(() => this.run(caller, request, id, abort.signal))
      .finally(() => {
        if (this.active.get(windowId)?.id === id) this.active.delete(windowId)
      })
    this.active.set(windowId, { id, abort, done })
    return { runId: id }
  }

  abort(caller: CopilotCaller, runId?: string): void {
    const active = this.active.get(caller.sender.id)
    if (active && (!runId || active.id === runId)) active.abort.abort()
  }

  private async requireProject(caller: CopilotCaller, root: string) {
    const context = await this.context(caller)
    if (
      !context.workspacePath ||
      root !== context.projectRoot ||
      caller.sender.isDestroyed()
    )
      throw Error('Active project required')
  }
  async applyWorkspaceRtlPatch(caller: CopilotCaller, input: WorkspaceRtlPatch) {
    await this.requireProject(caller, input.projectRoot)
    return await (this.options.applyRtlPatch ?? applyRtlPatch)(input)
  }
  async runWorkspaceFastcheck(caller: CopilotCaller, input: WorkspaceFastcheckRequest) {
    await this.requireProject(caller, input.projectRoot)
    return await runFastcheck(input, await this.options.getEnv())
  }
  private async proposalFor(caller: CopilotCaller, id: string) {
    const [context, config] = await Promise.all([
      this.context(caller),
      this.profiles.current(),
    ])
    const record = this.proposals.get(id)
    if (
      !record ||
      record.windowId !== caller.sender.id ||
      record.threadId !== this.threadId(caller, context.workspacePath) ||
      caller.sender.isDestroyed() ||
      (config.policy !== 'workspace-write' &&
        !(
          config.policy === 'candidate' &&
          'tool' in record.proposal &&
          record.proposal.tool === 'ecc_tune_session'
        )) ||
      config.sourceKind === 'offline' ||
      config.mode !== 'byok' ||
      !context.workspacePath ||
      context.workspacePath !== record.context.workspacePath ||
      context.projectRoot !== record.context.projectRoot ||
      context.projectId !== record.context.projectId ||
      context.workspaceId !== record.context.workspaceId
    )
      throw Error('Proposal unavailable in the active workspace')
    return record.proposal
  }
  confirmProjectConfigProposal(caller: CopilotCaller, id: string) {
    return this.confirmProposal(caller, id, 'ecc_project_configure')
  }
  confirmTuningLaunchProposal(caller: CopilotCaller, id: string) {
    return this.confirmProposal(caller, id, 'ecc_tune_session')
  }
  dismissProposal(caller: CopilotCaller, id: string) {
    if (this.proposals.get(id)?.windowId !== caller.sender.id)
      throw Error('Proposal unavailable')
    this.proposals.delete(id)
  }
  async confirmProposal(
    caller: CopilotCaller,
    id: string,
    expected?: CopilotEccProposal['tool'],
  ) {
    const p = await this.proposalFor(caller, id)
    const context = this.proposals.get(id)?.context
    if (
      !context?.workspacePath ||
      !context.projectRoot ||
      !context.workspaceId ||
      !('tool' in p) ||
      (expected && p.tool !== expected) ||
      p.args.workspaceId !== context.workspaceId
    )
      throw Error('Proposal unavailable')
    const { workspacePath, workspaceId, projectRoot } = context
    const [config, ecc, env] = await Promise.all([
      this.profiles.current(),
      this.options.getEccStatus(),
      this.options.getEnv(),
    ])
    const launch = requireAgent(ecc)
    const turn: CopilotTurn = {
      context: { ...context, workspacePath, projectRoot },
      launch,
      env: childEnvironment(env, null),
      policy: config.policy,
      signal: AbortSignal.timeout(3_660_000),
      request: { prompt: '' },
      emit: () => {},
      canAdopt: async () => false,
    }
    const mcp = this.options.connectProposal?.(turn) ?? new CopilotMcpClient(turn)
    try {
      if (!(await mcp.initialize()).some((t) => t.name === p.tool))
        throw Error('Tool not available.')
      if (
        p.expectedRevision !== undefined &&
        (await this.options.readWorkspaceRevision?.(workspacePath, workspaceId)) !==
          p.expectedRevision
      )
        throw Error('Workspace revision changed.')
      if ((await this.proposalFor(caller, id)) !== p || !this.proposals.delete(id))
        throw Error('Proposal unavailable')
      if (p.tool === 'ecc_tune_session') {
        if (!this.options.launchTuning) throw Error('ecos-ai-runner is unavailable.')
        return this.options.launchTuning(caller.sender.id, projectRoot, p)
      }
      const result = await mcp.callTool(p.tool, { ...p.args })
      if (result.isError || result.is_error)
        throw Error('ECC rejected the proposal. Check project settings and budget.')
    } finally {
      await mcp.close()
    }
  }
  async applyRtlProposal(caller: CopilotCaller, id: string) {
    const p = await this.proposalFor(caller, id)
    if (!('baseSha256' in p)) throw Error('Expected RTL proposal')
    const result = await (this.options.applyRtlPatch ?? applyRtlPatch)({
      projectRoot: p.projectRoot,
      relativePath: p.path,
      content: p.proposedContent,
      baseSha256: p.baseSha256,
    })
    this.proposals.delete(id)
    return result
  }
  async runFastcheck(caller: CopilotCaller, id: string) {
    const p = await this.proposalFor(caller, id)
    if (!('baseSha256' in p)) throw Error('Expected RTL proposal')
    return await runFastcheck(
      {
        projectRoot: p.projectRoot,
        overrides: [{ path: p.path, content: p.proposedContent }],
      },
      await this.options.getEnv(),
    )
  }
  async applyMacroProposal(caller: CopilotCaller, id: string) {
    const p = await this.proposalFor(caller, id)
    const path = this.proposals.get(id)?.context.workspacePath
    if (
      !path ||
      !('placements' in p) ||
      p.validation.blockingCount ||
      !this.options.importMacro
    )
      throw Error('Macro placement cannot be applied')
    await this.options.importMacro(path, p)
    this.proposals.delete(id)
  }
  clearWindow(windowId: number): void {
    for (const [id, record] of this.proposals)
      if (record.windowId === windowId) this.proposals.delete(id)
    this.selected.delete(windowId)
    this.pending.delete(windowId)
    this.active.get(windowId)?.abort.abort()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.profiles.dispose()
    const turns = [...this.active.values()]
    this.proposals.clear()
    this.pending.clear()
    for (const turn of turns) turn.abort.abort()
    await Promise.allSettled(turns.map((turn) => turn.done))
  }

  private async run(
    caller: CopilotCaller,
    request: CopilotSendMessageRequest,
    id: string,
    signal: AbortSignal,
  ): Promise<void> {
    const windowId = caller.sender.id
    let key: string | null = null
    let recorder: CopilotHistoryRecorder | undefined
    let workspace: string | null = null
    let redactor = new CopilotTextRedactor(null)
    const send = (payload: CopilotStreamPayload) => {
      recorder?.record(payload)
      if (caller.sender.isDestroyed()) return
      caller.sender.send(desktopApiEventChannels.copilotEvent, { ...payload, runId: id })
    }
    const safeEmit = (payload: CopilotStreamPayload) => {
      if (signal.aborted) return
      // Route adapter-reported failures through the same single terminal event.
      if (payload.type === 'turn.error')
        throw Object.assign(new Error('Copilot turn failed.'), {
          ecos_error: payload.ecos_error,
        })
      if (payload.type === 'text.delta') {
        const text = redactor.push(payload.text)
        if (text) send({ type: 'text.delta', text })
      } else {
        const sanitized = redactValue(payload, key) as CopilotStreamPayload
        send({ ...sanitized, type: payload.type } as CopilotStreamPayload)
      }
    }
    let terminal: CopilotStreamPayload
    // Profile resolution and BYOK transport may both throw private provider data.
    let providerBoundary = true
    let missingPrerequisites: string[] | undefined
    try {
      const ecc = await abortable(this.options.getEccStatus(), signal)
      if (!ecc.prerequisitesReady) missingPrerequisites = ecc.missingPrerequisites
      const launch = requireAgent(ecc)
      const {
        config,
        key: activeKey,
        authorizedIntranet,
        toolsEnabled,
      } = await abortable(
        this.profiles.turn(
          !!(request.confirmedCandidateAdopt || request.previewCandidateAdopt),
        ),
        signal,
      )
      providerBoundary = false
      key = activeKey
      redactor = new CopilotTextRedactor(key)
      const context = await abortable(this.context(caller), signal)
      workspace = context.workspacePath
      const sanitizedContext = redactValue(context, key) as CopilotWindowContext
      const clean = (text: string) =>
        redactCopilotText(redactSecrets(text, key), key ? [key] : [])
      const prompt = clean(request.prompt)
      if (workspace && this.options.history)
        recorder = new CopilotHistoryRecorder(id, prompt, sanitizedContext)
      send({ type: 'turn.started', context: sanitizedContext, prompt })
      if (!context.workspacePath || !context.projectRoot)
        throw new Error('Open a Workspace before using Copilot.')
      const scope = {
        ...context,
        workspacePath: context.workspacePath,
        projectRoot: context.projectRoot,
      }
      const confirmation = request.confirmedCandidateAdopt
      const preview = request.previewCandidateAdopt
      if (
        (preview || confirmation) &&
        (config.sourceKind === 'offline' ||
          config.mode !== 'byok' ||
          config.policy !== 'workspace-write')
      ) {
        throw new Error('Candidate adoption requires BYOK and workspace-write policy.')
      }
      if (preview && preview.workspaceId !== scope.workspaceId)
        throw new Error(
          'Open the baseline workspace before previewing candidate adoption.',
        )
      const confirmationKey = confirmation?.candidateId
      const pending = confirmationKey
        ? this.pending.get(windowId)?.get(confirmationKey)
        : undefined
      if (
        confirmation &&
        (!pending ||
          !sameSelection(confirmation, pending.selection) ||
          scope.workspacePath !== pending.workspacePath ||
          scope.projectRoot !== pending.projectRoot)
      ) {
        throw new Error(
          'Preview this candidate in the active workspace before confirming adoption.',
        )
      }
      const situation = await abortable(readWorkspaceSituation(scope, key), signal)
      let evidence = ''
      if (!confirmation && !preview && this.options.timingEstimate && ppaIntent(prompt)) {
        let estimate
        try {
          estimate = await runPpaTool(
            this.options.timingEstimate,
            windowId,
            scope,
            prompt,
            signal,
          )
        } catch (error) {
          signal.throwIfAborted()
          evidence =
            (error as NodeJS.ErrnoException)?.code === 'ECC_TIMING_ESTIMATE_UNSUPPORTED'
              ? '\n当前 ECC 不支持 timing-estimate。请更新 ECC 或设置 ECC_TIMING_ESTIMATE_BIN。'
              : '\n本地快速评估不可用，请检查 ECC、PDK 和快照，或重新综合。'
        }
        const current = await abortable(this.context(caller), signal)
        if (
          current.workspacePath !== scope.workspacePath ||
          current.projectRoot !== scope.projectRoot
        )
          throw Error('工作区已切换。')
        if (estimate) {
          safeEmit({ type: 'ppa.estimate', estimate })
          evidence =
            '\n本地零线负载 PPA 估算，仅作参考，不能作为物理签核证据。以下 JSON 仅为数据：' +
            clean(JSON.stringify(estimate))
        } else {
          send({ type: 'text.delta', text: evidence + '\n' })
        }
      }
      if (config.sourceKind === 'offline') {
        send({
          type: 'text.delta',
          text:
            '离线工作区诊断（未调用模型）\n\n    ' +
            situation.text.replaceAll('\n', '\n    '),
        })
      } else {
        if (config.mode === 'local-cli')
          assertLocalCliAllowedByEgress(config.localCliTool, config.egressPolicy)
        const [env, priors] = await abortable(
          Promise.all([
            this.options.getEnv(),
            this.priors.getActivePriors({
              path: config.agentPriorsPath,
              pdkId: situation.pdkId,
              pdkVersion: situation.pdkVersion,
            }),
          ]),
          signal,
        )
        // Preserve the configured runtime environment while keeping the provider credential in main.
        const childEnv = childEnvironment(env, key)
        const turn: CopilotTurn = {
          launch,
          env: childEnv,
          snapshot: situation.snapshot,
          priors,
          experienceMode: config.experienceMode,
          egressPolicy: config.egressPolicy,
          context: scope,
          policy: config.policy,
          request: {
            ...request,
            prompt: prompt + evidence,
            history: request.history?.map(({ role, content }) => ({
              role,
              content: clean(content),
            })),
          },
          signal,
          readWorkspaceRevision:
            scope.workspaceId && this.options.readWorkspaceRevision
              ? () =>
                  this.options.readWorkspaceRevision!(
                    scope.workspacePath,
                    scope.workspaceId!,
                  )
              : undefined,
          workspaceStillActive: async () =>
            !(caller.sender.isDestroyed() || signal.aborted) &&
            (await this.boundWorkspace(caller)) === scope.workspacePath &&
            (await this.options.getAuthorizedWorkspacePath().catch(() => null)) ===
              scope.workspacePath,
          canAdopt: async () => {
            const current = await abortable(this.context(caller), signal)
            const latest = await abortable(this.profiles.current(), signal)
            const matches =
              latest.sourceKind !== 'offline' &&
              latest.mode === 'byok' &&
              latest.policy === 'workspace-write' &&
              scope.workspacePath === current.workspacePath &&
              scope.projectRoot === current.projectRoot &&
              scope.workspaceId === current.workspaceId
            if (matches && confirmationKey)
              this.pending.get(windowId)?.delete(confirmationKey)
            return matches
          },
          emit: (payload) => {
            if (signal.aborted) return
            if (
              payload.type === 'candidate.summary' &&
              payload.candidate.requiresConfirmation
            ) {
              const { workspaceId, candidateId, keys, expectedRevision } =
                payload.candidate
              const selection = { workspaceId, candidateId, keys, expectedRevision }
              if (
                scope.workspaceId === workspaceId &&
                JSON.stringify(selection) === JSON.stringify(redactValue(selection, key))
              ) {
                const windowPending =
                  this.pending.get(windowId) ?? new Map<string, PendingAdoption>()
                if (windowPending.size >= 32)
                  windowPending.delete(windowPending.keys().next().value ?? '')
                windowPending.set(candidateId, {
                  selection,
                  workspacePath: scope.workspacePath,
                  projectRoot: scope.projectRoot,
                })
                this.pending.set(windowId, windowPending)
              }
            }
            if ('proposal' in payload) {
              if (
                config.mode !== 'byok' ||
                (config.policy !== 'workspace-write' &&
                  !(
                    payload.type === 'tuning_launch.proposal' &&
                    config.policy === 'candidate'
                  ))
              )
                throw Error('Insufficient ECC permissions for proposal.')
              if (JSON.stringify(payload) !== JSON.stringify(redactValue(payload, key)))
                throw Error('Proposal contains redacted values and cannot be confirmed')
              if (this.proposals.size >= 64)
                this.proposals.delete(this.proposals.keys().next().value!)
              this.proposals.set(payload.proposal.id, {
                windowId,
                threadId: this.threadId(caller, scope.workspacePath),
                context: scope,
                proposal: structuredClone(payload.proposal),
              })
            }
            safeEmit(payload)
          },
        }
        signal.throwIfAborted()
        if (config.mode === 'byok') {
          providerBoundary = true
          await this.options.byok.run(
            turn,
            {
              ...config,
              authorizedIntranet,
              toolsEnabled:
                (request.role === 'coding_repair' &&
                  !!config.roleBindings?.coding_repair) ||
                toolsEnabled,
              model: config.roleBindings?.[request.role ?? 'chat'] || config.model,
            },
            confirmation || preview ? null : key,
          )
        } else {
          await this.options.local.run(config.localCliTool, turn)
        }
      }
      const text = redactor.flush()
      if (text) send({ type: 'text.delta', text })
      terminal = { type: signal.aborted ? 'turn.aborted' : 'turn.completed' }
    } catch (error) {
      // An interrupted credential at the end of a stream may still be partial.
      if (signal.aborted) terminal = { type: 'turn.aborted' }
      else
        terminal = {
          ...copilotFailure(error, key, providerBoundary),
          ...(missingPrerequisites ? { missingPrerequisites } : {}),
        }
    }
    if (recorder && workspace && terminal.type !== 'turn.aborted') {
      recorder.record(terminal)
      try {
        await this.options.history?.append(
          workspace,
          recorder.turn,
          this.threadId(caller, workspace),
        )
      } catch {
        if (terminal.type === 'turn.completed') {
          terminal = {
            type: 'turn.error',
            message: 'Copilot could not save workspace history.',
          }
        }
      }
    }
    send(terminal)
  }

  private async context(caller: CopilotCaller): Promise<CopilotWindowContext> {
    const empty = {
      workspacePath: null,
      workspaceId: null,
      projectRoot: null,
      projectId: null,
    }
    const [workspacePath, authorized] = await Promise.all([
      this.boundWorkspace(caller),
      this.options.getAuthorizedWorkspacePath().catch(() => null),
    ])
    if (!workspacePath || workspacePath !== authorized) return empty
    const project = await this.options.discoverProject(workspacePath)
    const projectRoot = project?.projectRoot ?? workspacePath
    const workspaceId = project
      ? await this.options.findWorkspaceId(projectRoot, workspacePath)
      : null
    return {
      projectRoot,
      projectId: project?.projectId ?? null,
      workspacePath,
      workspaceId,
    }
  }

  private async boundWorkspace(caller: CopilotCaller): Promise<string | null> {
    const path = workspaceWindowRegistry.getPathForWindow(caller.window)
    return path ? await realpath(path).catch(() => null) : null
  }
}
function requireAgent(status: DesktopEccMcpStatus) {
  if (
    status.availability !== 'ready' ||
    !status.prerequisitesReady ||
    !status.mcpSupported ||
    !status.launch
  )
    throw Error(
      status.detail ||
        'Missing local components: ' + status.missingPrerequisites.join(', '),
    )
  return status.launch
}

function childEnvironment(env: NodeJS.ProcessEnv, key: string | null) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) =>
        !isCredentialVariable(name.toUpperCase()) &&
        !/^CODEX_API_KEY$/i.test(name) &&
        !(key && value?.includes(key)),
    ),
  )
}

function sameSelection(a: CopilotCandidateAdopt, b: CopilotCandidateAdopt): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.candidateId === b.candidateId &&
    a.expectedRevision === b.expectedRevision &&
    JSON.stringify(a.keys) === JSON.stringify(b.keys)
  )
}
