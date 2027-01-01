import type { EccRuntimeEvent } from '@ecos-studio/shared'
import { describe, expect, it } from 'vitest'

import {
  EccRpcRuntimeService,
  type EccRpcRuntimeClient,
  type EccRpcRuntimeSidecar,
} from './runtimeService'

interface RpcCall {
  method: string
  options?: { timeoutMs?: number }
  params?: Record<string, unknown>
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, reject, resolve }
}

function waitForQueuedOperation(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

class FakeRpcClient implements EccRpcRuntimeClient {
  readonly calls: RpcCall[] = []
  responses: Array<unknown | Promise<unknown>> = []
  readonly directory: string | null
  workspaceId: string

  constructor(directory: string | null, workspaceId = 'workspace-1') {
    this.directory = directory
    this.workspaceId = workspaceId
  }

  async call<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    this.calls.push(
      options === undefined ? { method, params } : { method, options, params },
    )

    if (method === 'rpc.hello') {
      return {
        capabilities: ['candidate.capabilities', 'candidate.rerun', 'candidate.resume'],
        eccVersion: '0.1.0',
        version: 1,
      } as T
    }

    if (
      (method === 'workspace.open' || method === 'workspace.create') &&
      this.directory
    ) {
      const queued = this.responses[0]
      if (
        queued &&
        typeof queued === 'object' &&
        queued !== null &&
        'workspaceId' in queued
      ) {
        return (await this.responses.shift()) as T
      }
      return {
        directory: this.directory,
        workspaceId: this.workspaceId,
      } as T
    }

    const response = this.responses.shift()
    if (response === undefined) {
      if (method === 'workspace.recover_interrupted') {
        return { recovered: [] } as T
      }
      throw new Error(`Unexpected RPC call without a queued response: ${method}`)
    }
    if (response instanceof Error) {
      throw response
    }
    return (await response) as T
  }
}

class FakeSidecar implements EccRpcRuntimeSidecar {
  client: FakeRpcClient
  logFile: string | null = '/tmp/ecc-rpc-runtime.log'
  shutdownCount = 0
  startCount = 0
  private started = false
  readonly directory: string | null

  constructor(client: FakeRpcClient, directory: string | null) {
    this.client = client
    this.directory = directory
  }

  async shutdown(): Promise<void> {
    this.shutdownCount += 1
    this.started = false
  }

  async start(): Promise<EccRpcRuntimeClient> {
    if (!this.started) {
      this.startCount += 1
      this.started = true
    }
    return this.client
  }
}

function createPool() {
  const events: EccRuntimeEvent[] = []
  const sidecars = new Map<string | null, FakeSidecar>()
  const clients = new Map<string | null, FakeRpcClient>()
  const sidecarEvents = new Map<string | null, (event: EccRuntimeEvent) => void>()
  let createCount = 0

  const service = new EccRpcRuntimeService({
    createSidecar: (directory, onEvent) => {
      createCount += 1
      const client = new FakeRpcClient(directory, `id-${directory ?? 'control'}`)
      const sidecar = new FakeSidecar(client, directory)
      clients.set(directory, client)
      sidecars.set(directory, sidecar)
      sidecarEvents.set(directory, onEvent)
      return sidecar
    },
    onEvent: (event) => events.push(event),
  })

  return {
    createCount: () => createCount,
    events,
    service,
    sidecarEvent: (directory: string | null, event: EccRuntimeEvent) => {
      sidecarEvents.get(directory)?.(event)
    },
    sidecars,
    clientFor(directory: string | null): FakeRpcClient {
      const client = clients.get(directory)
      if (!client) {
        throw new Error(`No client for directory: ${directory}`)
      }
      return client
    },
    sidecarFor(directory: string | null): FakeSidecar {
      const sidecar = sidecars.get(directory)
      if (!sidecar) {
        throw new Error(`No sidecar for directory: ${directory}`)
      }
      return sidecar
    },
  }
}

