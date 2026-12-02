import { useI18n } from '@/i18n'
import { describe, expect, it, vi } from 'vitest'
import type {
  DesktopApi,
  DesignRuntimeEvent,
  EccRuntimeOperation,
} from '@ecos-studio/shared'
import { QuickStartUnsettledFlowError, runQuickStartFlow } from './quickStartFlow'

function operation(state: EccRuntimeOperation['state'] = 'running'): EccRuntimeOperation {
  return {
    createdAt: 0,
    currentStep: 'Harden',
    currentTool: 'ecc',
    error: null,
    kind: 'flow',
    operationId: 'op-1',
    origin: 'gui',
    rerun: false,
    result: null,
    state,
    step: '',
    updatedAt: 1,
    workspaceId: 'workspace-1',
  }
}

function stage(
  type: 'step.started' | 'step.completed',
  step: string,
  state = 'Success',
  operationId = 'op-1',
): DesignRuntimeEvent {
  return {
    designTool: 'backend',
    type: 'runtime.protocol',
    workspaceDirectory: '/runs/gcd',
    event: {
      eventId: `${operationId}-${type}-${step}`,
      operationId,
      origin: 'gui',
      sequence: 1,
      timestamp: 1,
      type: 'execution.progress',
      workspaceId: 'workspace-1',
      payload: { sourceType: type, step, state },
    },
  }
}

function fixture() {
  let listener: (event: DesignRuntimeEvent) => void = () => undefined
  const unsubscribe = vi.fn()
  const waitForOperation = vi.fn(async () => operation('succeeded'))
  const cancel = vi.fn(async () => ({
    accepted: true,
    operationId: 'op-1',
    state: 'running',
  }))
  const api = {
    runtime: {
      events: {
        onEvent: vi.fn((callback) => {
          listener = callback
          return unsubscribe
        }),
      },
    },
    ecc: { runtime: { waitForOperation } },
    productCommands: {
      execute: cancel,
    },
  } as unknown as DesktopApi
  const narrate = vi.fn()
  const onStarted = vi.fn(async () => undefined)
  const start = vi.fn(async () => operation())
  const options = {
    api,
    workspaceHandle: 'handle-1',
    workspacePath: '/runs/gcd',
    narrate,
    start,
    onStarted,
  }
  return {
    options,
    emit: (event: DesignRuntimeEvent) => listener(event),
    unsubscribe,
    waitForOperation,
    cancel,
  }
}

