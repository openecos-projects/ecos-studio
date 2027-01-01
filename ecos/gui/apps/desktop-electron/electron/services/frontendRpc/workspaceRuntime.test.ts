import type { EccRuntimeEvent } from '@ecos-studio/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  EccWorkspaceRuntime,
  type EccRpcRuntimeClient,
  type EccRpcRuntimeSidecar,
} from './workspaceRuntime'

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

  async call<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    this.calls.push(
      options === undefined ? { method, params } : { method, options, params },
    )
    if (method === 'rpc.hello') {
      const queued = this.responses[0]
      if (
        queued &&
        typeof queued === 'object' &&
        queued !== null &&
        'capabilities' in queued
      ) {
        return (await this.responses.shift()) as T
      }
      return {
        capabilities: ['candidate.capabilities', 'candidate.rerun', 'candidate.resume'],
        eccVersion: '0.1.0',
        version: 1,
      } as T
    }
    const response = this.responses.shift()
    if (response instanceof Error) {
      throw response
    }
    return (await response) as T
  }
}

class FakeSidecar implements EccRpcRuntimeSidecar {
  client: FakeRpcClient
  logFile: string | null = '/tmp/ecc-rpc-runtime.log'
  relocateLogFileFrom = vi.fn()
  shutdownCount = 0
  startCount = 0

  constructor(client: FakeRpcClient) {
    this.client = client
  }

  async shutdown(): Promise<void> {
    this.shutdownCount += 1
    return
  }

  async start(): Promise<EccRpcRuntimeClient> {
    this.startCount += 1
    return this.client
  }
}

function createService(
  directory = '/work/demo',
  listener?: (event: EccRuntimeEvent) => void,
) {
  const client = new FakeRpcClient()
  const events: EccRuntimeEvent[] = []
  let sidecarEvent: ((event: EccRuntimeEvent) => void) | null = null
  const sidecar = new FakeSidecar(client)
  const service = new EccWorkspaceRuntime({
    createSidecar: (onEvent) => {
      sidecarEvent = onEvent
      return sidecar
    },
    directory,
    onEvent: (event) => {
      events.push(event)
      listener?.(event)
    },
  })
  return {
    client,
    events,
    service,
    sidecar,
    sidecarEvent: (event: EccRuntimeEvent) => sidecarEvent?.(event),
  }
}

