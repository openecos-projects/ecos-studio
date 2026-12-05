import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EccRuntimeOperation, SweepBatchRecord } from '@ecos-studio/shared'
import {
  loadWorkspaceApi,
  closeWorkspaceApi,
  type WorkspaceResponse,
} from '@/api/workspace'
import { startFlowOperationApi } from '@/api/flow'
import { ResponseEnum } from '@/api/type'
import { useBackgroundOperationStore } from './backgroundOperationStore'
import { useSweepQueueStore } from './sweepQueueStore'

const runtime = vi.hoisted(() => ({
  waitForOperation: vi.fn(),
  operationProjection: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ ecc: { runtime } }) }))
vi.mock('@/api/workspace', () => ({
  loadWorkspaceApi: vi.fn(),
  closeWorkspaceApi: vi.fn(),
}))
vi.mock('@/api/flow', () => ({ startFlowOperationApi: vi.fn() }))

const root = '/projects/gcd'
const batch: SweepBatchRecord = {
  id: 'sweep-a',
  prefix: 'density',
  sourceWorkspaceId: 'base',
  fromStep: 'placement',
  createdAt: '2026-12-05',
  workspaceIds: ['first', 'second', 'third', 'missing', 'done', 'busy'],
  kind: 'parameter',
}
const variants = [
  ...['third', 'first', 'second'].map((id) => ({
    id,
    workspacePath: `${root}/${id}`,
    status: 'queued' as const,
  })),
  { id: 'done', workspacePath: `${root}/done`, status: 'succeeded' as const },
  { id: 'busy', workspacePath: `${root}/busy`, status: 'running' as const },
  { id: 'outside', workspacePath: `${root}/outside`, status: 'queued' as const },
]

