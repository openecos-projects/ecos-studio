// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  readProjectManagementManifest: vi.fn(async (root: string) => ({
    root_path: root,
    name: root.split('/').at(-1),
    base_design: { parameters: {}, rtl_list: [] },
    objectives: { primary: 'timing', directions: {} },
    workspaces: [
      {
        workspace_id: 'main',
        workspace_path: root + '/main',
        name: 'main',
        status: 'not_started',
      },
    ],
  })),
  listProjectManagementEntries: vi.fn(async () => []),
  mutateProjectManifest: vi.fn(),
  listResourcesApi: vi.fn(async () => []),
  readMpcSpecApi: vi.fn(async () => null),
  getDesktopApi: vi.fn(() => ({
    settings: {
      get: async (key: string) => mocks.settings.get(key) ?? null,
      set: async (key: string, value: unknown) => {
        mocks.settings.set(key, value)
      },
    },
  })),
  openProject: vi.fn(async () => true),
  showToast: vi.fn(),
  push: vi.fn(),
}))

vi.mock('@/utils/projectManagementRead', () => ({
  discoverProjectForWorkspace: vi.fn(async () => null),
  listProjectManagementEntries: mocks.listProjectManagementEntries,
  readProjectManagementManifest: mocks.readProjectManagementManifest,
}))

vi.mock('@/stores/backendProjectComparisonSession', () => ({
  useBackendProjectComparisonSession: () => ({
    dispose: vi.fn(),
    execution: { operations: [] },
    projection: {},
    selectProject: vi.fn(),
  }),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: mocks.getDesktopApi,
  getOptionalDesktopApi: mocks.getDesktopApi,
}))

vi.mock('@/api/plugin', () => ({
  listResourcesApi: mocks.listResourcesApi,
  readMpcSpecApi: mocks.readMpcSpecApi,
}))

vi.mock('@/api/projectManifest', () => ({
  mutateProjectManifest: mocks.mutateProjectManifest,
}))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    openProject: mocks.openProject,
    showToast: mocks.showToast,
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: mocks.push }),
}))

import { useLocalProject } from '@/modules/ai/useLocalProject'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import ProjectsView from './ProjectsView.vue'

describe('ProjectsView runtime mounting', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.settings.clear()
  })

  async function mountHub() {
    const wrapper = mount(ProjectsView, {
      global: {
        stubs: {
          ProjectQorRadarCard: true,
          MpcTemplatePreview: true,
        },
      },
    })

    await flushPromises()
    return wrapper
  }

  it('discovers a locally opened project and its workspace alongside existing history', async () => {
    await rememberProjectHistoryEntry({
      id: '/projects/gcd',
      name: 'gcd',
      path: '/projects/gcd',
      lastOpened: new Date(0),
    })
    const local = useLocalProject(vi.fn())
    local.suggestName('counter4')
    await local.open({ projectPath: '/projects/counter4', workspaceId: 'main' })

    const wrapper = await mountHub()
    expect(wrapper.findAll('.project-tree-row strong').map((row) => row.text())).toEqual([
      'counter4',
      'gcd',
    ])
    expect(wrapper.get('.project-tree-row.selected').text()).toContain('1 workspace')
    expect(wrapper.text()).toContain('main')
    wrapper.unmount()
  })

  it('renders the project management shell during initial setup', async () => {
    const wrapper = await mountHub()

    expect(wrapper.find('.resource-manager-view').exists()).toBe(true)
    expect(wrapper.find('#project-manager-title').text()).toBe('Project Hub')
    expect(wrapper.find('.project-hub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('reactively displays a newly AI-launched local project while Project Hub is already mounted', async () => {
    await rememberProjectHistoryEntry({
      id: '/projects/gcd',
      name: 'gcd',
      path: '/projects/gcd',
      lastOpened: new Date(0),
    })
    const wrapper = await mountHub()
    expect(wrapper.findAll('.project-tree-row strong').map((row) => row.text())).toEqual([
      'gcd',
    ])

    const local = useLocalProject(vi.fn())
    local.suggestName('uart_ai')
    await local.open({ projectPath: '/projects/uart_ai', workspaceId: 'main' })
    await flushPromises()

    expect(wrapper.findAll('.project-tree-row strong').map((row) => row.text())).toEqual([
      'uart_ai',
      'gcd',
    ])
    wrapper.unmount()
  })
})
