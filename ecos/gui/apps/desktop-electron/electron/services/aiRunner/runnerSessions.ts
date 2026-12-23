import { randomUUID } from 'node:crypto'
import { LOCAL_SERVER_AUTOPILOT_BUDGET } from '@ecos/ai-core/autopilot'
import type {
  AutopilotStage,
  AutopilotStatus,
  TuningCandidateProposal,
} from '@ecos-studio/shared'
import { createJob, type RunnerJob } from './runnerJobs'
import { safeOperationalErrorMessage } from './orchestration'
import { validateProposals, stepRange } from './runnerValidation'
import type {
  PersistenceMode,
  RunnerEvent,
  RunnerSession,
  SessionIntent,
  SessionStatus,
} from './runnerProtocol'
import type { RunnerStorage } from './runnerStorage'

export interface RunnerTask {
  session: Readonly<RunnerSession>
  signal: AbortSignal
  ephemeralKey?: string
  checkpoint(message: string): void
  progress(message: string): void
  requestDecision(message: string): Promise<string>
}

// Executors must honor abort and stop their work before settling.
export type RunnerTaskExecutor = (task: RunnerTask) => Promise<void>

interface ActiveTask {
  abort: AbortController
  decide?: (decision: string) => void
}

function terminal(status: SessionStatus) {
  return status === 'failed' || status === 'completed' || status === 'cancelled'
}

const resumingAutopilotStatuses: Record<AutopilotStage, AutopilotStatus> = {
  preflight: 'preflight',
  scout: 'scouting',
  first_pass: 'running_first_pass',
  repair: 'diagnosing',
  harden: 'hardening',
  delivery: 'hardening',
}

export class RunnerSessions {
  private readonly sessions = new Map<string, RunnerSession>()
  private readonly byKey = new Map<string, string>()
  private readonly expiry = new Map<string, NodeJS.Timeout>()
  private readonly keys = new Map<string, string>()
  private readonly active = new Map<string, ActiveTask>()

  constructor(
    private readonly storage: RunnerStorage,
    private readonly mode: PersistenceMode,
    private readonly execute: RunnerTaskExecutor,
    private readonly publish: (event: RunnerEvent) => void,
  ) {
    for (const session of storage.load()) {
      if (this.sessions.has(session.sessionId) || this.byKey.has(session.idempotencyKey))
        throw new Error('Conflicting runner receipts')
      this.index(session)
      if (session.job && session.status.startsWith('awaiting_')) continue
      if (!terminal(session.status) && session.status !== 'recovering')
        this.transition(
          session.sessionId,
          'recovering',
          'Interrupted execution needs reconciliation',
        )
    }
  }

  reconcile(projectRoot?: string) {
    for (const s of this.sessions.values())
      if (
        s.job &&
        s.status === 'recovering' &&
        (!projectRoot || projectRoot === s.projectRoot) &&
        !this.active.has(s.sessionId)
      )
        this.launch(s.sessionId)
    return true
  }

  private index(session: RunnerSession) {
    const id = session.sessionId
    clearTimeout(this.expiry.get(id))
    this.expiry.delete(id)
    if (session.job && session.status.startsWith('awaiting_')) {
      const timer = setTimeout(
        () => {
          if (this.sessions.get(id) === session) this.launch(id)
        },
        Math.min(2147483647, Math.max(0, session.job.deadline - Date.now())),
      )
      this.expiry.set(id, timer)
    }
    this.sessions.set(session.sessionId, session)
    this.byKey.set(session.idempotencyKey, session.sessionId)
  }

  snapshot(id: string) {
    const session = this.sessions.get(id)
    if (!session) throw new Error('Unknown session')
    return session
  }

  list() {
    return [...this.sessions.values()].map(({ events: _, ...summary }) => summary)
  }