function opened(path: string, reused = false): WorkspaceResponse {
  return {
    cmd: 'load_workspace' as WorkspaceResponse['cmd'],
    data: { workspaceHandle: path, workspaceRevision: 3, directory: path, reused },
    response: ResponseEnum.success,
    message: [],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('sweep queue', () => {
  const outcomes = new Map<
    string,
    ReturnType<typeof deferred<Partial<EccRuntimeOperation>>>
  >()

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.resetAllMocks()
    outcomes.clear()
    vi.mocked(loadWorkspaceApi).mockImplementation(async (path) => opened(path))
    vi.mocked(closeWorkspaceApi).mockResolvedValue({ ok: true })
    vi.mocked(startFlowOperationApi).mockImplementation(
      async ({ workspaceHandle }) =>
        ({
          operationId: `run:${workspaceHandle}`,
          state: 'running',
        }) as EccRuntimeOperation,
    )
    runtime.operationProjection.mockResolvedValue({
      generation: 1,
      operations: [],
      outcomes: [],
      finalizations: [],
      creations: [],
    })
    runtime.waitForOperation.mockImplementation(
      ({ workspaceHandle }: { workspaceHandle: string }) => {
        const result = deferred<Partial<EccRuntimeOperation>>()
        outcomes.set(workspaceHandle, result)
        return result.promise
      },
    )
  })

  async function finish(id: string, state: EccRuntimeOperation['state'] = 'succeeded') {
    const path = `${root}/${id}`
    await vi.waitFor(() => expect(outcomes.has(path)).toBe(true))
    outcomes.get(path)?.resolve({
      state,
      ...(state === 'failed'
        ? { error: { code: 'ECC', message: 'Placement failed' } }
        : {}),
    })
    outcomes.delete(path)
  }

  it('runs only eligible variants in batch order, serially by default, then refreshes once', async () => {
    const queue = useSweepQueueStore()
    const refresh = vi.fn()
    queue.onBatchComplete(refresh)
    queue.runBatch(batch, root, variants)
    queue.runBatch(batch, root, variants, 2)
    expect(
      queue.tasks.map(({ workspaceId, status, fromStep }) => [
        workspaceId,
        status,
        fromStep,
      ]),
    ).toEqual([
      ['first', 'running', 'placement'],
      ['second', 'pending', 'placement'],
      ['third', 'pending', 'placement'],
    ])
    expect(queue.progressTotal).toBe(3)
    await vi.waitFor(() => expect(startFlowOperationApi).toHaveBeenCalledOnce())
    expect(loadWorkspaceApi).toHaveBeenCalledExactlyOnceWith(`${root}/first`, 'backend')
    expect(startFlowOperationApi).toHaveBeenCalledWith({
      workspaceHandle: `${root}/first`,
      expectedWorkspaceRevision: 3,
      idempotencyKey: expect.any(String),
    })
    expect(refresh).not.toHaveBeenCalled()
    await finish('first')
    await finish('second', 'failed')
    await finish('third')
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith(root))
    expect(queue.activeCount).toBe(0)
    expect(queue.progressDone).toBe(3)
    expect(queue.tasks[1]).toMatchObject({
      status: 'failed',
      error: 'Placement failed',
      operationId: `run:${root}/second`,
    })
    expect(closeWorkspaceApi).toHaveBeenCalledTimes(3)
    queue.clearCompleted()
    expect(queue.tasks).toEqual([])
  })

  it('allows two starts, stops pending work immediately, and drains actual runtime cancellations', async () => {
    const queue = useSweepQueueStore()
    const cancel = vi
      .spyOn(useBackgroundOperationStore(), 'cancelOperation')
      .mockResolvedValue()
    queue.runBatch(batch, root, variants, 2)
    await vi.waitFor(() => expect(runtime.waitForOperation).toHaveBeenCalledTimes(2))
    await queue.cancelBatch(batch.id, root)
    expect(queue.tasks.map(({ status }) => status)).toEqual([
      'running',
      'running',
      'cancelled',
    ])
    expect(cancel.mock.calls).toEqual([
      [{ workspaceHandle: `${root}/first`, operationId: `run:${root}/first` }],
      [{ workspaceHandle: `${root}/second`, operationId: `run:${root}/second` }],
    ])
    queue.clearCompleted()
    expect(queue.tasks).toHaveLength(2)
    await finish('first', 'cancelled')
    await finish('second', 'cancelled')
    await vi.waitFor(() => expect(queue.activeCount).toBe(0))
    expect(queue.tasks.map(({ status }) => status)).toEqual(['cancelled', 'cancelled'])
    expect(loadWorkspaceApi).toHaveBeenCalledTimes(2)
  })

  it('cancels a single variant while its handle is opening and protects an open workspace', async () => {
    const queue = useSweepQueueStore()
    const first = deferred<WorkspaceResponse>()
    vi.mocked(loadWorkspaceApi).mockReturnValueOnce(first.promise)
    queue.runBatch(batch, root, variants.slice(1), 1, () => `${root}/first`)
    await vi.waitFor(() => expect(loadWorkspaceApi).toHaveBeenCalledOnce())
    await queue.cancelVariant('first', root)
    first.resolve(opened(`${root}/first`))
    await finish('second')
    await vi.waitFor(() => expect(queue.activeCount).toBe(0))
    expect(queue.tasks[0].status).toBe('cancelled')
    expect(startFlowOperationApi).toHaveBeenCalledOnce()
    expect(closeWorkspaceApi).toHaveBeenCalledExactlyOnceWith(`${root}/second`, 'backend')
  })

  it('applies a stop requested during start as soon as the operation ID arrives', async () => {
    const queue = useSweepQueueStore()
    const started = deferred<EccRuntimeOperation>()
    const cancel = vi
      .spyOn(useBackgroundOperationStore(), 'cancelOperation')
      .mockResolvedValue()
    vi.mocked(startFlowOperationApi).mockReturnValueOnce(started.promise)
    queue.runBatch(batch, root, variants)
    await vi.waitFor(() => expect(startFlowOperationApi).toHaveBeenCalledOnce())
    await queue.cancelBatch(batch.id)
    started.resolve({ operationId: 'late', state: 'running' } as EccRuntimeOperation)
    await finish('first', 'cancelled')
    await vi.waitFor(() => expect(queue.activeCount).toBe(0))
    expect(cancel).toHaveBeenCalledExactlyOnceWith({
      workspaceHandle: `${root}/first`,
      operationId: 'late',
    })
  })

  it('continues through open errors and preserves reused handles across queued batches', async () => {
    const queue = useSweepQueueStore()
    vi.mocked(loadWorkspaceApi).mockRejectedValueOnce(new Error('Missing workspace'))
    vi.mocked(loadWorkspaceApi).mockResolvedValueOnce(opened(`${root}/second`, true))
    queue.runBatch({ ...batch, workspaceIds: ['first', 'second'] }, root, variants)
    queue.runBatch(
      { ...batch, id: 'sweep-b', workspaceIds: ['third'] },
      root,
      variants,
      2,
    )
    await vi.waitFor(() => expect(startFlowOperationApi).toHaveBeenCalledOnce())
    expect(queue.tasks[0]).toMatchObject({ status: 'failed', error: 'Missing workspace' })
    expect(queue.tasks[2].status).toBe('pending')
    await finish('second')
    await finish('third')
    await vi.waitFor(() => expect(queue.activeCount).toBe(0))
    expect(closeWorkspaceApi).toHaveBeenCalledExactlyOnceWith(`${root}/third`, 'backend')
  })

  it('keeps a rejected cancellation running and permits a retry', async () => {
    const queue = useSweepQueueStore()
    const cancel = vi
      .spyOn(useBackgroundOperationStore(), 'cancelOperation')
      .mockRejectedValueOnce(new Error('Cancellation rejected'))
      .mockResolvedValue()
    queue.runBatch({ ...batch, workspaceIds: ['first'] }, root, variants)
    await vi.waitFor(() => expect(runtime.waitForOperation).toHaveBeenCalledOnce())
    await queue.cancelBatch(batch.id)
    expect(queue.tasks[0]).toMatchObject({
      status: 'running',
      error: 'Cancellation rejected',
    })
    await queue.cancelBatch(batch.id)
    expect(cancel).toHaveBeenCalledTimes(2)
    await finish('first', 'cancelled')
    await vi.waitFor(() =>
      expect(queue.tasks[0]).toMatchObject({ status: 'cancelled', error: undefined }),
    )
  })
})
