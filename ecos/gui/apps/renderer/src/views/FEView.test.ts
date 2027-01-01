// @vitest-environment happy-dom

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocationQuery } from 'vue-router'
import FrontendProjectWizard from '@/components/FrontendProjectWizard.vue'
import wizardSource from '@/components/FrontendProjectWizard.vue?raw'
import FrontendExperimentalBanner from '@/components/frontend/FrontendExperimentalBanner.vue'
import bannerSource from '@/components/frontend/FrontendExperimentalBanner.vue?raw'
import type { Project } from '@/types'
import FEView from './FEView.vue'
import viewSource from './FEView.vue?raw'

const { loadRecentProjects, openProject, push, removeRecentProject } = vi.hoisted(() => ({
  loadRecentProjects: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
  removeRecentProject: vi.fn(),
}))
const catalog = vi.fn()
const openFrontend = vi.fn()
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ dialog: { openFrontend }, runtime: { frontend: { catalog } } }),
}))
const recentProjects = ref<Project[]>([])
let routeQuery: LocationQuery = {}

vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
  useRoute: () => ({ query: routeQuery }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    loadRecentProjects,
    openProject,
    recentProjects,
    removeRecentProject,
  }),
}))

enableAutoUnmount(afterEach)

function workspace(name: string, overrides: Partial<Project> = {}): Project {
  return {
    id: name,
    name,
    path: `/projects/${name}`,
    lastOpened: new Date(),
    status: 'not_started',
    designTool: 'frontend',
    workspaceRecognized: true,
    ...overrides,
  }
}

function mountStart() {
  return mount(FEView, { global: { stubs: { FrontendProjectWizard: true } } })
}

function button(
  container: { findAll: ReturnType<typeof mountStart>['findAll'] },
  label: string,
) {
  const match = container
    .findAll('button')
    .find((candidate) => candidate.text() === label)
  if (!match) throw new Error(`Missing button "${label}"`)
  return match
}