describe('EccRpcRuntimeService pool', () => {
  it('routes frontend-specific workspace payloads through the workspace pool', async () => {
    const pool = createPool()
    const workspace = await pool.service.createWorkspacePayload({
      cpu_filelist: '/work/cpu.f',
      directory: '/work/frontend',
    })
    const client = pool.clientFor('/work/frontend')
    client.responses.push({ state: 'Success', step: 'prepare' })

    await expect(
      pool.service.runStepPayload(workspace.workspaceHandle, {
        cpu: 'ysyx_22050550',
        rerun: true,
        step: 'prepare',
      }),
    ).resolves.toEqual({ state: 'Success', step: 'prepare' })

    expect(client.calls.at(-1)).toEqual({
      method: 'flow.run_step',
      options: { timeoutMs: 0 },
      params: {
        cpu: 'ysyx_22050550',
        rerun: true,
        step: 'prepare',
        workspaceId: 'id-/work/frontend',
      },
    })
  })

  it('returns the control runtime handshake without sending a second hello', async () => {
    const pool = createPool()
    const hello = await pool.service.callRuntime('rpc.hello', { version: 1 })
    expect(hello).toMatchObject({ version: 1 })
    expect(pool.clientFor(null).calls).toEqual([
      { method: 'rpc.hello', params: { version: 1 } },
    ])
  })

  it('routes generic frontend RPC calls through the control runtime', async () => {
    const pool = createPool()
    const request = pool.service.callRuntime('frontend.catalog')
    pool.clientFor(null).responses.push({ cores: ['ysyx_22050550'] })

    await expect(request).resolves.toEqual({
      cores: ['ysyx_22050550'],
    })
    expect(pool.clientFor(null).calls.at(-1)).toEqual({
      method: 'frontend.catalog',
      options: {},
      params: {},
    })
  })

  it('runs flow operations for different directories in parallel', async () => {
    const pool = createPool()
    const workspaceA = await pool.service.openWorkspace({ directory: '/work/a' })
    const workspaceB = await pool.service.openWorkspace({ directory: '/work/b' })

    const blockedA = deferred<{ rerun: boolean }>()
    pool.clientFor('/work/a').responses.push(blockedA.promise)
    pool.clientFor('/work/b').responses.push({ rerun: false })

    const flowA = pool.service.runFlow({
      rerun: false,
      workspaceHandle: workspaceA.workspaceHandle,
    })
    const flowB = pool.service.runFlow({
      rerun: false,
      workspaceHandle: workspaceB.workspaceHandle,
    })
    await waitForQueuedOperation()

    expect(pool.events).toContainEqual(
      expect.objectContaining({
        method: 'flow.run',
        type: 'operation.started',
        workspaceDirectory: '/work/a',
        workspaceHandle: workspaceA.workspaceHandle,
      }),
    )
    expect(pool.events).toContainEqual(
      expect.objectContaining({
        method: 'flow.run',
        type: 'operation.started',
        workspaceDirectory: '/work/b',
        workspaceHandle: workspaceB.workspaceHandle,
      }),
    )

    await expect(flowB).resolves.toEqual({ rerun: false })
    expect(pool.events).toContainEqual(
      expect.objectContaining({
        method: 'flow.run',
        type: 'operation.completed',
        workspaceDirectory: '/work/b',
      }),
    )

    blockedA.resolve({ rerun: false })
    await expect(flowA).resolves.toEqual({ rerun: false })
  })

  it('returns the post-recovery workspace revision when opening a workspace', async () => {
    const pool = createPool()
    const opening = pool.service.openWorkspace({ directory: '/work/demo' })
    pool.clientFor('/work/demo').responses.push({
      recovered: [
        {
          logFile: '/work/demo/05_placement_placeopt/log/placement.log',
          operationId: 'operation-previous',
          step: 'place',
          tool: 'placeopt',
        },
      ],
      workspaceRevision: 12,
    })

    const workspace = await opening

    expect(workspace.workspaceRevision).toBe(12)
  })

  it('checks for an interrupted marker when a workspace opens', async () => {
    const pool = createPool()
    await pool.service.openWorkspace({ directory: '/work/demo' })

    expect(
      pool
        .clientFor('/work/demo')
        .calls.filter((call) => call.method === 'workspace.recover_interrupted'),
    ).toEqual([
      {
        method: 'workspace.recover_interrupted',
        params: { workspaceId: 'id-/work/demo' },
      },
    ])
  })

  it('skips interrupted recovery when ECC reuses an active session', async () => {
    const pool = createPool()
    const opening = pool.service.openWorkspace({ directory: '/work/demo' })
    pool.clientFor('/work/demo').responses.push({
      directory: '/work/demo',
      reused: true,
      workspaceId: 'id-/work/demo',
    })

    await opening

    expect(
      pool
        .clientFor('/work/demo')
        .calls.filter((call) => call.method === 'workspace.recover_interrupted'),
    ).toEqual([])
  })

  it('reuses one sidecar for the same directory and creates one per directory', async () => {
    const pool = createPool()
    await pool.service.openWorkspace({ directory: '/work/demo' })
    await pool.service.openWorkspace({ directory: '/work/demo' })
    await pool.service.openWorkspace({ directory: '/work/other' })

    expect(pool.createCount()).toBe(2)
    expect(pool.sidecarFor('/work/demo').startCount).toBe(1)
    expect(pool.sidecarFor('/work/other').startCount).toBe(1)
  })

  it('serializes operations for the same directory', async () => {
    const pool = createPool()
    const workspace = await pool.service.openWorkspace({ directory: '/work/demo' })
    const client = pool.clientFor('/work/demo')
    const firstFlow = deferred<{ rerun: boolean }>()
    client.responses.push(firstFlow.promise, { rerun: false })

    const first = pool.service.runFlow({
      rerun: false,
      workspaceHandle: workspace.workspaceHandle,
    })
    const second = pool.service.runFlow({
      rerun: false,
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()

    expect(client.calls.filter((call) => call.method === 'flow.run')).toHaveLength(1)

    firstFlow.resolve({ rerun: false })
    await expect(first).resolves.toEqual({ rerun: false })
    await expect(second).resolves.toEqual({ rerun: false })
    expect(client.calls.filter((call) => call.method === 'flow.run')).toHaveLength(2)
  })

  it('shuts down and removes a runtime when its last handle closes', async () => {
    const pool = createPool()
    const first = await pool.service.openWorkspace({ directory: '/work/demo' })
    const second = await pool.service.openWorkspace({ directory: '/work/demo' })
    const client = pool.clientFor('/work/demo')
    const sidecar = pool.sidecarFor('/work/demo')

    // First close keeps shared ECC id; no workspace.close RPC when another handle remains.
    await expect(
      pool.service.closeWorkspace({ workspaceHandle: first.workspaceHandle }),
    ).resolves.toEqual({ ok: true })
    expect(sidecar.shutdownCount).toBe(0)

    // Final close sends workspace.close then shuts down the sidecar.
    client.responses.push({ ok: true })
    await expect(
      pool.service.closeWorkspace({ workspaceHandle: second.workspaceHandle }),
    ).resolves.toEqual({ ok: true })
    expect(sidecar.shutdownCount).toBe(1)

    const previousCreateCount = pool.createCount()
    await pool.service.openWorkspace({ directory: '/work/demo' })
    expect(pool.createCount()).toBe(previousCreateCount + 1)
  })

  it('tracks runtime activity per directory independently', async () => {
    const pool = createPool()
    const workspaceA = await pool.service.openWorkspace({ directory: '/work/a' })
    await pool.service.openWorkspace({ directory: '/work/b' })

    const blocked = deferred<{ rerun: boolean }>()
    pool.clientFor('/work/a').responses.push(blocked.promise)

    const flow = pool.service.runFlow({
      rerun: false,
      workspaceHandle: workspaceA.workspaceHandle,
    })
    await waitForQueuedOperation()

    expect(pool.service.activeWorkspaceDirectory).toBe('/work/a')
    expect(pool.service.hasActiveOperations()).toBe(true)
    expect(pool.service.hasPendingRuntimeWork()).toBe(true)
    expect(pool.service.hasPendingRuntimeWork([workspaceA.workspaceHandle])).toBe(true)
    expect(pool.service.isWorkspaceRuntimeActive('/work/a')).toBe(true)
    expect(pool.service.isWorkspaceRuntimeActive('/work/b')).toBe(false)

    blocked.resolve({ rerun: false })
    await flow
    expect(pool.service.isWorkspaceRuntimeActive('/work/a')).toBe(false)
    expect(pool.service.hasActiveOperations()).toBe(false)
    expect(pool.service.hasPendingRuntimeWork()).toBe(false)
  })

  it('aggregates onEvent listeners and supports unsubscribe', async () => {
    const pool = createPool()
    const seen: EccRuntimeEvent[] = []
    const unsubscribe = pool.service.onEvent((event) => {
      seen.push(event)
    })

    await pool.service.openWorkspace({ directory: '/work/demo' })
    expect(seen.some((event) => event.type === 'runtime.ready')).toBe(true)

    unsubscribe()
    const before = seen.length
    await pool.service.openWorkspace({ directory: '/work/other' })
    expect(seen).toHaveLength(before)
  })

  it('routes handles when ECC returns a resolved directory different from the request', async () => {
    const sidecars = new Map<string | null, FakeSidecar>()
    const clients = new Map<string | null, FakeRpcClient>()
    const service = new EccRpcRuntimeService({
      createSidecar: (directory, _onEvent) => {
        const client = new FakeRpcClient(directory, `id-${directory ?? 'control'}`)
        const originalCall = client.call.bind(client)
        client.call = async <T>(
          method: string,
          params?: Record<string, unknown>,
          options?: { timeoutMs?: number },
        ): Promise<T> => {
          if (method === 'workspace.open') {
            client.calls.push(
              options === undefined ? { method, params } : { method, options, params },
            )
            return {
              directory: '/work/real',
              workspaceId: 'real-1',
            } as T
          }
          return originalCall(method, params, options)
        }
        const sidecar = new FakeSidecar(client, directory)
        clients.set(directory, client)
        sidecars.set(directory, sidecar)
        return sidecar
      },
    })

    const opened = await service.openWorkspace({ directory: '/work/link' })
    expect(opened.directory).toBe('/work/real')

    // Canonical path should reuse the aliased sidecar instead of spawning another.
    const createCountBefore = sidecars.size
    await service.openWorkspace({ directory: '/work/real' })
    expect(sidecars.size).toBe(createCountBefore)
  })

  it('does not interrupt a sibling directory when one sidecar exits', async () => {
    const pool = createPool()
    const workspaceA = await pool.service.openWorkspace({ directory: '/work/a' })
    const workspaceB = await pool.service.openWorkspace({ directory: '/work/b' })

    pool.sidecarEvent('/work/a', {
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })

    pool.clientFor('/work/b').responses.push({ rerun: false })
    await expect(
      pool.service.runFlow({
        rerun: false,
        workspaceHandle: workspaceB.workspaceHandle,
      }),
    ).resolves.toEqual({ rerun: false })

    // Exit cleared eccWorkspaceId; next call re-handshakes and reopens.
    const clientA = pool.clientFor('/work/a')
    clientA.workspaceId = 'a-2'
    clientA.responses.push({ rerun: false })
    await expect(
      pool.service.runFlow({
        rerun: false,
        workspaceHandle: workspaceA.workspaceHandle,
      }),
    ).resolves.toEqual({ rerun: false })
  })
})
