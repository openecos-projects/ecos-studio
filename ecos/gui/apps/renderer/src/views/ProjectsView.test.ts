// @vitest-environment happy-dom

import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { activeEntry } from '@/modules/ai/entry/desktopAiActions'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  currentProject: null as {
    id: string
    name: string
    path: string
    lastOpened: Date
  } | null,
  restoreActiveWorkspaceFileScope: vi.fn(async () => undefined),
  discoverProjectForWorkspace: vi.fn(async (_directory: string) => null as unknown),
  comparisonGeneration: 0,
  comparisonRefresh: vi.fn(async () => undefined),
  studioMeta: null as ProjectStudioMeta | null,
  waitForSweepOperation: vi.fn(),
  execute: vi.fn(),
  openProject: vi.fn(),
  openTerminal: vi.fn(),
  openSourcesWorkspace: vi.fn(),
  refreshSourcesWorkspace: vi.fn(),
  closeSourcesWorkspace: vi.fn(),
  project: {
    id: '/projects/demo',
    name: 'demo',
    path: '/projects/demo',
    designTool: 'backend' as const,
    lastOpened: new Date('2026-09-04T00:00:00.000Z'),
  },
  route: { fullPath: '/workspace/projects', path: '/workspace/projects', query: {} },
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  showToast: vi.fn(),
  registerProjectRoot: vi.fn(async (path: string) => path),
  registerProjectReadRoot: vi.fn(async (path: string) => path),
  comparisonProjection: { data: null as unknown, status: 'idle' },
  projectManifestOverride: null as unknown,
  mutateProjectManifest: vi.fn(),
  listResourcesApi: vi.fn(),
  readMpcSpecApi: vi.fn(),
  selectProject: vi.fn(async (_projectRoot: string) => undefined),
  watchWorkspaceFlows: vi.fn(),
  readProjectPdk: vi.fn(),
  pickDirectory: vi.fn(async (_options?: unknown) => '/projects/demo'),
  stepOutputs: vi.fn(
    async (_request: unknown): Promise<EccWorkspaceStepOutputsResult> => ({
      design: 'gcd',
      directory: '/projects/demo/ws_0001',
      sdc: null,
      steps: [],
    }),
  ),
}))

vi.mock('vue-router', () => ({
  useRoute: () => reactive(testState.route),
  useRouter: () => ({ push: testState.routerPush, replace: testState.routerReplace }),
}))
vi.mock('../composables/useWorkspace', async () => {
  const { computed } = await import('vue')
  return {
    useWorkspace: () => ({
      currentProject: computed(() => testState.currentProject),
      openProject: testState.openProject,
      showToast: testState.showToast,
      restoreActiveWorkspaceFileScope: testState.restoreActiveWorkspaceFileScope,
    }),
  }
})
vi.mock('@/utils/projectHistory', async () => {
  const { ref } = await import('vue')
  return {
    loadProjectHistory: vi.fn(),
    projectHistoryVersion: ref(0),
    rememberProjectHistoryEntry: vi.fn(),
    removeProjectHistoryEntry: vi.fn(),
  }
})
vi.mock('@/utils/projectManagementRead', () => ({
  discoverProjectForWorkspace: (directory: string) =>
    testState.discoverProjectForWorkspace(directory),
  importProjectManagementWorkspace: vi.fn(async (projectRoot: string) => ({
    status: 'imported',
    manifest: {
      schema_version: 1,
      project_id: `project-${projectRoot}`,
      name: projectRoot.split('/').pop() ?? 'demo',
      design_name: 'gcd',
      description: '',
      root_path: projectRoot,
      created_at: '2026-09-04T00:00:00.000Z',
      updated_at: '2026-09-04T00:00:00.000Z',
      base_design: { parameters: {}, rtl_list: [] },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [
        {
          workspace_id: 'ws_0001',
          name: 'ws_0001',
          workspace_path: `${projectRoot}/ws_0001`,
          status: 'active',
        },
      ],
      best_workspace: null,
    },
    workspaceId: 'ws_0001',
    workspacePath: `${projectRoot}/ws_0001`,
  })),
  listProjectManagementEntries: vi.fn(async () => []),
  readProjectManagementManifest: vi.fn(
    async (projectRoot: string) =>
      testState.projectManifestOverride ?? {
        schema_version: 1,
        project_id: `project-${projectRoot}`,
        name: projectRoot.split('/').pop() ?? 'demo',
        design_name: 'gcd',
        description: '',
        root_path: projectRoot,
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        base_design: { parameters: {}, rtl_list: [] },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [
          {
            workspace_id: 'ws_0001',
            name: 'ws_0001',
            workspace_path: `${projectRoot}/ws_0001`,
            status: 'not_started',
          },
        ],
        best_workspace: null,
      },
  ),
}))
vi.mock('@/stores/backendProjectComparisonSession', async () => {
  const { reactive } = await import('vue')
  const state = reactive({
    generation: 0,
    projection: { data: null as unknown, status: 'idle' },
  })
  return {
    __comparisonSessionState: state,
    useBackendProjectComparisonSession: () => ({
      dispose: vi.fn(),
      execution: { operations: [] },
      get generation() {
        return state.generation
      },
      get projection() {
        return testState.comparisonProjection
      },
      refresh: () => testState.comparisonRefresh(),
      selectProject: (projectRoot: string) => testState.selectProject(projectRoot),
    }),
  }
})
vi.mock('./project-management/frontendProjectWorkspaceData', () => ({
  readFrontendProjectWorkspaceFlowStates: vi.fn(async () => ({
    ws_0001: { prepare: 'success' },
  })),
}))
vi.mock('@/api/studioMeta', async (importOriginal) => {
  const { studioMetaApi } = await importOriginal<typeof import('@/api/studioMeta')>()
  return {
    studioMetaApi: {
      ...studioMetaApi,
      read: async (root: string) => testState.studioMeta ?? studioMetaApi.read(root),
    },
  }
})
vi.mock('@/api/projectManifest', () => ({
  mutateProjectManifest: (...args: unknown[]) => testState.mutateProjectManifest(...args),
}))
vi.mock('@/api/plugin', () => ({
  listResourcesApi: (...args: unknown[]) => testState.listResourcesApi(...args),
  readMpcSpecApi: (...args: unknown[]) => testState.readMpcSpecApi(...args),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({
    projectEccConfig: { read: testState.readProjectPdk },
    projectManagement: {
      watchWorkspaceFlows: (request: unknown) => testState.watchWorkspaceFlows(request),
      onWorkspaceFlowsChanged: () => () => undefined,
    },
  }),
  getDesktopApi: () => ({
    dialog: { pickDirectory: (options: unknown) => testState.pickDirectory(options) },
    resources: { list: vi.fn(async () => ({ resources: [] })) },
    ecc: {
      runtime: testState.studioMeta
        ? {
            waitForOperation: testState.waitForSweepOperation,
            operationProjection: async () => ({
              generation: 1,
              operations: [],
              outcomes: [],
              finalizations: [],
              creations: [],
            }),
          }
        : undefined,
    },
    settings: { set: vi.fn().mockResolvedValue(undefined) },
    productCommands: { execute: testState.execute },
    runtime: {
      workspace: {
        stepOutputs: (request: unknown) => testState.stepOutputs(request),
        open: testState.openSourcesWorkspace,
        refreshConfig: testState.refreshSourcesWorkspace,
        close: testState.closeSourcesWorkspace,
      },
    },
    workspace: {
      registerProjectRoot: (path: string) => testState.registerProjectRoot(path),
      registerProjectReadRoot: (path: string) => testState.registerProjectReadRoot(path),
    },
    shutdown: undefined,
  }),
}))