describe('Frontend start screen', () => {
  it('guides users to install missing ecc-fe in Resource Manager', async () => {
    catalog.mockResolvedValueOnce({ availability: 'unavailable', code: 'ecc_fe_missing' })
    const wrapper = mountStart()
    await flushPromises()
    const notice = wrapper.get('[role=alert]')
    expect(notice.text()).toContain('ecc-fe')
    expect(notice.text()).toContain('Frontend Flow')
    await notice.get('button').trigger('click')
    expect(push).toHaveBeenCalledWith('/tools')
  })
  it('does not label other catalog failures as a missing tool', async () => {
    catalog.mockRejectedValueOnce(Error('malformed response'))
    const wrapper = mountStart()
    await flushPromises()
    expect(wrapper.text()).not.toContain('ecc-fe is missing')
  })

  beforeEach(() => {
    vi.resetAllMocks()
    recentProjects.value = []
    routeQuery = {}
    openProject.mockResolvedValue(true)
  })

  it('shows the desktop header and opens the wizard from the primary action', async () => {
    const wrapper = mountStart()
    const header = wrapper.get('header')
    expect(header.get('h1').text()).toBe('Frontend Design')
    const banner = header.getComponent(FrontendExperimentalBanner)
    expect(banner.props('compact')).toBe(true)
    expect(banner.text()).toBe('Experimental')
    expect(banner.attributes('title')).toBe(
      'Chip frontend design is under rapid iteration and may be unstable.',
    )
    expect(header.findAll('button').map((item) => item.text())).toEqual([
      'Back to ECOS',
      'New Workspace',
      'Open Workspace',
      'Projects',
    ])

    await button(header, 'New Workspace').trigger('click')
    expect(wrapper.getComponent(FrontendProjectWizard).props('lockProjectContext')).toBe(
      false,
    )
    await button(header, 'Projects').trigger('click')
    expect(push).toHaveBeenLastCalledWith('/projects')
    await button(header, 'Back to ECOS').trigger('click')
    expect(push).toHaveBeenLastCalledWith('/')
  })

  it('intersects name and path searches with status filters and clears both filters', async () => {
    recentProjects.value = [
      workspace('CPU Simulation', { status: 'running' }),
      workspace('Verification', { path: '/projects/cpu-lab/failure', status: 'failed' }),
      workspace('Other RTL', { status: 'success' }),
      workspace('Backend CPU', { designTool: 'backend' }),
    ]
    const wrapper = mountStart()
    const search = wrapper.get<HTMLInputElement>('input[type="search"]')
    const rows = () => wrapper.findAll('li').map((item) => item.text())

    expect(rows()).toHaveLength(3)
    expect(button(wrapper, 'All').attributes('aria-pressed')).toBe('true')
    await search.setValue(' cPu ')
    expect(rows()).toEqual([
      expect.stringContaining('CPU Simulation'),
      expect.stringContaining('Verification'),
    ])

    await button(wrapper, 'Running').trigger('click')
    expect(button(wrapper, 'Running').attributes('aria-pressed')).toBe('true')
    expect(rows()).toEqual([expect.stringContaining('CPU Simulation')])
    await button(wrapper, 'Failed').trigger('click')
    expect(rows()).toEqual([expect.stringContaining('Verification')])
    await button(wrapper, 'All').trigger('click')
    expect(rows()).toHaveLength(2)

    await button(wrapper, 'Failed').trigger('click')
    await search.setValue('simulation')
    expect(rows()).toHaveLength(0)
    expect(wrapper.text()).toContain('No workspaces match your filters')
    await button(wrapper, 'Clear filters').trigger('click')
    expect(search.element.value).toBe('')
    expect(button(wrapper, 'All').attributes('aria-pressed')).toBe('true')
    expect(rows()).toHaveLength(3)
  })

  it('shows eight matches and expands only when more matches are available', async () => {
    recentProjects.value = Array.from({ length: 10 }, (_, index) =>
      workspace(`RTL ${index}`),
    )
    const wrapper = mountStart()

    expect(wrapper.findAll('li')).toHaveLength(8)
    await button(wrapper, 'Show all (10)').trigger('click')
    expect(wrapper.findAll('li')).toHaveLength(10)
    await button(wrapper, 'Show less').trigger('click')
    expect(wrapper.findAll('li')).toHaveLength(8)

    await wrapper.get('input[type="search"]').setValue('RTL 9')
    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.text()).not.toMatch(/Show (all|less)/)
  })

  it('opens recognized workspaces and leaves unrecognized workspaces removable', async () => {
    const recognized = workspace('Simulation', { completedSteps: 0, totalSteps: 3 })
    const unrecognized = workspace('Old workspace', { workspaceRecognized: false })
    recentProjects.value = [recognized, unrecognized]
    const wrapper = mountStart()
    const [recognizedRow, unrecognizedRow] = wrapper.findAll('li')
    const selector = 'button[aria-label="Remove from list"][title="Remove from list"]'

    expect(recognizedRow.text()).toContain('0/3 steps')
    expect(recognizedRow.text()).toContain('Today')
    expect(recognizedRow.get(`[title="${recognized.path}"]`).text()).toBe(recognized.path)

    expect(unrecognizedRow.text()).toContain('Workspace not recognized')
    expect(unrecognizedRow.findAll('button')).toHaveLength(1)
    await unrecognizedRow.get(`[title="${unrecognized.path}"]`).trigger('click')
    expect(openProject).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()

    await unrecognizedRow.get(selector).trigger('click')
    await recognizedRow.get(selector).trigger('click')
    expect(removeRecentProject.mock.calls).toEqual([[unrecognized.id], [recognized.id]])
    expect(openProject).not.toHaveBeenCalled()

    await recognizedRow.get('button:not([aria-label])').trigger('click')
    await flushPromises()
    expect(openProject).toHaveBeenCalledWith(recognized, { designTool: 'frontend' })
    expect(push).toHaveBeenCalledWith('/workspace')
  })

  it('offers functional quick actions when history has no frontend workspaces', async () => {
    recentProjects.value = [workspace('Backend', { designTool: 'backend' })]
    const wrapper = mountStart()
    const recent = wrapper.get('section[aria-labelledby="recent-frontend-workspaces"]')
    expect(recent.text()).toContain('No recent workspaces')
    expect(recent.find('input[type="search"]').exists()).toBe(false)
    expect(loadRecentProjects).toHaveBeenCalledOnce()

    openFrontend.mockResolvedValueOnce('/data/direct')
    await button(recent, 'Open Workspace').trigger('click')
    await flushPromises()
    expect(openProject).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/data/direct' }),
      { designTool: 'frontend' },
    )
    expect(push).toHaveBeenCalledWith('/workspace')
    await button(recent, 'New Workspace').trigger('click')
    expect(wrapper.findComponent(FrontendProjectWizard).exists()).toBe(true)
  })

  it('prefills and locks managed-workspace requests and returns to Projects on close', async () => {
    routeQuery = {
      projectRoot: '/projects/cpu/',
      projectName: 'CPU project',
      workspacePath: '/projects/cpu/ws_0002',
      designName: 'cpu_top',
    }
    const wrapper = mountStart()
    await flushPromises()

    const wizard = wrapper.getComponent(FrontendProjectWizard)
    expect(wizard.props()).toMatchObject({
      lockProjectContext: true,
      lockWorkspaceDirectory: true,
      initialConfig: {
        designTool: 'frontend',
        directory: '/projects/cpu/ws_0002',
        parameters: { design: 'cpu_top' },
        project_context: {
          mode: 'select',
          project_name: 'CPU project',
          project_root: '/projects/cpu',
          project_json_path: '/projects/cpu/project.json',
        },
      },
    })
    wizard.vm.$emit('close')
    await flushPromises()
    expect(wrapper.findComponent(FrontendProjectWizard).exists()).toBe(false)
    expect(push).toHaveBeenCalledWith('/projects')
  })
})

describe('Frontend workspace wizard shell', () => {
  it('maximizes and restores, and only closes on Escape when idle', async () => {
    const wrapper = mount(FrontendProjectWizard, {
      props: {
        creating: true,
        lockProjectContext: true,
        initialConfig: { parameters: { frontend_design_kind: 'generic_rtl' } },
      },
    })
    const dialog = wrapper.get('[role="dialog"]')

    expect(dialog.classes()).toContain('rounded-xl')
    await dialog.get('button[aria-label="Maximize window"]').trigger('click')
    expect(dialog.classes()).toContain('rounded-none')
    expect(
      dialog.get('button[aria-label="Restore window"]').attributes('aria-pressed'),
    ).toBe('true')
    await dialog.get('button[aria-label="Restore window"]').trigger('click')
    expect(dialog.classes()).toContain('rounded-xl')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toBeUndefined()
    await wrapper.setProps({ creating: false })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

it.each([
  ['FEView.vue', viewSource],
  ['FrontendExperimentalBanner.vue', bannerSource],
  ['FrontendProjectWizard.vue', wizardSource],
])('keeps %s free of blur and decorative effects', (_, source) => {
  expect(source).not.toMatch(
    /blur-xl|backdrop-filter|backdrop-blur|feTurbulence|bg-gradient-to-/,
  )
})
