import { flushPromises } from '@vue/test-utils'
import { effectScope, shallowRef } from 'vue'
import { expect, it, vi } from 'vitest'
import type { Project } from '@/types'
import { resolveProjectRouteContextForWorkspace } from '@/utils/projectManifestRegistration'
import type { DashboardProjectContext } from './dashboardModel'
import { useDashboardProjectContexts } from './useDashboardProjectContexts'

vi.mock('@/utils/projectManifestRegistration', () => ({
  resolveProjectRouteContextForWorkspace: vi.fn(),
}))

it('bounds in-flight lookups across history changes and ignores removed and unmounted requests', async () => {
  const resolveContext = vi.mocked(resolveProjectRouteContextForWorkspace)
  const pending = new Map<string, (context: DashboardProjectContext) => void>()
  resolveContext.mockImplementation(
    (path) => new Promise((resolve) => pending.set(path, resolve)),
  )
  const workspace = (name: string): Project => ({
    id: name,
    name,
    path: `/work/${name}`,
    lastOpened: new Date(),
  })
  const scope = effectScope()
  const history = shallowRef(['a', 'b', 'c', 'd'].map(workspace))
  const contexts = scope.run(() => useDashboardProjectContexts(() => history.value))!
  expect([...pending.keys()]).toEqual(['/work/a', '/work/b', '/work/c'])

  history.value = ['b', 'c', 'd', 'e'].map(workspace)
  await flushPromises()
  expect(resolveContext).toHaveBeenCalledTimes(3)
  pending.get('/work/a')!({ projectRoot: '/stale' })
  await flushPromises()
  expect(resolveContext).toHaveBeenLastCalledWith('/work/d')
  expect(contexts.has('/work/a')).toBe(false)

  pending.get('/work/d')!({ projectRoot: '/project' })
  await flushPromises()
  expect(contexts.get('/work/d')).toEqual({ projectRoot: '/project' })
  expect(resolveContext).toHaveBeenLastCalledWith('/work/e')

  scope.stop()
  pending.get('/work/e')!({ projectRoot: '/disposed' })
  await flushPromises()
  expect(contexts.has('/work/e')).toBe(false)
})
