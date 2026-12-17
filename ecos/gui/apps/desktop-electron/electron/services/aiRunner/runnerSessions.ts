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

export class RunnerSessions {
  private readonly sessions = new Map<string, RunnerSession>()
  private readonly byKey = new Map<string, string>()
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
      // A child may still exist. Only a future executor-specific reconciliation can resume it.
      if (!terminal(session.status) && session.status !== 'recovering')
        this.transition(
          session.sessionId,
          'recovering',
          'Interrupted execution needs reconciliation',
        )
    }
  }

  private index(session: RunnerSession) {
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

  private transition(id: string, status: SessionStatus, message?: string) {
    const previous = this.snapshot(id)
    const event: RunnerEvent = {
      sessionId: id,
      seq: previous.seq + 1,
      at: Date.now(),
      status,
      ...(message ? { message: message.slice(0, 2048) } : {}),
    }
    const session = {
      ...previous,
      status,
      seq: event.seq,
      updatedAt: event.at,
      events: [...previous.events, event],
    }
    this.storage.save(session)
    this.index(session)
    this.publish(event)
    return session
  }

  start(intent: SessionIntent) {
    const id = intent.sessionId
    const existing =
      this.sessions.get(id) ??
      this.sessions.get(this.byKey.get(intent.idempotencyKey) ?? '')
    if (existing) return existing
    const now = Date.now()
    const first: RunnerEvent = { sessionId: id, status: 'queued', seq: 1, at: now }
    const queued: RunnerSession = {
      ...intent,
      status: 'queued',
      seq: 1,
      events: [first],
      createdAt: now,
      updatedAt: now,
      persistenceMode: this.mode,
    }
    this.storage.save(queued)
    this.index(queued)
    const task: ActiveTask = { abort: new AbortController() }
    this.active.set(id, task)
    void this.run(id, task).catch(() => {
      // If persistence failed, keep the last committed intent for startup reconciliation.
      process.emitWarning('Runner could not persist a task transition.')
    })
    return this.snapshot(id)
  }

  private async run(id: string, task: ActiveTask) {
    const signal = task.abort.signal
    const requireRunning = () => {
      signal.throwIfAborted()
      if (this.active.get(id) !== task || this.snapshot(id).status !== 'running')
        throw new Error('Task is not running')
    }
    try {
      const session = this.transition(id, 'running')
      await this.execute({
        session: structuredClone(session),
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
      if (this.active.has(id))
        this.transition(id, signal.aborted ? 'cancelled' : 'completed')
    } catch {
      if (this.active.has(id))
        this.transition(id, signal.aborted ? 'cancelled' : 'failed')
    } finally {
      this.active.delete(id)
    }
  }

  submitDecision(id: string, decision: string) {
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
    if (!task) throw new Error('Session needs reconciliation')
    const cancelling = this.transition(id, 'cancelling')
    task.abort.abort()
    return cancelling
  }

  stop() {
    for (const task of this.active.values()) task.abort.abort()
    this.active.clear()
  }
}
