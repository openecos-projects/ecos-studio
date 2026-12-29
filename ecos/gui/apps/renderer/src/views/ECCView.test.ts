// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { Project } from '@/types'
import ECCView from './ECCView.vue'

const recentProjects = ref<Project[]>([])
const currentProject = ref<Project | null>(null)
const routeQuery = ref<Record<string, string>>({})
const routerPush = vi.fn()
const restoreActiveWorkspaceFileScope = vi.fn(async () => {})
const registerProjectRoot = vi.fn(async (path: string) => path)

vi.mock('vue-router', () => ({
  useRoute: () => ({
    get query() {
      return routeQuery.value
    },
  }),
  useRouter: () => ({ push: routerPush }),
}))
vi.mock('../composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject,
    recentProjects,
    loadRecentProjects: vi.fn(),
    snapshotCurrentProject: vi.fn().mockResolvedValue(undefined),
    restoreActiveWorkspaceFileScope,
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: {
      registerProjectRoot,
    },
  }),
}))
vi.mock('../components/NewProjectWizard.vue', () => ({
  default: {
    name: 'NewProjectWizard',
    emits: ['close', 'create'],
    template:
      '<button data-testid="close-wizard" @click="$emit(\'close\')">Close</button>',
  },
}))

function project(name: string, designTool?: Project['designTool']): Project {
  return { id: name, name, designTool, path: `/work/${name}`, lastOpened: new Date() }
}

describe('ECC recent workspaces', () => {
  beforeEach(() => {
    recentProjects.value = []
    currentProject.value = null
    routeQuery.value = {}
    routerPush.mockReset()
    restoreActiveWorkspaceFileScope.mockReset()
    restoreActiveWorkspaceFileScope.mockResolvedValue(undefined)
    registerProjectRoot.mockReset()
    registerProjectRoot.mockImplementation(async (path: string) => path)
  })

  it('does not start wizard prefill after leaving while recent projects load', async () => {
    routeQuery.value = { projectRoot: '/work/other', workspacePath: '/work/other/ws' }
    const wrapper = mount(ECCView)
    wrapper.unmount()
    await flushPromises()
    expect(registerProjectRoot).not.toHaveBeenCalled()
  })

  it('filters frontend workspaces before previewing and counting recent entries', async () => {
    recentProjects.value = [
      project('frontend-only', 'frontend'),
      project('backend-one', 'backend'),
      project('backend-two', 'backend'),
      project('legacy-workspace'),
      project('backend-four', 'backend'),
    ]
    const wrapper = mount(ECCView)
    expect(wrapper.text()).toContain('legacy-workspace')
    expect(wrapper.text()).not.toContain('frontend-only')
    expect(wrapper.text()).not.toContain('backend-four')
    const viewAll = wrapper
      .findAll('button')
      .find((button) => button.text() === 'View All (4)')
    expect(viewAll).toBeDefined()
    await viewAll!.trigger('click')
    expect(wrapper.text()).toContain('backend-four')
    expect(wrapper.text()).not.toContain('frontend-only')
    wrapper.unmount()
  })

  it('restores the active workspace file scope when closing the wizard after registering a project management root', async () => {
    currentProject.value = project('retained_ws', 'backend')
    routeQuery.value = {
      projectRoot: '/work/other_project',
      workspacePath: '/work/other_project/ws_new',
    }
    const wrapper = mount(ECCView)
    await flushPromises()

    expect(registerProjectRoot).toHaveBeenCalledWith('/work/other_project')
    await wrapper.get('[data-testid="close-wizard"]').trigger('click')

    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledOnce()
    expect(routerPush).toHaveBeenCalledWith('/projects')
    wrapper.unmount()
    // Should not double-restore on unmount after closeWizard already restored.
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledOnce()
  })

  it('restores the active workspace file scope on unmount if leaving without opening a new workspace', async () => {
    currentProject.value = project('retained_ws', 'backend')
    routeQuery.value = {
      projectRoot: '/work/other_project',
      workspacePath: '/work/other_project/ws_new',
    }
    const wrapper = mount(ECCView)
    await flushPromises()

    expect(registerProjectRoot).toHaveBeenCalledWith('/work/other_project')
    expect(restoreActiveWorkspaceFileScope).not.toHaveBeenCalled()

    wrapper.unmount()
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledOnce()
  })
})
