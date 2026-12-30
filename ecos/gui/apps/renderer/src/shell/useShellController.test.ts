// @vitest-environment happy-dom

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, inject, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThemeStore } from '@/stores/themeStore'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import type { WorkspaceOverviewCore } from '@ecos-studio/shared'
import type { Project } from '@/types'
import {
  clearLastActiveWorkspaceRoute,
  consumeWorkspaceWizardRequest,
  rememberLastActiveWorkspaceRoute,
} from '@/utils/workspaceNavigation'
import { SHELL_ACTIONS_KEY } from './shellActions'
import { useShellController } from './useShellController'

const currentProject = ref<Project | null>(null)
const demo = {
  id: 'ws-gcd',
  name: 'GCD',
  path: '/design/workspaces/gcd',
  lastOpened: new Date(),
}
const recentProjects = ref<Project[]>([])
const openProject = vi.fn(async (project: Project) => {
  currentProject.value = project
  return true
})
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, recentProjects, openProject }),
}))
vi.mock('@/utils/projectHistory', () => ({
  loadProjectHistory: async () => [{ path: '/design/' }, { path: '/other-project' }],
}))
vi.mock('@/utils/projectManifestRegistration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectManifestRegistration')>()),
  resolveProjectRouteContextForWorkspace: async () => ({
    projectRoot: '/design',
    projectName: 'Demo',
  }),
}))

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearLastActiveWorkspaceRoute()
  currentProject.value = null
  recentProjects.value = []
  openProject.mockClear()
})
afterEach(() => {
  clearLastActiveWorkspaceRoute()
  consumeWorkspaceWizardRequest()
})

async function mountController() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      '/',
      '/projects',
      '/workspace/home',
      '/workspace/autopilot',
      '/workspace/ai-tools',
      '/workspace/projects',
      '/ecc',
      '/fe',
      '/mpc',
      '/tools',
    ].map((path) => ({
      path,
      component: { template: '<div />' },
    })),
  })
  await router.push('/')
  const options = {
    toggleTerminal: vi.fn(),
    openTerminal: vi.fn(),
    openTasks: vi.fn(),
    openStepConfig: vi.fn(),
    exportReport: vi.fn(),
    manageFiles: vi.fn(),
    mutationsDisabled: vi.fn(() => false),
  }
  const pinia = createPinia()
  let controller!: ReturnType<typeof useShellController>
  const child = defineComponent({
    setup: () => ({ actions: inject(SHELL_ACTIONS_KEY) }),
    template: '<button @click="actions.openDoctor()">Doctor</button>',
  })
  const host = defineComponent({
    components: { Child: child },
    setup() {
      controller = useShellController(options)
    },
    template: '<Child />',
  })
  const wrapper = mount(host, { global: { plugins: [pinia, router] } })
  function select(id: string): void {
    const command = controller.commands.value.find((item) => item.id === id)
    if (!command) throw new Error(`Missing command ${id}`)
    controller.selectCommand(command)
  }
  return {
    wrapper,
    controller,
    router,
    options,
    select,
    theme: useThemeStore(pinia),
    session: useBackendWorkspaceSession(pinia),
  }
}

