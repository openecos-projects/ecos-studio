import { lstatSync, readFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import {
  receiveLines,
  RUNNER_PROTOCOL_VERSION,
  type RunnerEvent,
  type RunnerMeta,
  type RunnerResponse,
  type RunnerRpc,
  type SessionIntent,
} from './runnerProtocol'
import { checkOwnedSocket, runnerUid } from './runnerStorage'

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface Subscription {
  afterSeq: number
  receive: (event: RunnerEvent) => void
}

export function readRunnerMeta(socketPath: string): RunnerMeta {
  checkOwnedSocket(socketPath)
  const path = join(dirname(socketPath), 'runner.meta.json')
  const file = lstatSync(path)
  if (!file.isFile() || file.uid !== runnerUid() || file.mode & 0o077)
    throw new Error('Unsafe runner metadata')
  const meta: RunnerMeta = JSON.parse(readFileSync(path, 'utf8'))
  if (
    meta.uid !== runnerUid() ||
    meta.socketPath !== socketPath ||
    meta.protocolVersion !== RUNNER_PROTOCOL_VERSION ||
    !meta.instanceId
  )
    throw new Error('Incompatible runner metadata')
  return meta
}

// Main-process clients are scoped to a window or shared by the application.
// Daemon shutdown is a separate, explicit administrative RPC.
const connected = new Set<RunnerClient>()
export function disconnectRunnerClients(scope: {
  kind: 'application' | 'window'
  windowId?: number
}) {
  for (const client of connected) {
    if (scope.kind === 'application' || client.windowId === scope.windowId)
      client.disconnect()
  }
}

export class RunnerClient {
  private socket?: Socket
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private readonly subscriptions = new Map<string, Subscription>()

  constructor(
    readonly socketPath: string,
    readonly windowId?: number,
  ) {}

  async connect(): Promise<RunnerMeta> {
    this.disconnect()
    const meta = readRunnerMeta(this.socketPath)
    const socket = createConnection(this.socketPath)
    this.socket = socket
    connected.add(this)
    const lost = () => {
      if (this.socket === socket) this.disconnect()
    }
    socket.on('error', lost)
    socket.once('close', lost)
    receiveLines(socket, 16 * 1024 * 1024, (line) => {
      if (this.socket !== socket) return
      const response: RunnerResponse = JSON.parse(line)
      if ('event' in response) {
        const event = response.event
        const listener = this.subscriptions.get(event.sessionId)
        if (!listener || event.seq <= listener.afterSeq) return
        if (event.seq !== listener.afterSeq + 1)
          throw new Error('Runner event sequence gap')
        listener.receive(event)
        listener.afterSeq = event.seq
        return
      }
      const request = this.pending.get(response.id)
      if (!request) return
      if ('error' in response) request.reject(new Error(response.error))
      else request.resolve(response.result)
    })
    try {
      const reply = await this.call('handshake', {
        protocolVersion: RUNNER_PROTOCOL_VERSION,
        instanceId: meta.instanceId,
      })
      if (
        reply.instanceId !== meta.instanceId ||
        reply.protocolVersion !== RUNNER_PROTOCOL_VERSION ||
        reply.uid !== runnerUid()
      )
        throw new Error('Runner handshake rejected')
      for (const [sessionId, { afterSeq }] of this.subscriptions)
        await this.call('subscribe', { sessionId, afterSeq })
      return reply
    } catch (error) {
      lost()
      throw error
    }
  }

  disconnect() {
    connected.delete(this)
    this.socket?.destroy()
    this.socket = undefined
    for (const request of this.pending.values())
      request.reject(new Error('Runner disconnected'))
    this.pending.clear()
  }

  private async call<M extends keyof RunnerRpc>(
    method: M,
    params: RunnerRpc[M]['params'],
  ): Promise<RunnerRpc[M]['result']> {
    const socket = this.socket
    if (!socket) throw new Error('Runner disconnected')
    const id = ++this.nextId
    const timer = setTimeout(
      () => socket.destroy(),
      method === 'handshake' ? 1000 : 10000,
    )
    try {
      return await new Promise<RunnerRpc[M]['result']>((resolve, reject) => {
        this.pending.set(id, {
          resolve: (value) => resolve(value as RunnerRpc[M]['result']),
          reject,
        })
        socket.write(JSON.stringify({ id, method, params }) + '\n')
      })
    } finally {
      clearTimeout(timer)
      this.pending.delete(id)
    }
  }

  ping() {
    return this.call('ping', null)
  }
  get connected() {
    return !!this.socket && !this.socket.destroyed
  }
  getStatus() {
    return this.call('getStatus', null)
  }
  getAutopilot(sessionId: string) {
    return this.call('getAutopilot', { sessionId })
  }
  getTuning(sessionId: string) {
    return this.call('getTuning', { sessionId })
  }
  resumeWithCredentials(sessionId: string, ephemeralKey: string) {
    return this.call('resumeWithCredentials', { sessionId, ephemeralKey })
  }
  approveTuningRound(
    sessionId: string,
    proposals?: RunnerRpc['approveTuningRound']['params']['proposals'],
  ) {
    return this.call('approveTuningRound', { sessionId, proposals })
  }
  hardenTuningCandidate(sessionId: string, candidateWorkspaceId?: string) {
    return this.call('hardenTuningCandidate', { sessionId, candidateWorkspaceId })
  }
  reconcileSessions(projectRoot: string) {
    return this.call('reconcileSessions', { projectRoot })
  }
  startSession(intent: SessionIntent, ephemeralKey?: string) {
    return this.call('startSession', { ...intent, ephemeralKey })
  }
  getSnapshot(sessionId: string) {
    return this.call('getSnapshot', { sessionId })
  }
  listSessions() {
    return this.call('listSessions', null)
  }
  submitDecision(sessionId: string, decision: string) {
    return this.call('submitDecision', { sessionId, decision })
  }
  cancelSession(sessionId: string) {
    return this.call('cancelSession', { sessionId })
  }
  shutdown() {
    return this.call('shutdown', null)
  }

  async subscribe(
    sessionId: string,
    afterSeq: number,
    receive: (event: RunnerEvent) => void,
  ) {
    const subscription = { afterSeq, receive }
    this.subscriptions.set(sessionId, subscription)
    try {
      return await this.call('subscribe', { sessionId, afterSeq })
    } catch (error) {
      if (this.subscriptions.get(sessionId) === subscription)
        this.subscriptions.delete(sessionId)
      throw error
    }
  }

  unsubscribe(sessionId: string) {
    this.subscriptions.delete(sessionId)
    return this.call('unsubscribe', { sessionId })
  }
}
