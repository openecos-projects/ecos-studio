import type {
  AutopilotStartRequest,
  TuningStartRequest,
  AutopilotSessionSnapshot,
  TuningSessionSnapshot,
  TuningCandidateProposal,
} from '@ecos-studio/shared'
import type { RunnerJob, RunnerProfile } from './runnerJobs'
import { validateStart, safeText, fields } from './runnerValidation'
import { parseEndpoint } from '../copilot/networkPolicy'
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
  autopilot?: AutopilotStartRequest
  tuning?: TuningStartRequest
  profile?: RunnerProfile
  kind: 'autopilot' | 'tuning' | 'test_job'
}

const statuses = [
  'queued',
  'running',
  'awaiting_decision',
  'awaiting_credentials',
  'awaiting_approval',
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
  job?: RunnerJob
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
  startSession: Rpc<SessionIntent & { ephemeralKey?: string }, RunnerSession>
  getStatus: Rpc<null, RunnerMeta>
  getAutopilot: Rpc<SessionRef, AutopilotSessionSnapshot>
  getTuning: Rpc<SessionRef, TuningSessionSnapshot>
  resumeWithCredentials: Rpc<SessionRef & { ephemeralKey: string }, RunnerSession>
  approveTuningRound: Rpc<
    SessionRef & { proposals?: TuningCandidateProposal[] },
    RunnerSession
  >
  hardenTuningCandidate: Rpc<
    SessionRef & { candidateWorkspaceId?: string },
    RunnerSession
  >
  reconcileSessions: Rpc<{ projectRoot: string }, boolean>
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
  if (kind !== 'test_job') {
    safeText(sessionId)
    safeText(idempotencyKey)
  }
  const base = { sessionId, idempotencyKey, projectRoot, workspaceId, kind }
  if (kind === 'test_job' || (!input.autopilot && !input.tuning)) return base
  const request = kind === 'autopilot' ? input.autopilot : input.tuning
  if (
    !request ||
    request.projectRoot !== projectRoot ||
    ('workspaceId' in request ? request.workspaceId : request.sourceWorkspaceId) !==
      workspaceId
  )
    throw Error('Invalid runner scope')
  validateStart(request, kind)
  const profile = input.profile
  if (profile) {
    fields(
      profile,
      'sourceKind model egressPolicy localCliTool byokProvider baseUrl allowPlaintextHttp customCaCertPath proxyUrl agentPriorsPath credentialKind',
    )
    for (const [k, v] of Object.entries(profile))
      if (v !== undefined && v !== '') {
        if (k === 'allowPlaintextHttp') {
          if (typeof v !== 'boolean') throw Error('Invalid profile')
        } else safeText(v, 4096)
      }
    if (profile.baseUrl) parseEndpoint(profile.baseUrl)
    if (profile.proxyUrl) parseEndpoint(profile.proxyUrl)
  }
  return { ...base, profile, [kind]: request }
}

export function validateReceipt(session: RunnerSession): RunnerSession {
  validateIntent(session)
  if (session.job) {
    const { job } = session
    const record = job.autopilot ?? job.tuning
    if (
      !record ||
      record.sessionId !== session.sessionId ||
      record.projectRoot !== session.projectRoot ||
      !Number.isSafeInteger(job.deadline) ||
      Boolean(job.autopilot) !== (session.kind === 'autopilot') ||
      Boolean(job.tuning) !== (session.kind === 'tuning') ||
      (job.step && job.step.projectRoot !== session.projectRoot)
    )
      throw Error('Invalid job checkpoint')
  }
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
    case 'getStatus':
    case 'ping':
    case 'listSessions':
      if (params === null) return request
      break
    case 'startSession':
      if (params.ephemeralKey !== undefined && !validText(params.ephemeralKey)) break
      return {
        ...request,
        params: { ...validateIntent(params), ephemeralKey: params.ephemeralKey },
      }
    case 'reconcileSessions':
      if (validText(params?.projectRoot)) return request
      break
    case 'resumeWithCredentials':
      if (validText(params?.sessionId) && validText(params.ephemeralKey)) return request
      break
    case 'getAutopilot':
    case 'getTuning':
    case 'approveTuningRound':
    case 'hardenTuningCandidate':
      if (validText(params?.sessionId)) return request
      break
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