describe('shell controller', () => {
  it('handles rejected navigation for both active workspace and palette commands', async () => {
    currentProject.value = demo
    const { controller, router, select } = await mountController()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const push = vi.spyOn(router, 'push').mockRejectedValue(Error('cannot navigate'))
    try {
      await controller.openActiveWorkspace()
      select('projects')
      await flushPromises()
      expect(push).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
      push.mockRestore()
    }
  })

  it('opens storage from the tools command and routes a selected project to the hub', async () => {
    currentProject.value = demo
    recentProjects.value = [demo]
    const { controller, router, select } = await mountController()
    expect(controller.commands.value.find(({ id }) => id === 'storage')?.group).toBe(
      'tools',
    )
    select('storage')
    await flushPromises()

    expect(controller.storageOpen.value).toBe(true)
    expect(controller.knownProjectRoots.value.sort()).toEqual([
      '/design',
      '/other-project',
    ])
    controller.openProjectInHub('/design')
    await flushPromises()
    expect(controller.storageOpen.value).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/projects?projectRoot=/design')
  })

  it('takes global shortcuts, toggles the palette, and exposes child actions', async () => {
    const { wrapper, controller, options } = await mountController()
    const keyboard = (key: string, init: KeyboardEventInit = {}) =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key, cancelable: true, ...init }),
      )
    expect(keyboard('k', { ctrlKey: true })).toBe(false)
    expect(controller.overlay.value).toBe('palette')
    expect(keyboard('k', { metaKey: true, repeat: true })).toBe(false)
    expect(controller.overlay.value).toBe('palette')
    keyboard('k', { metaKey: true })
    expect(controller.overlay.value).toBe(null)
    keyboard('?')
    expect(controller.overlay.value).toBe('shortcuts')
    keyboard('`', { ctrlKey: true })
    expect(options.toggleTerminal).toHaveBeenCalledOnce()
    await wrapper.get('button').trigger('click')
    expect(controller.showDoctorDialog.value).toBe(true)
    wrapper.unmount()
    keyboard('`', { ctrlKey: true })
    expect(options.toggleTerminal).toHaveBeenCalledOnce()
  })

  it('dispatches navigation, appearance, tools, and workspace wizard commands', async () => {
    const { controller, options, router, select, theme } = await mountController()
    controller.actions.openCommandPalette()
    select('frontend')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/fe')
    expect(controller.overlay.value).toBe(null)
    select('foundry-emerald')
    expect(theme.themePreset).toBe('foundry-emerald')
    select('themeMode')
    expect(theme.themeName).toBe('light')
    select('tasks')
    await flushPromises()
    expect(options.openTasks).toHaveBeenCalledOnce()
    select('newBackend')
    expect(consumeWorkspaceWizardRequest()).toEqual({
      initialConfig: { designTool: 'backend' },
    })
    options.mutationsDisabled.mockReturnValue(true)
    select('newBackend')
    expect(consumeWorkspaceWizardRequest()).toBeNull()
  })

  it('opens recents with project context and executes workspace commands', async () => {
    const { options, router, select } = await mountController()
    recentProjects.value = [demo]
    select(`recent:${demo.path}`)
    await flushPromises()
    expect(openProject).toHaveBeenCalledWith(demo)
    const query = { projectRoot: '/design', projectName: 'Demo', workspaceId: 'gcd' }
    expect(router.currentRoute.value).toMatchObject({ path: '/workspace/home', query })
    select('report')
    select('files')
    select('liveTerminal')
    select('stepConfig')
    expect(options.exportReport).toHaveBeenCalledOnce()
    expect(options.manageFiles).toHaveBeenCalledOnce()
    expect(options.openTerminal).toHaveBeenCalledOnce()
    expect(options.openStepConfig).toHaveBeenCalledOnce()
    select('workspaceProjects')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/projects',
      query,
    })
    select('flow')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ path: '/workspace/home', query })
    expect(openProject).toHaveBeenCalledOnce()
  })

  it('restores the remembered active workspace sub-route when returning via openActiveWorkspace', async () => {
    currentProject.value = demo
    const { controller, router } = await mountController()
    rememberLastActiveWorkspaceRoute(
      {
        path: '/workspace/autopilot',
        query: {
          projectRoot: '/design',
          projectName: 'Demo',
          workspaceId: 'gcd',
          session: 'run-7',
        },
      },
      demo.path,
    )

    await router.push('/projects')
    await controller.openActiveWorkspace()
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/autopilot',
      query: {
        projectRoot: '/design',
        projectName: 'Demo',
        workspaceId: 'gcd',
        session: 'run-7',
      },
    })
    expect(openProject).not.toHaveBeenCalled()
  })
})

it('routes palette tab and live step selections with the active workspace context', async () => {
  const { session, router, select, controller } = await mountController()
  currentProject.value = demo
  select('workbench:verification')
  await flushPromises()
  const context = { projectRoot: '/design', projectName: 'Demo', workspaceId: 'gcd' }
  expect(router.currentRoute.value).toMatchObject({
    path: '/workspace/home',
    query: { ...context, tab: 'analysis', analysisTab: 'verification' },
  })
  expect(controller.commands.value.some(({ id }) => id === 'step:CTS')).toBe(false)
  session.projection = {
    status: 'ready',
    data: {
      identity: { workspaceName: 'gcd', displayPath: demo.path },
      flow: {
        status: 'ready',
        data: {
          steps: [
            {
              stepId: 'CTS',
              name: 'Clock Tree Synthesis',
              order: 1,
              state: 'not-started',
            },
          ],
        },
        issues: [],
      },
    } as WorkspaceOverviewCore,
  }
  select('step:CTS')
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({
    ...context,
    tab: 'flow',
    step: 'CTS',
  })
  session.projection.data!.identity.displayPath = '/different/ws'
  expect(controller.commands.value.some(({ id }) => id === 'step:CTS')).toBe(false)
  expect(openProject).not.toHaveBeenCalled()
})
