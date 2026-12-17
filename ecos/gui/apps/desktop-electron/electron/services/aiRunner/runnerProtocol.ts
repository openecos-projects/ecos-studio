import type { Socket } from 'node:net'
import { isAbsolute } from 'node:path'

export const RUNNER_PROTOCOL_VERSION = 1
export type PersistenceMode = 'systemd_user' | 'detached_daemon' | 'window_bound'

export interface RunnerMeta {
  pid: number
  socketPath: string
  instanceId: string
  protocolVersion: number
  uid: number
  startedAt: number
  persistenceMode: PersistenceMode
}

export interface SessionIntent {
  sessionId: string
  idempotencyKey: string
  projectRoot: string
  workspaceId: string
  kind: 'autopilot' | 'tuning' | 'test_job'
}

const statuses = [
  'queued',
  'running',
  'awaiting_decision',
  'awaiting_credentials',
  'recovering',
  'cancelling',
  'cancelled',
  'completed',
  'failed',
] as const
export type SessionStatus = (typeof statuses)[number]

export interface RunnerEvent {
  sessionId: string
  seq: number
  at: number
  status: SessionStatus
  message?: string
}

export interface RunnerSession extends SessionIntent {
  status: SessionStatus
  seq: number
  events: RunnerEvent[]
  persistenceMode: PersistenceMode
  createdAt: number
  updatedAt: number
}

type SessionRef = { sessionId: string }
interface Rpc<Params, Result> {
  params: Params
  result: Result
}
export interface RunnerRpc {
  handshake: Rpc<Pick<RunnerMeta, 'protocolVersion' | 'instanceId'>, RunnerMeta>
  ping: Rpc<null, 'pong'>
  startSession: Rpc<SessionIntent, RunnerSession>
  getSnapshot: Rpc<SessionRef, RunnerSession>
  listSessions: Rpc<null, Omit<RunnerSession, 'events'>[]>
  subscribe: Rpc<SessionRef & { afterSeq: number }, number>
  unsubscribe: Rpc<SessionRef, boolean>
  submitDecision: Rpc<SessionRef & { decision: string }, RunnerSession>
  cancelSession: Rpc<SessionRef, RunnerSession>
  shutdown: Rpc<null, boolean>
}
export type RunnerRequest = {
  [M in keyof RunnerRpc]: { id: number; method: M; params: RunnerRpc[M]['params'] }
}[keyof RunnerRpc]
export type RunnerResponse =
  | { id: number; result: RunnerRpc[keyof RunnerRpc]['result'] }
  | { id: number; error: string }
  | { event: RunnerEvent }

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 4096 &&
    !/\p{Cc}/u.test(value)
  )
}

export function validateIntent(input: SessionIntent): SessionIntent {
  const { sessionId, idempotencyKey, projectRoot, workspaceId, kind } = input
  if (
    ![sessionId, idempotencyKey, projectRoot, workspaceId].every(validText) ||
    !isAbsolute(projectRoot) ||
    !['autopilot', 'tuning', 'test_job'].includes(kind)
  )
    throw new Error('Invalid session intent')
  return { sessionId, idempotencyKey, projectRoot, workspaceId, kind }
}

export function validateReceipt(session: RunnerSession): RunnerSession {
  validateIntent(session)
  if (
    !Number.isFinite(session.createdAt) ||
    !Number.isFinite(session.updatedAt) ||
    !['detached_daemon', 'systemd_user', 'window_bound'].includes(
      session.persistenceMode,
    ) ||
    !Array.isArray(session.events) ||
    session.seq !== session.events.length ||
    !session.seq ||
    session.events.at(-1)?.status !== session.status ||
    session.events.some(
      (e, i) =>
        !Number.isFinite(e.at) ||
        e.seq !== i + 1 ||
        e.sessionId !== session.sessionId ||
        !statuses.includes(e.status),
    )
  )
    throw new Error('Invalid runner receipt')
  return session
}

export function parseRequest(line: string): RunnerRequest {
  const request: RunnerRequest = JSON.parse(line)
  if (!Number.isSafeInteger(request?.id)) throw new Error('Invalid request id')
  const { method, params } = request
  switch (method) {
    case 'handshake':
      if (Number.isInteger(params?.protocolVersion) && validText(params?.instanceId))
        return request
      break
    case 'shutdown':
    case 'ping':
    case 'listSessions':
      if (params === null) return request
      break
    case 'startSession':
      return { ...request, params: validateIntent(params) }
    case 'subscribe':
      if (!Number.isSafeInteger(params.afterSeq) || params.afterSeq < 0) break
      if (validText(params.sessionId)) return request
      break
    case 'submitDecision':
      if (validText(params.sessionId) && validText(params.decision)) return request
      break
    case 'cancelSession':
    case 'unsubscribe':
    case 'getSnapshot':
      if (validText(params?.sessionId)) return request
  }
  throw new Error('Invalid runner request')
}

// setEncoding preserves UTF-8 characters split across reads.
export function receiveLines(
  socket: Socket,
  maxLength: number,
  receive: (line: string) => void,
) {
  let pending = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()!
    if (pending.length > maxLength) return socket.destroy()
    for (const line of lines) {
      if (line.length > maxLength || socket.destroyed || socket.writableEnded)
        return socket.destroy()
      try {
        receive(line)
      } catch {
        return socket.destroy()
      }
    }
  })
}