  private transition(
    id: string,
    status: SessionStatus,
    message?: string,
    job?: RunnerJob,
  ) {
    const previous = this.snapshot(id)
    const event: RunnerEvent = {
      sessionId: id,
      seq: previous.seq + 1,
      at: Date.now(),
      status,
      ...(message ? { message: message.slice(0, 2048) } : {}),
    }
    const next = structuredClone(job ?? previous.job)
    if (next && status === 'cancelling') next.cancelRequested = true
    const record = next?.autopilot ?? next?.tuning
    if (record) {
      record.updatedAt = new Date(event.at).toISOString()
      if (terminal(status)) {
        record.finishedAt = record.updatedAt
        if (status === 'cancelled') {
          record.status = 'cancelled'
          record.stopReason ??= 'user_cancelled'
          if (next?.tuning)
            for (const c of next.tuning.rounds.flatMap((r) => r.proposedCandidates))
              if (['pending', 'queued', 'running'].includes(c.status))
                c.status = 'cancelled'
        }
        if (status === 'failed') {
          record.status = 'failed'
          record.errorMessage ??= '执行失败，请检查 ECC 工作区和运行记录。'
        }
        if (next?.autopilot) {
          for (const attempt of next.autopilot.repairHistory) {
            if (attempt.status !== 'running') continue
            attempt.status = 'cancelled'
            attempt.finishedAt = record.finishedAt
          }
          next.autopilot.activeJobId = null
          next.autopilot.pendingDecision = null
        }
      }
    }
    const session = {
      ...previous,
      job: next,
      status,
      seq: event.seq,
      updatedAt: event.at,
      events: [...previous.events, event],
    }
    this.storage.save(session, this.keys.get(id))
    if (terminal(status)) this.keys.delete(id)
    this.index(session)
    this.publish(event)
    return session
  }

  start(intent: SessionIntent, key?: string) {
    const id = intent.sessionId
    const existing =
      this.sessions.get(id) ??
      this.sessions.get(this.byKey.get(intent.idempotencyKey) ?? '')
    if (existing) {
      if (
        existing.projectRoot !== intent.projectRoot ||
        existing.kind !== intent.kind ||
        existing.workspaceId !== intent.workspaceId
      )
        throw Error('Session scope mismatch')
      return existing
    }
    if (
      intent.kind !== 'test_job' &&
      this.list().some(
        (s) =>
          s.projectRoot === intent.projectRoot &&
          s.workspaceId === intent.workspaceId &&
          !terminal(s.status),
      )
    )
      throw Error('Workspace already active')
    if (key && JSON.stringify(intent).includes(key))
      throw Error('Invalid credential metadata')
    const now = Date.now()
    const first: RunnerEvent = { sessionId: id, status: 'queued', seq: 1, at: now }
    const queued: RunnerSession = {
      ...intent,
      job: createJob(intent, this.mode, now),
      status: 'queued',
      seq: 1,
      events: [first],
      createdAt: now,
      updatedAt: now,
      persistenceMode: this.mode,
    }
    this.storage.save(queued, key)
    this.index(queued)
    if (key) this.keys.set(id, key)
    return this.launch(id)
  }

  private launch(id: string, job?: RunnerJob) {
    if (this.active.has(id)) throw Error('Session already active')
    const task: ActiveTask = { abort: new AbortController() }
    this.active.set(id, task)
    void this.run(id, task, job).catch(() => {
      // If persistence failed, keep the last committed intent for startup reconciliation.
      process.emitWarning('Runner could not persist a task transition.')
    })
    return this.snapshot(id)
  }

  private async run(id: string, task: ActiveTask, job?: RunnerJob) {
    const signal = task.abort.signal
    const requireRunning = () => {
      signal.throwIfAborted()
      if (this.active.get(id) !== task || this.snapshot(id).status !== 'running')
        throw new Error('Task is not running')
    }
    try {
      const session = structuredClone(this.transition(id, 'running', undefined, job))
      await this.execute({
        session,
        ephemeralKey: this.keys.get(id),
        checkpoint: (message) => {
          requireRunning()
          this.transition(id, 'running', message, session.job)
        },
        signal,
        progress: (message) => {
          requireRunning()
          this.transition(id, 'running', message)
        },
        requestDecision: (message) => {
          requireRunning()
          this.transition(id, 'awaiting_decision', message)
          return new Promise<string>((resolve, reject) => {
            const abort = () => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            task.decide = (decision) => {
              signal.removeEventListener('abort', abort)
              resolve(decision)
            }
          })
        },
      })
      if (this.active.has(id)) {
        const state = session.job?.autopilot?.status ?? session.job?.tuning?.status
        const status = signal.aborted
          ? 'cancelled'
          : state === 'awaiting_decision' ||
              state === 'awaiting_credentials' ||
              state === 'awaiting_approval' ||
              state === 'cancelled' ||
              state === 'failed'
            ? state
            : 'completed'
        this.transition(id, status, undefined, session.job)
      }
    } catch (error) {
      if (this.active.has(id)) {
        const job = this.snapshot(id).job
        const record = job?.autopilot ?? job?.tuning
        if (record && !signal.aborted)
          record.errorMessage ??=
            safeOperationalErrorMessage(error, this.keys.get(id)) ?? undefined
        this.transition(id, signal.aborted ? 'cancelled' : 'failed', undefined, job)
      }
    } finally {
      this.active.delete(id)
    }
  }

