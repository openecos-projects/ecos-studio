import { createEmptyStudioMeta } from '@ecos-studio/shared'
import { effectScope, nextTick, ref } from 'vue'
import type { LocationQuery } from 'vue-router'
import { expect, it, vi } from 'vitest'
import { buildProjectManagementProject } from '@/utils/projectManagement'
import { useProjectHub } from './useProjectHub'

vi.mock('@/api/studioMeta', () => ({
  studioMetaApi: { read: vi.fn(async () => createEmptyStudioMeta()) },
}))

it('focuses the flat tab for the matched project and clears the pair on project changes', async () => {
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
    expect(hub.tab.value).toBe('compare')
    expect([hub.effectiveA.value, hub.effectiveB.value]).toEqual(['ws_a', 'ws_b'])

    project.value = makeProject('/design/uart')
    await nextTick()
    expect(hub.tab.value).toBe('overview')
    expect([hub.effectiveA.value, hub.effectiveB.value]).toEqual(['', ''])

    hub.compare('ws_c', 'ws_d')
    expect(hub.tab.value).toBe('compare')
    expect([hub.effectiveA.value, hub.effectiveB.value]).toEqual(['ws_c', 'ws_d'])

    route.value = { projectRoot: '/design/uart', hubTab: 'config', configView: 'sources' }
    await nextTick()
    expect(hub.tab.value).toBe('sources')
  } finally {
    scope.stop()
  }
})
