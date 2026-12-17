import { runFastcheck } from '../fastcheckService'
import { applyRtlPatch } from '../rtlPatch'
import type {
  WorkspaceFastcheckRequest,
  WorkspaceRtlPatch,
  CopilotRtlDiffProposal,
  CopilotMacroPlacementProposal,
} from '@ecos-studio/shared'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import {
  COPILOT_BYOK_PRESETS,
  desktopApiEventChannels,
  type CopilotCandidateAdopt,
  type CopilotConfigSaveInput,
  type CopilotPublicConfig,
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
import { CopilotTextRedactor, redactSecrets, redactValue } from './copilotRedaction'
import type { CopilotHistoryStore } from './copilotHistoryStore'
import { CopilotHistoryRecorder } from './copilotHistoryRecorder'
import {
  CredentialResolver,
  isCredentialVariable,
  type CredentialReference,
} from './credentialResolver'
import type { DiscoveredLocalModel } from './localModelDiscovery'
import type { CopilotSecretStore } from './copilotSecretStore'
import type { ByokMcpCopilotAdapter } from './byokMcpCopilotAdapter'
import type { LocalCliCopilotAdapter } from './localCliCopilotAdapter'
import {
  allowsNoAuth,
  isLoopback,
  validateCopilotEndpoint,
} from './copilotProviderStream'
import { abortable, object, type CopilotTurn } from './copilotRuntime'

const CONFIG_KEY = 'copilot.config'
type Config = Omit<CopilotPublicConfig, 'hasApiKey' | 'encryptionAvailable'>
const defaults: Config = {
  mode: 'local-cli',
  localCliTool: 'claude',
  policy: 'read-only',
  byokProvider: 'openai-compatible',
  baseUrl: COPILOT_BYOK_PRESETS[0].baseUrl,
  model: COPILOT_BYOK_PRESETS[0].model,
}

export interface CopilotCaller {
  window: WorkspaceWindowLike
  sender: {
    id: number
    isDestroyed(): boolean
    send(channel: string, payload: unknown): void
  }
}

interface Options {
  discoverLocalModels?(): Promise<DiscoveredLocalModel[]>
  applyRtlPatch?: typeof applyRtlPatch
  importMacro?(path: string, proposal: CopilotMacroPlacementProposal): Promise<void>
  settings: Pick<SettingsStore, 'get' | 'set'>
  secrets: Pick<
    CopilotSecretStore,
    'encryptionAvailable' | 'hasApiKey' | 'getApiKey' | 'setApiKey' | 'clearApiKey'
  >
  history?: Pick<CopilotHistoryStore, 'get' | 'append' | 'clear'>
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
      context: CopilotWindowContext
      proposal: CopilotRtlDiffProposal | CopilotMacroPlacementProposal
    }
  >()
  private writes: Promise<unknown> = Promise.resolve()
  private disposed = false

  private readonly credentials: CredentialResolver
  private profile?: { endpoint: string; reference: CredentialReference }

  constructor(private readonly options: Options) {
    this.credentials = new CredentialResolver((id) =>
      id === 'default' ? options.secrets : undefined,
    )
  }

  // Trusted main-process profiles only. Never accept file or environment references over renderer IPC.
  useCredential(
    endpoint: string,
    reference: CredentialReference,
    sessionValue?: string,
  ): Promise<void> {
    return this.write(async () => {
      const config = await this.readConfig()
      if (this.disposed || config.baseUrl !== endpoint)
        throw new Error('Copilot endpoint changed.')
      validateCopilotEndpoint(endpoint)
      this.clearProfile()
      if (reference.kind === 'session_memory')
        this.credentials.setSessionSecret(
          reference.profileId,
          endpoint,
          sessionValue ?? '',
        )
      this.profile = { endpoint, reference: { ...reference } }
    })
  }

  private clearProfile() {
    this.profile = undefined
    this.credentials.dispose()
  }

  private async resolveKey(config: Config) {
    if (config.mode === 'byok' && this.profile) {
      if (this.profile.endpoint === config.baseUrl)
        return this.credentials.resolve(this.profile.reference, config.baseUrl)
      this.clearProfile()
    }
    if (
      config.mode === 'byok' &&
      isLoopback(validateCopilotEndpoint(config.baseUrl)) &&
      !(await this.options.secrets.hasApiKey())
    )
      return null
    return this.options.secrets.getApiKey()
  }

  async getStatus(caller: CopilotCaller): Promise<CopilotStatus> {
    const [config, eccMcp, claude, codex, activeContext, localModels] = await Promise.all(
      [
        this.writes.then(async () => this.publicConfig(await this.readConfig())),
        this.options.getEccStatus(),
        this.options.local.probe('claude'),
        this.options.local.probe('codex'),
        this.context(caller),
        this.options.discoverLocalModels?.().catch(() => []),
      ],
    )
    return {
      config,
      ...(localModels ? { localModels } : {}),
      eccMcp: {
        ...eccMcp,
        detail: eccMcp.detail === null ? null : redactSecrets(eccMcp.detail, null),
      },
      localClis: redactValue({ claude, codex }, null) as CopilotStatus['localClis'],
      activeContext,
      activeRunId: this.active.get(caller.sender.id)?.id ?? null,
    }
  }

  saveConfig(input: CopilotConfigSaveInput): Promise<CopilotPublicConfig> {
    return this.write(async () => {
      const previous = await this.readConfig()
      const { apiKey, ...update } = input
      const next = { ...previous, ...update }
      const endpoint = validateCopilotEndpoint(next.baseUrl)
      if (apiKey && (next.baseUrl.includes(apiKey) || next.model.includes(apiKey))) {
        throw new Error('Enter the API key only in the API key field.')
      }
      let previousOrigin: string | null = null
      try {
        previousOrigin = validateCopilotEndpoint(previous.baseUrl).origin
      } catch {
        // Treat an invalid saved endpoint as an unknown destination.
      }
      const newDestination =
        endpoint.origin !== previousOrigin || next.byokProvider !== previous.byokProvider
      if (apiKey) {
        if (!this.options.secrets.encryptionAvailable())
          throw new Error('COPILOT_ENCRYPTION_UNAVAILABLE')
        if (newDestination) await this.options.secrets.clearApiKey()
      } else if (apiKey === '' || newDestination) {
        await this.options.secrets.clearApiKey()
      }
      if (apiKey !== undefined || next.baseUrl !== previous.baseUrl || newDestination)
        this.clearProfile()
      await this.options.settings.set(CONFIG_KEY, next)
      if (apiKey) await this.options.secrets.setApiKey(apiKey)
      return this.publicConfig(next)
    })
  }

  clearApiKey(): Promise<CopilotPublicConfig> {
    return this.write(async () => {
      this.clearProfile()
      await this.options.secrets.clearApiKey()
      return this.publicConfig(await this.readConfig())
    })
  }

  async getHistory(caller: CopilotCaller, path?: string): Promise<CopilotStoredTurn[]> {
    const workspace = await this.historyWorkspace(caller, path)
    const turns = workspace ? ((await this.options.history?.get(workspace)) ?? []) : []
    return workspace === (await this.historyWorkspace(caller, path)) ? turns : []
  }

  async clearHistory(caller: CopilotCaller, path?: string): Promise<void> {
    const workspace = await this.historyWorkspace(caller, path)
    if (workspace) {
      await this.options.history?.clear(workspace)
      for (const [id, entry] of this.proposals)
        if (entry.context.workspacePath === workspace) this.proposals.delete(id)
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
      this.writes.then(() => this.readConfig()),
    ])
    const record = this.proposals.get(id)
    if (
      !record ||
      record.windowId !== caller.sender.id ||
      caller.sender.isDestroyed() ||
      config.policy !== 'workspace-write' ||
      config.mode !== 'byok' ||
      !context.workspacePath ||
      context.workspacePath !== record.context.workspacePath ||
      context.projectRoot !== record.context.projectRoot ||
      context.workspaceId !== record.context.workspaceId
    )
      throw Error('Proposal unavailable in the active workspace')
    return record.proposal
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
    this.pending.delete(windowId)
    this.active.get(windowId)?.abort.abort()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.clearProfile()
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
      if (payload.type === 'text.delta') {
        const text = redactor.push(payload.text)
        if (text) send({ type: 'text.delta', text })
      } else {
        const sanitized = redactValue(payload, key) as CopilotStreamPayload
        send({ ...sanitized, type: payload.type } as CopilotStreamPayload)
      }
    }
    let terminal: CopilotStreamPayload
    try {
      const configuration = this.write(async () => {
        const config = await this.readConfig()
        const key = await this.resolveKey(config)
        const authorizedIntranet =
          this.profile?.reference.kind === 'none' &&
          this.profile.endpoint === config.baseUrl
        return { config, key, authorizedIntranet }
      })
      const {
        config,
        key: activeKey,
        authorizedIntranet,
      } = await abortable(configuration, signal)
      key = activeKey
      redactor = new CopilotTextRedactor(key)
      const context = await abortable(this.context(caller), signal)
      workspace = context.workspacePath
      const sanitizedContext = redactValue(context, key) as CopilotWindowContext
      const prompt = redactSecrets(request.prompt, key)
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
        (config.mode !== 'byok' || config.policy !== 'workspace-write')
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
      const [ecc, env] = await abortable(
        Promise.all([this.options.getEccStatus(), this.options.getEnv()]),
        signal,
      )
      if (!ecc.mcpSupported || !ecc.command)
        throw new Error('ECC MCP is unavailable. Check the ECC runtime installation.')
      // Preserve the configured runtime environment while keeping the provider credential in main.
      const childEnv = Object.fromEntries(
        Object.entries(env).filter(
          ([name, value]) =>
            !isCredentialVariable(name.toUpperCase()) &&
            !/^CODEX_API_KEY$/i.test(name) &&
            !(key && value?.includes(key)),
        ),
      )
      const turn: CopilotTurn = {
        command: ecc.command,
        env: childEnv,
        context: scope,
        policy: config.policy,
        request,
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
          const latest = await abortable(
            this.writes.then(() => this.readConfig()),
            signal,
          )
          const matches =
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
            const { workspaceId, candidateId, keys, expectedRevision } = payload.candidate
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
          if (payload.type === 'rtl.proposal' || payload.type === 'macro.proposal') {
            if (config.mode !== 'byok' || config.policy !== 'workspace-write')
              throw Error('Proposal requires BYOK workspace-write mode')
            if (JSON.stringify(payload) !== JSON.stringify(redactValue(payload, key)))
              throw Error('Proposal contains redacted values and cannot be confirmed')
            if (this.proposals.size >= 64)
              this.proposals.delete(this.proposals.keys().next().value!)
            this.proposals.set(payload.proposal.id, {
              windowId,
              context: scope,
              proposal: payload.proposal,
            })
          }
          safeEmit(payload)
        },
      }
      signal.throwIfAborted()
      if (config.mode === 'byok') {
        if (
          !confirmation &&
          !preview &&
          !key &&
          !allowsNoAuth(validateCopilotEndpoint(config.baseUrl), authorizedIntranet)
        ) {
          throw new Error('An encrypted API key is required for this Copilot endpoint.')
        }
        await this.options.byok.run(
          turn,
          authorizedIntranet ? { ...config, authorizedIntranet } : config,
          confirmation || preview ? null : key,
        )
      } else {
        await this.options.local.run(config.localCliTool, turn)
      }
      const text = redactor.flush()
      if (text) send({ type: 'text.delta', text })
      terminal = { type: signal.aborted ? 'turn.aborted' : 'turn.completed' }
    } catch (error) {
      // An interrupted credential at the end of a stream may still be partial.
      if (signal.aborted) terminal = { type: 'turn.aborted' }
      else
        terminal = {
          type: 'turn.error',
          message: redactSecrets(
            error instanceof Error ? error.message : 'Copilot turn failed.',
            key,
          ),
        }
    }
    if (recorder && workspace && terminal.type !== 'turn.aborted') {
      recorder.record(terminal)
      try {
        await this.options.history?.append(workspace, recorder.turn)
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

  private async readConfig(): Promise<Config> {
    const stored = object(await this.options.settings.get(CONFIG_KEY))
    return {
      mode: stored.mode === 'byok' ? 'byok' : defaults.mode,
      localCliTool: stored.localCliTool === 'codex' ? 'codex' : defaults.localCliTool,
      policy:
        stored.policy === 'candidate' || stored.policy === 'workspace-write'
          ? stored.policy
          : defaults.policy,
      byokProvider:
        stored.byokProvider === 'anthropic' ? 'anthropic' : defaults.byokProvider,
      baseUrl: typeof stored.baseUrl === 'string' ? stored.baseUrl : defaults.baseUrl,
      model: typeof stored.model === 'string' ? stored.model : defaults.model,
    }
  }

  private async publicConfig(config: Config): Promise<CopilotPublicConfig> {
    return {
      ...config,
      encryptionAvailable: this.options.secrets.encryptionAvailable(),
      hasApiKey: await this.options.secrets.hasApiKey(),
    }
  }

  private write<T>(run: () => Promise<T>): Promise<T> {
    const next = this.writes.then(run)
    this.writes = next.catch(() => undefined)
    return next
  }
}

function sameSelection(a: CopilotCandidateAdopt, b: CopilotCandidateAdopt): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.candidateId === b.candidateId &&
    a.expectedRevision === b.expectedRevision &&
    JSON.stringify(a.keys) === JSON.stringify(b.keys)
  )
}
