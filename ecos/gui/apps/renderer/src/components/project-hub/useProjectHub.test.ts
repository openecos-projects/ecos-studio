import { createEmptyStudioMeta } from '@ecos-studio/shared'
import { effectScope, nextTick, ref } from 'vue'
import type { LocationQuery } from 'vue-router'
import { expect, it, vi } from 'vitest'
import { buildProjectManagementProject } from '@/utils/projectManagement'
import { studioMetaApi } from '@/api/studioMeta'
import { useProjectHub } from './useProjectHub'

vi.mock('@/api/studioMeta', () => ({
  studioMetaApi: { read: vi.fn(async () => createEmptyStudioMeta()) },
}))

it('focuses the tab for the matched project and manages the parameter diff pair across project changes', async () => {
  const scope = effectScope()
  const makeProject = (path: string) =>
    buildProjectManagementProject({ id: path, path, name: path, lastOpened: new Date(0) })
  const project = ref(makeProject('/design/gcd'))
  const route = ref<LocationQuery>({
    projectRoot: '/design/gcd/',
    hubTab: 'analysis',
    compareA: 'ws_a',
    compareB: 'ws_b',
  })
  const hub = scope.run(() =>
    useProjectHub({
      project,
      manifest: ref(undefined),
      comparison: ref(null),
      routeQuery: () => route.value,
      refresh: vi.fn(),
      reportError: vi.fn(),
    }),
  )!
  try {
    await Promise.all([hub.loadMeta('/design/gcd'), hub.loadMeta('/design/gcd')])
    expect(studioMetaApi.read).toHaveBeenCalledTimes(1)
    expect(hub.tab.value).toBe('overview')
    expect(hub.paramDiffPair.value).toEqual({ a: 'ws_a', b: 'ws_b' })

    project.value = makeProject('/design/uart')
    await nextTick()
    expect(hub.tab.value).toBe('overview')
    expect(hub.paramDiffPair.value).toBeNull()

    hub.openParamDiff('ws_c', 'ws_d')
    expect(hub.paramDiffPair.value).toEqual({ a: 'ws_c', b: 'ws_d' })
    hub.swapParamDiff()
    expect(hub.paramDiffPair.value).toEqual({ a: 'ws_d', b: 'ws_c' })
    hub.closeParamDiff()
    expect(hub.paramDiffPair.value).toBeNull()

    route.value = { projectRoot: '/design/uart', hubTab: 'config', configView: 'sources' }
    await nextTick()
    expect(hub.tab.value).toBe('sources')
  } finally {
    scope.stop()
  }
})
