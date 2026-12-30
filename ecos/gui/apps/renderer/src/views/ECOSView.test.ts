// @vitest-environment happy-dom

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import type { WorkspaceOverviewCore } from '@ecos-studio/shared'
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

const currentRoute = ref({ path: '/' })
vi.mock('vue-router', () => ({ useRouter: () => ({ push, currentRoute }) }))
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
afterEach(() => vi.unstubAllGlobals())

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
  return Object.assign(wrapper, {
    shell,
    background: useBackgroundOperationStore(pinia),
    session: useBackendWorkspaceSession(pinia),
  })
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

  it.each([
    ['tuning', '/workspace/ai-tools', 'tuning'],
    ['autopilot', '/workspace/autopilot', 'session'],
  ] as const)(
    'resumes a %s runner in the owning workspace',
    async (kind, path, queryKey) => {
      const workspace = project('main')
      const projectRoot = '/projects/demo'
      vi.stubGlobal('ecosDesktop', {
        projectManagement: {
          readManifest: vi.fn(async () => ({
            root_path: projectRoot,
            name: 'Demo',
            workspaces: [{ workspace_id: workspace.id, workspace_path: workspace.path }],
          })),
        },
      })
      openProject.mockResolvedValue(true)
      const wrapper = mountHome()
      wrapper.background.runnerSessions = [
        {
          kind,
          projectRoot,
          workspaceId: workspace.id,
          sessionId: 'runner-1',
          status: kind === 'tuning' ? 'running_round' : 'running_first_pass',
          seq: 1,
          stage: null,
          round: 0,
          updatedAt: '2026-01-01',
          persistenceMode: 'detached_daemon',
          blocksWindowClose: false,
        },
      ]
      await flushPromises()
      const button = wrapper
        .findAll('.dashboard-actions button')
        .find((item) => item.text().includes('Resume viewing'))
      await button!.trigger('click')
      await flushPromises()
      expect(openProject).toHaveBeenCalledWith(
        expect.objectContaining({ path: workspace.path }),
        expect.objectContaining({ projectContext: { projectRoot, projectName: 'Demo' } }),
      )
      expect(push).toHaveBeenCalledExactlyOnceWith({
        path,
        query: {
          projectRoot,
          projectName: 'Demo',
          workspaceId: workspace.id,
          [queryKey]: 'runner-1',
        },
      })
    },
  )

  it('places the hub first when idle and gives an active operation priority', async () => {
    const workspace = project('main')
    currentProject.value = workspace
    const wrapper = mountHome()
    const order = () =>
      wrapper
        .findAll('.hub, .dashboard-resume')
        .map((el) => (el.classes().includes('hub') ? 'hub' : 'resume'))
    expect(order()).toEqual(['hub', 'resume'])
    wrapper.background.operations = [
      {
        operationId: 'flow-1',
        workspaceId: 'main',
        workspaceHandle: 'main',
        workspaceDirectory: workspace.path,
        kind: 'flow',
        state: 'running',
        createdAt: 1,
        updatedAt: 2,
        origin: 'gui',
        currentStep: 'sta',
        currentTool: '',
        step: '',
        rerun: false,
        error: null,
        result: null,
      },
    ]
    await flushPromises()
    expect(order()).toEqual(['resume', 'hub'])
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

  it('shows the first-run design actions when workspace history is empty', async () => {
    const wrapper = mountHome()
    const starters = wrapper.get('section[aria-label="Design tools"]').findAll('button')
    expect(starters.map((button) => button.text())).toEqual([
      'New Backend RTL-to-GDS Workspace',
      'Frontend RTL Design',
    ])
    expect(
      wrapper.find('section[aria-labelledby="recent-projects-heading"]').exists(),
    ).toBe(false)
    const [newBackend, openFrontend] = starters
    await newBackend.trigger('click')
    expect(wrapper.shell.openNewBackendWizard).toHaveBeenCalledOnce()
    await openFrontend.trigger('click')
    expect(push).toHaveBeenCalledWith('/fe')
  })

  it('opens a recent backend workspace with its project context', async () => {
    const backend = project('gcd_run')
    openProject.mockResolvedValue(true)
    resolveProjectContext.mockImplementation(async (path) =>
      path === backend.path
        ? { projectRoot: '/projects/demo', projectName: 'Demo' }
        : null,
    )
    const wrapper = mountHome()
    recentProjects.value = [backend, project('missing', { workspaceRecognized: false })]
    await flushPromises()

    const recent = wrapper.get('section[aria-labelledby="recent-projects-heading"]')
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

  it('wires the dashboard header actions and Environment Doctor', async () => {
    const wrapper = mountHome()
    const headerActions = wrapper.get('header.dashboard-heading-row').findAll('button')
    expect(headerActions.map((button) => button.text())).toEqual([
      'New Backend Workspace',
      'Open / Import Project',
    ])
    expect(wrapper.text()).not.toContain('Command Palette')
    const [newBackend, openProject] = headerActions
    await newBackend.trigger('click')
    expect(wrapper.shell.openNewBackendWizard).toHaveBeenCalledOnce()
    await openProject.trigger('click')
    expect(push).toHaveBeenCalledWith('/projects')
    const strip = wrapper.get('section[aria-labelledby="environment-readiness-heading"]')
    const doctor = strip.get('button:last-child')
    expect(doctor.text()).toBe('Environment Doctor')
    await doctor.trigger('click')
    expect(wrapper.shell.openDoctor).toHaveBeenCalledOnce()
  })

  it('takes the focus CTA to the failed step with project context', async () => {
    const backend = project('gcd_run', { status: 'failed', currentStep: 'sta' })
    recentProjects.value = [backend, project('frontend', { designTool: 'frontend' })]
    openProject.mockResolvedValue(true)
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })
    const wrapper = mountHome()
    const debug = wrapper.get('.dashboard-resume .dashboard-button--primary')
    expect(debug.text()).toBe('Inspect Failure')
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

  it('renders history immediately and merges sibling workspaces after discovery', async () => {
    const first = project('ws_base')
    const sibling = project('ws_next')
    recentProjects.value = [first, sibling, { ...sibling, path: sibling.path + '/' }]
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })

    const wrapper = mountHome()
    expect(wrapper.findAll('article.project-card')).toHaveLength(2)
    await flushPromises()
    expect(resolveProjectContext).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('article.project-card')).toHaveLength(1)
    expect(wrapper.get('article.project-card h3').text()).toBe('Demo')
    expect(wrapper.text()).toContain('2 workspaces · ws_base')
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
    await wrapper.get('article.project-card button:last-child').trigger('click')
    expect(push).toHaveBeenLastCalledWith({
      path: '/projects',
      query: { projectRoot: '/projects/demo' },
    })
    await wrapper.get('.dashboard-recent header button').trigger('click')
    expect(push).toHaveBeenLastCalledWith('/projects')
    await wrapper.get('.dashboard-launch button:last-child').trigger('click')
    expect(push).toHaveBeenLastCalledWith('/mpc')
  })

  it('adds a workbench tab for the focus shortcuts and falls back to Logs without a failed step', async () => {
    const backend = project('ws_base', { status: 'warning' })
    currentProject.value = backend
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo',
      projectName: 'Demo',
    })
    const wrapper = mountHome()
    await flushPromises()
    const [inspect, logs, analysis] = wrapper.findAll('.dashboard-focus-actions button')
    for (const [button, tab] of [
      [inspect, 'logs'],
      [logs, 'logs'],
      [analysis, 'analysis'],
    ] as const) {
      await button.trigger('click')
      await flushPromises()
      expect(push).toHaveBeenLastCalledWith({
        path: '/workspace/home',
        query: {
          projectRoot: '/projects/demo',
          projectName: 'Demo',
          workspaceId: 'ws_base',
          tab,
        },
      })
    }
    expect(openProject).not.toHaveBeenCalled()
  })

  it.each([
    ['succeeded', 'Open'],
    ['failed', 'Debug'],
  ] as const)('surfaces a %s operation outside history', async (state, action) => {
    recentProjects.value = [project('ws_base')]
    const wrapper = mountHome()
    wrapper.background.outcomes = [
      {
        operationId: 'flow-1',
        workspaceId: 'external-run',
        workspaceHandle: 'external-run',
        workspaceDirectory: '/work/external-run',
        kind: 'flow',
        state,
        createdAt: 1,
        updatedAt: 2,
        origin: 'cli',
        currentStep: 'sta',
        currentTool: '',
        step: '',
        rerun: false,
        error: null,
        result: null,
      },
    ]
    await flushPromises()
    const row = wrapper.get('.dashboard-activity-row')
    expect(row.text()).toContain('external-run')
    expect(row.get('button').text()).toBe(action)
  })

  it('shows an in-memory snapshot only when the ready projection belongs to the focused workspace', async () => {
    const workspace = project('ws_base')
    currentProject.value = workspace
    const wrapper = mountHome()
    const unavailable = { status: 'unavailable' as const, issues: [] }
    const overview: WorkspaceOverviewCore = {
      identity: { workspaceName: workspace.name },
      configuration: unavailable,
      flow: unavailable,
      checklist: unavailable,
      keyMetrics: unavailable,
      baselineComparison: unavailable,
      qor: {
        status: 'ready',
        data: { score: { value: 87, scalarStatus: 'GREEN' }, metrics: [], steps: [] },
        issues: [],
      },
    }
    wrapper.session.workspacePath = workspace.path
    wrapper.session.projection = { status: 'ready', data: overview }
    await flushPromises()
    expect(wrapper.get('.dashboard-live-snapshot').text()).toContain('87')
    wrapper.session.workspacePath = '/work/other'
    await flushPromises()
    expect(wrapper.find('.dashboard-live-snapshot').exists()).toBe(false)
  })

  it('hydrates focus and recent cards from committed data after the workspace session is disposed', async () => {
    const workspace = project('GCD_Showcase/ws_base', {
      frequencyTarget: 50,
      pdk: 'old-pdk',
    })
    recentProjects.value = [workspace]
    resolveProjectContext.mockResolvedValue({
      projectRoot: '/projects/demo/GCD_Showcase',
      projectName: 'GCD_Showcase',
    })
    const unavailable = { status: 'unavailable' as const, issues: [] }
    const overview: WorkspaceOverviewCore = {
      identity: { workspaceName: 'ws_base' },
      configuration: {
        status: 'ready',
        issues: [],
        data: {
          clock: 'clk',
          coreUtilization: 0.6,
          design: 'gcd_showcase',
          dieArea: null,
          frequencyMaxMhz: 100,
          maxFanout: null,
          mpcConstraints: null,
          mpcDisplayName: null,
          pdk: 'ics55',
          topModule: 'gcd_showcase',
        },
      },
      flow: {
        status: 'ready',
        issues: [],
        data: {
          steps: Array.from({ length: 21 }, (_, order) => ({
            name: `Step ${order}`,
            order,
            runtimeSeconds: 2,
            state: 'succeeded',
            stepId: `step-${order}`,
          })),
        },
      },
      checklist: unavailable,
      keyMetrics: unavailable,
      baselineComparison: unavailable,
      qor: unavailable,
    }
    vi.stubGlobal('ecosDesktop', {
      backendWorkspace: {
        getOverview: async () => ({ overview, workspaceContextId: 'gcd', generation: 0 }),
        onInvalidated: () => () => undefined,
      },
    })
    const wrapper = mountHome()
    expect(wrapper.get('.dashboard-focus-status').text()).toBe('Ready')

    await wrapper.session.start(workspace.path)
    wrapper.session.dispose()
    await flushPromises()

    const focusCard = wrapper.get('.dashboard-resume')
    const recentCard = wrapper.get('article.project-card')
    for (const card of [focusCard, recentCard]) {
      for (const value of [
        'ics55',
        'gcd_showcase',
        '100 MHz',
        '21 / 21',
        'Total Runtime 42s',
      ]) {
        expect(card.text()).toContain(value)
      }
    }
    expect(focusCard.get('.dashboard-focus-status').text()).toBe('Completed')
    expect(recentCard.get('.dashboard-project-status').attributes('aria-label')).toBe(
      'Completed',
    )
    expect(recentProjects.value).toEqual([workspace])

    wrapper.session.clearWorkspace(workspace.path)
    await flushPromises()
    expect(focusCard.get('.dashboard-focus-status').text()).toBe('Ready')
    expect(recentCard.text()).toContain('old-pdk')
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
    currentProject.value = frontend
    await wrapper.get('.dashboard-focus-actions button:nth-child(2)').trigger('click')
    await flushPromises()
    expect(push).toHaveBeenLastCalledWith('/workspace')
  })
})
