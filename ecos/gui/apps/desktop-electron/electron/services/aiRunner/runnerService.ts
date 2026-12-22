import { randomUUID } from 'node:crypto'
import { confirmedTuningRequest } from './confirmedTuningRequest'
import { workspace } from './eccExecutionAdapter'
import { isAbsolute } from 'node:path'
import type {
  AiRunnerApi,
  AiRunnerEvent,
  CopilotEccProposal,
  RunnerSessionRef,
  RunnerActiveOperationSummary,
  AutopilotStartRequest,
  TuningStartRequest,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from '../pathScope'
import { sha256 } from '../rtlPatch'
import { runWithWindowScope } from '../windowScopeContext'
import type { CopilotProfiles } from '../copilot/copilotProfiles'
import { ensureRunnerRunning, inspectRunnerPersistence } from './runnerLifecycle'
import { resolveRunnerPaths, type RunnerPaths } from './runnerStorage'
import type { RunnerClient } from './runnerClient'
import type { RunnerProfile } from './runnerJobs'
import {
  fields,
  safeText,
  validateStart,
  identifier,
  validateProposals,
} from './runnerValidation'

interface Options {
  authorize: (projectRoot: string) => Promise<string>
  recentPaths?: () => Promise<string[]>
  openLayout?: (dir: string) => Promise<void>
  profiles: Pick<CopilotProfiles, 'turn'>
  env?: () => Promise<NodeJS.ProcessEnv>
  paths?: RunnerPaths
  entry?: string
}
interface WindowSubscription {
  root: string
  afterSeq: number
  token: symbol
  emit: (event: AiRunnerEvent) => void
}

export class AiRunnerService {
  private listeners = new Map<number, Map<string, WindowSubscription>>()
  private clients = new Map<number, Promise<RunnerClient>>()
  constructor(private readonly options: Options) {}
  clearWindow(windowId: number) {
    const client = this.clients.get(windowId)
    this.clients.delete(windowId)
    this.listeners.delete(windowId)
    void client?.then(
      (c) => c.disconnect(),
      () => {},
    )
  }
  private async connect(id: number): Promise<RunnerClient> {
    const existing = this.clients.get(id)
    if (existing) {
      const client = await existing
      if (client.connected) return client
      if (existing !== this.clients.get(id)) return this.connect(id)
    }
    const pending = (async () =>
      ensureRunnerRunning({
        windowId: id,
        paths: this.options.paths,
        entry: this.options.entry,
        env: await this.options.env?.(),
      }))()
    this.clients.set(id, pending)
    try {
      const client = await pending
      await this.resubscribeWindow(id, client)
      return client
    } catch (error) {
      if (this.clients.get(id) === pending) this.clients.delete(id)
      throw error
    }
  }
  private attachWindowSubscription(
    windowId: number,
    client: RunnerClient,
    sessionId: string,
    entry: WindowSubscription,
  ) {
    let pending = Promise.resolve()
    return client.subscribe(sessionId, entry.afterSeq, (event) => {
      entry.afterSeq = Math.max(entry.afterSeq, event.seq)
      pending = pending
        .then(async () => {
          if (
            (await this.authorize(windowId, entry.root)) === entry.root &&
            client.connected &&
            this.listeners.get(windowId)?.get(event.sessionId)?.token === entry.token
          )
            entry.emit({ ...event, projectRoot: entry.root })
        })
        .catch(() => {})
    })
  }
  private async resubscribeWindow(windowId: number, client: RunnerClient) {
    const subscriptions = this.listeners.get(windowId)
    if (!subscriptions?.size) return
    await Promise.all(
      [...subscriptions.entries()].map(async ([sessionId, entry]) => {
        if (this.listeners.get(windowId)?.get(sessionId)?.token !== entry.token) return
        try {
          await this.attachWindowSubscription(windowId, client, sessionId, entry)
        } catch {
          // Ignore sessions that expired or left scope before reconnect.
        }
      }),
    )
  }
  private async profile() {
    const { config: c, key } = await this.options.profiles
      .turn()
      .catch(() => this.options.profiles.turn(true))
    const profile: RunnerProfile = {
      sourceKind: c.sourceKind,
      model: c.roleBindings?.coding_repair || c.model,
      credentialKind: c.credentialMode,
      egressPolicy: c.egressPolicy,
      localCliTool: c.localCliTool,
      byokProvider: c.byokProvider,
      baseUrl: c.baseUrl,
      proxyUrl: c.proxyUrl,
      customCaCertPath: c.customCaCertPath,
      allowPlaintextHttp: c.allowPlaintextHttp,
      agentPriorsPath: c.agentPriorsPath,
    }
    return { profile, key: key ?? undefined }
  }
  async getActiveOperationSummaries(
    windowId: number,
    root?: string,
  ): Promise<RunnerActiveOperationSummary[]> {
    // Welcome only receives summaries for active or previously opened projects.
    // Full snapshots and actions always require the current window's project grant.
    const authorized =
      root === undefined ? undefined : await this.authorize(windowId, root)
    const recent = authorized ? [] : ((await this.options.recentPaths?.()) ?? [])
    const client = await this.connect(windowId)
    const sessions = await client.listSessions()
    const visible = new Set<string>()
    if (authorized) visible.add(authorized)
    else {
      const roots = new Set(
        sessions
          .filter(
            (s) => s.job && !['failed', 'completed', 'cancelled'].includes(s.status),
          )
          .map((s) => s.projectRoot),
      )
      await Promise.all(
        [...roots].map(async (projectRoot) => {
          if (
            recent.some(
              (path) => isAbsolute(path) && isPathWithinRoot(path, projectRoot),
            ) ||
            (await this.authorize(windowId, projectRoot).catch(() => null)) ===
              projectRoot
          )
            visible.add(projectRoot)
        }),
      )
    }
    return sessions.flatMap((s) => {
      const projectRoot = s.projectRoot
      const a = s.job?.autopilot,
        t = s.job?.tuning,
        record = a ?? t
      if (
        !record ||
        !visible.has(projectRoot) ||
        ['failed', 'completed', 'cancelled'].includes(s.status)
      )
        return []
      return [
        {
          kind: a ? ('autopilot' as const) : ('tuning' as const),
          sessionId: s.sessionId,
          projectRoot,
          workspaceId: a?.workspaceId ?? s.workspaceId,
          stage: a?.currentStage ?? null,
          round: t?.currentRound ?? a?.repairRound ?? 0,
          status: record.status,
          seq: s.seq,
          updatedAt: record.updatedAt,
          persistenceMode: s.persistenceMode,
          blocksWindowClose: false as const,
        },
      ]
    })
  }
  async launchConfirmedTuning(
    windowId: number,
    root: string,
    proposal: CopilotEccProposal,
  ) {
    const input = confirmedTuningRequest(root, proposal)
    const session = await this.forWindow(windowId, () => {}).startTuning(input)
    return session.sessionId
  }
  private authorize(id: number, root: string) {
    safeText(root, 4096)
    if (!isAbsolute(root)) throw Error('Invalid project root')
    return runWithWindowScope(id, () => this.options.authorize(root))
  }
  forWindow(id: number, emit: (e: AiRunnerEvent) => void): Omit<AiRunnerApi, 'onEvent'> {
    const connect = () => this.connect(id)
    const authorize = (root: string) => this.authorize(id, root)
    const own = async (
      input: RunnerSessionRef,
      extra = '',
      kind?: 'autopilot' | 'tuning',
    ) => {
      fields(input as unknown, 'projectRoot sessionId ' + extra)
      identifier(input.sessionId)
      const root = await authorize(input.projectRoot)
      const client = await connect()
      const session = await client.getSnapshot(input.sessionId)
      if (!session.job || session.projectRoot !== root || (kind && session.kind !== kind))
        throw Error('Session outside project scope')
      return { root, client, session }
    }
    const start = async (
      input: AutopilotStartRequest | TuningStartRequest,
      kind: 'autopilot' | 'tuning',
    ) => {
      validateStart(input, kind)
      const projectRoot = await authorize(input.projectRoot)
      const sessionId = randomUUID()
      const idempotencyKey = sha256(
        JSON.stringify([projectRoot, kind, input.idempotencyKey ?? sessionId]),
      )
      const { profile, key } = await this.profile()
      const client = await connect()
      const session = await client.startSession(
        {
          sessionId,
          projectRoot,
          kind,
          idempotencyKey,
          profile,
          workspaceId:
            'workspaceId' in input ? input.workspaceId : input.sourceWorkspaceId,
          [kind]: { ...input, projectRoot },
        },
        key,
      )
      if (session.projectRoot !== projectRoot || !session.job || session.kind !== kind)
        throw Error('Session outside project scope')
      return session.job
    }
    const resume = async (input: RunnerSessionRef & { ephemeralKey?: string }) => {
      const { session, client } = await own(input, 'ephemeralKey', 'autopilot')
      const { profile, key: configured } = await this.profile()
      const key = input.ephemeralKey ?? configured
      if (
        typeof key !== 'string' ||
        !key.trim() ||
        key.length > 4096 ||
        /\p{Cc}/u.test(key) ||
        session.profile?.credentialKind !== 'session_memory' ||
        session.profile.baseUrl !== profile.baseUrl ||
        session.profile.egressPolicy !== profile.egressPolicy ||
        profile.credentialKind !== 'session_memory' ||
        session.profile.byokProvider !== profile.byokProvider ||
        session.profile.proxyUrl !== profile.proxyUrl ||
        session.profile.customCaCertPath !== profile.customCaCertPath ||
        session.profile.allowPlaintextHttp !== profile.allowPlaintextHttp
      )
        throw Error('Re-enter the temporary credential for the original endpoint')
      return (await client.resumeWithCredentials(input.sessionId, key)).job!.autopilot!
    }
    return {
      getStatus: async () => {
        if (!process.getuid) return inspectRunnerPersistence()
        const paths = this.options.paths ?? resolveRunnerPaths()
        return inspectRunnerPersistence(paths, await (await connect()).getStatus())
      },
      startAutopilot: async (input) => (await start(input, 'autopilot')).autopilot!,
      startTuning: async (input) => (await start(input, 'tuning')).tuning!,
      getAutopilot: async (input) =>
        (await own(input, '', 'autopilot')).session.job!.autopilot!,
      getTuning: async (input) => (await own(input, '', 'tuning')).session.job!.tuning!,
      submitDecision: async (input) => {
        const { client } = await own(input, 'optionId credentialsAction', 'autopilot')
        safeText(input.optionId)
        if (input.credentialsAction === 'provide_credentials')
          return resume({ projectRoot: input.projectRoot, sessionId: input.sessionId })
        if (
          input.credentialsAction !== undefined &&
          input.credentialsAction !== 'fallback_offline'
        )
          throw Error('Invalid credential action')
        return (
          await client.submitDecision(
            input.sessionId,
            input.credentialsAction ?? input.optionId,
          )
        ).job!.autopilot!
      },
      resumeWithCredentials: resume,
      approveTuningRound: async (input) => {
        const { client, session } = await own(input, 'proposals', 'tuning')
        if (input.proposals !== undefined)
          validateProposals(
            input.proposals,
            session.job!.tuning!.budget.candidatesPerRound,
          )
        return (await client.approveTuningRound(input.sessionId, input.proposals)).job!
          .tuning!
      },
      hardenTuningCandidate: async (input) => {
        const { client } = await own(input, 'candidateWorkspaceId', 'tuning')
        if (input.candidateWorkspaceId !== undefined)
          identifier(input.candidateWorkspaceId)
        return (
          await client.hardenTuningCandidate(input.sessionId, input.candidateWorkspaceId)
        ).job!.tuning!
      },
      cancelSession: async (input) => {
        const { client } = await own(input)
        const job = (await client.cancelSession(input.sessionId)).job!
        return job.autopilot ?? job.tuning!
      },
      listSessions: async (input) => {
        const root = await authorize(input.projectRoot)
        return (await (await connect()).listSessions()).flatMap((s) =>
          s.projectRoot === root && s.job ? [s.job.autopilot ?? s.job.tuning!] : [],
        )
      },
      reconcileSessions: async (input) => {
        const root = await authorize(input.projectRoot)
        await (await connect()).reconcileSessions(root)
      },
      openLayout: async (input) => {
        const { root, session } = await own(input, 'workspaceId')
        identifier(input.workspaceId)
        const a = session.job!.autopilot
        const t = session.job!.tuning
        const allowed = [
          a?.delivery?.workspaceId,
          t?.bestCandidateWorkspaceId,
          ...(a?.paretoSolutions ?? t?.paretoFrontier ?? []).map((s) => s.workspaceId),
        ]
        if (!allowed.includes(input.workspaceId) || !this.options.openLayout)
          throw Error('Layout outside session scope')
        const entry = await workspace(root, input.workspaceId)
        if (!entry) throw Error('Unknown workspace')
        await this.options.openLayout(entry.dir)
      },
      getActiveOperationSummaries: (input) => {
        if (input !== undefined) {
          fields(input as unknown, 'projectRoot')
          safeText(input.projectRoot, 4096)
        }
        return this.getActiveOperationSummaries(id, input?.projectRoot)
      },
      subscribe: async (input) => {
        const { root, client } = await own(input, 'afterSeq')
        if (!Number.isSafeInteger(input.afterSeq) || input.afterSeq < 0)
          throw Error('Invalid event cursor')
        const subscriptions =
          this.listeners.get(id) ?? new Map<string, WindowSubscription>()
        this.listeners.set(id, subscriptions)
        const entry: WindowSubscription = {
          root,
          afterSeq: input.afterSeq,
          token: Symbol(),
          emit,
        }
        subscriptions.set(input.sessionId, entry)
        return this.attachWindowSubscription(id, client, input.sessionId, entry)
      },
      unsubscribe: async (input) => {
        const { client } = await own(input)
        this.listeners.get(id)?.delete(input.sessionId)
        await client.unsubscribe(input.sessionId)
      },
    }
  }
}
