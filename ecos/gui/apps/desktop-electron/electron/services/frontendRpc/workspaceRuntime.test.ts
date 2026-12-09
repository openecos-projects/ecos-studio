import { createHash } from 'node:crypto'
import type {
  EccPersistedEngineeringSnapshot,
  EccRuntimeEvent,
} from '@ecos-studio/shared'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  EccWorkspaceRuntime,
  type EccRpcRuntimeClient,
  type EccRpcRuntimeSidecar,
} from './workspaceRuntime'
import type { JsonRpcNotificationPayload } from './jsonRpcClient'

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
  options: Pick<
    ConstructorParameters<typeof EccWorkspaceRuntime>[0],
    'managementRpc' | 'lazyWorkspaceOpen'
  > = {},
) {
  const client = new FakeRpcClient()
  const events: EccRuntimeEvent[] = []
  let sidecarEvent: ((event: EccRuntimeEvent) => void) | null = null
  let sidecarNotification: ((notification: JsonRpcNotificationPayload) => void) | null =
    null
  const sidecar = new FakeSidecar(client)
  const service = new EccWorkspaceRuntime({
    createSidecar: (onEvent, onNotification) => {
      sidecarEvent = onEvent
      sidecarNotification = onNotification
      return sidecar
    },
    directory,
    onEvent: (event) => events.push(event),
    ...options,
  })
  return {
    client,
    events,
    service,
    sidecar,
    sidecarEvent: (event: EccRuntimeEvent) => sidecarEvent?.(event),
    sidecarNotification: (notification: JsonRpcNotificationPayload) =>
      sidecarNotification?.(notification),
  }
}

