// @vitest-environment happy-dom

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import type { ResourceItem } from '@/api/plugin'
import type { Project } from '@/types'
import ECOSView from './ECOSView.vue'

const { fetchTools, openProject, push, resolveProjectContext } = vi.hoisted(() => ({
  fetchTools: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
  resolveProjectContext: vi.fn(),
}))
const resources = ref<Pick<ResourceItem, 'status'>[]>([])
const error = ref<string | null>(null)
const recentProjects = ref<Project[]>([])
const currentProject = ref<Project>()

vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/stores/pluginStore', () => ({
  usePluginStore: () => ({
    get resources() {
      return resources.value
    },
    get error() {
      return error.value
    },
    fetchTools,
  }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, openProject, recentProjects }),
}))
vi.mock('@/utils/projectManifestRegistration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectManifestRegistration')>()),
  resolveProjectRouteContextForWorkspace: resolveProjectContext,
}))

enableAutoUnmount(afterEach)

function mountHome() {
  const shell = {
    openDoctor: vi.fn(),
    openNewBackendWizard: vi.fn(),
  }
  const pinia = createPinia()
  const wrapper = mount(ECOSView, {
    global: {
      plugins: [pinia],
      stubs: { CliInstallerCard: true },
      provide: { [SHELL_ACTIONS_KEY]: shell },
    },
  })
  return Object.assign(wrapper, { shell, background: useBackgroundOperationStore(pinia) })
}

function project(name: string, overrides: Partial<Project> = {}): Project {
  return {
    id: name,
    name,
    path: `/projects/demo/${name}`,
    lastOpened: new Date(),
    status: 'not_started',
    ...overrides,
  }
}

describe('ECOSView', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    fetchTools.mockResolvedValue(undefined)
    resources.value = []
    error.value = null
    recentProjects.value = []
    currentProject.value = undefined
  })

  it('fetches silently, shows readiness counts and links to Resource Manager', async () => {
    const wrapper = mountHome()
    expect(fetchTools).toHaveBeenCalledWith({ silent: true })

    resources.value = [
      { status: 'installed' },
      { status: 'available' },
      { status: 'missing' },
      { status: 'update_available' },
      { status: 'invalid' },
    ]
    await flushPromises()
    const strip = wrapper.get('section[aria-labelledby="environment-readiness-heading"]')
    expect(strip.text()).toContain('1 installed')
    expect(strip.text()).toContain('2 missing')
    expect(strip.text()).toContain('1 with updates')
    expect(strip.text()).toContain('1 need attention')
    await strip.get('button').trigger('click')
    expect(push).toHaveBeenCalledWith('/tools')
  })

  it('reports an unavailable resource inventory', async () => {
    fetchTools.mockImplementation(async () => {
      error.value = 'Resource query failed'
    })
    const wrapper = mountHome()
    await flushPromises()
    expect(wrapper.text()).toContain('Resource status unavailable')
    expect(wrapper.text()).not.toContain('0 installed')
  })

  it('keeps the MPC link and omits placeholder actions and empty history', async () => {
    const wrapper = mountHome()
    expect(wrapper.text()).not.toContain('IP Catalog')
    expect(wrapper.text()).not.toContain('Benchmarks')
    expect(wrapper.text()).not.toContain('Recent projects and workspaces')
    const mpcLink = wrapper
      .findAll('button')
      .find((button) => button.text().includes('MPC Resources'))
    expect(mpcLink?.text()).toContain('Templates and core constraints')
    await mpcLink?.trigger('click')
    expect(push).toHaveBeenCalledWith('/mpc')
  })

  it('opens a recent backend workspace with its project context', async () => {
    const backend = project('gcd_run')
    openProject.mockResolvedValue(true)
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })
    const wrapper = mountHome()
    recentProjects.value = [backend, project('missing', { workspaceRecognized: false })]
    await flushPromises()

    const recent = wrapper.get('section[aria-labelledby="recent-workspaces-heading"]')
    expect(recent.text()).toContain('gcd_run')
    expect(
      recent.get('button[title="/projects/demo/missing"]').attributes('disabled'),
    ).toBeDefined()
    await recent.get('button[title="/projects/demo/gcd_run"]').trigger('click')
    await flushPromises()
    expect(openProject).toHaveBeenCalledWith(backend)
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: {
        projectRoot: '/projects/demo',
        projectName: 'Demo',
        workspaceId: 'gcd_run',
      },
    })
  })

  it('connects the global shell actions from the dashboard', async () => {
    const wrapper = mountHome()
    expect(wrapper.get('header.dashboard-heading-row').find('button').exists()).toBe(
      false,
    )
    expect(wrapper.text()).not.toContain('Command Palette')
    await wrapper.get('.dashboard-hero .dashboard-button--primary').trigger('click')
    const strip = wrapper.get('section[aria-labelledby="environment-readiness-heading"]')
    await strip.get('button:last-child').trigger('click')
    expect(wrapper.shell.openNewBackendWizard).toHaveBeenCalledOnce()
    expect(wrapper.shell.openDoctor).toHaveBeenCalledOnce()
  })

  it('filters history and takes Debug to the failed step with project context', async () => {
    const backend = project('gcd_run', { status: 'failed', currentStep: 'sta' })
    recentProjects.value = [backend, project('frontend', { designTool: 'frontend' })]
    openProject.mockResolvedValue(true)
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })
    const wrapper = mountHome()
    const recent = wrapper.get('section[aria-labelledby="recent-workspaces-heading"]')
    const issues = recent.findAll('button').find((button) => button.text() === 'Issues')
    await issues?.trigger('click')
    expect(recent.findAll('tbody tr')).toHaveLength(1)
    await recent.get('input').setValue('unknown')
    expect(recent.find('tbody').exists()).toBe(false)
    await recent.get('input').setValue('gcd')
    const debug = recent.get('tbody button')
    expect(debug.text()).toBe('Debug')
    await debug.trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith({
      name: ':step',
      params: { step: 'sta' },
      query: {
        projectRoot: '/projects/demo',
        projectName: 'Demo',
        workspaceId: 'gcd_run',
      },
    })
  })

  it('preserves the project context when opening a managed frontend workspace', async () => {
    const frontend = project('rtl', { designTool: 'frontend' })
    recentProjects.value = [frontend]
    openProject.mockResolvedValue(true)
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })
    const wrapper = mountHome()
    await wrapper.get('button[title="/projects/demo/rtl"]').trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: { projectRoot: '/projects/demo', projectName: 'Demo', workspaceId: 'rtl' },
    })
  })

  it('navigates to the frontend workspace only when opening succeeds', async () => {
    const frontend = project('frontend', { designTool: 'frontend' })
    recentProjects.value = [frontend]
    openProject.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const wrapper = mountHome()
    const button = wrapper.get('button[title="/projects/demo/frontend"]')

    await button.trigger('click')
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
    await button.trigger('click')
    await flushPromises()
    expect(openProject).toHaveBeenLastCalledWith(frontend)
    expect(push).toHaveBeenCalledWith('/workspace')
  })
})
