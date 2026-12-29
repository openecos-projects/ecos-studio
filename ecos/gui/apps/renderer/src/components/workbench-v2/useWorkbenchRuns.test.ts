import { effectScope, nextTick, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useWorkbenchRuns } from './useWorkbenchRuns'

const operationProjection = vi.fn(async () => ({ outcomes: [] }))
const protocol = (sourceType: string) => ({
  type: 'runtime.protocol',
  event: { payload: { sourceType } },
})
const backendRuntimeEvents = ref(Array.from({ length: 200 }, () => protocol('step.log')))
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({ operations: [] }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    backendRuntimeEvents,
    workspaceSession: ref({ workspaceId: 'ws' }),
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ ecc: { runtime: { operationProjection } } }),
}))
vi.mock('./workbenchV2I18n', () => ({ useWorkbenchI18n: () => ({}) }))

it('refreshes on a new terminal event while the runtime buffer stays at 200', async () => {
  const scope = effectScope()
  scope.run(() => useWorkbenchRuns(ref('/demo')))
  expect(operationProjection).toHaveBeenCalledOnce()
  for (const source of ['step.log', 'operation.completed', 'operation.failed']) {
    backendRuntimeEvents.value.push(protocol(source))
    backendRuntimeEvents.value.shift()
    await nextTick()
  }
  expect(operationProjection).toHaveBeenCalledTimes(3)
  scope.stop()
})
