import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EccCliCommandError } from '../eccCli/cliProcess'
import { ShutdownCoordinator } from '../../main/shutdownCoordinator'
import { emptyShutdownBlockers, hasShutdownBlockers } from '../../main/shutdownBlockers'
import { RunnerClient, disconnectRunnerClients } from './runnerClient'
import { detectPersistenceCapability, ensureRunnerRunning } from './runnerLifecycle'
import {
  RUNNER_PROTOCOL_VERSION,
  validateIntent,
  type RunnerEvent,
  type SessionIntent,
} from './runnerProtocol'
import { startRunnerServer, type RunnerTaskExecutor } from './runnerServer'
import {
  detectFilesystemType,
  filesystemFromMounts,
  resolveRunnerPaths,
  RunnerStorage,
} from './runnerStorage'

const intent: SessionIntent = {
  sessionId: 'session-1',
  idempotencyKey: 'create-1',
  projectRoot: '/design',
  workspaceId: 'ws',
  kind: 'test_job',
}
let root: string
let paths: { stateDir: string; socketPath: string; receiptDir: string }
let server: Awaited<ReturnType<typeof startRunnerServer>> | undefined
async function start(executor?: RunnerTaskExecutor) {
  server = await startRunnerServer({ ...paths, executor })
  return server
}
async function connect(windowId?: number) {
  const client = new RunnerClient(paths.socketPath, windowId)
  await client.connect()
  return client
}
function raw(request: unknown) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(paths.socketPath)
    socket.once('error', reject)
    socket.once('data', (chunk) => {
      resolve(JSON.parse(chunk.toString()))
      socket.destroy()
    })
    socket.write(JSON.stringify(request) + '\n')
  })
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'runner-'))
  paths = {
    stateDir: join(root, 'state'),
    socketPath: join(root, 'run', 'runner.sock'),
    receiptDir: join(root, 'durable'),
  }
})
afterEach(async () => {
  disconnectRunnerClients({ kind: 'application' })
  await server?.close()
  server = undefined
  rmSync(root, { recursive: true, force: true })
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('user-level AI runner', () => {
  it('checks the user manager and linger flag and falls back when unavailable', async () => {
    vi.stubEnv('PATH', root)
    await expect(detectPersistenceCapability()).resolves.toBe('detached_daemon')
    writeFileSync(
      join(root, 'systemctl'),
      '#!/bin/sh\n[ "$1" = "--user" ] && echo running\n',
      { mode: 0o700 },
    )
    const login = join(root, 'loginctl')
    writeFileSync(login, '#!/bin/sh\necho Linger=no\n', { mode: 0o700 })
    await expect(detectPersistenceCapability()).resolves.toBe('detached_daemon')
    writeFileSync(
      login,
      '#!/bin/sh\n[ "$1" = "show-user" ] && [ "$4" = "Linger" ] && echo Linger=yes\n',
    )
    await expect(detectPersistenceCapability()).resolves.toBe('systemd_user')
  })

  it('refuses unsafe socket modes and malformed sessions before any work', async () => {
    const executor = vi.fn<RunnerTaskExecutor>()
    await start(executor)
    const client = await connect()
    await expect(
      client.startSession({ ...intent, projectRoot: 'relative' }),
    ).rejects.toThrow('disconnected')
    expect(executor).not.toHaveBeenCalled()
    chmodSync(paths.socketPath, 0o666)
    await expect(connect()).rejects.toThrow('Unsafe runner socket')
  })

  it('validates autopilot startMode and attachRunId before any work', () => {
    const autopilot = {
      projectRoot: '/design',
      workspaceId: 'ws',
      goalMode: 'safe_pass' as const,
      rtlPolicy: 'never_edit' as const,
    }
    const base: SessionIntent = {
      sessionId: 'session-1',
      idempotencyKey: 'create-1',
      projectRoot: '/design',
      workspaceId: 'ws',
      kind: 'autopilot',
      autopilot,
    }
    for (const startMode of ['fresh', 'resume_existing', 'attach_active'] as const)
      expect(
        validateIntent({ ...base, autopilot: { ...autopilot, startMode } }),
      ).toMatchObject({ kind: 'autopilot', autopilot: { startMode } })
    expect(
      validateIntent({
        ...base,
        autopilot: {
          ...autopilot,
          startMode: 'attach_active',
          attachRunId: 'manual_run-1',
        },
      }),
    ).toMatchObject({
      autopilot: { startMode: 'attach_active', attachRunId: 'manual_run-1' },
    })
    expect(() =>
      validateIntent({
        ...base,
        autopilot: { ...autopilot, startMode: 'bogus' as never },
      }),
    ).toThrow('Invalid runner input')
    expect(() =>
      validateIntent({
        ...base,
        autopilot: {
          ...autopilot,
          startMode: 'attach_active',
          attachRunId: '../escape',
        },
      }),
    ).toThrow('Invalid runner input')
  })

  it('requires a private socket, matching protocol and instance before any RPC', async () => {
    const { meta } = await start()
    const runtime = dirname(paths.socketPath)
    expect(statSync(runtime).mode & 0o777).toBe(0o700)
    expect(statSync(paths.socketPath).mode & 0o777).toBe(0o600)
    const metadata = join(runtime, 'runner.meta.json')
    expect(statSync(metadata).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(metadata, 'utf8'))).toEqual(meta)
    expect(meta.uid).toBe(process.getuid?.())
    for (const params of [
      { protocolVersion: 2, instanceId: meta.instanceId },
      { protocolVersion: RUNNER_PROTOCOL_VERSION, instanceId: 'wrong' },
    ]) {
      await expect(raw({ id: 1, method: 'handshake', params })).resolves.toMatchObject({
        error: 'Runner handshake rejected',
      })
    }
    await expect(raw({ id: 2, method: 'shutdown', params: null })).resolves.toMatchObject(
      { error: 'Runner handshake rejected' },
    )
    await expect((await connect()).ping()).resolves.toBe('pong')
    await expect(startRunnerServer(paths)).rejects.toThrow('already active')
  })

  it('persists intent before work, survives disconnect, and replays exactly once to independent subscribers', async () => {
    const advance = Promise.withResolvers<void>()
    let persisted: string | undefined
    const executor = vi.fn<RunnerTaskExecutor>(async ({ progress, requestDecision }) => {
      persisted = new RunnerStorage(paths).load()[0]?.status
      await advance.promise
      progress('step 1')
      progress('step 2')
      await requestDecision('Approve?')
      progress('step 3')
    })
    await start(executor)
    const first = await connect()
    const initial = await first.startSession(intent)
    expect(persisted).toBe('running')
    expect(initial.events[0].status).toBe('queued')
    const id = intent.sessionId
    const observed: RunnerEvent[] = []
    await first.subscribe(id, initial.seq, (e) => observed.push(e))
    first.disconnect()
    advance.resolve()
    await vi.waitFor(() =>
      expect(new RunnerStorage(paths).load()[0].status).toBe('awaiting_decision'),
    )
    const second = await ensureRunnerRunning({ paths })
    const snapshot = await second.getSnapshot(id)
    const replayed: RunnerEvent[] = []
    expect(await second.subscribe(id, initial.seq, (e) => replayed.push(e))).toBe(
      snapshot.seq,
    )
    expect(replayed).toEqual(snapshot.events.slice(initial.seq))
    expect(observed).toEqual([])
    expect(await second.startSession({ ...intent, sessionId: 'alias' })).toEqual(snapshot)
    expect(await second.startSession({ ...intent, idempotencyKey: 'other' })).toEqual(
      snapshot,
    )
    expect(executor).toHaveBeenCalledOnce()
    await first.connect()
    expect(observed).toEqual(replayed)
    await second.submitDecision(id, 'approved')
    await vi.waitFor(() => expect(observed.at(-1)?.status).toBe('completed'))
    const final = await second.getSnapshot(id)
    expect(replayed).toEqual(final.events.slice(initial.seq))
    expect(observed).toEqual(replayed)
    expect(await second.unsubscribe(id)).toBe(true)
    expect(await first.listSessions()).toHaveLength(1)
    await expect(second.submitDecision(id, 'again')).rejects.toThrow('No pending')
  })

  it('reclaims a dead PID, recovers durable intents after local state loss and never relaunches them', async () => {
    const running = await start()
    const client = await connect()
    await client.startSession(intent)
    const receipt = readdirSync(paths.receiptDir).find((name) => name.endsWith('.json'))!
    expect(statSync(join(paths.receiptDir, receipt)).mode & 0o777).toBe(0o600)
    await running.close()
    rmSync(paths.stateDir, { recursive: true })
    writeFileSync(
      join(dirname(paths.socketPath), 'runner.lock'),
      JSON.stringify({ pid: 2147483647 }),
    )
    const executor = vi.fn<RunnerTaskExecutor>()
    await start(executor)
    const reconnected = await connect()
    const recovered = await reconnected.startSession(intent)
    expect(recovered.status).toBe('recovering')
    expect(recovered.events.at(-2)?.status).toBe('awaiting_decision')
    expect(executor).not.toHaveBeenCalled()
  })

  it('isolates runners for different state homes sharing a runtime directory', async () => {
    const env = { XDG_RUNTIME_DIR: join(root, 'run') }
    const first = resolveRunnerPaths({ ...env, HOME: join(root, 'home') })
    const second = resolveRunnerPaths({ ...env, XDG_STATE_HOME: join(root, 'test') })
    expect(
      resolveRunnerPaths({ ...env, ECOS_AI_RUNNER_STATE_DIR: first.stateDir }),
    ).toEqual(first)
    server = await startRunnerServer(first)
    const client = await ensureRunnerRunning({ paths: first })
    await client.startSession(intent)
    const other = await startRunnerServer(second)
    try {
      const isolated = await ensureRunnerRunning({ paths: second })
      expect(await isolated.listSessions()).toEqual([])
      await isolated.startSession(intent)
      expect(new RunnerStorage(second).load()).toHaveLength(1)
      expect(await client.listSessions()).toHaveLength(1)
    } finally {
      await other.close()
    }
  })

  it('restores private receipt directories and locks after state is moved while running', async () => {
    await start()
    const client = await connect()
    renameSync(paths.stateDir, paths.stateDir + '.previous')
    renameSync(paths.receiptDir, paths.receiptDir + '.previous')
    await client.startSession(intent)
    for (const dir of [paths.stateDir, paths.receiptDir]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(JSON.parse(readFileSync(join(dir, 'runner.lock'), 'utf8')).pid).toBe(
        process.pid,
      )
    }
    for (const dir of [join(paths.stateDir, 'receipts'), paths.receiptDir]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(readdirSync(dir).filter((name) => name.endsWith('.json'))).toHaveLength(1)
    }
  })

  it('does not write into or unlock a state directory now owned by another runner', async () => {
    const { stateDir, socketPath } = paths
    server = await startRunnerServer({ stateDir, socketPath })
    const client = await connect()
    renameSync(stateDir, stateDir + '.previous')
    const other = await startRunnerServer({
      stateDir,
      socketPath: join(root, 'other', 'runner.sock'),
    })
    try {
      await expect(client.startSession(intent)).rejects.toThrow('already active')
      await server.close()
      expect(existsSync(join(stateDir, 'runner.lock'))).toBe(true)
      expect(readdirSync(join(stateDir, 'receipts'))).toEqual([])
    } finally {
      await other.close()
    }
  })

  it('retires an unused detached runner after the last client disconnects', async () => {
    await start()
    const client = await connect()
    await client.listSessions()
    vi.useFakeTimers()
    client.disconnect()
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(() => expect(existsSync(paths.socketPath)).toBe(false))
  })

  it('refuses to write through a replaced local receipts symlink', async () => {
    const local = { stateDir: paths.stateDir, socketPath: paths.socketPath }
    server = await startRunnerServer(local)
    const client = await connect()
    const receipts = join(paths.stateDir, 'receipts')
    renameSync(receipts, receipts + '.previous')
    symlinkSync(receipts + '.previous', receipts)
    await expect(client.startSession(intent)).rejects.toThrow('private')
    expect(readdirSync(receipts + '.previous')).toEqual([])
    expect(await client.listSessions()).toEqual([])
  })

  it('persists a safe ECC failure message from a throwing task executor', async () => {
    await start(async () => {
      throw new EccCliCommandError(
        1,
        '',
        'kind=error error=revision_conflict token=private',
      )
    })
    const client = await connect()
    const session = await client.startSession({
      ...intent,
      projectRoot: root,
      kind: 'autopilot',
      autopilot: {
        projectRoot: root,
        workspaceId: intent.workspaceId,
        goalMode: 'safe_pass',
        rtlPolicy: 'never_edit',
      },
    })
    await vi.waitFor(async () => {
      const failed = await client.getSnapshot(session.sessionId)
      expect(failed.status).toBe('failed')
      expect(failed.job?.autopilot?.errorMessage).toContain('工作区版本已变化')
      expect(JSON.stringify(failed)).not.toContain('token=private')
    })
  })

  it('cancels only on explicit request and handles executor failures without exposing errors', async () => {
    const executor = vi
      .fn<RunnerTaskExecutor>(async ({ requestDecision }) => {
        await requestDecision('Continue?')
      })
      .mockRejectedValueOnce(new Error('sensitive'))
    await start(executor)
    const client = await connect()
    const failed = await client.startSession(intent)
    await vi.waitFor(async () =>
      expect((await client.getSnapshot(failed.sessionId)).status).toBe('failed'),
    )
    expect(JSON.stringify(await client.getSnapshot(failed.sessionId))).not.toContain(
      'sensitive',
    )
    await client.startSession({ ...intent, sessionId: 'two', idempotencyKey: 'second' })
    const listener = vi.fn()
    await client.subscribe('two', 0, listener)
    await client.unsubscribe('two')
    listener.mockClear()
    await client.cancelSession('two')
    await vi.waitFor(async () =>
      expect((await client.getSnapshot('two')).status).toBe('cancelled'),
    )
    expect(listener).not.toHaveBeenCalled()
    await expect(client.shutdown()).resolves.toBe(true)
    await vi.waitFor(() => expect(existsSync(paths.socketPath)).toBe(false))
  })

  it('disconnects Electron clients by scope without blocking or cancelling runner work', async () => {
    await start()
    const first = await connect(1)
    const second = await connect(2)
    await first.startSession(intent)
    const cancelOperation = vi.fn()
    const forceTerminate = vi.fn()
    const coordinator = new ShutdownCoordinator({
      disconnectRunnerClients,
      approve: vi.fn(),
      cancelOperation,
      forceTerminate,
      listWindowIds: () => [],
      markCreationsUnfinished: vi.fn(),
      operationProjection: () => ({
        operations: [],
        finalizations: [],
        creations: [],
        generation: 0,
        outcomes: [],
      }),
      promptForce: vi.fn(),
      promptInitial: vi.fn(),
      requestRendererCleanup: vi.fn(),
    })
    expect(
      hasShutdownBlockers({ ...emptyShutdownBlockers(), detachedBackgroundSessions: 1 }),
    ).toBe(false)
    await coordinator.requestWindowClose(1)
    await coordinator.completeRendererCleanup(coordinator.status().attemptId!, 1, true)
    coordinator.windowClosed(1)
    await expect(first.ping()).rejects.toThrow('disconnected')
    await expect(second.ping()).resolves.toBe('pong')
    await coordinator.requestApplicationQuit()
    await expect(second.ping()).rejects.toThrow('disconnected')
    const client = await connect()
    expect((await client.getSnapshot(intent.sessionId)).status).toBe('awaiting_decision')
    expect(cancelOperation).not.toHaveBeenCalled()
    expect(forceTerminate).not.toHaveBeenCalled()
  })
})

it('matches the longest mount boundary, handles escapes and keeps durable receipts on network homes', () => {
  const mounts = String.raw`dev / ext4 rw 0 0
host:/share /homes nfs4 rw 0 0
dev /homes/local xfs rw 0 0
host:/share /space\040dir cifs rw 0 0`
  const detect = (path: string) => filesystemFromMounts(path, mounts)
  expect(detect('/homes/user')).toEqual({ fsType: 'nfs4', isNetworkFs: true })
  expect(detect('/homes/local/user').isNetworkFs).toBe(false)
  expect(detect('/homes2/user').fsType).toBe('ext4')
  expect(detect('/space dir/user').isNetworkFs).toBe(true)
  expect(filesystemFromMounts('/any', '').fsType).toBe('unknown')
  expect(detectFilesystemType(root).fsType).toBeTruthy()
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  const env = { HOME: '/homes/me' }
  const first = resolveRunnerPaths(env, detect)
  expect(first).toMatchObject({
    stateDir: expect.stringMatching(/^\/tmp\/ecos-ai-runner-/),
    receiptDir: '/homes/me/.local/state/ecos-ai-runner/receipts',
  })
  expect(warning).toHaveBeenCalledOnce()
  const second = resolveRunnerPaths({ HOME: '/homes/other' }, detect)
  expect(first.stateDir).not.toBe(second.stateDir)
  expect(first.socketPath).not.toBe(second.socketPath)
  const account = resolveRunnerPaths({ HOME: userInfo().homedir }, () => ({
    isNetworkFs: true,
    fsType: 'nfs4',
  }))
  expect(account.stateDir).toBe(`/tmp/ecos-ai-runner-${process.getuid?.()}`)
  expect(
    resolveRunnerPaths({ ...env, XDG_STATE_HOME: '/homes/local' }, detect).stateDir,
  ).toBe('/homes/local/ecos-ai-runner')
  expect(
    resolveRunnerPaths({ ...env, ECOS_AI_RUNNER_STATE_DIR: '/override' }, detect)
      .stateDir,
  ).toBe('/override')
})