describe('EccWorkspaceRuntime', () => {
  it('updates canonical configuration with the current machine bindings', async () => {
    const { client, service } = createService()
    const workspaceBindings = {
      mpc: { template: { design: 'gcd' } },
      pdk: { root: '/pdks/old' },
    }
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const opened = await service.openWorkspace({
      directory: '/work/demo',
      workspaceBindings,
    })
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 2,
    })

    await expect(
      service.updateWorkspaceConfiguration({
        commandId: 'configuration-1',
        configuration: {
          design: { name: 'gcd', topModule: 'gcd', clockPort: 'clk' },
          parameters: { frequency_max: 200 },
          pdk: { familyId: 'ics55' },
        },
        expectedWorkspaceRevision: 1,
        pdkRoot: '/pdks/current',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).resolves.toMatchObject({ workspaceRevision: 2 })

    expect(client.calls.at(-1)).toMatchObject({
      method: 'workspace.configuration.update',
      params: {
        commandId: 'configuration-1',
        expectedWorkspaceRevision: 1,
        workspaceBindings: {
          mpc: { template: { design: 'gcd' } },
          pdk: { root: '/pdks/current' },
        },
        workspaceId: 'workspace-1',
      },
    })
    expect(service.workspaceSession(opened.workspaceHandle).workspaceRevision).toBe(2)
  })

  it('forwards retainBackup on workspace updates only when set', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      backupDirectory: '/work/.demo.replace-backup-1',
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 2,
    })

    await expect(
      service.updateWorkspace({
        commandId: 'update-1',
        expectedWorkspaceRevision: 1,
        retainBackup: true,
        workspaceBindings: { pdk: { root: '/pdks/ics55' } },
        workspaceHandle: opened.workspaceHandle,
        workspaceSpec: { design: { name: 'gcd' } },
      }),
    ).resolves.toMatchObject({
      backupDirectory: '/work/.demo.replace-backup-1',
      workspaceRevision: 2,
    })

    expect(client.calls.at(-1)).toMatchObject({
      method: 'workspace.update',
      params: {
        commandId: 'update-1',
        expectedWorkspaceRevision: 1,
        retainBackup: true,
        workspaceBindings: { pdk: { root: '/pdks/ics55' } },
        workspaceId: 'workspace-1',
        workspaceSpec: { design: { name: 'gcd' } },
      },
    })
    expect(service.workspaceSession(opened.workspaceHandle).workspaceRevision).toBe(2)

    // Permanent replacement omits the flag so older ECC sidecars accept it.
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 3,
    })
    await service.updateWorkspace({
      commandId: 'update-2',
      expectedWorkspaceRevision: 2,
      workspaceBindings: { pdk: { root: '/pdks/ics55' } },
      workspaceHandle: opened.workspaceHandle,
      workspaceSpec: { design: { name: 'gcd' } },
    })
    expect(client.calls.at(-1)).toMatchObject({ method: 'workspace.update' })
    expect(client.calls.at(-1)?.params).not.toHaveProperty('retainBackup')
  })

  it('reads Step Configuration without entering the operation queue', async () => {
    const { client, service, events } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      parameters: [
        {
          applies: 'cts',
          default: 0.08,
          description: 'CTS skew bound',
          param: 'cts.skew_bound',
          type: 'float',
          value: 0.08,
        },
      ],
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })

    await expect(
      service.readWorkspaceStepConfiguration({
        step: 'CTS',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).resolves.toMatchObject({ status: 'available', workspaceRevision: 4 })

    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.step_configuration.read',
      params: { step: 'CTS', workspaceId: 'workspace-1' },
    })
    expect(
      events.filter(
        (event) =>
          'method' in event && event.method === 'workspace.step_configuration.read',
      ),
    ).toEqual([])
    expect(service.isActive()).toBe(false)
  })

  it('reuses a committed Step Configuration for the same Workspace Revision', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    const configuration = {
      parameters: [
        {
          applies: 'cts',
          default: 0.08,
          description: 'CTS skew bound',
          param: 'cts.skew_bound',
          type: 'float',
          value: 0.08,
        },
      ],
      status: 'available' as const,
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    }
    client.responses.push(configuration)

    await expect(
      service.readWorkspaceStepConfiguration({
        step: 'CTS',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).resolves.toMatchObject({ status: 'available', workspaceRevision: 4 })
    await expect(
      service.readWorkspaceStepConfiguration({
        step: 'CTS',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).resolves.toEqual(configuration)

    expect(
      client.calls.filter((call) => call.method === 'workspace.step_configuration.read'),
    ).toHaveLength(1)
  })

  it('coalesces in-flight Step Configuration reads for the same Revision', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    const pending = deferred<Record<string, unknown>>()
    client.responses.push(pending.promise)

    const first = service.readWorkspaceStepConfiguration({
      step: 'CTS',
      workspaceHandle: opened.workspaceHandle,
    })
    const second = service.readWorkspaceStepConfiguration({
      step: 'CTS',
      workspaceHandle: opened.workspaceHandle,
    })
    pending.resolve({
      parameters: [],
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ status: 'available', workspaceRevision: 4 }),
      expect.objectContaining({ status: 'available', workspaceRevision: 4 }),
    ])
    expect(
      client.calls.filter((call) => call.method === 'workspace.step_configuration.read'),
    ).toHaveLength(1)
  })

  it('invalidates cached Step Configuration after a Step Parameter update', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      parameters: [
        {
          applies: 'cts',
          default: 0.08,
          description: '',
          param: 'cts.skew_bound',
          type: 'float',
          value: 0.08,
        },
      ],
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    await service.readWorkspaceStepConfiguration({
      step: 'CTS',
      workspaceHandle: opened.workspaceHandle,
    })
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 5,
    })
    await service.updateWorkspaceStepConfiguration({
      commandId: 'step-configuration-1',
      expectedWorkspaceRevision: 4,
      parameters: { 'cts.skew_bound': 0.1 },
      stepId: 'CTS',
      workspaceHandle: opened.workspaceHandle,
    })
    client.responses.push({
      parameters: [
        {
          applies: 'cts',
          default: 0.08,
          description: '',
          param: 'cts.skew_bound',
          type: 'float',
          value: 0.1,
        },
      ],
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 5,
    })

    await expect(
      service.readWorkspaceStepConfiguration({
        step: 'CTS',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).resolves.toMatchObject({ workspaceRevision: 5 })
    expect(
      client.calls.filter((call) => call.method === 'workspace.step_configuration.read'),
    ).toHaveLength(2)
  })

  it('updates Step Parameters by identity without a file path', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 2,
    })

    await service.updateWorkspaceStepConfiguration({
      commandId: 'step-configuration-1',
      expectedWorkspaceRevision: 1,
      parameters: { 'floorplan.ifp.thread_number': 8 },
      stepId: 'Floorplan',
      workspaceHandle: opened.workspaceHandle,
    })

    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.step_configuration.update',
      params: {
        commandId: 'step-configuration-1',
        expectedWorkspaceRevision: 1,
        parameters: { 'floorplan.ifp.thread_number': 8 },
        stepId: 'Floorplan',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('does not emit flow lifecycle events when configuration update is rejected', async () => {
    const { client, events, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push(
      new Error('value 1.3 out of range [0.01, 1.0] for floorplan.core_util'),
    )

    await expect(
      service.updateWorkspaceConfiguration({
        commandId: 'configuration-1',
        configuration: {
          design: {},
          parameters: { 'floorplan.core_util': 1.3 },
          pdk: {},
        },
        expectedWorkspaceRevision: 1,
        workspaceHandle: opened.workspaceHandle,
      }),
    ).rejects.toMatchObject({
      message: 'value 1.3 out of range [0.01, 1.0] for floorplan.core_util',
    })

    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'operation.started' }),
    )
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'operation.failed' }),
    )
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'operation.completed' }),
    )
  })

  it('does not emit flow lifecycle events when step configuration update is rejected', async () => {
    const { client, events, service } = createService()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const opened = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push(
      new Error('value 1.3 out of range [0.01, 1.0] for floorplan.core_util'),
    )

    await expect(
      service.updateWorkspaceStepConfiguration({
        commandId: 'step-configuration-1',
        expectedWorkspaceRevision: 1,
        parameters: { 'floorplan.core_util': 1.3 },
        stepId: 'Floorplan',
        workspaceHandle: opened.workspaceHandle,
      }),
    ).rejects.toMatchObject({
      message: 'value 1.3 out of range [0.01, 1.0] for floorplan.core_util',
    })

    expect(events).not.toContainEqual(
      expect.objectContaining({
        method: 'workspace.step_configuration.update',
      }),
    )
  })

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

  it('leaves legacy config migration to ECC during a lazy open', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ecos-workspace-runtime-open-'))
    const configDirectory = join(directory, 'config')
    mkdirSync(configDirectory)
    writeFileSync(
      join(configDirectory, 'flow_config.json'),
      JSON.stringify({
        ConfigPath: {
          idb_path: join(configDirectory, 'db_default_config.json'),
        },
      }),
    )
    writeFileSync(join(configDirectory, 'db_default_config.json'), '{}')

    try {
      const { service, sidecar } = createService(directory, { lazyWorkspaceOpen: true })
      await service.openWorkspace({ directory })

      expect(existsSync(join(configDirectory, 'flow_config.json'))).toBe(true)
      expect(existsSync(join(configDirectory, 'db_default_config.json'))).toBe(true)
      expect(existsSync(join(configDirectory, 'flow_ecc.json'))).toBe(false)
      expect(existsSync(join(configDirectory, 'db_ecc.json'))).toBe(false)
      expect(sidecar.startCount).toBe(0)
    } finally {
      rmSync(directory, { force: true, recursive: true })
    }
  })

  it('invalidates the cached flow snapshot after refreshing workspace config', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        directory: '/work/demo',
        flow: {
          steps: [
            { name: 'Synthesis', runtime: '0:0:10', state: 'Success', tool: 'yosys' },
            { name: 'Floorplan', runtime: '0:0:05', state: 'Incomplete', tool: 'ecc' },
          ],
        },
        lastEventId: 'workspace-1:failed',
        operations: [],
        parameters: {},
      },
      { directory: '/work/demo', refreshed: true },
      {
        directory: '/work/demo',
        flow: {
          steps: [
            { name: 'Synthesis', runtime: '0:0:10', state: 'Success', tool: 'yosys' },
            { name: 'Floorplan', runtime: '0:0:05', state: 'Incomplete', tool: 'ecc' },
          ],
        },
        lastEventId: 'workspace-1:refreshed',
        operations: [],
        parameters: {},
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle })

    await service.refreshConfig({
      force: true,
      workspaceHandle: workspace.workspaceHandle,
    })
    const snapshot = await service.workspaceSnapshot({
      workspaceHandle: workspace.workspaceHandle,
    })

    expect(snapshot.flow.steps.map((step) => step.name)).toEqual([
      'Synthesis',
      'Floorplan',
    ])
    expect(
      client.calls.filter((call) => call.method === 'workspace.snapshot'),
    ).toHaveLength(2)
    expect(
      client.calls.find((call) => call.method === 'workspace.refresh_config'),
    ).toEqual({
      method: 'workspace.refresh_config',
      params: { force: true, workspaceId: 'workspace-1' },
    })
  })

  it('maps protocol notifications to the matching GUI workspace handle', async () => {
    const { client, events, service, sidecarNotification } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:1',
        operationId: 'operation-1',
        origin: 'gui',
        payload: { sourceType: 'step.started', step: 'Synthesis', tool: 'yosys' },
        sequence: 1,
        timestamp: 1,
        type: 'execution.progress',
        workspaceId: 'workspace-1',
      },
    })

    expect(events).toContainEqual({
      event: expect.objectContaining({ type: 'execution.progress' }),
      type: 'runtime.protocol',
      workspaceDirectory: '/work/demo',
      workspaceHandle: workspace.workspaceHandle,
    })
  })

  it('starts GUI flow operations without waiting for the long-running result', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        createdAt: 1,
        currentStep: '',
        currentTool: '',
        error: null,
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        rerun: false,
        result: null,
        state: 'queued',
        step: '',
        updatedAt: 1,
        workspaceId: 'workspace-1',
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.startFlowOperation({
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'request-1',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toMatchObject({ operationId: 'operation-1', state: 'queued' })
    expect(client.calls.at(-1)).toEqual({
      method: 'operation.start_flow',
      params: {
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'request-1',
        origin: 'gui',
        rerun: false,
        workspaceId: 'workspace-1',
      },
    })
  })

  it('starts Candidate rerun after handshake advertises the capability', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        createdAt: 1,
        currentStep: 'place',
        currentTool: 'dreamplace',
        error: null,
        kind: 'flow',
        operationId: 'candidate-operation-1',
        origin: 'agent',
        rerun: true,
        result: null,
        state: 'queued',
        step: 'place',
        updatedAt: 1,
        workspaceId: 'workspace-1::candidate::candidate-1',
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.candidateRerun({
        candidateId: 'candidate-1',
        contextSha256: `sha256:${'a'.repeat(64)}`,
        endStep: 'Harden',
        executionScope: 'full_flow',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'episode-1.intervention-1',
        parameterCardSha256: `sha256:${'b'.repeat(64)}`,
        patch: [{ knob_id: 'place.target_density', value: 0.6 }],
        seed: 17,
        targetStep: 'place',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toMatchObject({ operationId: 'candidate-operation-1', state: 'queued' })
    expect(client.calls.at(-1)).toEqual({
      method: 'candidate.rerun',
      params: {
        candidateId: 'candidate-1',
        contextSha256: `sha256:${'a'.repeat(64)}`,
        endStep: 'harden',
        executionScope: 'full_flow',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'episode-1.intervention-1',
        parameterCardSha256: `sha256:${'b'.repeat(64)}`,
        patch: [{ knob_id: 'place.target_density', value: 0.6 }],
        seed: 17,
        targetStep: 'placement',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('sends already-persisted step names on candidate.rerun unchanged', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        createdAt: 1,
        currentStep: 'placement',
        currentTool: 'dreamplace',
        error: null,
        kind: 'flow',
        operationId: 'candidate-operation-1',
        origin: 'agent',
        rerun: true,
        result: null,
        state: 'queued',
        step: 'placement',
        updatedAt: 1,
        workspaceId: 'workspace-1::candidate::candidate-1',
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.candidateRerun({
        candidateId: 'candidate-1',
        contextSha256: `sha256:${'a'.repeat(64)}`,
        endStep: 'harden',
        executionScope: 'full_flow',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'episode-1.intervention-1',
        parameterCardSha256: `sha256:${'b'.repeat(64)}`,
        patch: [{ knob_id: 'place.target_density', value: 0.6 }],
        seed: 17,
        targetStep: 'placement',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toMatchObject({ operationId: 'candidate-operation-1', state: 'queued' })
    expect(client.calls.at(-1)).toMatchObject({
      method: 'candidate.rerun',
      params: {
        endStep: 'harden',
        targetStep: 'placement',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('derives a Workspace through the ECC derive RPC and activates the target session', async () => {
    const { client, service } = createService()
    client.responses.push({
      directory: '/work/demo_derived',
      workspaceId: 'workspace-2',
      workspaceRevision: 1,
    })

    await expect(
      service.deriveWorkspace({
        cause: 'workspace.derived',
        commandId: 'derive-1',
        directory: '/work/demo',
        resetFromStep: 'place',
        targetDirectory: '/work/demo_derived',
      }),
    ).resolves.toMatchObject({
      directory: '/work/demo_derived',
      workspaceRevision: 1,
    })
    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.derive',
      options: { timeoutMs: 0 },
      params: {
        cause: 'workspace.derived',
        command_id: 'derive-1',
        directory: '/work/demo',
        reset_from_step: 'place',
        target_directory: '/work/demo_derived',
      },
    })
  })

  it('rejects Candidate evidence that escapes the authorized Workspace', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        createdAt: 1,
        currentStep: 'place',
        currentTool: 'dreamplace',
        error: null,
        kind: 'flow',
        operationId: 'candidate-operation-1',
        origin: 'agent',
        rerun: true,
        result: {
          candidateId: 'candidate-1',
          candidateRootRef: '../escaped',
        },
        state: 'succeeded',
        step: 'place',
        updatedAt: 1,
        workspaceId: 'workspace-1::candidate::candidate-1',
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.candidateRerun({
        candidateId: 'candidate-1',
        contextSha256: `sha256:${'a'.repeat(64)}`,
        endStep: 'Harden',
        executionScope: 'full_flow',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'episode-1.intervention-1',
        parameterCardSha256: `sha256:${'b'.repeat(64)}`,
        patch: [{ knob_id: 'place.target_density', value: 0.6 }],
        seed: 17,
        targetStep: 'place',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).rejects.toThrow('Candidate evidence path is outside the authorized Workspace')
  })

  it('fails closed when the handshake lacks Candidate capabilities', async () => {
    const { client, service } = createService()
    client.responses.unshift({
      capabilities: ['workspace.open'],
      eccVersion: '0.1.0',
      version: 1,
    })
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.candidateCapabilities({ workspaceHandle: workspace.workspaceHandle }),
    ).rejects.toThrow(
      'ECC Runtime is missing required capability: candidate.capabilities',
    )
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
    const { client, events, service, sidecar } = createService('/work/frontend', {
      managementRpc: true,
    })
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

  it('forwards GUI single-step rerun reset intent to ECC', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        createdAt: 1,
        currentStep: 'Floorplan',
        currentTool: '',
        error: null,
        kind: 'step',
        operationId: 'operation-2',
        origin: 'gui',
        rerun: true,
        result: null,
        state: 'queued',
        step: 'Floorplan',
        updatedAt: 1,
        workspaceId: 'workspace-1',
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await expect(
      service.startStepOperation({
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'request-2',
        rerun: true,
        resetDependents: true,
        step: 'Floorplan',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toMatchObject({ operationId: 'operation-2', state: 'queued' })

    expect(client.calls.at(-1)).toEqual({
      method: 'operation.start_step',
      params: {
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'request-2',
        origin: 'gui',
        rerun: true,
        resetDependents: true,
        step: 'Floorplan',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('resolves an operation waiter from its terminal protocol event', async () => {
    const { client, service, sidecarNotification } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    const completed = service.waitForOperation({
      operationId: 'operation-1',
      workspaceHandle: workspace.workspaceHandle,
    })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:2',
        kind: 'step',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          result: { state: 'Success' },
          sourceType: 'operation.completed',
          state: 'succeeded',
          step: 'place',
          tool: 'dreamplace',
        },
        sequence: 2,
        timestamp: 2,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })

    await expect(completed).resolves.toMatchObject({
      currentStep: 'place',
      operationId: 'operation-1',
      state: 'succeeded',
    })
  })

  it('persists the terminal snapshot before releasing a successful flow sidecar', async () => {
    const { client, service, sidecar, sidecarNotification } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      directory: '/work/demo',
      flow: { steps: [] },
      lastEventId: 'workspace-1:2',
      operations: [],
      parameters: {},
    })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:2',
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          result: { rerun: false },
          sourceType: 'operation.completed',
          state: 'succeeded',
        },
        sequence: 2,
        timestamp: 2,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })

    await vi.waitFor(() => {
      expect(sidecar.shutdownCount).toBe(1)
    })
    await expect(
      service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle }),
    ).resolves.toMatchObject({
      lastEventId: 'workspace-1:2',
      workspaceHandle: workspace.workspaceHandle,
    })
    expect(
      client.calls.filter((call) => call.method === 'workspace.snapshot'),
    ).toHaveLength(1)
  })

  it('waits for the terminal snapshot instead of returning an Ongoing cache to a remounted page', async () => {
    const { client, service, sidecarNotification } = createService()
    const finalSnapshot = deferred<{
      directory: string
      flow: {
        steps: Array<{ name: string; runtime: string; state: string; tool: string }>
      }
      lastEventId: string
      operations: []
      parameters: Record<string, never>
    }>()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        directory: '/work/demo',
        flow: {
          steps: [{ name: 'Harden', runtime: '', state: 'Ongoing', tool: 'ecc' }],
        },
        lastEventId: 'workspace-1:ongoing',
        operations: [],
        parameters: {},
      },
      finalSnapshot.promise,
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:1',
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        payload: { sourceType: 'step.started', step: 'Harden', tool: 'ecc' },
        sequence: 1,
        timestamp: 1,
        type: 'execution.progress',
        workspaceId: 'workspace-1',
      },
    })
    await expect(
      service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle }),
    ).resolves.toMatchObject({ lastEventId: 'workspace-1:ongoing' })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:2',
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          result: { state: 'Success' },
          sourceType: 'operation.completed',
          state: 'succeeded',
          step: 'Harden',
          tool: 'ecc',
        },
        sequence: 2,
        timestamp: 2,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })

    const remountedPageSnapshot = service.workspaceSnapshot({
      workspaceHandle: workspace.workspaceHandle,
    })
    let resolved = false
    void remountedPageSnapshot.then(() => {
      resolved = true
    })
    await waitForQueuedOperation()
    expect(resolved).toBe(false)

    finalSnapshot.resolve({
      directory: '/work/demo',
      flow: {
        steps: [{ name: 'Harden', runtime: '0:0:10', state: 'Success', tool: 'ecc' }],
      },
      lastEventId: 'workspace-1:completed',
      operations: [],
      parameters: {},
    })

    await expect(remountedPageSnapshot).resolves.toMatchObject({
      flow: { steps: [expect.objectContaining({ state: 'Success' })] },
      lastEventId: 'workspace-1:completed',
    })
    expect(
      client.calls.filter((call) => call.method === 'workspace.snapshot'),
    ).toHaveLength(2)
  })

  it('reads Step Configuration while terminal finalization is pending', async () => {
    const { client, service, sidecarNotification } = createService()
    const finalSnapshot = deferred<Record<string, unknown>>()
    client.responses.push({
      directory: '/work/demo',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push(finalSnapshot.promise, {
      parameters: [
        {
          applies: 'place',
          default: 0.2,
          description: 'Placement target density',
          param: 'place.target_density',
          type: 'float',
          value: 0.49,
        },
      ],
      status: 'available',
      step: 'Legalization',
      stepId: 'Legalization',
      workspaceId: 'workspace-1',
      workspaceRevision: 4,
    })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:2',
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          result: { state: 'Success' },
          sourceType: 'operation.completed',
          state: 'succeeded',
          step: 'Legalization',
          tool: 'dreamplace',
        },
        sequence: 2,
        timestamp: 2,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })

    const configuration = service.readWorkspaceStepConfiguration({
      step: 'Legalization',
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()
    const readStartedBeforeFinalization = client.calls.some(
      (call) => call.method === 'workspace.step_configuration.read',
    )
    expect(readStartedBeforeFinalization).toBe(true)

    finalSnapshot.resolve({
      directory: '/work/demo',
      flow: { steps: [] },
      lastEventId: 'workspace-1:2',
      operations: [],
      parameters: {},
    })

    await expect(configuration).resolves.toMatchObject({
      status: 'available',
      workspaceId: 'workspace-1',
    })
  })

  it('finalizes a failed operation before releasing its sidecar', async () => {
    const { client, service, sidecar, sidecarNotification } = createService('/work/demo')
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    await service.openWorkspace({ directory: '/work/demo' })
    client.responses.push({
      directory: '/work/demo',
      flow: { steps: [] },
      lastEventId: 'workspace-1:2',
      operations: [],
      parameters: {},
    })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:2',
        kind: 'flow',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          error: { code: 'command_failed', message: 'failed' },
          sourceType: 'operation.failed',
          state: 'failed',
        },
        sequence: 2,
        timestamp: 2,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })

    await vi.waitFor(() => expect(sidecar.shutdownCount).toBe(1))
    expect(client.calls.some((call) => call.method === 'workspace.snapshot')).toBe(true)
    expect(sidecar.shutdownCount).toBe(1)
  })

  it('forwards the wizard flow range when creating a workspace', async () => {
    const { client, service } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })
    await service.createWorkspace({
      commandId: 'workspace-create-flow-range',
      targetDirectory: '/work/demo',
      workspaceBindings: { inputs: { sdc: '/constraints/top.sdc' } },
      workspaceSpec: {
        flow: {
          flowId: 'harden',
          fromStepId: 'Synthesis',
          throughStepId: 'Harden',
        },
      },
    })

    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.create',
      params: expect.objectContaining({
        commandId: 'workspace-create-flow-range',
        targetDirectory: '/work/demo',
        workspaceSpec: expect.objectContaining({
          flow: {
            flowId: 'harden',
            fromStepId: 'Synthesis',
            throughStepId: 'Harden',
          },
        }),
      }),
    })
  })

  it('starts the sidecar and sends the first owned business RPC directly', async () => {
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
      service.runStep({
        expectedWorkspaceRevision: 1,
        rerun: true,
        step: 'placement',
        workspaceHandle: workspace.workspaceHandle,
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

  it('exports signoff through the stored ECC workspace id and preserves the output path', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { outputPath: '/exports/custom package.tar.gz' },
    )

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await expect(
      service.exportSignoff({
        outputPath: '/exports/custom package.tar.gz',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toEqual({ outputPath: '/exports/custom package.tar.gz' })

    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.export_signoff',
      options: { timeoutMs: 0 },
      params: {
        outputPath: '/exports/custom package.tar.gz',
        workspaceId: 'workspace-1',
      },
    })
  })

  it('exports signoff when a committed artifact file changed after the snapshot commit', async () => {
    // Regression: layout_edit_save commits the Snapshot before the layout PNG is
    // regenerated, so a legacy fingerprint record can never match the file again.
    const directory = mkdtempSync(join(tmpdir(), 'ecc-runtime-signoff-'))
    mkdirSync(join(directory, 'home'), { recursive: true })
    const reference = 'reports/qor.json'
    const committed = '{"status":"ready"}'
    mkdirSync(join(directory, 'reports'), { recursive: true })
    writeFileSync(join(directory, reference), committed)
    const snapshot: EccPersistedEngineeringSnapshot = {
      artifacts: [
        {
          artifactId: 'artifact-qor',
          availability: 'available',
          kind: 'report_text',
          name: 'qor.json',
          reference,
          stepId: 'STA',
        },
      ],
      cause: 'workspace.created',
      checklist: { items: [] },
      flow: { steps: [] },
      hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
      metrics: [],
      parameters: {},
      schemaVersion: 6,
      signoffAssessment: { groups: [], risks: [], status: 'ready' },
      timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    }
    const legacySnapshot = {
      ...snapshot,
      artifacts: snapshot.artifacts.map((artifact) => ({
        ...artifact,
        sha256: createHash('sha256').update(committed).digest('hex'),
        sizeBytes: Buffer.byteLength(committed),
      })),
    }
    writeFileSync(
      join(directory, 'home', 'engineering-snapshot.json'),
      JSON.stringify(legacySnapshot),
    )
    writeFileSync(join(directory, reference), '{"status":"changed"}')
    const { client, service } = createService(directory)
    client.responses.push(
      { directory, workspaceId: 'workspace-1', workspaceRevision: 1 },
      { outputPath: '/exports/custom package.tar.gz' },
    )
    const workspace = await service.openWorkspace({ directory })

    await expect(
      service.exportSignoff({
        outputPath: '/exports/custom package.tar.gz',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toEqual({ outputPath: '/exports/custom package.tar.gz' })
    expect(client.calls.at(-1)).toEqual({
      method: 'workspace.export_signoff',
      options: { timeoutMs: 0 },
      params: {
        outputPath: '/exports/custom package.tar.gz',
        workspaceId: 'workspace-1',
      },
    })
    rmSync(directory, { force: true, recursive: true })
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
    const { client, service } = createService()
    client.responses.push({ directory: '/work/demo', workspaceId: 'workspace-1' })

    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    service.onEvent((event) => {
      if (event.type === 'operation.started' && event.method === 'flow.run') {
        throw new Error('listener failed')
      }
    })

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

  it('does not serve a cached active snapshot while recovering an interrupted operation', async () => {
    const { client, service, sidecarEvent, sidecarNotification } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        directory: '/work/demo',
        flow: {
          steps: [
            {
              name: 'Route',
              peakMemory: 0,
              runtime: '',
              state: 'Ongoing',
              tool: 'openroad',
            },
          ],
        },
        lastEventId: 'workspace-1:running',
        operations: [
          {
            createdAt: 1,
            currentStep: 'Route',
            currentTool: 'openroad',
            error: null,
            kind: 'flow',
            operationId: 'operation-route',
            origin: 'gui',
            rerun: false,
            result: null,
            state: 'running',
            step: 'Route',
            updatedAt: 1,
            workspaceId: 'workspace-1',
          },
        ],
        parameters: {},
      },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      {
        recovered: [
          {
            logFile: '/work/demo/route_openroad/log/route.log',
            operationId: 'operation-route',
            step: 'Route',
            tool: 'openroad',
          },
        ],
      },
      {
        directory: '/work/demo',
        flow: {
          steps: [
            {
              name: 'Route',
              peakMemory: 0,
              runtime: '',
              state: 'Incomplete',
              tool: 'openroad',
            },
          ],
        },
        lastEventId: 'workspace-2:interrupted',
        operations: [],
        parameters: {},
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle })

    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:operation-route:1',
        kind: 'flow',
        operationId: 'operation-route',
        origin: 'gui',
        payload: { state: 'running', step: 'Route' },
        sequence: 1,
        timestamp: 1,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })
    sidecarEvent({ code: 1, reason: 'unexpected', signal: null, type: 'runtime.exited' })

    await expect(
      service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle }),
    ).resolves.toMatchObject({ operations: [] })
    expect(service.recentOperationOutcomes()).toEqual([
      expect.objectContaining({ operationId: 'operation-route', state: 'interrupted' }),
    ])
  })

  it('waits for in-flight crash recovery before starting a new run', async () => {
    const { client, service, sidecarEvent, sidecarNotification } = createService()
    const recovery = deferred<{ recovered: unknown[] }>()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      recovery.promise,
      { createdAt: 2, operationId: 'operation-flow-2', state: 'queued' },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:operation-route:1',
        kind: 'flow',
        operationId: 'operation-route',
        origin: 'gui',
        payload: { state: 'running', step: 'Route' },
        sequence: 1,
        timestamp: 1,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })
    sidecarEvent({ code: 1, reason: 'unexpected', signal: null, type: 'runtime.exited' })
    await vi.waitFor(() => {
      expect(
        client.calls.some((call) => call.method === 'workspace.recover_interrupted'),
      ).toBe(true)
    })

    const start = service.startFlowOperation({
      expectedWorkspaceRevision: 1,
      idempotencyKey: 'flow-2',
      workspaceHandle: workspace.workspaceHandle,
    })
    await waitForQueuedOperation()
    expect(client.calls.some((call) => call.method === 'operation.start_flow')).toBe(
      false,
    )

    recovery.resolve({ recovered: [] })
    await expect(start).resolves.toMatchObject({ operationId: 'operation-flow-2' })
    expect(client.calls.at(-1)).toMatchObject({
      method: 'operation.start_flow',
      params: { workspaceId: 'workspace-2' },
    })
  })

  it('rejects a new run while crash recovery is failed and proceeds after retry', async () => {
    const { client, service, sidecarEvent, sidecarNotification } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      new Error('temporary recovery failure'),
      new Error('temporary recovery failure'),
      { recovered: [] },
      { createdAt: 2, operationId: 'operation-flow-2', state: 'queued' },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'workspace-1:operation-route:1',
        kind: 'flow',
        operationId: 'operation-route',
        origin: 'gui',
        payload: { state: 'running', step: 'Route' },
        sequence: 1,
        timestamp: 1,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })
    sidecarEvent({ code: 1, reason: 'unexpected', signal: null, type: 'runtime.exited' })
    await vi.waitFor(() => {
      expect(
        client.calls.filter((call) => call.method === 'workspace.recover_interrupted'),
      ).toHaveLength(1)
    })

    await expect(
      service.startFlowOperation({
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'flow-1',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).rejects.toThrow(/recovery/)
    expect(client.calls.some((call) => call.method === 'operation.start_flow')).toBe(
      false,
    )

    await expect(
      service.startFlowOperation({
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'flow-2',
        workspaceHandle: workspace.workspaceHandle,
      }),
    ).resolves.toMatchObject({ operationId: 'operation-flow-2' })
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

  it('retries crash recovery on the next workspace snapshot after a transient failure', async () => {
    const { client, service, sidecarEvent } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      new Error('temporary recovery failure'),
      {
        recovered: [
          {
            logFile: '/work/demo/place_dreamplace/log/place.log',
            operationId: 'operation-place',
            step: 'place',
            tool: 'dreamplace',
          },
        ],
      },
      {
        directory: '/work/demo',
        flow: { steps: [{ name: 'place', state: 'Incomplete' }] },
        lastEventId: 'workspace-2:2',
        operations: [],
        parameters: {},
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })
    await vi.waitFor(() => {
      expect(
        client.calls.filter((call) => call.method === 'workspace.recover_interrupted'),
      ).toHaveLength(1)
    })

    await expect(
      service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle }),
    ).resolves.toMatchObject({
      flow: { steps: [expect.objectContaining({ state: 'Incomplete' })] },
    })
    expect(
      client.calls.filter((call) => call.method === 'workspace.recover_interrupted'),
    ).toHaveLength(2)
  })

  it('restarts once and recovers only the interrupted protocol operation', async () => {
    const { client, events, service, sidecar, sidecarEvent, sidecarNotification } =
      createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        operationId: 'operation-place',
        state: 'running',
      },
      { directory: '/work/demo', workspaceId: 'workspace-2' },
      {
        recovered: [
          {
            logFile: '/work/demo/place_dreamplace/log/place.log',
            operationId: 'operation-place',
            step: 'place',
            tool: 'dreamplace',
          },
        ],
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.startStepOperation({
      expectedWorkspaceRevision: 1,
      idempotencyKey: 'place-1',
      step: 'place',
      workspaceHandle: workspace.workspaceHandle,
    })
    sidecarNotification({
      jsonrpc: '2.0',
      method: 'runtime.event',
      params: {
        eventId: 'runtime-1:operation-place:1',
        kind: 'step',
        operationId: 'operation-place',
        origin: 'gui',
        payload: { sourceType: 'operation.started', state: 'running' },
        sequence: 1,
        timestamp: 1,
        type: 'operation.changed',
        workspaceId: 'workspace-1',
      },
    })
    const startsBeforeCrash = sidecar.startCount

    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })

    await vi.waitFor(() => {
      expect(client.calls).toContainEqual({
        method: 'workspace.recover_interrupted',
        params: {
          operationId: 'operation-place',
          workspaceId: 'workspace-2',
        },
      })
    })
    expect(sidecar.startCount).toBe(startsBeforeCrash + 1)
    expect(events).toContainEqual(
      expect.objectContaining({
        interruptedOperationId: 'operation-place',
        type: 'runtime.exited',
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        code: 'interrupted',
        logFile: '/work/demo/place_dreamplace/log/place.log',
        operationId: 'operation-place',
        step: 'place',
        type: 'operation.failed',
      }),
    )

    sidecarEvent({
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
    })
    await waitForQueuedOperation()
    expect(sidecar.startCount).toBe(startsBeforeCrash + 1)
  })

  it('replays previous-run recovery after the workspace snapshot is requested', async () => {
    const { client, events, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        recovered: [
          {
            logFile: '/work/demo/place_dreamplace/log/place.log',
            operationId: 'operation-previous',
            step: 'place',
            tool: 'dreamplace',
          },
        ],
      },
      {
        directory: '/work/demo',
        flow: { steps: [] },
        lastEventId: 'workspace-1:0',
        operations: [],
        parameters: {},
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    await service.recoverInterrupted(workspace.workspaceHandle)
    expect(events).not.toContainEqual(
      expect.objectContaining({ operationId: 'operation-previous' }),
    )
    await service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle })

    expect(events).toContainEqual(
      expect.objectContaining({
        message: 'Previous place run was interrupted.',
        operationId: 'operation-previous',
        type: 'operation.failed',
      }),
    )
  })

  it('invalidates a cached snapshot after recovering an interrupted step', async () => {
    const { client, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1' },
      {
        directory: '/work/demo',
        flow: { steps: [{ name: 'place', state: 'Ongoing' }] },
        lastEventId: 'workspace-1:1',
        operations: [],
        parameters: {},
      },
      {
        recovered: [
          {
            logFile: '/work/demo/place_dreamplace/log/place.log',
            operationId: 'operation-place',
            step: 'place',
            tool: 'dreamplace',
          },
        ],
      },
      {
        directory: '/work/demo',
        flow: { steps: [{ name: 'place', state: 'Incomplete' }] },
        lastEventId: 'workspace-1:2',
        operations: [],
        parameters: {},
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })
    await service.workspaceSnapshot({ workspaceHandle: workspace.workspaceHandle })

    await service.recoverInterrupted(workspace.workspaceHandle, 'operation-place')
    const snapshot = await service.workspaceSnapshot({
      workspaceHandle: workspace.workspaceHandle,
    })

    expect(snapshot.flow.steps).toEqual([
      expect.objectContaining({ name: 'place', state: 'Incomplete' }),
    ])
  })

  it('publishes the recovered workspace revision', async () => {
    const { client, events, service } = createService()
    client.responses.push(
      { directory: '/work/demo', workspaceId: 'workspace-1', workspaceRevision: 11 },
      {
        recovered: [
          {
            logFile: '/work/demo/place_dreamplace/log/place.log',
            operationId: 'operation-place',
            step: 'place',
            tool: 'dreamplace',
          },
        ],
        workspaceRevision: 12,
      },
    )
    const workspace = await service.openWorkspace({ directory: '/work/demo' })

    const recovery = await service.recoverInterrupted(
      workspace.workspaceHandle,
      'operation-place',
    )

    expect(recovery.workspaceRevision).toBe(12)
    expect(service.workspaceSession(workspace.workspaceHandle).workspaceRevision).toBe(12)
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
      pdk: { root: '/pdks/ics55', version: '1.10.102' },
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