import ProjectsView from './ProjectsView.vue'
import projectsViewSource from './ProjectsView.vue?raw'
import RtlImportStep from '@/components/RtlImportStep.vue'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import {
  loadProjectHistory,
  projectHistoryVersion,
  rememberProjectHistoryEntry,
} from '@/utils/projectHistory'
import * as comparisonSessionModule from '@/stores/backendProjectComparisonSession'
import {
  importProjectManagementWorkspace,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { readFrontendProjectWorkspaceFlowStates } from './project-management/frontendProjectWorkspaceData'
import {
  consumeWorkspaceWizardRequest,
  useWorkspaceWizardRequest,
} from '@/utils/workspaceNavigation'
import {
  type EccWorkspaceStepOutputsResult,
  type ProjectStudioMeta,
} from '@ecos-studio/shared'
import ProjectWorkspacesTable from '@/components/project-hub/ProjectWorkspacesTable.vue'
import WorkspaceParameterDiffDialog from '@/components/project-hub/WorkspaceParameterDiffDialog.vue'

function mountHub(extraStubs: Record<string, unknown> = {}) {
  return shallowMount(ProjectsView, {
    global: {
      provide: { [SHELL_ACTIONS_KEY]: { openTerminal: testState.openTerminal } },
      stubs: {
        ProjectWorkspacesTable: false,
        ...extraStubs,
      },
    },
  })
}

const projectsViewStyles = readFileSync(
  resolve(process.cwd(), 'src/views/project-management/projectsView.css'),
  'utf8',
)

function historyProject(index: number) {
  return {
    id: `/projects/project-${index}`,
    name: `project-${index}`,
    path: `/projects/project-${index}`,
    lastOpened: new Date('2026-09-04T00:00:00.000Z'),
  }
}

describe('ProjectsView background lifecycle integration', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    activeEntry.value = undefined
    testState.currentProject = null
    testState.restoreActiveWorkspaceFileScope.mockReset()
    testState.restoreActiveWorkspaceFileScope.mockResolvedValue(undefined)
    testState.discoverProjectForWorkspace.mockReset()
    testState.discoverProjectForWorkspace.mockResolvedValue(null)
    testState.comparisonRefresh.mockReset()
    testState.comparisonRefresh.mockResolvedValue(undefined)
    ;(
      comparisonSessionModule as unknown as {
        __comparisonSessionState: { generation: number }
      }
    ).__comparisonSessionState.generation = 0
    projectHistoryVersion.value = 0
    testState.openProject.mockReset()
    testState.openTerminal.mockReset()
    testState.studioMeta = null
    testState.waitForSweepOperation.mockReset()
    testState.execute.mockReset()
    testState.openSourcesWorkspace.mockReset()
    testState.closeSourcesWorkspace.mockReset()
    testState.route.fullPath = '/workspace/projects'
    testState.route.path = '/workspace/projects'
    testState.route.query = {}
    testState.routerPush.mockReset()
    testState.showToast.mockReset()
    testState.registerProjectRoot.mockReset()
    testState.registerProjectRoot.mockImplementation(async (path: string) => path)
    testState.registerProjectReadRoot.mockReset()
    testState.registerProjectReadRoot.mockImplementation(async (path: string) => path)
    vi.mocked(loadProjectHistory).mockReset()
    vi.mocked(loadProjectHistory).mockResolvedValue([testState.project])
    vi.mocked(rememberProjectHistoryEntry).mockReset()
    vi.mocked(rememberProjectHistoryEntry).mockResolvedValue([testState.project])
    vi.mocked(importProjectManagementWorkspace).mockClear()
    consumeWorkspaceWizardRequest()
    testState.comparisonProjection = { data: null, status: 'idle' }
    testState.projectManifestOverride = null
    testState.selectProject.mockReset()
    testState.selectProject.mockImplementation(async () => undefined)
    testState.watchWorkspaceFlows.mockReset()
    testState.readProjectPdk.mockReset()
    testState.watchWorkspaceFlows.mockImplementation(async (request) =>
      Object.fromEntries(
        request.projects.map(
          (project: { projectRoot: string; workspaceIds: string[] }) => [
            project.projectRoot,
            Object.fromEntries(
              project.workspaceIds.map((id) => [
                id,
                { steps: { Synth: 'unstart' }, running: false },
              ]),
            ),
          ],
        ),
      ),
    )
    vi.mocked(readFrontendProjectWorkspaceFlowStates).mockClear()
    testState.mutateProjectManifest.mockReset()
    testState.mutateProjectManifest.mockResolvedValue(null)
    testState.listResourcesApi.mockReset()
    testState.listResourcesApi.mockResolvedValue([])
    testState.readMpcSpecApi.mockReset()
    testState.pickDirectory.mockReset()
    testState.pickDirectory.mockResolvedValue('/projects/demo')
  })

  it.each(['active', 'archived', 'no-workspace'] as const)(
    'opens RTL assessment for a backend project with selection %s',
    async (status) => {
      const manifest = await readProjectManagementManifest('/projects/demo')
      if (!manifest) throw new Error('Missing test manifest')
      testState.route.query = { projectRoot: '/projects/demo', workspaceId: 'ws_0001' }
      const first = manifest.workspaces[0]
      testState.projectManifestOverride = {
        ...manifest,
        workspaces:
          status === 'no-workspace'
            ? []
            : [
                { ...first, status },
                {
                  ...first,
                  workspace_id: 'ws_0002',
                  workspace_path: '/projects/demo/ws_0002',
                },
              ],
      }
      const wrapper = mountHub()
      try {
        await flushPromises()
        await wrapper
          .get('.hub-project-actions [data-testid=projects-rtl-assessment]')
          .trigger('click')
        const id = status === 'active' ? 'ws_0001' : 'ws_0002'
        expect(testState.routerPush).toHaveBeenCalledExactlyOnceWith({
          path: '/area-estimate',
          query: {
            from: 'projects',
            projectRoot: '/projects/demo',
            projectName: 'demo',
            ...(status === 'no-workspace'
              ? {}
              : { workspaceId: id, workspacePath: '/projects/demo/' + id }),
          },
        })
        expect(testState.openProject).not.toHaveBeenCalled()
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('waits for search input to settle before reading metadata for other projects', async () => {
    const { studioMetaApi } = await import('@/api/studioMeta')
    const read = vi.spyOn(studioMetaApi, 'read')
    vi.mocked(loadProjectHistory).mockResolvedValue([
      historyProject(1),
      historyProject(2),
    ])
    const wrapper = mountHub()
    try {
      await flushPromises()
      read.mockClear()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const input = wrapper.get('input[aria-label="Search projects or workspaces"]')
      await input.setValue('pro')
      await vi.advanceTimersByTimeAsync(100)
      await input.setValue('project')
      await vi.advanceTimersByTimeAsync(149)
      expect(read).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(read).toHaveBeenCalledExactlyOnceWith('/projects/project-2')
    } finally {
      wrapper.unmount()
      read.mockRestore()
      vi.useRealTimers()
    }
  })

  it('reads each project manifest only once on mount', async () => {
    vi.mocked(readProjectManagementManifest).mockClear()
    const wrapper = mountHub()
    try {
      await flushPromises()
      expect(readProjectManagementManifest).toHaveBeenCalledExactlyOnceWith(
        '/projects/demo',
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('opens RTL Studio for the backend project from its Sources tab', async () => {
    const wrapper = mountHub()
    try {
      await flushPromises()
      await wrapper.findAll('.hub-tabs button')[1]!.trigger('click')
      const sources = wrapper.getComponent({ name: 'ProjectSourcesPanel' })
      expect(sources.props('showRtlStudio')).toBe(true)
      sources.vm.$emit('open-rtl-studio')
      expect(activeEntry.value).toEqual({
        id: 'rtl_studio',
        projectRoot: '/projects/demo',
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('imports a workspace through the main-owned import API', async () => {
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    await wrapper.get('button[aria-label="Import workspace into demo"]').trigger('click')
    await flushPromises()

    expect(importProjectManagementWorkspace).toHaveBeenCalledWith('/projects/demo')
    expect(testState.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Workspace imported' }),
    )
    expect(testState.showToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Workspace not imported' }),
    )
  })

  it('blocks archive and delete when historical steps arrive during confirmation', async () => {
    const flow = Promise.withResolvers<unknown>()
    testState.watchWorkspaceFlows.mockReturnValue(flow.promise)
    const wrapper = mountHub()
    await flushPromises()
    const open = () =>
      wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
    const item = (name: string) =>
      wrapper
        .get('.row-action-menu')
        .findAll('button')
        .find((b) => b.text() === name)!
    await open()
    await item('Delete workspace').trigger('click')
    const confirm = wrapper.get(
      '[aria-labelledby="delete-workspace-title"] button.danger',
    )
    expect(confirm.attributes('disabled')).toBeUndefined()
    flow.resolve({
      '/projects/demo': {
        ws_0001: { steps: { diff_sizing: 'success' }, running: false },
      },
    })
    await flushPromises()
    expect(confirm.attributes('disabled')).toBeDefined()
    await wrapper
      .get('[aria-labelledby="delete-workspace-title"] button')
      .trigger('click')
    await open()
    for (const name of ['Archive workspace', 'Delete workspace'])
      expect(item(name).attributes('disabled')).toBeDefined()
    wrapper
      .getComponent({ name: 'ProjectWorkspacesTable' })
      .vm.$emit('delete-workspace', 'ws_0001')
    await flushPromises()
    expect(wrapper.find('#delete-workspace-title').exists()).toBe(false)
    expect(testState.mutateProjectManifest).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('dispatches managed workspace commands and confirms destructive actions against the menu target', async () => {
    const id = 'ws_0001'
    const path = '/projects/demo/' + id
    testState.openSourcesWorkspace.mockResolvedValue({
      workspaceHandle: 'target',
      workspaceRevision: 3,
    })
    testState.execute.mockResolvedValue({ workspaceRevision: 4, accepted: true })
    const wrapper = mountHub()
    await flushPromises()
    const open = () =>
      wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
    const item = (name: string) =>
      wrapper
        .get('.row-action-menu')
        .findAll('button')
        .find((b) => b.text() === name)!
    await open()
    expect(wrapper.findAll('.row-action-menu-section').map((h) => h.text())).toEqual([
      'Execution',
      'Branch & Compare',
      'Maintenance & Signoff',
    ])
    await item('Run Range / Step…').trigger('click')
    expect(wrapper.find('.row-action-menu').exists()).toBe(false)
    wrapper
      .getComponent({ name: 'WorkspaceRunDialog' })
      .vm.$emit('run', { resume: true, toStep: 'drc' })
    await flushPromises()
    expect(testState.execute).toHaveBeenCalledWith({
      command: 'workspace.run',
      payload: expect.objectContaining({
        workspaceHandle: 'target',
        resume: true,
        toStep: 'drc',
      }),
    })
    await open()
    await item('Fork Workspace…').trigger('click')
    const fork = wrapper.getComponent({ name: 'WorkspaceForkDialog' })
    expect(fork.attributes('workspaceid')).toBe(id)
    fork.vm.$emit('close')
    const confirm = useConfirmDialog()
    for (const name of ['Reset Flow', 'Archive workspace']) {
      await open()
      await item(name).trigger('click')
      expect(confirm.active.value?.options.message).toContain(id)
      confirm.settle(confirm.active.value!, true)
      await flushPromises()
    }
    expect(testState.execute).toHaveBeenCalledWith({
      command: 'workspace.reset',
      payload: { workspaceHandle: 'target', expectedWorkspaceRevision: 3 },
    })
    expect(testState.mutateProjectManifest).toHaveBeenCalledWith('/projects/demo', {
      type: 'archive-workspace',
      workspaceId: id,
    })
    const store = useBackgroundOperationStore()
    store.operations.push({
      workspaceDirectory: path,
      workspaceHandle: 'target',
      operationId: 'running-op',
      state: 'running',
    } as (typeof store.operations)[number])
    await open()
    for (const name of [
      'Run Flow',
      'Run Range / Step…',
      'Reset Flow',
      'Refresh Config',
      'Archive workspace',
      'Delete workspace',
    ])
      expect(item(name).attributes('disabled')).toBeDefined()
    expect(item('Fork Workspace…').attributes('disabled')).toBeUndefined()
    await item('Stop Flow').trigger('click')
    await flushPromises()
    expect(testState.execute).toHaveBeenCalledWith({
      command: 'workspace.cancel',
      payload: { workspaceHandle: 'target', operationId: 'running-op' },
    })
    wrapper.unmount()
  })

  it.each([
    [
      { synthesis: 'success', drc: 'unstart' },
      'Resume Flow (--resume)',
      { resume: true },
    ],
    [{ synthesis: 'success', drc: 'warning' }, 'Restart Flow', { rerun: true }],
  ] as const)(
    'runs the correct managed flow action for persisted progress %j',
    async (steps, label, options) => {
      testState.watchWorkspaceFlows.mockResolvedValue({
        '/projects/demo': { ws_0001: { steps, running: false } },
      })
      testState.openSourcesWorkspace.mockResolvedValue({
        workspaceHandle: 'target',
        workspaceRevision: 3,
      })
      testState.execute.mockResolvedValue({ workspaceRevision: 4 })
      const wrapper = mountHub()
      await flushPromises()
      await wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
      await wrapper
        .get('.row-action-menu')
        .findAll('button')
        .find((b) => b.text() === label)!
        .trigger('click')
      await flushPromises()
      expect(testState.execute).toHaveBeenCalledWith({
        command: 'workspace.run',
        payload: expect.objectContaining({ workspaceHandle: 'target', ...options }),
      })
      wrapper.unmount()
    },
  )

  it('opens row action menus upward at the bottom of the hub above an expanded terminal', async () => {
    const wrapper = mountHub()
    await flushPromises()

    const projectTrigger = wrapper.get('button[aria-label="More actions for demo"]')
    const projectList = wrapper.get('.project-list')
    vi.spyOn(projectTrigger.element, 'getBoundingClientRect').mockReturnValue({
      top: 530,
      bottom: 558,
    } as DOMRect)
    vi.spyOn(projectList.element, 'getBoundingClientRect').mockReturnValue({
      top: 120,
      bottom: 570,
    } as DOMRect)

    await projectTrigger.trigger('click')
    expect(wrapper.find('.row-action-menu').classes()).toContain('row-action-menu--above')

    const workspaceTrigger = wrapper.get('button[aria-label="More actions for ws_0001"]')
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true })
    try {
      vi.spyOn(
        wrapper.get('.project-hub').element,
        'getBoundingClientRect',
      ).mockReturnValue({
        top: 40,
        bottom: 600,
      } as DOMRect)
      vi.spyOn(workspaceTrigger.element, 'getBoundingClientRect').mockReturnValue({
        top: 530,
        bottom: 558,
        right: 980,
      } as DOMRect)
      await workspaceTrigger.trigger('click')
      expect(wrapper.get('.row-action-menu').classes()).toContain(
        'row-action-menu--above',
      )
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        value: originalInnerHeight,
        configurable: true,
      })
    }
    wrapper.unmount()
  })

  it('persists signoff targets in Spec & Config and enforces Studio pin locks in workspace actions', async () => {
    const { studioMetaApi } = await import('@/api/studioMeta')
    await studioMetaApi.update(testState.project.path, {
      workspaceAnnotations: {
        ws_0001: { tags: ['signoff'], note: 'Candidate', pinned: true },
      },
    })
    const wrapper = mountHub()
    try {
      await flushPromises()
      expect(wrapper.find('design-spec-card-stub').exists()).toBe(false)
      const configTab = wrapper
        .findAll('.hub-tabs button')
        .find((button) => button.text() === 'Spec & Config')
      await configTab?.trigger('click')
      expect(wrapper.find('design-spec-card-stub').exists()).toBe(true)
      expect(wrapper.find('workspace-annotation-editor-stub').exists()).toBe(false)
      wrapper
        .getComponent({ name: 'DesignSpecCard' })
        .vm.$emit('save', { maxDrcCount: 0 })
      await flushPromises()
      expect((await studioMetaApi.read(testState.project.path)).specTargets).toEqual({
        maxDrcCount: 0,
      })

      await wrapper.findAll('.hub-tabs button')[0]!.trigger('click')
      await wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
      const menu = wrapper.get('.row-action-menu')
      const archive = menu
        .findAll('button')
        .find((button) => button.text() === 'Archive workspace')
      expect(archive?.attributes('disabled')).toBeDefined()
      const del = menu
        .findAll('button')
        .find((button) => button.text() === 'Delete workspace')
      expect(del?.attributes('disabled')).toBeDefined()
    } finally {
      await studioMetaApi.update(testState.project.path, {
        specTargets: null,
        workspaceAnnotations: { ws_0001: { tags: [], note: '', pinned: false } },
      })
      wrapper.unmount()
    }
  })

  it('requests the workspace wizard from the selected project header', async () => {
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    await wrapper.get('button[aria-label="New workspace in demo"]').trigger('click')
    await flushPromises()

    expect(consumeWorkspaceWizardRequest()).toEqual({
      initialConfig: expect.objectContaining({
        directory: '/projects/demo/ws_0002',
        designTool: 'backend',
        managedWorkspaceRoot: '/projects/demo',
        lockWorkspaceDirectory: true,
      }),
    })
  })

  it('loads frontend project steps without opening a backend comparison session', async () => {
    const { createProjectManifestDraft, registerWorkspaceInManifest } =
      await import('@ecos-studio/shared')
    const projectRoot = '/projects/cpu'
    const manifest = registerWorkspaceInManifest(
      createProjectManifestDraft({
        rootPath: projectRoot,
        name: 'cpu',
        designName: 'core',
        projectType: 'frontend',
      }),
      { projectRoot, workspacePath: `${projectRoot}/ws_0001` },
    )
    vi.mocked(loadProjectHistory).mockResolvedValueOnce([
      {
        id: projectRoot,
        name: 'cpu',
        path: projectRoot,
        projectType: 'frontend',
        lastOpened: new Date(),
      },
    ])
    testState.projectManifestOverride = manifest

    const wrapper = mountHub()
    await flushPromises()

    expect(wrapper.text()).toContain('Frontend')
    expect(wrapper.find('[data-testid=projects-rtl-assessment]').exists()).toBe(false)
    expect(wrapper.text()).toContain('prepare')
    expect(wrapper.text()).toContain('sim')
    expect(readFrontendProjectWorkspaceFlowStates).toHaveBeenCalledWith(
      projectRoot,
      manifest,
    )
    expect(testState.selectProject).not.toHaveBeenCalled()
    await wrapper.get('button[aria-label="New workspace in cpu"]').trigger('click')
    await flushPromises()
    expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
      designTool: 'frontend',
      directory: `${projectRoot}/ws_0002`,
      parameters: { design: 'core' },
      project_context: {
        project_root: projectRoot,
        project_id: manifest.project_id,
      },
    })
  })

  it('notifies when the picked workspace is already registered', async () => {
    vi.mocked(importProjectManagementWorkspace).mockResolvedValueOnce({
      status: 'already_registered',
      manifest: {
        schema_version: 1,
        project_type: 'backend',
        project_id: 'project-/projects/demo',
        name: 'demo',
        design_name: 'gcd',
        description: '',
        root_path: '/projects/demo',
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        base_design: { parameters: {}, rtl_list: [] },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [
          {
            workspace_id: 'ws_0001',
            name: 'ws_0001',
            workspace_path: '/projects/demo/ws_0001',
            source_workspace_id: null,
            branch_from: null,
            start_step: 'Synth',
            end_step: 'Synth',
            status: 'success',
            created_at: '2026-09-04T00:00:00.000Z',
            updated_at: '2026-09-04T00:00:00.000Z',
            parameter_patch: {},
            metrics_summary: {},
            step_metrics: {},
          },
        ],
        best_workspace: null,
        mpc: null,
        qor_baseline: null,
      },
      workspaceId: 'ws_0001',
      workspacePath: '/projects/demo/ws_0001',
    })
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    await wrapper.get('button[aria-label="Import workspace into demo"]').trigger('click')
    await flushPromises()

    expect(testState.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Workspace already registered' }),
    )
  })

  async function mountWithKnownProgress(shouldBlock: () => boolean) {
    testState.watchWorkspaceFlows.mockImplementation(async (request) =>
      Object.fromEntries(
        request.projects.map(
          (project: { projectRoot: string; workspaceIds: string[] }) => [
            project.projectRoot,
            Object.fromEntries(
              project.workspaceIds.map((id) => [
                id,
                { steps: { Synth: 'success' }, running: false },
              ]),
            ),
          ],
        ),
      ),
    )
    testState.selectProject.mockImplementation(async () => {
      if (shouldBlock()) {
        await new Promise<void>(() => undefined)
      }
      testState.comparisonProjection = {
        data: {
          refresh: { automatic: 'available' },
          workspaceSnapshots: {
            status: 'ready',
            data: { flowStates: { ws_0001: { Synth: 'success' } }, items: [] },
          },
        },
        status: 'ready',
      }
    })
    const wrapper = mountHub()
    await flushPromises()
    await wrapper.get('button.project-tree-row').trigger('click')
    await flushPromises()
    return wrapper
  }

  function knownProgressHint(wrapper: VueWrapper) {
    return wrapper.findComponent({ name: 'ProjectResultStatus' }).props('hint')
  }

  it('keeps known workspace progress while an already-registered import reapplies the manifest', async () => {
    let blockSelects = false
    const wrapper = await mountWithKnownProgress(() => blockSelects)
    expect(knownProgressHint(wrapper)).toMatchObject({
      label: 'Completed',
      state: 'success',
    })

    blockSelects = true
    vi.mocked(importProjectManagementWorkspace).mockResolvedValueOnce({
      status: 'already_registered',
      manifest: {
        schema_version: 1,
        project_type: 'backend',
        project_id: 'project-/projects/demo',
        name: 'demo',
        design_name: 'gcd',
        description: '',
        root_path: '/projects/demo',
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        base_design: { parameters: {}, rtl_list: [] },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [
          {
            workspace_id: 'ws_0001',
            name: 'ws_0001',
            workspace_path: '/projects/demo/ws_0001',
            source_workspace_id: null,
            branch_from: null,
            start_step: 'Synth',
            end_step: 'Synth',
            status: 'not_started',
            created_at: '2026-09-04T00:00:00.000Z',
            updated_at: '2026-09-04T00:00:00.000Z',
            parameter_patch: {},
            metrics_summary: {},
            step_metrics: {},
          },
        ],
        best_workspace: null,
        mpc: null,
        qor_baseline: null,
      },
      workspaceId: 'ws_0001',
      workspacePath: '/projects/demo/ws_0001',
    })

    await wrapper.get('button[aria-label="Import workspace into demo"]').trigger('click')
    await flushPromises()

    expect(knownProgressHint(wrapper)).toMatchObject({
      label: 'Completed',
      state: 'success',
    })
  })

  it('keeps known workspace progress while re-importing the selected project', async () => {
    let blockSelects = false
    const wrapper = await mountWithKnownProgress(() => blockSelects)
    expect(knownProgressHint(wrapper)).toMatchObject({
      label: 'Completed',
      state: 'success',
    })

    blockSelects = true
    const importButton = wrapper
      .findAll('button.project-toolbar-action')
      .find((button) => button.text().includes('Import'))
    await importButton!.trigger('click')
    await flushPromises()

    expect(testState.pickDirectory).toHaveBeenCalledOnce()
    expect(testState.registerProjectRoot).toHaveBeenCalledWith('/projects/demo')
    expect(knownProgressHint(wrapper)).toMatchObject({
      label: 'Completed',
      state: 'success',
    })
  })

  it('stays on /projects if the workspace is unavailable and there is no return route', async () => {
    testState.route.fullPath = testState.route.path = '/projects'
    testState.openProject.mockResolvedValue(false)
    const wrapper = mountHub()
    await flushPromises()
    testState.routerReplace.mockClear()
    await wrapper.get('button[aria-label="Open workspace ws_0001"]').trigger('click')
    await flushPromises()
    expect(testState.openProject).toHaveBeenCalledOnce()
    expect(testState.routerReplace).not.toHaveBeenCalledWith('/workspace/home')
    expect(testState.routerPush).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: '/workspace/home' }),
    )
    wrapper.unmount()
  })

  it('keeps opening after the Project Management route is normalized', async () => {
    testState.route.fullPath = '/projects'
    testState.route.path = '/projects'
    testState.openProject.mockImplementation(
      async (_project: unknown, options: { shouldActivate?: () => boolean }) => {
        expect(options.shouldActivate?.()).toBe(true)
        testState.route.fullPath = '/workspace/projects'
        testState.route.path = '/workspace/projects'
        return true
      },
    )

    const wrapper = mountHub()
    await flushPromises()
    await wrapper.get('button[aria-label="Open workspace ws_0001"]').trigger('click')
    await flushPromises()

    expect(testState.showToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Workspace ready' }),
    )
    expect(testState.routerPush).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/workspace/home' }),
    )
  })

  it('disables mutations during shutdown and mounts the shared task surfaces', async () => {
    const background = useBackgroundOperationStore()
    background.shutdownStatus = {
      activeFlows: 1,
      attemptId: 'attempt-1',
      finalizations: 0,
      forceEligible: false,
      pendingCreations: 1,
      scope: 'application',
      snapshotFailures: 0,
      state: 'draining',
    }

    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    expect(
      (wrapper.get('button.project-toolbar-action.primary').element as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(
      wrapper.findComponent({ name: 'ProjectBackgroundOperationPanel' }).exists(),
    ).toBe(true)
  })

  it('keeps Show all pinned outside the scrolling project list', async () => {
    vi.mocked(loadProjectHistory).mockResolvedValue(
      Array.from({ length: 21 }, (_, index) => historyProject(index + 1)),
    )

    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    expect(wrapper.findAll('.project-workspace-tree')).toHaveLength(20)
    expect(wrapper.find('.project-list .project-list-preview-toggle').exists()).toBe(
      false,
    )
    const toggle = wrapper.get('.project-list-preview-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.text()).toContain('Show all 21 projects')

    await toggle.trigger('click')

    expect(wrapper.findAll('.project-workspace-tree')).toHaveLength(21)
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toContain('Show fewer projects')
  })

  it('hides the project preview toggle when the list fits', async () => {
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    expect(wrapper.findAll('.project-workspace-tree')).toHaveLength(1)
    expect(wrapper.find('.project-list-preview-toggle').exists()).toBe(false)
  })

  it('loads Flow files only while Overview is active and stops on tab switch or unmount', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      workspaces: Array.from({ length: 21 }, (_, index) => {
        const id = `ws_${String(index + 1).padStart(4, '0')}`
        return {
          ...manifest.workspaces[0],
          workspace_id: id,
          name: id,
          workspace_path: `/projects/demo/${id}`,
        }
      }),
    }
    const wrapper = mountHub()
    await flushPromises()
    const request = () => testState.watchWorkspaceFlows.mock.lastCall![0]
    expect(request().projects).toHaveLength(1)
    expect(request().projects[0].workspaceIds).toHaveLength(21)

    const [overview, sources] = wrapper.findAll('.hub-tabs button')
    await sources!.trigger('click')
    await flushPromises()
    expect(request()).toEqual({ projects: [] })
    await overview!.trigger('click')
    await flushPromises()
    expect(request().projects[0].workspaceIds).toHaveLength(21)

    await wrapper
      .get('input[aria-label="Search projects or workspaces"]')
      .setValue('no-matching-project')
    await flushPromises()
    expect(request()).toEqual({ projects: [] })
    wrapper.unmount()
    expect(request()).toEqual({ projects: [] })
  })

  it('opens the comparison deep link and routes its advisor action to the same workspace', async () => {
    vi.mocked(loadProjectHistory).mockResolvedValue([historyProject(1)])
    testState.openProject.mockResolvedValue(true)
    testState.route.query = {
      projectRoot: '/projects/project-1',
      workspaceId: 'ws_0001',
      hubTab: 'compare',
    }
    const wrapper = mountHub()
    try {
      await flushPromises()
      expect(wrapper.get('.hub-tabs [aria-pressed=true]').text()).toBe(
        'Compare & history',
      )
      const panel = wrapper.getComponent({ name: 'ProjectCompareHistoryPanel' })
      expect(panel.props('selectedId')).toBe('ws_0001')
      panel.vm.$emit('open', panel.props('workspaces')[0], 'quality')
      await flushPromises()
      expect(testState.routerPush).toHaveBeenCalledWith({
        path: '/workspace/home',
        query: expect.objectContaining({
          workspaceId: 'ws_0001',
          analysisTab: 'quality',
          tab: 'analysis',
        }),
      })
    } finally {
      wrapper.unmount()
    }
  })

  it.each([
    ['en', 'Tuning Advisor'],
    ['zh-CN', '调参建议'],
  ] as const)(
    'opens the tuning advisor for the selected backend workspace in %s',
    async (locale, label) => {
      vi.mocked(loadProjectHistory).mockResolvedValue([historyProject(1)])
      testState.openProject.mockResolvedValue(true)
      const { setLocale } = useI18n()
      setLocale(locale)
      const wrapper = mountHub()
      await flushPromises()
      try {
        const button = wrapper
          .findAll('.hub-project-actions button')
          .find((b) => b.text() === label)
        await button!.trigger('click')
        await flushPromises()
        expect(testState.routerPush).toHaveBeenCalledWith({
          path: '/workspace/home',
          query: expect.objectContaining({
            workspaceId: 'ws_0001',
            projectRoot: '/projects/project-1',
            tab: 'analysis',
            analysisTab: 'quality',
          }),
        })
      } finally {
        wrapper.unmount()
        setLocale('en')
      }
    },
  )

  it('uses the workspace row’s external path without opening the workspace', async () => {
    const manifest = await readProjectManagementManifest(testState.project.path)
    if (!manifest) throw new Error('Missing test manifest')
    const external = "/other disk/chip's workspace"
    testState.projectManifestOverride = {
      ...manifest,
      workspaces: [
        ...manifest.workspaces,
        {
          ...manifest.workspaces[0],
          workspace_id: 'ws_external',
          workspace_path: external,
        },
      ],
    }
    const wrapper = mountHub()
    try {
      await flushPromises()
      await wrapper
        .get('button[aria-label="More actions for ws_external"]')
        .trigger('click')
      await wrapper.get('.row-action-menu-item:last-child').trigger('click')
      expect(testState.openTerminal).toHaveBeenCalledExactlyOnceWith(external)
      expect(wrapper.find('.row-action-menu').exists()).toBe(false)
      expect(testState.openProject).not.toHaveBeenCalled()
      expect(testState.routerPush).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps project actions in the sidebar and switches workspace actions with the selected project', async () => {
    vi.mocked(loadProjectHistory).mockResolvedValue([
      historyProject(1),
      historyProject(2),
    ])
    const wrapper = mountHub()
    await flushPromises()

    const sidebar = wrapper.get('.manager-sidebar')
    expect(
      sidebar.findAll('.project-list-actions button').map((button) => button.text()),
    ).toEqual(['Import', 'New project'])
    expect(sidebar.findAll('.project-workspace-tree')).toHaveLength(2)
    expect(
      sidebar
        .find('.workspace-tree-list, .workspace-flow-popover, .project-collapse-toggle')
        .exists(),
    ).toBe(false)
    expect(
      sidebar
        .find('[aria-label^="New workspace"], [aria-label^="Open workspace"]')
        .exists(),
    ).toBe(false)
    await sidebar.get('button[aria-label="More actions for project-2"]').trigger('click')
    expect(sidebar.findAll('.row-action-menu-item').map((item) => item.text())).toEqual([
      'Check project',
      'Remove project',
      'Goto',
    ])
    await sidebar.get('.row-action-menu-item:last-child').trigger('click')
    expect(testState.openTerminal).toHaveBeenCalledExactlyOnceWith('/projects/project-2')
    expect(sidebar.find('.row-action-menu').exists()).toBe(false)

    const header = wrapper.get('.hub-project-actions')
    expect(header.find('button[aria-label="New workspace in project-1"]').exists()).toBe(
      true,
    )
    expect(
      header.find('button[aria-label="Import workspace into project-1"]').exists(),
    ).toBe(true)
    expect(header.text()).not.toContain('Parameter Sweep')

    const request = () => testState.watchWorkspaceFlows.mock.lastCall![0]
    expect(request().projects).toEqual([
      { projectRoot: '/projects/project-1', workspaceIds: ['ws_0001'] },
    ])
    const workspaces = wrapper.get('.project-workspaces-panel')
    const open = workspaces.get('button[aria-label="Open workspace ws_0001"]')
    expect(open.attributes('title')).toBe('Open workspace ws_0001')
    expect(open.text()).toBe('Open')
    await workspaces.get('button[aria-label="More actions for ws_0001"]').trigger('click')
    expect(
      workspaces.findAll('.row-action-menu-item').map((item) => item.text()),
    ).toEqual([
      'Run Flow',
      'Run Range / Step…',
      'Fork Workspace…',
      'Create from output',
      'Set as Baseline',
      'Refresh Config',
      'Reset Flow',
      'Export Signoff',
      'Archive workspace',
      'Delete workspace',
      'Goto',
    ])

    await sidebar.findAll('.project-tree-row')[1]!.trigger('click')
    await flushPromises()
    expect(sidebar.get('.project-workspace-tree.selected').text()).toContain('project-2')
    expect(header.find('button[aria-label="New workspace in project-2"]').exists()).toBe(
      true,
    )
    expect(
      header.find('button[aria-label="Import workspace into project-2"]').exists(),
    ).toBe(true)
    expect(workspaces.find('[data-project-id="/projects/project-1"]').exists()).toBe(
      false,
    )
    expect(workspaces.get('[data-project-id="/projects/project-2"]').text()).toContain(
      'ws_0001',
    )
    expect(workspaces.find('.row-action-menu').exists()).toBe(false)
    expect(request().projects).toEqual([
      { projectRoot: '/projects/project-2', workspaceIds: ['ws_0001'] },
    ])
    wrapper.unmount()
  })

  describe('new project dialog', () => {
    async function openNewProjectDialog(wrapper: VueWrapper) {
      const trigger = wrapper
        .findAll('button')
        .find((button) => button.text().toLowerCase().includes('new project'))
      expect(trigger).toBeDefined()
      await trigger!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.new-project-dialog').exists()).toBe(true)
    }

    it.each([
      ['projects-new-simple-mode', 'local_intake', 'Import local RTL'],
      [
        'projects-new-rtl-studio',
        'rtl_studio',
        'RTL Studio · Generate a new project with AI',
      ],
    ])(
      'opens the creation shortcut %s inside the dialog header',
      async (testId, id, label) => {
        const wrapper = shallowMount(ProjectsView)
        try {
          await openNewProjectDialog(wrapper)
          const action = wrapper.get(`.new-project-dialog header [data-testid=${testId}]`)
          expect(action.text()).toContain(label)
          await action.trigger('click')
          expect(wrapper.find('.new-project-dialog').exists()).toBe(false)
          expect(activeEntry.value).toEqual({ id })
        } finally {
          wrapper.unmount()
        }
      },
    )

    it('keeps the dialog open and shows an error when project creation fails', async () => {
      testState.mutateProjectManifest.mockRejectedValue(new Error('ecc cli unavailable'))
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      await openNewProjectDialog(wrapper)
      selectDialogRtl(wrapper, ['/projects/demo/rtl/gcd.v'])

      await wrapper.get('.new-project-dialog .path-picker button').trigger('click')
      await flushPromises()
      await wrapper
        .get('.new-project-dialog footer button.primary-button')
        .trigger('click')
      await flushPromises()

      expect(testState.mutateProjectManifest).toHaveBeenCalledOnce()
      expect(wrapper.find('.new-project-dialog').exists()).toBe(true)
      expect(wrapper.get('.new-project-dialog .modal-error').text()).toContain(
        'project.json could not be updated',
      )
    })

    it('requires an RTL source before creating a backend project', async () => {
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      await openNewProjectDialog(wrapper)

      await wrapper.get('.new-project-dialog .path-picker button').trigger('click')
      await flushPromises()
      await wrapper
        .get('.new-project-dialog footer button.primary-button')
        .trigger('click')
      await flushPromises()

      expect(testState.mutateProjectManifest).not.toHaveBeenCalled()
      expect(wrapper.get('.new-project-dialog .modal-error').text()).toContain(
        'Import RTL files or a filelist',
      )
    })

    it('creates the project and closes the dialog', async () => {
      const { createProjectManifestDraft } = await import('@ecos-studio/shared')
      testState.mutateProjectManifest.mockResolvedValue(
        createProjectManifestDraft({
          rootPath: '/projects/demo',
          name: 'demo',
          designName: 'gcd',
          projectType: 'backend',
        }),
      )
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      await openNewProjectDialog(wrapper)
      selectDialogRtl(wrapper, [], '/projects/demo/rtl/design.f')

      await wrapper.get('.new-project-dialog .path-picker button').trigger('click')
      await flushPromises()
      await wrapper
        .get('.new-project-dialog footer button.primary-button')
        .trigger('click')
      await flushPromises()

      expect(testState.mutateProjectManifest).toHaveBeenCalledWith(
        '/projects/demo',
        expect.objectContaining({
          type: 'create',
          rtlImport: { filelist: '/projects/demo/rtl/design.f' },
        }),
      )
      expect(wrapper.find('.new-project-dialog').exists()).toBe(false)
    })

    it('saves optional initial Design Spec targets when configured during project creation', async () => {
      const { createProjectManifestDraft } = await import('@ecos-studio/shared')
      const { studioMetaApi } = await import('@/api/studioMeta')
      testState.mutateProjectManifest.mockResolvedValue(
        createProjectManifestDraft({
          rootPath: '/projects/demo',
          name: 'demo',
          designName: 'gcd',
          projectType: 'backend',
        }),
      )
      const wrapper = mountHub({ ProjectSpecDraftSection: false })
      try {
        await flushPromises()
        await openNewProjectDialog(wrapper)
        selectDialogRtl(wrapper, ['/projects/demo/rtl/gcd.v'])
        await wrapper.get('.new-project-dialog .path-picker button').trigger('click')
        await flushPromises()

        const specSection = wrapper.get('[data-project-spec-draft]')
        await specSection
          .findAll('button')
          .find((b) => b.text() === 'Enable Recommended Signoff Spec')!
          .trigger('click')
        await specSection.get('input[name="project-spec-frequency"]').setValue('150')

        await wrapper
          .get('.new-project-dialog footer button.primary-button')
          .trigger('click')
        await flushPromises()

        expect((await studioMetaApi.read('/projects/demo')).specTargets).toEqual({
          targetFrequencyMhz: 150,
          minSetupWnsNs: 0,
          minHoldWnsNs: 0,
          maxDrcCount: 0,
        })
        expect(wrapper.find('.new-project-dialog').exists()).toBe(false)
      } finally {
        await studioMetaApi.update('/projects/demo', { specTargets: null })
        wrapper.unmount()
      }
    })

    it('imports the user RTL when a managed MPC is selected', async () => {
      const { createProjectManifestDraft } = await import('@ecos-studio/shared')
      testState.mutateProjectManifest.mockResolvedValue(
        createProjectManifestDraft({
          rootPath: '/projects/demo',
          name: 'demo',
          designName: 'gcd',
          projectType: 'backend',
        }),
      )
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      await openNewProjectDialog(wrapper)
      const vm = wrapper.vm as unknown as {
        projectMpcs: unknown[]
        projectMpcDesigns: unknown[]
        selectedProjectMpcDesignIndex: number | null
        projectRootDraft: { mpcId: string }
      }
      testState.readMpcSpecApi.mockResolvedValue({
        resource_id: 'mpc:mpc-frame',
        installed_version: '0.1.0',
        spec_path: '/resources/mpcs/mpc-frame/0.1.0/spec/spec.json.in',
        spec: {
          designs: [
            {
              design_name: 'mpc-frame-template',
              io_pins: { number: 1, list: [{ name: 'clock' }] },
              core_template: { name: '@MODULE@', minimum_area: 100 },
            },
          ],
        },
      })
      vm.projectMpcs = [
        {
          resource_id: 'mpc:mpc-frame',
          display_name: 'MPC Frame',
          installed_version: '0.1.0',
          path: '/resources/mpcs/mpc-frame/0.1.0',
          spec_path: '/resources/mpcs/mpc-frame/0.1.0/spec/spec.json.in',
        },
      ]
      vm.projectRootDraft.mpcId = 'mpc:mpc-frame'
      vm.projectMpcDesigns = [
        {
          index: 0,
          designName: 'mpc-frame-template',
          dbu: null,
          die: {},
          core: {},
          ioPins: { declaredCount: 1, list: [{ name: 'clock' }], other: {} },
          other: {},
          coreTemplate: { name: '@MODULE@', minimum_area: 100 },
        },
      ]
      vm.selectedProjectMpcDesignIndex = 0
      await flushPromises()
      expect(wrapper.find('.project-rtl-import').exists()).toBe(true)
      selectDialogRtl(wrapper, ['/projects/demo/rtl/gcd.v'])

      await wrapper.get('.new-project-dialog .path-picker button').trigger('click')
      await flushPromises()
      await wrapper
        .get('.new-project-dialog footer button.primary-button')
        .trigger('click')
      await flushPromises()

      expect(testState.mutateProjectManifest).toHaveBeenCalledWith(
        '/projects/demo',
        expect.objectContaining({
          type: 'create',
          mpc: expect.objectContaining({ resource_id: 'mpc:mpc-frame' }),
          rtlImport: { verilog: ['/projects/demo/rtl/gcd.v'] },
        }),
      )
    })

    function selectDialogRtl(
      wrapper: VueWrapper,
      verilog: string[],
      filelist = '',
    ): void {
      wrapper
        .findComponent(RtlImportStep)
        .vm.$emit('update:selection', { verilog, filelist })
    }
  })

  it('keeps the managed MPC selection dialog scrollable for long templates', () => {
    expect(projectsViewStyles).toMatch(
      /\.mpc-selection-dialog\s*\{[\s\S]*?max-height: calc\(100% - 8px\);[\s\S]*?overflow: hidden;/,
    )
    expect(projectsViewStyles).toMatch(
      /\.mpc-selection-dialog__body\s*\{[\s\S]*?overflow-y: auto;/,
    )
  })

  it('renders 3 tabs, top QoR overview row, unified workspaces table, and pure project Spec & Config tab', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      base_design: {
        ...manifest.base_design,
        parameters: { 'floorplan.core_util': 0.5, 'place.density': 0.6 },
      },
      workspaces: [
        ...manifest.workspaces,
        {
          ...manifest.workspaces[0]!,
          workspace_id: 'ws_0002',
          name: 'ws_0002',
          workspace_path: '/projects/demo/ws_0002',
          source_workspace_id: 'ws_0001',
          branch_from: { source_workspace_id: 'ws_0001', source_step: 'Synth' },
          parameter_patch: { 'floorplan.core_util': 0.65 },
        },
      ],
    }
    const wrapper = mountHub({
      WorkspaceParameterDiffDialog: false,
      ProjectEccDbSummary: false,
    })
    try {
      await flushPromises()
      const tabs = wrapper.findAll('.hub-tabs button')
      expect(tabs.map((button) => button.text())).toEqual([
        'Overview',
        'Sources',
        'Spec & Config',
        'Compare & history',
      ])
      expect(wrapper.find('.hub-flow-analysis').exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'ProjectQorScoreChart' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'ProjectQorRadarCard' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'DesignSpecCard' }).exists()).toBe(false)

      const table = wrapper.getComponent(ProjectWorkspacesTable)
      expect(table.text()).toContain('Lineage')
      expect(table.text()).toContain('QoR')
      expect(table.text()).toContain('Signoff')

      // Check 2 workspaces to trigger parameter diff popup
      const checkboxes = table.findAll('input.ws-compare-checkbox')
      expect(checkboxes).toHaveLength(2)
      const compareBtn = table.get('.workspaces-compare-btn')
      expect((compareBtn.element as HTMLButtonElement).disabled).toBe(true)
      await checkboxes[0]!.setValue(true)
      await checkboxes[1]!.setValue(true)
      expect((compareBtn.element as HTMLButtonElement).disabled).toBe(false)
      await compareBtn.trigger('click')
      await flushPromises()

      const dialog = wrapper.getComponent(WorkspaceParameterDiffDialog)
      expect(dialog.props()).toMatchObject({
        visible: true,
        workspaceA: 'ws_0001',
        workspaceB: 'ws_0002',
      })
      dialog.vm.$emit('close')
      await flushPromises()
      expect(wrapper.findComponent(WorkspaceParameterDiffDialog).exists()).toBe(false)

      // Set baseline from workspace action menu
      testState.mutateProjectManifest.mockResolvedValueOnce({
        ...testState.projectManifestOverride!,
        qor_baseline: {
          workspace_id: 'ws_0002',
          reason: 'Selected from Dashboard QoR Overview',
        },
      })
      await table.get('button[aria-label="More actions for ws_0002"]').trigger('click')
      const setBaselineBtn = table
        .findAll('.row-action-menu-item')
        .find((item) => item.text() === 'Set as Baseline')
      expect(setBaselineBtn).toBeDefined()
      await setBaselineBtn!.trigger('click')
      await flushPromises()
      expect(testState.mutateProjectManifest).toHaveBeenCalledWith(
        '/projects/demo',
        expect.objectContaining({
          type: 'select-qor-baseline',
          workspaceId: 'ws_0002',
        }),
      )

      // Spec & Config tab contains only Project Configuration + Design Spec
      testState.readProjectPdk.mockResolvedValue({
        exists: true,
        overrides: { tech: 'tech.lef', lefs: ['a.lef', 'b.lef'], libs: ['cells.lib'] },
        externalPaths: ['/sram'],
      })
      await tabs[2]!.trigger('click')
      await flushPromises()
      expect(testState.readProjectPdk).toHaveBeenCalledWith('/projects/demo')
      const inputs = wrapper.get('details.pdk-inputs')
      expect(inputs.attributes('open')).toBeUndefined()
      expect(
        inputs.findAll(':scope > details summary').map((item) => item.text()),
      ).toEqual(['lefs (2)', 'libs (1)', 'external_paths (1)'])
      expect(inputs.findAll('code').map((item) => item.text())).toEqual([
        'tech.lef',
        'a.lef',
        'b.lef',
        'cells.lib',
        '/sram',
      ])
      expect(wrapper.findComponent({ name: 'ProjectReadinessStrip' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'DesignSpecCard' }).exists()).toBe(true)
      expect(
        wrapper.getComponent({ name: 'DesignSpecCard' }).props('compact'),
      ).toBeFalsy()
      expect(wrapper.findComponent({ name: 'WorkspaceAnnotationEditor' }).exists()).toBe(
        false,
      )
      expect(wrapper.text()).not.toContain('Physical Constraints')
      expect(wrapper.text()).not.toContain('Workspace Details')
    } finally {
      wrapper.unmount()
    }
  })

  it('forks a merged workspace from the parameter diff dialog using only selected differing parameters', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      base_design: {
        ...manifest.base_design,
        parameters: {
          'floorplan.core_util': 0.55,
          'cts.skew_bound': 0.1,
        },
      },
      workspaces: [
        manifest.workspaces[0]!,
        {
          ...manifest.workspaces[0]!,
          workspace_id: 'ws_0002',
          name: 'ws_0002',
          workspace_path: '/projects/demo/ws_0002',
          parameter_patch: {
            'floorplan.core_util': 0.68,
            'cts.skew_bound': 0.08,
          },
        },
      ],
    }
    testState.execute
      .mockResolvedValueOnce({ creationId: 'merged-1', workspaceHandle: 'merged-handle' })
      .mockResolvedValueOnce({})
    testState.closeSourcesWorkspace.mockResolvedValue({ ok: true })

    const wrapper = mountHub()
    try {
      await flushPromises()
      const table = wrapper.getComponent(ProjectWorkspacesTable)
      const checkboxes = table.findAll('input.ws-compare-checkbox')
      await checkboxes[0]!.setValue(true)
      await checkboxes[1]!.setValue(true)
      await table.get('.workspaces-compare-btn').trigger('click')
      await flushPromises()

      const dialog = wrapper.getComponent({ name: 'WorkspaceParameterDiffDialog' })
      dialog.vm.$emit('fork', 'ws_0001', ['floorplan.core_util=0.68'])
      await vi.waitFor(() => expect(testState.execute).toHaveBeenCalledTimes(2))
      expect(testState.execute).toHaveBeenNthCalledWith(1, {
        command: 'workspace.create',
        payload: expect.objectContaining({
          deriveFrom: { workspaceId: 'ws_0001' },
          projectRoot: '/projects/demo',
          targetDirectory: '/projects/demo/merged',
          workspaceSpec: expect.objectContaining({
            parameters: { 'floorplan.core_util': 0.68 },
          }),
        }),
      })
      expect(
        wrapper.findComponent({ name: 'WorkspaceParameterDiffDialog' }).exists(),
      ).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('opens a linked parameter comparison on Overview, reacts to config links, and returns to the originating workspace', async () => {
    const route = reactive(testState.route)
    route.query = {
      projectRoot: '/projects/demo',
      workspaceId: 'ws_0001',
      hubTab: 'overview',
      compareA: 'ws_baseline',
      compareB: 'ws_0001',
      returnWs: 'ws_0001',
      returnWsPath: '/projects/demo/ws_0001',
    }
    testState.openProject.mockResolvedValue(true)
    const wrapper = mountHub()
    await flushPromises()
    try {
      const dialog = wrapper.getComponent({ name: 'WorkspaceParameterDiffDialog' })
      expect(dialog.props()).toMatchObject({
        visible: true,
        workspaceA: 'ws_baseline',
        workspaceB: 'ws_0001',
      })
      expect(wrapper.get('.hub-return-banner').text()).toContain(
        'Editing from Workspace ws_0001',
      )
      route.query = { ...route.query, hubTab: 'config', configView: 'sources' }
      await flushPromises()
      expect(
        wrapper
          .findAll('.hub-tabs [aria-pressed="true"]')
          .some((button) => button.text() === 'Sources'),
      ).toBe(true)
      await wrapper.get('.source-dirty-banner button:last-child').trigger('click')
      await flushPromises()
      expect(testState.openProject).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/projects/demo/ws_0001' }),
        expect.objectContaining({
          projectContext: { projectRoot: '/projects/demo', projectName: 'demo' },
        }),
      )
      expect(testState.routerPush).toHaveBeenCalledWith({
        path: '/workspace/home',
        query: {
          projectRoot: '/projects/demo',
          projectName: 'demo',
          workspaceId: 'ws_0001',
        },
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('opens source deep links and creates a fresh verification workspace after a save', async () => {
    const route = reactive(testState.route)
    route.query = {
      projectRoot: '/projects/demo',
      hubTab: 'config',
      configView: 'sources',
      file: 'rtl/top.v',
      line: '24',
    }
    const wrapper = mountHub()
    try {
      await flushPromises()
      const sources = wrapper.getComponent({ name: 'ProjectSourcesPanel' })
      expect(sources.props()).toMatchObject({
        projectRoot: '/projects/demo',
        initialFile: 'rtl/top.v',
        initialLine: 24,
        selectedWorkspacePath: '/projects/demo/ws_0001',
      })
      expect(wrapper.find('.source-dirty-banner').exists()).toBe(false)
      sources.vm.$emit('saved', 'rtl/top.v')
      await wrapper.vm.$nextTick()
      const tabs = wrapper.findAll('.hub-tabs button')
      await tabs[2]!.trigger('click')
      expect(tabs[2]!.attributes('aria-pressed')).toBe('true')
      await tabs[1]!.trigger('click')
      expect(wrapper.getComponent({ name: 'ProjectSourcesPanel' }).vm).toBe(sources.vm)
      const actions = wrapper.get('.source-dirty-banner').findAll('button')
      await actions[0]!.trigger('click')
      expect(
        wrapper.getComponent({ name: 'WorkspaceSourceDiffModal' }).props(),
      ).toMatchObject({
        workspacePath: '/projects/demo/ws_0001',
        workspaceLabel: 'ws_0001',
      })
      await actions[1]!.trigger('click')
      await flushPromises()
      expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
        directory: '/projects/demo/ws_0002',
        project_context: {
          mode: 'select',
          project_root: '/projects/demo',
          project_id: 'project-/projects/demo',
        },
      })
      route.query = {
        ...route.query,
        returnWs: 'ws_0001',
        returnWsPath: '/projects/demo/ws_0001',
      }
      await flushPromises()
      expect(wrapper.get('.source-dirty-banner').text()).toContain('Return to Workspace')
    } finally {
      wrapper.unmount()
    }
  })

  it('refreshes the originating workspace after confirmation and clears its source notice', async () => {
    reactive(testState.route).query = {
      projectRoot: '/projects/demo',
      hubTab: 'sources',
      returnWs: 'ws_0001',
      returnWsPath: '/projects/demo/ws_0001',
    }
    testState.openSourcesWorkspace.mockResolvedValue({
      workspaceHandle: 'refresh-handle',
      workspaceRevision: 7,
    })
    testState.refreshSourcesWorkspace.mockResolvedValue({ refreshed: true })
    testState.closeSourcesWorkspace.mockResolvedValue({ ok: true })
    const dialog = useConfirmDialog()
    const wrapper = shallowMount(ProjectsView)
    try {
      await flushPromises()
      const refresh = wrapper.get('.source-dirty-banner').findAll('button')[2]!
      await refresh.trigger('click')
      dialog.settle(dialog.active.value!, false)
      await flushPromises()
      expect(testState.openSourcesWorkspace).not.toHaveBeenCalled()
      await refresh.trigger('click')
      dialog.settle(dialog.active.value!, true)
      await flushPromises()
      expect(testState.openSourcesWorkspace).toHaveBeenCalledWith({
        designTool: 'backend',
        directory: '/projects/demo/ws_0001',
      })
      expect(testState.refreshSourcesWorkspace).toHaveBeenCalledWith({
        designTool: 'backend',
        workspaceHandle: 'refresh-handle',
        expectedWorkspaceRevision: 7,
        force: true,
      })
      expect(testState.closeSourcesWorkspace).toHaveBeenCalledWith({
        designTool: 'backend',
        workspaceHandle: 'refresh-handle',
      })
      expect(wrapper.find('.source-dirty-banner').exists()).toBe(false)
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('avoids full-screen blur while the nested MPC dialog is scrolling', () => {
    expect(projectsViewStyles).toContain('.mpc-selection-scrim')
    expect(projectsViewStyles).not.toMatch(
      /\.mpc-selection-scrim\s*\{[\s\S]*?backdrop-filter:/,
    )
  })

  it('does not reposition background workspace popovers while a project modal is open', () => {
    expect(projectsViewSource).toContain(
      'if (showNewProjectDialog.value || showProjectMpcSelection.value) return',
    )
  })

  it('exposes the fields used to create a project', async () => {
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    await wrapper.get('button.project-toolbar-action.primary').trigger('click')

    expect(wrapper.find('input[name="project-name"]').exists()).toBe(true)
    expect(wrapper.find('input[name="design-name"]').exists()).toBe(true)
    expect(wrapper.find('input[name="project-storage-location"]').exists()).toBe(true)
    expect(wrapper.find('[data-managed-mpc-selector]').exists()).toBe(true)
    expect(wrapper.find('.project-rtl-import').exists()).toBe(true)
  })

  describe('project consistency repair', () => {
    it('refreshes the selected project after the health dialog repairs it', async () => {
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      const health = wrapper.getComponent({ name: 'ProjectDoctorHealth' })
      expect(health.props('projectPath')).toBe('/projects/demo')
      vi.mocked(readProjectManagementManifest).mockClear()
      health.vm.$emit('repaired', '/projects/demo')
      await flushPromises()
      expect(readProjectManagementManifest).toHaveBeenCalledWith('/projects/demo')
    })

    it('never checks frontend projects for backend manifest consistency', async () => {
      vi.mocked(loadProjectHistory).mockResolvedValueOnce([
        {
          id: '/projects/cpu',
          name: 'cpu',
          path: '/projects/cpu',
          projectType: 'frontend' as const,
          lastOpened: new Date(),
        },
      ])

      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      expect(wrapper.findComponent({ name: 'ProjectDoctorHealth' }).exists()).toBe(false)
    })
  })

  describe('workspace branch popover', () => {
    function stepEntry(
      step: string,
      state: string,
      artifacts: { verilog?: boolean; def?: boolean } = {},
    ) {
      return {
        step,
        state,
        tool: 'ecc',
        verilog: artifacts.verilog
          ? { exists: true, path: `/projects/demo/ws_0001/output/${step}/gcd.v` }
          : null,
        def: artifacts.def
          ? { exists: true, path: `/projects/demo/ws_0001/output/${step}/gcd.def` }
          : null,
      }
    }

    beforeEach(() => {
      consumeWorkspaceWizardRequest()
      testState.stepOutputs.mockReset()
      testState.stepOutputs.mockResolvedValue({
        design: 'gcd',
        directory: '/projects/demo/ws_0001',
        sdc: null,
        steps: [
          stepEntry('Synthesis', 'Success', { verilog: true }),
          stepEntry('lec', 'Skipped'),
          stepEntry('Floorplan', 'Incomplete', { verilog: true, def: true }),
          stepEntry('place', 'Unstart', { verilog: true, def: true }),
          stepEntry('CTS', 'Success', { def: true }),
          stepEntry('route', 'Success', { verilog: true }),
        ],
      })
    })

    async function openBranchPopover() {
      const wrapper = mountHub()
      await flushPromises()
      await wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
      await wrapper.get('.workspace-flow-trigger').trigger('click')
      await flushPromises()
      expect(wrapper.find('.workspace-flow-popover').exists()).toBe(true)
      expect(testState.stepOutputs).toHaveBeenCalledWith({
        designTool: 'backend',
        directory: '/projects/demo/ws_0001',
      })
      expect(testState.registerProjectRoot).toHaveBeenCalledWith('/projects/demo/ws_0001')
      expect(testState.registerProjectReadRoot).toHaveBeenCalledWith('/projects/demo')
      return wrapper
    }

    function popoverRow(wrapper: VueWrapper, step: string) {
      const row = wrapper
        .findAll('.popover-step-row')
        .find((candidate) => candidate.find('span')?.text() === step)
      expect(row, `popover row for ${step}`).toBeDefined()
      return row!
    }

    it('positions the output picker above a workspace near the bottom of the detail pane', async () => {
      const wrapper = await openBranchPopover()
      vi.spyOn(
        wrapper.get('.hub-content').element,
        'getBoundingClientRect',
      ).mockReturnValue({
        top: 120,
        bottom: 680,
        left: 320,
        right: 980,
        height: 560,
      } as DOMRect)
      vi.spyOn(
        wrapper.get('.workspace-tree-row-shell').element,
        'getBoundingClientRect',
      ).mockReturnValue({ top: 600, bottom: 658, right: 976 } as DOMRect)

      window.dispatchEvent(new Event('resize'))
      await flushPromises()

      const popover = wrapper.get<HTMLElement>('[aria-label="Workspace Flow Steps"]')
      expect(popover.classes()).toContain('workspace-flow-popover--above')
      expect(popover.element.style.top).toBe('592px')
      expect(popover.element.style.maxHeight).toBe('456px')
      expect(popover.element.style.left).toBe('636px')
      wrapper.unmount()
    })

    it('maps the persisted Incomplete state to a failed step row', async () => {
      const wrapper = await openBranchPopover()

      const row = popoverRow(wrapper, 'Floorplan')
      expect(row.get('em').text()).toBe('!')
      expect(row.get('em').classes()).toContain('step-failed')
    })

    it('retries a failed step-output request without reusing the error state', async () => {
      testState.stepOutputs.mockReset()
      testState.stepOutputs
        .mockRejectedValueOnce(new Error('temporary read failure'))
        .mockResolvedValueOnce({
          design: 'gcd',
          directory: '/projects/demo/ws_0001',
          sdc: null,
          steps: [stepEntry('Synthesis', 'Success', { verilog: true })],
        })

      const wrapper = await openBranchPopover()

      expect(wrapper.text()).toContain('Step outputs unavailable.')
      await wrapper.get('.popover-step-retry').trigger('click')
      await flushPromises()

      expect(wrapper.find('.popover-step-retry').exists()).toBe(false)
      expect(popoverRow(wrapper, 'Synthesis').get('em').text()).toBe('S')
      expect(testState.stepOutputs).toHaveBeenCalledTimes(2)
    })

    it('only allows branching from completed steps with a verilog output', async () => {
      const wrapper = await openBranchPopover()

      // Unstart rows may still carry stale artifacts from an earlier run.
      expect(
        (popoverRow(wrapper, 'Placement').element as HTMLButtonElement).disabled,
      ).toBe(true)
      expect(
        (popoverRow(wrapper, 'Floorplan').element as HTMLButtonElement).disabled,
      ).toBe(true)
      // A def-only row has no origin verilog for the new workspace.
      const ctsRow = popoverRow(wrapper, 'CTS')
      expect((ctsRow.element as HTMLButtonElement).disabled).toBe(true)
      expect(ctsRow.find('.popover-step-add').exists()).toBe(false)

      const routeRow = popoverRow(wrapper, 'Routing')
      expect((routeRow.element as HTMLButtonElement).disabled).toBe(false)
      expect(routeRow.find('.popover-step-add').exists()).toBe(true)
    })

    it('accepts snapshot-relative output directories when creating a branch', async () => {
      testState.stepOutputs.mockResolvedValue({
        design: 'gcd',
        directory: '.',
        sdc: null,
        steps: [stepEntry('Synthesis', 'Success', { verilog: true })],
      })

      const wrapper = await openBranchPopover()
      await popoverRow(wrapper, 'Synthesis').trigger('click')
      await flushPromises()

      expect(wrapper.find('.branch-draft-dialog').exists()).toBe(true)
    })

    it('skips disabled start steps when picking the branch target start step', async () => {
      const wrapper = await openBranchPopover()

      await popoverRow(wrapper, 'Synthesis').trigger('click')
      await flushPromises()
      await wrapper.get('.branch-draft-dialog button.primary-button').trigger('click')
      await flushPromises()

      const request = useWorkspaceWizardRequest().value
      expect(request?.initialConfig?.parameters?.['start_step']).toBe('Floorplan')
    })

    it('restores the active workspace file scope after loading step outputs and importing a project', async () => {
      const wrapper = await openBranchPopover()
      expect(testState.restoreActiveWorkspaceFileScope).toHaveBeenCalledTimes(1)

      const importButton = wrapper
        .findAll('button.project-toolbar-action')
        .find((button) => button.text().includes('Import'))
      await importButton!.trigger('click')
      await flushPromises()

      expect(testState.registerProjectRoot).toHaveBeenCalledWith('/projects/demo')
      expect(testState.restoreActiveWorkspaceFileScope).toHaveBeenCalledTimes(2)
      wrapper.unmount()
    })
  })

  describe('AI project and live workspace synchronization', () => {
    it('reloads project history immediately when projectHistoryVersion increments externally', async () => {
      const wrapper = mountHub()
      await flushPromises()
      expect(wrapper.findAll('.project-tree-row strong').map((el) => el.text())).toEqual([
        'demo',
      ])

      const aiProject = {
        id: '/projects/ai_chip',
        name: 'ai_chip',
        path: '/projects/ai_chip',
        designTool: 'backend' as const,
        lastOpened: new Date('2026-12-22T10:00:00.000Z'),
      }
      vi.mocked(loadProjectHistory).mockResolvedValue([aiProject, testState.project])
      projectHistoryVersion.value += 1
      await flushPromises()

      expect(wrapper.findAll('.project-tree-row strong').map((el) => el.text())).toEqual([
        'ai_chip',
        'demo',
      ])
      wrapper.unmount()
    })

    it('syncs active AI runner projects and active open workspace projects into Project Management', async () => {
      testState.currentProject = {
        id: '/projects/open_ai/main',
        name: 'open_ai · main',
        path: '/projects/open_ai/main',
        lastOpened: new Date('2026-12-22T09:00:00.000Z'),
      }
      testState.discoverProjectForWorkspace.mockResolvedValue({
        schema_version: 1,
        project_type: 'backend',
        project_id: 'proj_open_ai',
        name: 'open_ai',
        design_name: 'open_ai',
        description: '',
        root_path: '/projects/open_ai',
        created_at: '2026-12-22T00:00:00.000Z',
        updated_at: '2026-12-22T00:00:00.000Z',
        base_design: { pdk: 'ics55', top_module: 'open_ai', parameters: {} },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [
          {
            workspace_id: 'main',
            name: 'main',
            workspace_path: '/projects/open_ai/main',
            status: 'not_started',
          },
        ],
        best_workspace: null,
      })

      const stored: Array<{ path: string; [key: string]: unknown }> = [
        testState.project as unknown as { path: string; [key: string]: unknown },
      ]
      vi.mocked(rememberProjectHistoryEntry).mockImplementation(async (entry) => {
        const next = [entry, ...stored.filter((item) => item.path !== entry.path)]
        stored.splice(
          0,
          stored.length,
          ...(next as Array<{ path: string; [key: string]: unknown }>),
        )
        return next as Awaited<ReturnType<typeof rememberProjectHistoryEntry>>
      })

      const background = useBackgroundOperationStore()
      background.runnerSessions = [
        {
          projectRoot: '/projects/auto_chip',
          sessionId: 'ap-1',
          kind: 'autopilot',
          workspaceId: 'ws_0001',
          status: 'diagnosing',
          stage: 'repair',
          round: 1,
          seq: 3,
          updatedAt: '2026-12-22T10:00:00.000Z',
          persistenceMode: 'detached_daemon',
          blocksWindowClose: false,
        },
      ]

      const wrapper = mountHub()
      await flushPromises()

      expect(rememberProjectHistoryEntry).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/projects/open_ai', name: 'open_ai' }),
      )
      expect(rememberProjectHistoryEntry).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/projects/auto_chip', name: 'auto_chip' }),
      )
      expect(wrapper.findAll('.project-tree-row strong').map((el) => el.text())).toEqual(
        expect.arrayContaining(['open_ai', 'auto_chip', 'demo']),
      )
      wrapper.unmount()
    })

    it('live-reloads project.json when comparison generation advances or runner sessions progress, and shows AI running status', async () => {
      const baseManifest = {
        schema_version: 1,
        project_type: 'backend' as const,
        project_id: 'project-/projects/demo',
        name: 'demo',
        design_name: 'gcd',
        description: '',
        root_path: '/projects/demo',
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        base_design: { parameters: {}, rtl_list: [] },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [
          {
            workspace_id: 'ws_0001',
            name: 'ws_0001',
            workspace_path: '/projects/demo/ws_0001',
            status: 'not_started',
          },
        ],
        best_workspace: null,
      }
      testState.projectManifestOverride = baseManifest

      const wrapper = mountHub()
      await flushPromises()
      expect(wrapper.text()).toContain('ws_0001')
      expect(wrapper.text()).not.toContain('cand_auto_1')

      // 1. Live AI runner status appears on the workspace row even between ECC steps
      const background = useBackgroundOperationStore()
      background.runnerSessions = [
        {
          projectRoot: '/projects/demo',
          sessionId: 'ap-live',
          kind: 'autopilot',
          workspaceId: 'ws_0001',
          status: 'diagnosing',
          stage: 'repair',
          round: 1,
          seq: 1,
          updatedAt: '2026-12-22T10:00:00.000Z',
          persistenceMode: 'detached_daemon',
          blocksWindowClose: false,
        },
      ]
      await flushPromises()
      expect(
        wrapper.findComponent({ name: 'ProjectResultStatus' }).props('hint'),
      ).toEqual({
        state: 'running',
        label: 'AI Autopilot Running',
      })

      // Also verify AI Tuning running status is reflected when no ECC step is running
      background.runnerSessions = [
        {
          ...background.runnerSessions[0]!,
          sessionId: 'tune-live',
          kind: 'tuning',
          status: 'planning',
          seq: 1,
        },
      ]
      await flushPromises()
      expect(
        wrapper.findComponent({ name: 'ProjectResultStatus' }).props('hint'),
      ).toEqual({
        state: 'running',
        label: 'AI Tuning Running',
      })

      // 2. When runner advances and writes a new candidate workspace into project.json, manifest & comparison refresh live
      const manifestWithAutoCandidate = {
        ...baseManifest,
        updated_at: '2026-12-22T10:05:00.000Z',
        workspaces: [
          ...baseManifest.workspaces,
          {
            workspace_id: 'cand_auto_1',
            name: 'cand_auto_1',
            workspace_path: '/projects/demo/cand_auto_1',
            status: 'not_started',
          },
        ],
      }
      testState.projectManifestOverride = manifestWithAutoCandidate
      background.runnerSessions = [
        {
          ...background.runnerSessions[0]!,
          round: 2,
          seq: 2,
        },
      ]
      await flushPromises()
      expect(wrapper.text()).toContain('cand_auto_1')
      expect(testState.comparisonRefresh).toHaveBeenCalled()

      // 3. When ProjectComparisonFileWatcher increments generation, another newly added workspace appears live
      testState.projectManifestOverride = {
        ...manifestWithAutoCandidate,
        updated_at: '2026-12-22T10:10:00.000Z',
        workspaces: [
          ...manifestWithAutoCandidate.workspaces,
          {
            workspace_id: 'cand_tune_r1_c1',
            name: 'cand_tune_r1_c1',
            workspace_path: '/projects/demo/cand_tune_r1_c1',
            status: 'not_started',
          },
        ],
      }
      ;(
        comparisonSessionModule as unknown as {
          __comparisonSessionState: { generation: number }
        }
      ).__comparisonSessionState.generation = 2
      await flushPromises()
      expect(wrapper.text()).toContain('cand_tune_r1_c1')
      wrapper.unmount()
    })
  })
})
