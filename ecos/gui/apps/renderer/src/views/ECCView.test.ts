// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { Project } from '@/types'
import ECCView from './ECCView.vue'

const recentProjects = ref<Project[]>([])

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('../composables/useWorkspace', () => ({
  useWorkspace: () => ({
    recentProjects,
    loadRecentProjects: vi.fn(),
    snapshotCurrentProject: vi.fn().mockResolvedValue(undefined),
  }),
}))
vi.mock('../components/NewProjectWizard.vue', () => ({
  default: { template: '<div />' },
}))

function project(name: string, designTool?: Project['designTool']): Project {
  return { id: name, name, designTool, path: `/work/${name}`, lastOpened: new Date() }
}

describe('ECC recent workspaces', () => {
  beforeEach(() => {
    recentProjects.value = []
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
})
