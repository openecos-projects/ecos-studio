import { describe, expect, it } from 'vitest'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import { RuntimeOperationTracker } from './runtimeOperationTracker'

function operation(
  state: EccRuntimeOperation['state'],
  overrides: Partial<EccRuntimeOperation> = {},
): EccRuntimeOperation {
  return {
    createdAt: 10,
    currentStep: 'Route',
    currentTool: 'openroad',
    error: null,
    kind: 'step',
    operationId: 'operation-1',
    origin: 'gui',
    rerun: false,
    result: null,
    state,
    step: 'Route',
    updatedAt: 10,
    workspaceId: 'engineering-ws-1',
    workspaceRevision: 7,
    ...overrides,
  }
}

describe('RuntimeOperationTracker active operations', () => {
  it('retains queued, running, and cancellation-requested operation facts', () => {
    const tracker = new RuntimeOperationTracker()

    tracker.reconcile(operation('queued'))
    expect(tracker.activeOperations()).toEqual([
      expect.objectContaining({
        operationId: 'operation-1',
        state: 'queued',
        workspaceId: 'engineering-ws-1',
        workspaceRevision: 7,
      }),
    ])

    tracker.reconcile(operation('running', { updatedAt: 20 }))
    tracker.reconcile(operation('running', { cancelRequested: true, updatedAt: 30 }))
    expect(tracker.activeOperations()).toEqual([
      expect.objectContaining({
        cancelRequested: true,
        state: 'running',
        workspaceRevision: 7,
      }),
    ])

    tracker.reconcile(operation('succeeded', { updatedAt: 40 }))
    expect(tracker.activeOperations()).toEqual([])
  })

  it('records a terminal outcome exactly once', () => {
    const tracker = new RuntimeOperationTracker()
    expect(tracker.reconcile(operation('succeeded'))).toBe(true)
    expect(tracker.reconcile(operation('succeeded'))).toBe(false)
    expect(tracker.recentOutcomes()).toEqual([
      expect.objectContaining({ operationId: 'operation-1', state: 'succeeded' }),
    ])
  })

  it('reconciles a missed terminal outcome from operation.status', async () => {
    const tracker = new RuntimeOperationTracker()
    tracker.reconcile(operation('running'))
    const completed = tracker.waitFor('operation-1')

    expect(
      tracker.reconcile({
        ...tracker.activeOperations()[0]!,
        state: 'succeeded',
        updatedAt: 20,
      }),
    ).toBe(true)

    await expect(completed).resolves.toMatchObject({ state: 'succeeded' })
    expect(tracker.activeOperations()).toEqual([])
  })

  it('turns an active operation into an interrupted outcome when the runtime exits', async () => {
    const tracker = new RuntimeOperationTracker()
    tracker.reconcile(operation('running'))
    const completed = tracker.waitFor('operation-1')

    expect(tracker.interruptActiveOperations()).toEqual([
      expect.objectContaining({
        error: {
          code: 'interrupted',
          message: 'ECC sidecar exited before the operation completed.',
        },
        operationId: 'operation-1',
        state: 'interrupted',
      }),
    ])

    await expect(completed).resolves.toMatchObject({
      operationId: 'operation-1',
      state: 'interrupted',
    })
    expect(tracker.activeOperations()).toEqual([])
    expect(tracker.recentOutcomes()).toEqual([
      expect.objectContaining({ operationId: 'operation-1', state: 'interrupted' }),
    ])
  })

  it('does not downgrade an interrupted outcome from a delayed terminal outcome', () => {
    const tracker = new RuntimeOperationTracker()
    tracker.reconcile(operation('running'))
    tracker.interruptActiveOperations()

    expect(tracker.reconcile(operation('succeeded', { updatedAt: 20 }))).toBe(false)
    expect(tracker.recentOutcomes()).toEqual([
      expect.objectContaining({ operationId: 'operation-1', state: 'interrupted' }),
    ])
  })
})
