// @vitest-environment happy-dom

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/types'
import {
  clearLastActiveWorkspaceRoute,
  rememberLastActiveWorkspaceRoute,
} from '@/utils/workspaceNavigation'
import { useShellWorkspaceNavigation } from './useShellWorkspaceNavigation'

const currentProject = ref<Project | null>(null)
const openProject = vi.fn(async (project: Project) => {
  currentProject.value = project
  return true
})
const restoreActiveWorkspaceFileScope = vi.fn(async () => {})
const resolveProjectContext = vi.fn(async (_path: string) => ({
  projectRoot: '/design',
  projectName: 'Demo',
}))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject,
    openProject,
    restoreActiveWorkspaceFileScope,
  }),
}))

vi.mock('@/utils/projectManifestRegistration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectManifestRegistration')>()),
  resolveProjectRouteContextForWorkspace: (path: string) => resolveProjectContext(path),
}))

enableAutoUnmount(afterEach)

const workspaceA: Project = {
  id: 'ws-a',
  name: 'ws_a',
  path: '/design/workspaces/ws_a',
  lastOpened: new Date(),
  currentStep: 'sta',
}

const workspaceB: Project = {
  id: 'ws-b',
  name: 'ws_b',
  path: '/design/workspaces/ws_b',
  lastOpened: new Date(),
}

async function mountNavigation() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/projects', component: { template: '<div />' } },
      { path: '/workspace', component: { template: '<div />' } },
      { path: '/workspace/home', component: { template: '<div />' } },
      { path: '/workspace/autopilot', component: { template: '<div />' } },
      { path: '/workspace/ai-tools', component: { template: '<div />' } },
      { path: '/workspace/:step', name: ':step', component: { template: '<div />' } },
    ],
  })
  await router.push('/projects')

  let nav!: ReturnType<typeof useShellWorkspaceNavigation>
  const Host = defineComponent({
    setup() {
      nav = useShellWorkspaceNavigation()
      return {}
    },
    template: '<div />',
  })
  const wrapper = mount(Host, { global: { plugins: [router] } })
  return { wrapper, router, nav }
}

describe('useShellWorkspaceNavigation', () => {
  beforeEach(() => {
    clearLastActiveWorkspaceRoute()
    currentProject.value = null
    openProject.mockClear()
    restoreActiveWorkspaceFileScope.mockClear()
    resolveProjectContext.mockClear()
  })

  afterEach(() => {
    clearLastActiveWorkspaceRoute()
  })

  it('restores file scope before returning to the remembered active sub-route on the same-workspace fast path', async () => {
    currentProject.value = workspaceA
    rememberLastActiveWorkspaceRoute(
      {
        path: '/workspace/ai-tools',
        query: {
          projectRoot: '/design',
          projectName: 'Demo',
          workspaceId: 'ws_a',
          tuning: 'session-1',
        },
      },
      workspaceA.path,
    )

    const order: string[] = []
    restoreActiveWorkspaceFileScope.mockImplementationOnce(async () => {
      order.push('restore-scope')
    })

    const { router, nav } = await mountNavigation()
    const pushSpy = vi.spyOn(router, 'push')
    pushSpy.mockImplementationOnce(async (to) => {
      order.push('router-push')
      return router.replace(to)
    })

    await nav.openWorkspace(workspaceA)
    await flushPromises()

    expect(openProject).not.toHaveBeenCalled()
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledOnce()
    expect(order).toEqual(['restore-scope', 'router-push'])
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/ai-tools',
      query: {
        projectRoot: '/design',
        projectName: 'Demo',
        workspaceId: 'ws_a',
        tuning: 'session-1',
      },
    })
  })

  it('respects explicit tab and debug options instead of the remembered sub-route', async () => {
    currentProject.value = workspaceA
    rememberLastActiveWorkspaceRoute(
      { path: '/workspace/autopilot', query: { session: 's1' } },
      workspaceA.path,
    )
    const { router, nav } = await mountNavigation()

    await nav.openWorkspace(workspaceA, { tab: 'logs' })
    await flushPromises()
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/home',
      query: {
        projectRoot: '/design',
        projectName: 'Demo',
        workspaceId: 'ws_a',
        tab: 'logs',
      },
    })

    await nav.openWorkspace(workspaceA, { debug: true })
    await flushPromises()
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledTimes(2)
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/sta',
      query: {
        projectRoot: '/design',
        projectName: 'Demo',
        workspaceId: 'ws_a',
      },
    })
  })

  it('opens a different workspace on /workspace/home without reusing the previous workspace remembered route', async () => {
    currentProject.value = workspaceA
    rememberLastActiveWorkspaceRoute(
      { path: '/workspace/autopilot', query: { session: 'old' } },
      workspaceA.path,
    )
    const { router, nav } = await mountNavigation()

    await nav.openWorkspace(workspaceB)
    await flushPromises()

    expect(openProject).toHaveBeenCalledWith(workspaceB)
    expect(restoreActiveWorkspaceFileScope).not.toHaveBeenCalled()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/home',
      query: {
        projectRoot: '/design',
        projectName: 'Demo',
        workspaceId: 'ws_b',
      },
    })
  })
})
