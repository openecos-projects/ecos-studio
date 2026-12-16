import { effectScope, nextTick, reactive, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useWorkbenchStepMetrics } from './useWorkbenchStepMetrics'

const getStepDetail = vi.fn()
const session = reactive({
  workspaceContextId: 'a',
  generation: 1,
  projection: {
    status: 'ready',
    data: { revision: { status: 'ready', data: { workspaceRevision: 2 } } },
  },
})
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => session,
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ backendWorkspace: { getStepDetail } }),
}))

function result(stepId: string) {
  return {
    workspaceContextId: session.workspaceContextId,
    generation: session.generation,
    workspaceRevision: session.projection.data.revision.data.workspaceRevision,
    detail: {
      status: 'ready',
      data: {
        step: { state: 'not-started', stepId },
        analysis: { metrics: [] },
        staleEvidence: {
          workspaceRevision: 1,
          analysis: { metrics: [{ id: stepId, value: 1, step_role: 'primary' }] },
        },
      },
    },
  }
}

it('invalidates pending reads on step, context, revision and generation changes, and retries failures', async () => {
  const scope = effectScope()
  const step = ref('place')
  const pending: (() => void)[] = []
  getStepDetail.mockImplementation(({ stepId }) => {
    const response = result(stepId)
    return new Promise((resolve) => pending.push(() => resolve(response)))
  })
  try {
    const { measurements, stale, retry } = scope.run(() =>
      useWorkbenchStepMetrics(() => step.value),
    )!
    expect(measurements.value.status).toBe('loading')
    step.value = 'cts'
    await nextTick()
    session.workspaceContextId = 'b'
    await nextTick()
    session.projection.data.revision.data.workspaceRevision++
    await nextTick()
    session.generation++
    await nextTick()
    expect(pending).toHaveLength(5)
    pending.pop()!()
    await vi.waitFor(() => expect(stale.value).toBe(1))
    for (const finish of pending) finish()
    await nextTick()
    expect(measurements.value.metrics.map((m) => m.id)).toEqual(['cts'])
    expect(measurements.value.tables).toEqual([])
    getStepDetail.mockResolvedValueOnce({ ...result('cts'), workspaceRevision: 2 })
    retry()
    await vi.waitFor(() => expect(measurements.value.status).toBe('unavailable'))
    expect(stale.value).toBeUndefined()
    expect(measurements.value.metrics).toEqual([])
    getStepDetail.mockRejectedValueOnce(new Error('read failed'))
    retry()
    await vi.waitFor(() => expect(measurements.value.status).toBe('error'))
    const current = result('cts')
    current.generation++
    current.detail.data.step.state = 'succeeded'
    getStepDetail.mockResolvedValueOnce(current)
    retry()
    await vi.waitFor(() => expect(measurements.value.status).toBe('ready'))
    expect(measurements.value.metrics).toEqual([])
    expect(stale.value).toBeUndefined()
  } finally {
    scope.stop()
  }
})
