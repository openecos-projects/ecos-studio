import { effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useWorkbenchPreflight } from './useWorkbenchPreflight'

const { readParams, readSdc } = vi.hoisted(() => ({
  readParams: vi.fn(),
  readSdc: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: () => ({}) }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ workspaceSession: { value: {} } }),
}))
vi.mock('@/utils/projectManagementRead', () => ({
  discoverProjectForWorkspace: async () => null,
}))
vi.mock('@/api/workspaceResources', () => ({
  readWorkspaceParametersResourceApi: readParams,
}))
vi.mock('@/api/workspace', () => ({
  readWorkspaceStepOutputsApi: async () => ({ sdc: { exists: true, path: 'clock.sdc' } }),
}))
vi.mock('@/utils/projectFiles', () => ({ readOptionalProjectTextFile: readSdc }))
vi.mock('./workbenchV2I18n', () => ({
  useWorkbenchI18n: () => ({ label: (en: string) => en }),
}))

it.each(['IPC timeout', 'SDC timeout', 'rejection'])(
  'settles preliminary checks after %s and accepts a fresh retry',
  async (failure) => {
    vi.useFakeTimers()
    const scope = effectScope()
    try {
      readParams.mockResolvedValue({ pdk: 'ics55' })
      readSdc.mockResolvedValue('new constraints')
      const preflight = scope.run(() =>
        useWorkbenchPreflight(ref('/ws'), ref(undefined), ref(undefined), ref(false)),
      )!
      await vi.advanceTimersByTimeAsync(0)
      const stalled = Promise.withResolvers<unknown>()
      if (failure === 'IPC timeout') readParams.mockReturnValueOnce(stalled.promise)
      if (failure === 'SDC timeout') readSdc.mockReturnValueOnce(stalled.promise)
      if (failure === 'rejection') {
        readParams.mockRejectedValueOnce(Error('offline'))
        readSdc.mockRejectedValueOnce(Error('offline'))
      }
      const pending = preflight.read()
      expect(preflight.loading.value).toBe(true)
      await vi.advanceTimersByTimeAsync(failure === 'rejection' ? 0 : 10_000)
      await pending
      expect(preflight.loading.value).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      expect(preflight.inputs.value.sdcText).toBeNull()
      await preflight.read()
      stalled.resolve('stale')
      await vi.advanceTimersByTimeAsync(0)
      expect(preflight.inputs.value).toMatchObject({
        pdk: 'ics55',
        sdcText: 'new constraints',
      })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      scope.stop()
      vi.useRealTimers()
    }
  },
)