describe('Quick Start flow narration', () => {
  it('subscribes before launch, scopes and deduplicates stage events, and waits for terminal evidence', async () => {
    const { options, emit, unsubscribe, waitForOperation } = fixture()
    options.start.mockImplementation(async () => {
      emit(stage('step.started', 'CTS'))
      emit(stage('step.started', 'CTS'))
      emit(stage('step.started', 'route', 'Success', 'other-operation'))
      return operation()
    })
    waitForOperation.mockImplementation(async () => {
      expect(options.onStarted).toHaveBeenCalledOnce()
      emit(stage('step.completed', 'CTS'))
      emit(stage('step.started', 'Timing optimization'))
      emit(stage('step.completed', 'Timing optimization'))
      return operation('succeeded')
    })
    const result = await runQuickStartFlow(options)
    expect(result).toEqual({
      workspacePath: '/runs/gcd',
      operationId: 'op-1',
      state: 'succeeded',
    })
    expect(options.narrate.mock.calls.flat()).toEqual([
      'Running CTS (Clock tree synthesis). Build the clock distribution network to control skew and delay.',
      'CTS (Clock tree synthesis) completed.',
      'Running Timing optimization (Timing optimization). Resize cells to improve timing and legalize placement.',
      'Timing optimization (Timing optimization) completed.',
    ])
    expect(waitForOperation).toHaveBeenCalledWith({
      workspaceHandle: 'handle-1',
      operationId: 'op-1',
    })
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it.each(['failed', 'cancelled'] as const)(
    'returns %s without claiming success and distinguishes skipped steps',
    async (state) => {
      const { options, emit, waitForOperation, unsubscribe } = fixture()
      waitForOperation.mockImplementation(async () => {
        emit(stage('step.completed', 'Synthesis', 'Skipped'))
        emit(stage('step.completed', 'route', 'Imcomplete'))
        return operation(state)
      })
      expect((await runQuickStartFlow(options)).state).toBe(state)
      expect(options.narrate.mock.calls.flat()).toEqual([
        'Synthesis (Synthesis) reused existing results.',
        'route (Routing) did not complete successfully.',
      ])
      expect(unsubscribe).toHaveBeenCalledOnce()
    },
  )

  it('narrates the same runtime events in Chinese when selected', async () => {
    const { setLocale } = useI18n()
    setLocale('zh-CN')
    try {
      const { options, emit, waitForOperation } = fixture()
      waitForOperation.mockImplementation(async () => {
        emit(stage('step.started', 'route'))
        emit(stage('step.completed', 'route'))
        return operation('succeeded')
      })
      await runQuickStartFlow(options)
      expect(options.narrate.mock.calls.flat()).toEqual([
        '正在进行 route（布线）：为网表连接分配金属走线和过孔。',
        'route（布线）执行完成。',
      ])
    } finally {
      setLocale('en')
    }
  })

  it('ignores other workspaces and removes subscriptions when launch fails', async () => {
    const { options, emit, unsubscribe } = fixture()
    options.start.mockImplementation(async () => {
      emit({ ...stage('step.started', 'CTS'), workspaceDirectory: '/runs/other' })
      throw new Error('launch failed')
    })
    await expect(runQuickStartFlow(options)).rejects.toThrow('launch failed')
    expect(options.narrate).not.toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('retains the launched operation when waiting fails or yields an invalid response', async () => {
    const { options, waitForOperation } = fixture()
    waitForOperation
      .mockRejectedValueOnce(new Error('ECC wait failed'))
      .mockResolvedValueOnce(operation('running'))
      .mockResolvedValueOnce(operation('interrupted'))
      .mockResolvedValueOnce({ ...operation('succeeded'), operationId: 'other' })
    for (const message of ['ECC wait failed', 'terminal', 'terminal', 'terminal']) {
      const result = runQuickStartFlow(options)
      await expect(result).rejects.toBeInstanceOf(QuickStartUnsettledFlowError)
      await expect(result).rejects.toThrow(message)
      await expect(result).rejects.toMatchObject({
        operation: {
          workspaceHandle: 'handle-1',
          workspacePath: '/runs/gcd',
          operationId: 'op-1',
        },
      })
    }
  })

  it('cancels the bound operation and still waits for its terminal result', async () => {
    const { options, cancel, waitForOperation } = fixture()
    const controller = new AbortController()
    options.start.mockImplementation(async () => {
      controller.abort()
      return operation()
    })
    waitForOperation.mockResolvedValue(operation('cancelled'))
    expect(
      (await runQuickStartFlow({ ...options, signal: controller.signal })).state,
    ).toBe('cancelled')
    expect(cancel).toHaveBeenCalledExactlyOnceWith({
      command: 'workspace.cancel',
      payload: {
        workspaceHandle: 'handle-1',
        operationId: 'op-1',
      },
    })
    expect(waitForOperation).toHaveBeenCalledOnce()
  })
})

it('keeps cancellation and terminal observation active after a receipt write fails', async () => {
  const { options, waitForOperation, cancel, unsubscribe } = fixture()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const controller = new AbortController()
  let finish!: (value: EccRuntimeOperation) => void
  waitForOperation.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  try {
    options.onStarted.mockRejectedValueOnce(new Error('Receipt write failed'))
    const result = runQuickStartFlow({ ...options, signal: controller.signal })
    await vi.waitFor(() => expect(warning).toHaveBeenCalledOnce())
    expect(waitForOperation).toHaveBeenCalledOnce()
    expect(unsubscribe).not.toHaveBeenCalled()
    controller.abort()
    expect(cancel).toHaveBeenCalledOnce()
    finish(operation('cancelled'))
    await expect(result).resolves.toMatchObject({ state: 'cancelled' })
    expect(unsubscribe).toHaveBeenCalledOnce()
  } finally {
    warning.mockRestore()
  }
})

it('retries a rejected or unaccepted cancellation for the same live operation', async () => {
  const { options, cancel, waitForOperation } = fixture()
  let stop!: () => Promise<void>
  let finish!: (terminal: EccRuntimeOperation) => void
  waitForOperation.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  cancel.mockRejectedValueOnce(new Error('cancel command failed'))
  cancel.mockResolvedValueOnce({ accepted: false, operationId: 'op-1', state: 'running' })
  const flow = runQuickStartFlow({
    ...options,
    registerStop: (request) => {
      stop = request
    },
  })
  await expect(stop()).rejects.toThrow('cancel command failed')
  await expect(stop()).rejects.toThrow('ECC did not accept')
  await expect(stop()).resolves.toBeUndefined()
  expect(cancel).toHaveBeenCalledTimes(3)
  expect(waitForOperation).toHaveBeenCalledOnce()
  finish(operation('cancelled'))
  await expect(flow).resolves.toMatchObject({ state: 'cancelled' })
})