describe('EccWorkspaceRuntime', () => {
  it('creates a workspace from a runtime-specific payload', async () => {
    const { client, service } = createService('/work/frontend')
    client.responses.push({ directory: '/work/frontend', workspaceId: 'frontend-1' })

    await expect(
      service.createWorkspacePayload({
        cpu_filelist: '/work/cpu.f',
        directory: '/work/frontend',
        soc_harness_id: 'ysyx-am-soc',
      }),
    ).resolves.toMatchObject({ directory: '/work/frontend' })

    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.create',
      options: { timeoutMs: 0 },
      params: {
        cpu_filelist: '/work/cpu.f',
        directory: '/work/frontend',
        soc_harness_id: 'ysyx-am-soc',
      },
    })
  })

  it('binds sidecar progress events to the active GUI operation', async () => {
    const { client, events, service, sidecarEvent } = createService()
    const flowResult = deferred<{ rerun: boolean }>()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      flowResult.promise,
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    const running = service.runFlow({
      rerun: false,
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()
    const started = events.find(
      (event): event is Extract<EccRuntimeEvent, { type: 'operation.started' }> =>
        event.type === 'operation.started' && event.method === 'flow.run',
    )

    sidecarEvent({
      data: { state: 'Success', step: 'prepare' },
      method: 'flow.run',
      phase: 'stdout',
      step: 'prepare',
      type: 'operation.progress',
    })

    expect(events).toContainEqual({
      data: { state: 'Success', step: 'prepare' },
      method: 'flow.run',
      operationId: started?.operationId,
      phase: 'stdout',
      step: 'prepare',
      type: 'operation.progress',
      workspaceDirectory: '/work/demo',
      workspaceHandle: workspace.workspaceHandle,
    })

    flowResult.resolve({ rerun: false })
    await expect(running).resolves.toEqual({ rerun: false })
  })

  it('binds a late sidecar progress event to the active workspace session', async () => {
    const { client, events, service, sidecarEvent } = createService('/work/frontend')
    client.responses.push({ directory: '/work/frontend', workspaceId: 'frontend-1' })

    const workspace = await service.openWorkspace({ directory: '/work/frontend' })
    sidecarEvent({
      data: { directory: '/work/frontend', step: 'prepare' },
      method: 'flow.run',
      phase: 'started',
      step: 'prepare',
      type: 'operation.progress',
    })

    expect(events).toContainEqual({
      data: { directory: '/work/frontend', step: 'prepare' },
      method: 'flow.run',
      phase: 'started',
      step: 'prepare',
      type: 'operation.progress',
      workspaceDirectory: '/work/frontend',
      workspaceHandle: workspace.workspaceHandle,
    })
  })

  it('cancels the matching in-flight operation and emits a cancelled event', async () => {
    const { client, events, service, sidecar } = createService('/work/frontend')
    client.responses.push(
      { capabilities: [], eccVersion: '0.1.0', version: 1 },
      { directory: '/work/frontend', workspaceId: 'workspace-1' },
    )
    const workspace = await service.openWorkspace({ directory: '/work/frontend' })
    const blockedFlow = deferred<{ rerun: boolean }>()
    client.responses.push(blockedFlow.promise)

    const flow = service.runFlow({
      rerun: false,
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()
    const started = events.find(
      (event): event is Extract<EccRuntimeEvent, { type: 'operation.started' }> =>
        event.type === 'operation.started' && event.method === 'flow.run',
    )

    await expect(service.cancelOperationLegacy(started?.operationId)).resolves.toEqual({
      cancelled: true,
      operationId: started?.operationId,
    })
    expect(sidecar.shutdownCount).toBe(1)

    blockedFlow.reject(new Error('RPC sidecar exited.'))
    await expect(flow).rejects.toThrow('RPC sidecar exited.')
    expect(events).toContainEqual(
      expect.objectContaining({
        method: 'flow.run',
        operationId: started?.operationId,
        type: 'operation.cancelled',
        workspaceHandle: workspace.workspaceHandle,
      }),
    )
  })

  it('does not cancel an operation when the requested id does not match', async () => {
    const { service, sidecar } = createService()

    await expect(service.cancelOperationLegacy('operation-other')).resolves.toEqual({
      cancelled: false,
      operationId: 'operation-other',
    })
    expect(sidecar.shutdownCount).toBe(0)
  })

  it('handshakes before the first workspace RPC', async () => {
    const { client, events, service, sidecar } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })

    const result = await service.openWorkspace({ directory: '/work/demo' })

    expect(sidecar.startCount).toBe(1)
    expect(client.calls).toEqual([
      { method: 'rpc.hello', params: { version: 1 } },
      { method: 'workspace.open', params: { directory: '/work/demo' } },
    ])
    expect(result).toEqual({
      directory: '/work/demo',
      workspaceHandle: expect.stringMatching(/^workspace-/),
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    expect(events).toContainEqual({
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })
  })

  it('moves a legacy sidecar log before rerunning a flow step', async () => {
    const { client, service, sidecar } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { state: 'Success', step: 'placement' },
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await expect(
      service.runStepPayload(workspace.workspaceHandle, {
        expectedWorkspaceRevision: 1,
        rerun: true,
        step: 'placement',
      }),
    ).resolves.toEqual({ state: 'Success', step: 'placement' })

    expect(sidecar.relocateLogFileFrom).toHaveBeenCalledWith('/work/demo')
    expect(client.calls.at(-1)).toEqual({
      method: 'flow.run_step',
      options: { timeoutMs: 0 },
      params: {
        expectedWorkspaceRevision: 1,
        rerun: true,
        step: 'placement',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('emits rerun metadata when a full flow rerun starts', async () => {
    const { client, events, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { rerun: true },
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.runFlow({
      expectedWorkspaceRevision: 1,
      rerun: true,
      workspaceHandle: workspace.workspaceHandle,
    })

    expect(events).toContainEqual(
      expect.objectContaining({
        method: 'flow.run',
        rerun: true,
        type: 'operation.started',
        workspaceDirectory: '/work/demo',
        workspaceHandle: workspace.workspaceHandle,
      }),
    )
  })

  it('moves a legacy sidecar log before sending a rerun request', async () => {
    const { client, service, sidecar } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { rerun: true },
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.runFlow({
      expectedWorkspaceRevision: 1,
      rerun: true,
      workspaceHandle: workspace.workspaceHandle,
    })

    expect(sidecar.relocateLogFileFrom).toHaveBeenCalledWith('/work/demo')
    expect(client.calls.at(-1)).toEqual({
      method: 'flow.run',
      options: { timeoutMs: 0 },
      params: {
        expectedWorkspaceRevision: 1,
        rerun: true,
        workspaceId: 'workspace-1',
      },
    })
  })

  it('cleans runtime activity tracking when an operation-started listener throws', async () => {
    const { client, service } = createService('/work/demo', (event) => {
      if (event.type === 'operation.started' && event.method === 'flow.run') {
        throw new Error('listener failed')
      }
    })
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.runFlow({
        expectedWorkspaceRevision: 1,
        rerun: false,
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).rejects.toThrow('listener failed')

    expect(service.isActive()).toBe(false)
  })

  it('enriches unexpected runtime exits with the in-flight operation', async () => {
    const { client, events, service, sidecarEvent } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    const blockedFlow = deferred<{ rerun: boolean }>()
    client.responses.push(blockedFlow.promise)

    const flow = service.runFlow({
      rerun: false,
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()
    const started = events.find(
      (event): event is Extract<EccRuntimeEvent, { type: 'operation.started' }> =>
        event.type === 'operation.started' && event.method === 'flow.run',
    )

    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })

    expect(events).toContainEqual(
      expect.objectContaining({
        interruptedOperationId: started?.operationId,
        reason: 'unexpected',
        type: 'runtime.exited',
        workspaceDirectory: '/work/demo',
        workspaceHandle: workspace.workspaceHandle,
      }),
    )

    blockedFlow.resolve({ rerun: false })
    await expect(flow).resolves.toEqual({ rerun: false })
  })

  it('restarts and reopens the active workspace on the next call after exit', async () => {
    const { client, service, sidecar, sidecarEvent } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      { recovered: [] },
      { rerun: false },
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })

    await vi.waitFor(() => {
      expect(client.calls).toContainEqual({
        method: 'workspace.recover_interrupted',
        params: { workspaceId: 'workspace-2' },
      })
    })

    await expect(
      service.runFlow({
        expectedWorkspaceRevision: 1,
        rerun: false,
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toEqual({ rerun: false })

    expect(sidecar.startCount).toBe(3)
    expect(client.calls).toEqual([
      { method: 'rpc.hello', params: { version: 1 } },
      { method: 'workspace.open', params: { directory: '/work/demo' } },
      { method: 'rpc.hello', params: { version: 1 } },
      { method: 'workspace.open', params: { directory: '/work/demo' } },
      { method: 'workspace.recover_interrupted', params: { workspaceId: 'workspace-2' } },
      {
        method: 'flow.run',
        options: { timeoutMs: 0 },
        params: {
          expectedWorkspaceRevision: 1,
          rerun: false,
          workspaceId: 'workspace-2',
        },
      },
    ])
  })

  it('recovers a persisted interruption when the start notification was lost', async () => {
    const { client, service, sidecarEvent } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      { recovered: [] },
    )
    await service.openWorkspace({ directory: '/work/demo' })

    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })

    await vi.waitFor(() => {
      expect(client.calls).toContainEqual({
        method: 'workspace.recover_interrupted',
        params: { workspaceId: 'workspace-2' },
      })
    })
    expect(client.calls.at(-1)?.params).not.toHaveProperty('operationId')
  })

  it('prevents an exit loop until the next frontend run', async () => {
    const { client, events, service, sidecarEvent } = createService()
    const exit = {
      type: 'runtime.exited',
      reason: 'unexpected',
      code: 1,
      signal: null,
    } as const
    const session = (workspaceId: string) => ({ directory: '/work/demo', workspaceId })
    client.responses.push(session('first'), session('second'), { recovered: [] })
    const { workspaceHandle } = await service.openWorkspace({ directory: '/work/demo' })
    sidecarEvent(exit)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('runtime.idle'))
    sidecarEvent(exit)
    await waitForQueuedOperation()
    expect(events.at(-1)?.type).toBe('runtime.exited')
    client.responses.push(session('third'), { rerun: false }, session('fourth'), {
      recovered: [],
    })
    await service.runFlow({ workspaceHandle })
    sidecarEvent(exit)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('runtime.idle'))
    expect(
      client.calls
        .filter(({ method }) => method === 'workspace.recover_interrupted')
        .map(({ params }) => params?.workspaceId),
    ).toEqual(['second', 'fourth'])
  })

  it('publishes the recovered workspace revision', async () => {
    const { client, events, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1', workspaceRevision: 11 },
      {
        recovered: [
          {
            logFile: '/work/demo/05_placement_placeopt/log/placement.log',
            operationId: 'operation-place',
            step: 'place',
            tool: 'placeopt',
          },
        ],
        workspaceRevision: 12,
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    const recovery = await service.recoverInterrupted(workspace.workspaceHandle)

    expect(recovery.workspaceRevision).toBe(12)
    expect(events).toContainEqual(
      expect.objectContaining({
        data: { workspaceRevision: 12 },
        method: 'workspace.recover_interrupted',
        phase: 'recovered',
        type: 'operation.progress',
        workspaceHandle: workspace.workspaceHandle,
      }),
    )
  })

  it('reopens retained sessions when the sidecar returns a new client', async () => {
    const { client, service, sidecar } = createService()
    const workspaceBindings = {
      inputs: {},
      pdk: { root: '/pdks/ics55', version: '2.0.0' },
    }
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({
      directory: '/work/demo',
      workspaceBindings,
    })
    const replacementClient = new FakeRpcClient()
    replacementClient.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      { rerun: false },
    )
    sidecar.client = replacementClient

    await expect(
      service.runFlow({
        expectedWorkspaceRevision: 1,
        rerun: false,
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toEqual({ rerun: false })

    expect(replacementClient.calls).toEqual([
      { method: 'rpc.hello', params: { version: 1 } },
      {
        method: 'workspace.open',
        params: { directory: '/work/demo', workspaceBindings },
      },
      {
        method: 'flow.run',
        options: { timeoutMs: 0 },
        params: {
          expectedWorkspaceRevision: 1,
          rerun: false,
          workspaceId: 'workspace-2',
        },
      },
    ])
  })

  it('closes a shared ECC workspace only after its final GUI handle is released', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-shared' },
      { directory: '/work/demo', workspaceId: 'workspace-shared' },
      { ok: true },
    )

    const first = await service.openWorkspace({ directory: '/work/demo' })
    const second = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.closeWorkspace({ workspaceHandle: first.workspaceHandle }),
    ).resolves.toEqual({ ok: true })
    expect(client.calls.filter((call) => call.method === 'workspace.close')).toHaveLength(
      0,
    )

    await expect(
      service.closeWorkspace({ workspaceHandle: second.workspaceHandle }),
    ).resolves.toEqual({ ok: true })
    expect(client.calls.filter((call) => call.method === 'workspace.close')).toEqual([
      {
        method: 'workspace.close',
        params: { workspaceId: 'workspace-shared' },
      },
    ])
  })

  it('does not send a stale workspace id when close replaces the sidecar client', async () => {
    const { client, service, sidecar } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    const replacementClient = new FakeRpcClient()
    sidecar.client = replacementClient

    await expect(
      service.closeWorkspace({ workspaceHandle: workspace.workspaceHandle }),
    ).resolves.toEqual({ ok: true })

    expect(replacementClient.calls).toEqual([
      { method: 'rpc.hello', params: { version: 1 } },
    ])
    await expect(
      service.runFlow({
        rerun: false,
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).rejects.toThrow('Workspace session not found')
  })

  it('releases the GUI handle when server-side workspace close fails', async () => {
    const { client, service } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push(new Error('server close failed'))

    await expect(
      service.closeWorkspace({ workspaceHandle: workspace.workspaceHandle }),
    ).rejects.toThrow('server close failed')
    await expect(
      service.runFlow({
        rerun: false,
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).rejects.toThrow('Workspace session not found')
  })
})
