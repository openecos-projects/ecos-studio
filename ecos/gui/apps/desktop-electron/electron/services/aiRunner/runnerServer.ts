import { createRunnerExecutor, type ExecutionOptions } from './orchestration'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import {
  parseRequest,
  receiveLines,
  RUNNER_PROTOCOL_VERSION,
  type RunnerMeta,
  type RunnerRequest,
  type RunnerResponse,
  type PersistenceMode,
} from './runnerProtocol'
import {
  acquireRunnerLock,
  checkOwnedSocket,
  MAX_SOCKET_PATH_BYTES,
  privateDirectory,
  RunnerStorage,
  runnerUid,
  writeAtomic,
  type RunnerPaths,
} from './runnerStorage'
import { RunnerSessions, type RunnerTaskExecutor } from './runnerSessions'

export type { RunnerTaskExecutor } from './runnerSessions'

interface RunnerOptions extends RunnerPaths, ExecutionOptions {
  executor?: RunnerTaskExecutor
  persistenceMode?: PersistenceMode
}

const testExecutor: RunnerTaskExecutor = async ({
  session,
  progress,
  requestDecision,
}) => {
  if (session.kind !== 'test_job') throw new Error('No executor installed')
  progress('Test job started')
  await requestDecision('Continue test job?')
}

function send(socket: Socket, message: RunnerResponse) {
  if (socket.destroyed || socket.writableEnded) return
  if (socket.writableLength > 8 * 1024 * 1024) {
    socket.destroy()
    return
  }
  socket.write(JSON.stringify(message) + '\n')
}

export async function startRunnerServer(options: RunnerOptions) {
  const socketPath = resolve(options.socketPath)
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES)
    throw new Error('Runner socket path too long')
  const runtime = dirname(socketPath)
  const metaPath = join(runtime, 'runner.meta.json')
  const meta: RunnerMeta = {
    pid: process.pid,
    socketPath,
    instanceId: randomUUID(),
    protocolVersion: RUNNER_PROTOCOL_VERSION,
    uid: runnerUid(),
    startedAt: Date.now(),
    persistenceMode: options.persistenceMode ?? 'detached_daemon',
  }
  const clients = new Map<Socket, Set<string>>()
  const server = createServer()
  const locks = new Map<string, ReturnType<typeof acquireRunnerLock>>()
  let sessions: RunnerSessions
  let closing: Promise<void> | undefined
  let idleTimer: NodeJS.Timeout | undefined

  function ensureLocked(path: string) {
    const directory = resolve(path)
    privateDirectory(directory)
    // A detached runner may outlive its state directory. Reacquire a missing
    // lock before writing, without displacing a new owner of the same path.
    if (!locks.get(directory)?.owned()) locks.set(directory, acquireRunnerLock(directory))
  }

  function release() {
    for (const lock of [...locks.values()].reverse()) lock.release()
  }

  function close(): Promise<void> {
    if (!closing) {
      clearTimeout(idleTimer)
      sessions.stop()
      for (const socket of clients.keys()) socket.destroy()
      closing = new Promise<void>((done) =>
        server.close(() => {
          rmSync(metaPath, { force: true })
          release()
          done()
        }),
      )
    }
    return closing
  }

  function dispatch(request: RunnerRequest, socket: Socket, subscriptions: Set<string>) {
    const { method, params } = request
    switch (method) {
      case 'getStatus':
      case 'handshake':
        return meta
      case 'ping':
        return 'pong' as const
      case 'listSessions':
        return sessions.list()
      case 'startSession': {
        const { ephemeralKey, ...intent } = params
        return sessions.start(intent, ephemeralKey)
      }
      case 'getAutopilot':
      case 'getTuning': {
        const job = sessions.snapshot(params.sessionId).job
        const snapshot = method === 'getAutopilot' ? job?.autopilot : job?.tuning
        if (!snapshot) throw Error('Unknown job')
        return snapshot
      }
      case 'resumeWithCredentials':
        return sessions.resumeWithCredentials(params.sessionId, params.ephemeralKey)
      case 'approveTuningRound':
        return sessions.approveTuningRound(params.sessionId, params.proposals)
      case 'hardenTuningCandidate':
        return sessions.harden(params.sessionId, params.candidateWorkspaceId)
      case 'reconcileSessions':
        return sessions.reconcile(params.projectRoot)
      case 'getSnapshot':
        return sessions.snapshot(params.sessionId)
      case 'cancelSession':
        return sessions.cancel(params.sessionId)
      case 'submitDecision':
        return sessions.submitDecision(params.sessionId, params.decision)
      case 'unsubscribe':
        return subscriptions.delete(params.sessionId)
      case 'subscribe': {
        const session = sessions.snapshot(params.sessionId)
        if (params.afterSeq > session.seq)
          throw new Error('Cursor exceeds session sequence')
        // Replay and registration are synchronous with respect to transition publication.
        subscriptions.add(params.sessionId)
        for (const event of session.events.slice(params.afterSeq)) send(socket, { event })
        return session.seq
      }
      case 'shutdown':
        socket.end(
          JSON.stringify({ id: request.id, result: true }) + '\n',
          () => void close(),
        )
        return
    }
  }

  server.on('connection', (socket) => {
    clearTimeout(idleTimer)
    const subscriptions = new Set<string>()
    clients.set(socket, subscriptions)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      clients.delete(socket)
      // A temporary profile that only queried status should not leave a daemon
      // behind. Never time out a runner with sessions or a user service.
      if (
        !closing &&
        !clients.size &&
        meta.persistenceMode === 'detached_daemon' &&
        !sessions.list().length
      )
        idleTimer = setTimeout(() => void close(), 30_000)
    })
    socket.setTimeout(3000, () => socket.destroy())
    let authenticated = false
    receiveLines(socket, 4 * 1024 * 1024, (line) => {
      const request = parseRequest(line)
      if (request.method === 'handshake') {
        if (
          request.params.instanceId === meta.instanceId &&
          request.params.protocolVersion === RUNNER_PROTOCOL_VERSION
        ) {
          checkOwnedSocket(socketPath)
          authenticated = true
          socket.setTimeout(0)
        } else authenticated = false
      }
      if (!authenticated) {
        socket.end(
          JSON.stringify({ id: request.id, error: 'Runner handshake rejected' }) + '\n',
        )
        return
      }
      try {
        const result = dispatch(request, socket, subscriptions)
        if (result !== undefined) send(socket, { id: request.id, result })
      } catch (error) {
        send(socket, {
          id: request.id,
          error: error instanceof Error ? error.message : 'Runner request failed',
        })
      }
    })
  })

  try {
    ensureLocked(runtime)
    const storage = new RunnerStorage(options, ensureLocked)
    if (existsSync(socketPath)) {
      checkOwnedSocket(socketPath)
      rmSync(socketPath)
    }
    const execute = createRunnerExecutor(options)
    sessions = new RunnerSessions(
      storage,
      meta.persistenceMode,
      options.executor ??
        ((task) => (task.session.job ? execute(task) : testExecutor(task))),
      (event) => {
        for (const [socket, subscriptions] of clients) {
          if (subscriptions.has(event.sessionId)) send(socket, { event })
        }
      },
    )
    await new Promise<void>((done, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        done()
      })
    })
    chmodSync(socketPath, 0o600)
    checkOwnedSocket(socketPath)
    writeAtomic(metaPath, meta)
    sessions.reconcile()
    return { meta, close }
  } catch (error) {
    if (server.listening) await close()
    else release()
    throw error
  }
}
