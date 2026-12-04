// @vitest-environment happy-dom

import { flushPromises } from '@vue/test-utils'
import { computed, effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { createEmptyStudioMeta, mergeStudioMeta } from '@ecos-studio/shared'
import { studioMetaApi } from '@/api/studioMeta'
import { resolveProjectRouteContextForWorkspace } from '@/utils/projectManifestRegistration'
import { useWorkbenchStudioMeta } from './useWorkbenchStudioMeta'

vi.mock('@/api/studioMeta', () => ({ studioMetaApi: { read: vi.fn(), update: vi.fn() } }))
vi.mock('@/utils/projectManifestRegistration', () => ({
  resolveProjectRouteContextForWorkspace: vi.fn(),
}))

it('saves compact changesets under the resolved project and ignores standalone saves', async () => {
  const initial = createEmptyStudioMeta()
  vi.mocked(studioMetaApi.read).mockResolvedValue(initial)
  vi.mocked(studioMetaApi.update).mockImplementation(async (_, patch) =>
    mergeStudioMeta(initial, patch),
  )
  vi.mocked(resolveProjectRouteContextForWorkspace)
    .mockResolvedValueOnce({ projectRoot: '/project' })
    .mockResolvedValueOnce(null)
  const path = ref('/project/ws')
  const scope = effectScope()
  const studio = scope.run(() =>
    useWorkbenchStudioMeta({
      path,
      sessionId: () => path.value,
      identity: computed(() => undefined),
      manifest: computed(() => null),
      report: vi.fn(),
    }),
  )!
  try {
    await studio.recordIteration(['cts.max_fanout=24'], 'recipe', 'Timing recipe')
    expect(studio.snapshots.value).toEqual([
      expect.objectContaining({
        workspaceId: 'ws',
        sets: ['cts.max_fanout=24'],
        source: 'recipe',
      }),
    ])
    path.value = '/standalone'
    await studio.recordIteration(['cts.max_fanout=32'], 'manual', 'Parameter edit')
    await flushPromises()
    expect(studioMetaApi.update).toHaveBeenCalledOnce()
    expect(studio.snapshots.value).toEqual([])
  } finally {
    scope.stop()
  }
})