  resumeWithCredentials(id: string, key: string) {
    const session = this.snapshot(id)
    if (session.status !== 'awaiting_credentials' || !session.job?.autopilot)
      throw Error('No credentials requested')
    this.keys.set(id, key)
    const job = structuredClone(session.job)
    const a = job.autopilot!
    a.pendingDecision = null
    a.status = resumingAutopilotStatuses[a.currentStage]
    a.timeline.push({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      stage: a.currentStage,
      level: 'action',
      title: '已补充临时凭据',
      detail: '继续执行当前托管阶段。',
    })
    return this.launch(id, job)
  }

  approveTuningRound(id: string, edits?: TuningCandidateProposal[]) {
    const s = this.snapshot(id)
    const job = structuredClone(s.job)
    const tuning = job?.tuning
    const round = tuning?.rounds.at(-1)
    if (!job || !tuning || !round?.pendingProposals || s.status !== 'awaiting_approval')
      throw Error('No pending approval')
    const proposals = edits ?? round.pendingProposals
    validateProposals(proposals, tuning.budget.candidatesPerRound)
    for (const proposal of proposals) {
      const from = proposal.fromStep ?? tuning.targets.fromStep
      stepRange(tuning.targets.fromStep, from)
      stepRange(from, tuning.targets.toStep)
    }
    if (
      proposals.some(
        (p) =>
          p.parentWorkspaceId &&
          p.parentWorkspaceId !== tuning.sourceWorkspaceId &&
          p.parentWorkspaceId !== tuning.bestCandidateWorkspaceId,
      )
    )
      throw Error('Invalid candidate parent')
    const secret = this.keys.get(id)
    if (secret && JSON.stringify(proposals).includes(secret))
      throw Error('Invalid proposal metadata')
    round.pendingProposals = proposals
    round.plannerUsed = 'user_approved'
    tuning.status = 'planning'
    return this.launch(id, job)
  }
  harden(id: string, candidate?: string) {
    const s = this.snapshot(id)
    const job = structuredClone(s.job)
    const t = job?.tuning
    const winner = candidate ?? t?.bestCandidateWorkspaceId
    if (
      !job ||
      !t ||
      !winner ||
      s.status !== 'completed' ||
      job.harden ||
      !t.paretoFrontier?.some((p) => p.workspaceId === winner)
    )
      throw Error('Expected a finished Pareto candidate')
    job.harden = winner
    job.deadline =
      Date.now() +
      (t.budget.maxWallSec ?? LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec) * 1000
    t.finishedAt = null
    t.status = 'running_round'
    return this.launch(id, job)
  }
  submitDecision(id: string, decision: string) {
    const session = this.snapshot(id)
    const job = structuredClone(session.job)
    if (job?.autopilot) {
      const a = job.autopilot
      if (
        !['awaiting_decision', 'awaiting_credentials'].includes(session.status) ||
        !a.pendingDecision?.options.some((o) => o.id === decision) ||
        decision === 'provide_credentials'
      )
        throw Error('No pending decision')
      const chosen = a.pendingDecision.options.find((o) => o.id === decision)
      if (decision === 'fallback_offline') {
        job.offline = true
        a.plannerModel = null
      } else job.decision = decision
      a.pendingDecision = null
      a.status =
        decision === 'switch_expert'
          ? 'cancelled'
          : resumingAutopilotStatuses[a.currentStage]
      a.timeline.push({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        stage: a.currentStage,
        level: 'action',
        title: decision === 'switch_expert' ? '已切换至专家模式' : '已确认继续方案',
        detail: chosen
          ? `${chosen.label}${chosen.description ? ` · ${chosen.description}` : ''}`
          : decision === 'fallback_offline'
            ? '改用离线确定性引擎继续'
            : decision,
      })
      return this.launch(id, job)
    }
    const task = this.active.get(id)
    if (!task?.decide || this.snapshot(id).status !== 'awaiting_decision')
      throw new Error('No pending decision')
    const running = this.transition(id, 'running')
    task.decide(decision)
    delete task.decide
    return running
  }

  cancel(id: string) {
    const session = this.snapshot(id)
    if (terminal(session.status) || session.status === 'cancelling') return session
    const task = this.active.get(id)
    if (!task && session.job) return this.transition(id, 'cancelled')
    if (!task) throw new Error('Session needs reconciliation')
    const cancelling = this.transition(id, 'cancelling')
    task.abort.abort()
    return cancelling
  }

  stop() {
    for (const task of this.active.values()) task.abort.abort('detached')
    for (const timer of this.expiry.values()) clearTimeout(timer)
    this.expiry.clear()
    this.keys.clear()
    this.active.clear()
  }
}
