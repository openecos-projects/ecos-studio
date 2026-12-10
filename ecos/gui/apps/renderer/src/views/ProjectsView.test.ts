// @vitest-environment happy-dom

import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  currentProject: null,
  studioMeta: null as ProjectStudioMeta | null,
  waitForSweepOperation: vi.fn(),
  execute: vi.fn(),
  openProject: vi.fn(),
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
  useRouter: () => ({ push: testState.routerPush, replace: vi.fn() }),
}))
vi.mock('../composables/useWorkspace', async () => {
  const { ref } = await import('vue')
  return {
    useWorkspace: () => ({
      currentProject: ref(testState.currentProject),
      openProject: testState.openProject,
      showToast: testState.showToast,
    }),
  }
})
vi.mock('@/utils/projectHistory', () => ({
  loadProjectHistory: vi.fn(),
  rememberProjectHistoryEntry: vi.fn(),
  removeProjectHistoryEntry: vi.fn(),
}))
vi.mock('@/utils/projectManagementRead', () => ({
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
vi.mock('@/utils/projectConsistency', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectConsistency')>()),
  checkProjectConsistency: vi.fn(async () => ({
    doctor: 'project' as const,
    status: 'ok' as const,
    projectRoot: null,
    checked: 0,
    inconsistent: 0,
    findings: [],
  })),
  repairProjectConsistency: vi.fn(),
}))
vi.mock('@/stores/backendProjectComparisonSession', () => ({
  useBackendProjectComparisonSession: () => ({
    dispose: vi.fn(),
    execution: { operations: [] },
    findings: [],
    generation: 0,
    loadStepFindings: vi.fn(),
    get projection() {
      return testState.comparisonProjection
    },
    refresh: vi.fn(),
    selectProject: (projectRoot: string) => testState.selectProject(projectRoot),
  }),
}))
vi.mock('./project-management/frontendProjectWorkspaceData', () => ({
  readFrontendProjectWorkspaceData: vi.fn(async () => ({
    flowStates: { ws_0001: { prepare: 'success' } },
    analysisInputs: { ws_0001: {} },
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
import { useProjectConsistencyStore } from '@/stores/projectConsistencyStore'
import { loadProjectHistory, rememberProjectHistoryEntry } from '@/utils/projectHistory'
import {
  importProjectManagementWorkspace,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { checkProjectConsistency } from '@/utils/projectConsistency'
import { readFrontendProjectWorkspaceData } from './project-management/frontendProjectWorkspaceData'
import {
  consumeWorkspaceWizardRequest,
  useWorkspaceWizardRequest,
} from '@/utils/workspaceNavigation'
import {
  createEmptyStudioMeta,
  type EccWorkspaceStepOutputsResult,
  type ProjectStudioMeta,
} from '@ecos-studio/shared'
import { useSweepQueueStore } from '@/stores/sweepQueueStore'
import SweepBatchBoard from '@/components/project-hub/SweepBatchBoard.vue'
import WorkspaceComparePanel from '@/components/project-hub/WorkspaceComparePanel.vue'
import PpaParetoChart from '@/components/project-hub/PpaParetoChart.vue'
import ParameterSensitivityCard from '@/components/project-hub/ParameterSensitivityCard.vue'
import PhysicalConstraintsCard from '@/components/project-hub/PhysicalConstraintsCard.vue'
import { useI18n } from '@/i18n'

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
    testState.openProject.mockReset()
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
    vi.mocked(readFrontendProjectWorkspaceData).mockClear()
    vi.mocked(checkProjectConsistency).mockReset()
    vi.mocked(checkProjectConsistency).mockResolvedValue({
      doctor: 'project',
      status: 'ok',
      projectRoot: null,
      checked: 0,
      inconsistent: 0,
      findings: [],
    })
    testState.mutateProjectManifest.mockReset()
    testState.mutateProjectManifest.mockResolvedValue(null)
    testState.listResourcesApi.mockReset()
    testState.listResourcesApi.mockResolvedValue([])
    testState.readMpcSpecApi.mockReset()
    testState.pickDirectory.mockReset()
    testState.pickDirectory.mockResolvedValue('/projects/demo')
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

  it('dispatches managed workspace commands and confirms destructive actions against the menu target', async () => {
    const id = 'ws_0001'
    const path = '/projects/demo/' + id
    testState.openSourcesWorkspace.mockResolvedValue({
      workspaceHandle: 'target',
      workspaceRevision: 3,
    })
    testState.execute.mockResolvedValue({ workspaceRevision: 4, accepted: true })
    const wrapper = shallowMount(ProjectsView)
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
      const wrapper = shallowMount(ProjectsView)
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

  it('opens row action menus upward when the trigger is near the list bottom', async () => {
    const wrapper = shallowMount(ProjectsView)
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
    vi.spyOn(workspaceTrigger.element, 'getBoundingClientRect').mockReturnValue({
      top: 530,
      bottom: 558,
    } as DOMRect)
    const workspaceBounds = vi.spyOn(
      wrapper.get('.hub-content').element,
      'getBoundingClientRect',
    )
    workspaceBounds.mockReturnValue({ top: 140, bottom: 710 } as DOMRect)
    await workspaceTrigger.trigger('click')
    expect(wrapper.get('.row-action-menu').classes()).toContain('row-action-menu--above')

    await workspaceTrigger.trigger('click')
    workspaceBounds.mockReturnValue({ top: 140, bottom: 570 } as DOMRect)
    await workspaceTrigger.trigger('click')
    expect(wrapper.get('.row-action-menu').classes()).toContain('row-action-menu--above')

    await workspaceTrigger.trigger('click')
    workspaceBounds.mockReturnValue({ top: 0, bottom: 0 } as DOMRect)
    await workspaceTrigger.trigger('click')
    expect(wrapper.get('.row-action-menu').classes()).toContain('row-action-menu--above')
    wrapper.unmount()
  })

  it('persists signoff targets and applies Studio locks to workspace actions', async () => {
    const { studioMetaApi } = await import('@/api/studioMeta')
    const wrapper = shallowMount(ProjectsView)
    try {
      await flushPromises()
      expect(wrapper.find('design-spec-card-stub').exists()).toBe(true)
      wrapper
        .getComponent({ name: 'DesignSpecCard' })
        .vm.$emit('save', { maxDrcCount: 0 })
      await flushPromises()
      expect((await studioMetaApi.read(testState.project.path)).specTargets).toEqual({
        maxDrcCount: 0,
      })

      await wrapper.get('button[aria-label="More actions for ws_0001"]').trigger('click')
      const configTab = wrapper
        .findAll('.hub-tabs button')
        .find((button) => button.text() === 'Config')
      await configTab?.trigger('click')
      expect(wrapper.find('workspace-annotation-editor-stub').exists()).toBe(true)
      wrapper.getComponent({ name: 'WorkspaceAnnotationEditor' }).vm.$emit('save', {
        tags: ['signoff'],
        note: 'Candidate',
        pinned: true,
      })
      await flushPromises()
      const archive = wrapper
        .findAll('button')
        .find((button) => button.text() === 'Archive workspace')
      expect(archive?.attributes('disabled')).toBeDefined()
      const deletes = wrapper
        .findAll('button')
        .filter((button) => button.text() === 'Delete workspace')
      expect(deletes.length).toBeGreaterThan(0)
      expect(deletes.every((button) => button.attributes('disabled') !== undefined)).toBe(
        true,
      )
      expect(
        wrapper.getComponent({ name: 'WorkspaceAnnotationEditor' }).props('annotation'),
      ).toEqual({ tags: ['signoff'], note: 'Candidate', pinned: true })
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

    const wrapper = shallowMount(ProjectsView)
    await flushPromises()

    expect(wrapper.text()).toContain('Frontend')
    expect(wrapper.text()).toContain('prepare')
    expect(wrapper.text()).toContain('sim')
    expect(readFrontendProjectWorkspaceData).toHaveBeenCalledWith(projectRoot, manifest)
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
    const wrapper = shallowMount(ProjectsView)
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

    const wrapper = shallowMount(ProjectsView)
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

  it('loads Flow files only for visible workspace rows on Overview', async () => {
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
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()
    const request = () => testState.watchWorkspaceFlows.mock.lastCall![0]
    expect(request().projects).toHaveLength(1)
    expect(request().projects[0].workspaceIds).toHaveLength(20)
    expect(request().projects[0].workspaceIds).not.toContain('ws_0021')

    await wrapper.get('.workspace-list-preview-toggle').trigger('click')
    await flushPromises()
    expect(request().projects[0].workspaceIds).toHaveLength(21)

    const [overview, compare] = wrapper.findAll('.hub-tabs button')
    await compare!.trigger('click')
    await flushPromises()
    expect(request()).toEqual({ projects: [] })
    await overview!.trigger('click')
    await flushPromises()
    expect(request().projects[0].workspaceIds).toHaveLength(21)

    const search = wrapper.get('input[aria-label="Search projects or workspaces"]')
    await search.setValue('ws_0021')
    await flushPromises()
    expect(wrapper.get('.project-list').text()).toContain('demo')
    expect(request().projects[0].workspaceIds).toEqual(['ws_0021'])

    await wrapper
      .get('input[aria-label="Search projects or workspaces"]')
      .setValue('no-matching-project')
    await flushPromises()
    expect(request()).toEqual({ projects: [] })
    wrapper.unmount()
    expect(request()).toEqual({ projects: [] })
  })

  it('keeps project actions in the sidebar and switches workspace actions with the selected project', async () => {
    vi.mocked(loadProjectHistory).mockResolvedValue([
      historyProject(1),
      historyProject(2),
    ])
    const wrapper = shallowMount(ProjectsView)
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
    await sidebar.get('button[aria-label="More actions for project-1"]').trigger('click')
    expect(sidebar.findAll('.row-action-menu-item').map((item) => item.text())).toEqual([
      'Check project',
      'Remove project',
    ])

    const header = wrapper.get('.hub-project-actions')
    expect(header.find('button[aria-label="New workspace in project-1"]').exists()).toBe(
      true,
    )
    expect(
      header.find('button[aria-label="Import workspace into project-1"]').exists(),
    ).toBe(true)

    const request = () => testState.watchWorkspaceFlows.mock.lastCall![0]
    expect(request().projects).toEqual([
      { projectRoot: '/projects/project-1', workspaceIds: ['ws_0001'] },
    ])
    const workspaces = wrapper.get('.project-workspaces-panel')
    const open = workspaces.get('button[aria-label="Open workspace ws_0001"]')
    expect(open.attributes('title')).toBe('Open workspace ws_0001')
    expect(open.text()).toBe('Open')
    expect(wrapper.findComponent({ name: 'WorkspaceLineageTree' }).exists()).toBe(false)
    await workspaces.get('button[aria-label="More actions for ws_0001"]').trigger('click')
    expect(
      workspaces.findAll('.row-action-menu-item').map((item) => item.text()),
    ).toEqual([
      'Run Flow',
      'Run Range / Step…',
      'Fork Workspace…',
      'Create from output',
      'Refresh Config',
      'Reset Flow',
      'Export Signoff',
      'Archive workspace',
      'Delete workspace',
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

  it('selects distinct workspaces when switching to compare without a linked pair', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      workspaces: [
        ...manifest.workspaces,
        {
          ...manifest.workspaces[0]!,
          workspace_id: 'ws_0002',
          name: 'ws_0002',
          workspace_path: '/projects/demo/ws_0002',
        },
      ],
    }
    const wrapper = shallowMount(ProjectsView)
    try {
      await flushPromises()
      const tabs = wrapper.findAll('.hub-tabs button')
      expect(tabs.map((button) => button.text())).toEqual([
        'Overview',
        'Compare',
        'Sources',
        'Config',
      ])
      expect(wrapper.getComponent({ name: 'DesignSpecCard' }).props('compact')).toBe(true)
      expect(wrapper.findComponent({ name: 'ProjectReadinessStrip' }).exists()).toBe(
        false,
      )
      await tabs[1]!.trigger('click')
      expect(
        wrapper.getComponent({ name: 'WorkspaceComparePanel' }).props(),
      ).toMatchObject({
        a: 'ws_0001',
        b: 'ws_0002',
      })
      expect(wrapper.findComponent({ name: 'DesignSpecCard' }).exists()).toBe(false)
      await tabs[0]!.trigger('click')
      const workspaces = wrapper.get('.project-workspaces-panel')
      await workspaces
        .get('button[aria-label="More actions for ws_0002"]')
        .trigger('click')
      const compareWithSelected = workspaces
        .findAll('.row-action-menu-item')
        .find((item) => item.text() === 'Compare with selected')
      expect(compareWithSelected).toBeDefined()
      await compareWithSelected!.trigger('click')
      expect(
        wrapper.getComponent({ name: 'WorkspaceComparePanel' }).props(),
      ).toMatchObject({
        a: 'ws_0002',
        b: 'ws_0001',
      })
      await tabs[3]!.trigger('click')
      expect(wrapper.findComponent({ name: 'ProjectReadinessStrip' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'WorkspaceAnnotationEditor' }).exists()).toBe(
        true,
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('validates, resets and forks only changed constraints from the Config tab', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    const baseline = manifest?.workspaces[0]
    if (!baseline) throw new Error('Missing baseline workspace')
    const source = {
      ...baseline,
      start_step: 'Floor',
      end_step: 'CTS',
      parameter_patch: { 'placement:place.target_density': 0.65 },
    }
    testState.projectManifestOverride = {
      ...manifest,
      project_type: 'backend',
      base_design: {
        parameters: {
          'floorplan.core_util': 0.55,
          'floorplan.aspect_ratio': 1.2,
          'design.frequency_mhz': 100,
        },
      },
      workspaces: [source],
    }
    let finish!: (result: object) => void
    testState.execute.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    testState.execute.mockResolvedValueOnce({})
    testState.closeSourcesWorkspace.mockResolvedValue({ ok: true })
    const wrapper = shallowMount(ProjectsView, {
      global: { stubs: { PhysicalConstraintsCard: false } },
    })
    try {
      await flushPromises()
      expect(wrapper.findComponent(PhysicalConstraintsCard).exists()).toBe(false)
      await wrapper.get('.hub-tabs button:nth-child(4)').trigger('click')
      const titles = wrapper.findAll('.hub-card h2').map((title) => title.text())
      expect(titles.slice(0, 3)).toEqual([
        'Project Configuration',
        'Physical Constraints',
        'Workspace Details',
      ])
      const card = wrapper.getComponent(PhysicalConstraintsCard)
      const core = card.get<HTMLInputElement>('input[name="floorplan.core_util"]')
      const density = card.get<HTMLInputElement>('input[name="place.target_density"]')
      const submit = card.get<HTMLButtonElement>('[type="submit"]')
      expect(submit.text()).toBe('Fork with Constraints')
      expect(submit.element.disabled).toBe(true)
      expect(core.element.value).toBe('0.55')
      expect(density.element.value).toBe('0.65')
      await core.setValue('0.99')
      expect(core.attributes('aria-invalid')).toBe('true')
      expect(card.text()).toContain('Enter a value from 0.05 to 0.95.')
      useI18n().setLocale('zh-CN')
      await flushPromises()
      expect(card.text()).toContain('请输入 0.05 到 0.95 之间的数值。')
      useI18n().setLocale('en')
      await card.get('form').trigger('submit')
      expect(testState.execute).not.toHaveBeenCalled()
      await card.get('.hub-constraint-actions [type="button"]').trigger('click')
      expect(core.element.value).toBe('0.55')
      expect(core.attributes('aria-invalid')).toBe('false')
      await core.setValue('0.55')
      await density.setValue('0.72')
      await card.get('input[name="cts.skew_bound"]').setValue('0.09')
      await card.get('input[name="design.frequency_mhz"]').setValue('125')
      expect(submit.element.disabled).toBe(false)
      await card.get('form').trigger('submit')
      await vi.waitFor(() => expect(testState.execute).toHaveBeenCalledOnce())
      expect(submit.element.disabled).toBe(true)
      await card.get('form').trigger('submit')
      expect(testState.execute).toHaveBeenCalledExactlyOnceWith({
        command: 'workspace.create',
        payload: expect.objectContaining({
          deriveFrom: { workspaceId: 'ws_0001' },
          projectRoot: '/projects/demo',
          targetDirectory: '/projects/demo/merged',
          workspaceSpec: expect.objectContaining({
            flow: { flowId: 'rtl2gds', fromStepId: 'synthesis', throughStepId: 'cts' },
            parameters: {
              'placement:place.target_density': 0.72,
              'cts.skew_bound': 0.09,
              'design.frequency_mhz': 125,
            },
          }),
        }),
      })
      finish({ creationId: 'fork-creation', workspaceHandle: 'fork-handle' })
      await vi.waitFor(() =>
        expect(testState.closeSourcesWorkspace).toHaveBeenCalledWith({
          designTool: 'backend',
          workspaceHandle: 'fork-handle',
        }),
      )
      expect(testState.execute).toHaveBeenNthCalledWith(2, {
        command: 'workspace.completeCreation',
        payload: { creationId: 'fork-creation' },
      })
      expect(testState.mutateProjectManifest).not.toHaveBeenCalled()
      expect(source.parameter_patch).toEqual({ 'placement:place.target_density': 0.65 })
      expect(testState.showToast).not.toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'warn' }),
      )
    } finally {
      useI18n().setLocale('en')
      wrapper.unmount()
    }
  })

  it('shows an SDC indicator in Config and opens Sources from it', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      project_type: 'backend',
      base_design: {
        sdc: 'constraints/top.sdc',
        parameters: { 'design.frequency_mhz': 100 },
      },
    }
    const wrapper = shallowMount(ProjectsView, {
      global: { stubs: { PhysicalConstraintsCard: false } },
    })
    try {
      await flushPromises()
      await wrapper.get('.hub-tabs button:nth-child(4)').trigger('click')
      const card = wrapper.getComponent(PhysicalConstraintsCard)
      expect(card.find('input[name="design.frequency_mhz"]').exists()).toBe(false)
      const sdc = card.get('.hub-constraint-sdc')
      expect(sdc.text()).toBe('Open SDC in Sources')
      await sdc.trigger('click')
      expect(wrapper.get('.hub-tabs button[aria-pressed="true"]').text()).toBe('Sources')
      expect(wrapper.findComponent(PhysicalConstraintsCard).exists()).toBe(false)
      expect(testState.execute).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('runs pending sweep variants from the batch toolbar and refreshes the project on completion', async () => {
    testState.studioMeta = {
      ...createEmptyStudioMeta(),
      sweepBatches: [
        {
          id: 'density-run',
          prefix: 'density',
          fromStep: 'placement',
          sourceWorkspaceId: 'base',
          workspaceIds: ['ws_0001', 'absent'],
          kind: 'parameter',
          createdAt: '2026-12-05',
        },
      ],
    }
    testState.openSourcesWorkspace.mockResolvedValue({
      directory: '/projects/demo/ws_0001',
      workspaceHandle: 'sweep-handle',
      workspaceRevision: 2,
    })
    testState.closeSourcesWorkspace.mockResolvedValue({ ok: true })
    testState.execute.mockResolvedValue({ operationId: 'sweep-op', state: 'running' })
    let finish!: (outcome: { state: string }) => void
    testState.waitForSweepOperation.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const wrapper = shallowMount(ProjectsView, {
      global: { stubs: { SweepBatchBoard: false } },
    })
    try {
      await flushPromises()
      const board = wrapper.getComponent(SweepBatchBoard)
      const run = board.get('.hub-batch-toolbar button')
      expect(run.text()).toBe('Run Pending (1)')
      await board.get('[aria-label="Sweep concurrency"]').setValue('2')
      expect(board.get<HTMLSelectElement>('select').element.value).toBe('2')
      const previousLoads = testState.selectProject.mock.calls.length
      await run.trigger('click')
      await vi.waitFor(() =>
        expect(testState.waitForSweepOperation).toHaveBeenCalledExactlyOnceWith({
          workspaceHandle: 'sweep-handle',
          operationId: 'sweep-op',
        }),
      )
      expect(board.text()).toContain('Stop Queue')
      expect(board.get('.hub-batch-variant [data-tone="running"]').text()).toBe('Running')
      finish({ state: 'succeeded' })
      await vi.waitFor(() =>
        expect(testState.selectProject.mock.calls.length).toBeGreaterThan(previousLoads),
      )
      expect(board.get('.hub-batch-variant [data-tone="succeeded"]').text()).toBe('Done')
      expect(board.get('[role="status"]').text()).toContain('Queue finished · 1 done')
      expect(board.text()).not.toContain('Stop Queue')
      expect(useSweepQueueStore().activeCount).toBe(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps analytics collapsed, compares a chart selection and exports the selected pair', async () => {
    const manifest = await readProjectManagementManifest('/projects/demo')
    if (!manifest) throw new Error('Missing test manifest')
    testState.projectManifestOverride = {
      ...manifest,
      base_design: { ...manifest.base_design, parameters: { 'place.density': 0.5 } },
      workspaces: [
        ...manifest.workspaces,
        ...[2, 3].map((n) => ({
          ...manifest.workspaces[0],
          workspace_id: `ws_000${n}`,
          name: `ws_000${n}`,
          workspace_path: `/projects/demo/ws_000${n}`,
          parameter_patch: { 'place.density': n * 0.3 },
        })),
      ],
    }
    testState.comparisonProjection = {
      status: 'ready',
      data: {
        refresh: { automatic: 'available' },
        workspaceSnapshots: { status: 'unavailable' },
        trend: {
          data: {
            baselineWorkspaceId: 'ws_0001',
            risks: [],
            trendPoints: [],
            regressions: [],
            improvements: [],
            timingClosure: { issues: [], coverage: [], triage: [] },
            workspaces: [1, 2, 3].map((n) => ({
              workspaceId: `ws_000${n}`,
              overallScore: n * 25,
              signoffReadiness: { status: 'unknown' },
              records: [{ metricName: 'sta_setup_wns', value: n * 0.1 - 0.4 }],
            })),
          },
        },
      },
    }
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report')
    const download = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const wrapper = shallowMount(ProjectsView, {
      global: {
        stubs: {
          WorkspaceComparePanel: false,
          PpaParetoChart: false,
          ParameterSensitivityCard: false,
        },
      },
    })
    try {
      await flushPromises()
      await wrapper.get('.hub-tabs button:nth-child(2)').trigger('click')
      const panel = wrapper.getComponent(WorkspaceComparePanel)
      expect(panel.props('projectName')).toBe('demo')
      expect(panel.findComponent(PpaParetoChart).exists()).toBe(false)
      const analysis = panel.get<HTMLDetailsElement>('details')
      analysis.element.open = true
      await analysis.trigger('toggle')
      const chart = panel.getComponent(PpaParetoChart)
      const sensitivity = panel.getComponent(ParameterSensitivityCard)
      expect(chart.text()).toContain(
        'At least two workspaces need metrics for both axes.',
      )
      expect(chart.props('workspaces')[0]).toMatchObject({ isBaseline: true })
      expect(sensitivity.props('workspaces')[2]).toMatchObject({
        id: 'ws_0003',
        setupWnsNs: expect.closeTo(-0.1),
        workspaceParameters: { 'place.density': expect.closeTo(0.9) },
      })
      expect(sensitivity.text()).toContain('Higher → better Setup WNS')
      await sensitivity.get('select').setValue('fmaxMhz')
      expect(sensitivity.find('meter').exists()).toBe(false)
      await chart.get('select').setValue('qor-area')
      chart.vm.$emit('select', 'ws_0003')
      await flushPromises()
      expect(panel.props()).toMatchObject({ a: 'ws_0001', b: 'ws_0003' })
      const button = panel
        .findAll('button')
        .find((item) => item.text() === 'Export Markdown')
      expect(button).toBeDefined()
      await button!.trigger('click')
      expect(download).toHaveBeenCalledOnce()
      expect(download.mock.contexts[0]).toMatchObject({ download: 'demo-comparison.md' })
      const blob = createUrl.mock.calls[0][0] as Blob
      const report = await blob.text()
      expect(report).toContain('**Workspace B** ws\\_0003')
      expect(report).toContain('Pareto-optimal Workspaces (QoR Score vs Die Area)')
      expect(report).toContain('| place.density | 0.5 |')
      expect(panel.get('[role="status"]').text()).toContain('Markdown downloaded')
    } finally {
      wrapper.unmount()
      createUrl.mockRestore()
      download.mockRestore()
    }
  })

  it('opens a linked comparison, reacts to config links, and returns to the originating workspace', async () => {
    const route = reactive(testState.route)
    route.query = {
      projectRoot: '/projects/demo',
      workspaceId: 'ws_0001',
      hubTab: 'analysis',
      analysisView: 'compare',
      compareA: 'ws_baseline',
      compareB: 'ws_0001',
      returnWs: 'ws_0001',
      returnWsPath: '/projects/demo/ws_0001',
    }
    testState.openProject.mockResolvedValue(true)
    const wrapper = shallowMount(ProjectsView)
    await flushPromises()
    try {
      const panel = wrapper.getComponent({ name: 'WorkspaceComparePanel' })
      expect(panel.props()).toMatchObject({ a: 'ws_baseline', b: 'ws_0001' })
      expect(wrapper.get('.hub-return-banner').text()).toContain(
        'Editing from Workspace ws_0001',
      )
      route.query = { ...route.query, hubTab: 'config', configView: 'sources' }
      await flushPromises()
      expect(wrapper.findComponent({ name: 'WorkspaceComparePanel' }).exists()).toBe(
        false,
      )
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
    const wrapper = shallowMount(ProjectsView)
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
      await tabs[3]!.trigger('click')
      expect(tabs[3]!.attributes('aria-pressed')).toBe('true')
      await tabs[2]!.trigger('click')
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

  it('exposes the field names used by Quick Start project creation', async () => {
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
    const inconsistentReport = {
      doctor: 'project' as const,
      status: 'failed' as const,
      projectRoot: '/projects/demo',
      checked: 2,
      inconsistent: 1,
      findings: [
        {
          check: 'missing-directory' as const,
          status: 'fail' as const,
          workspace_id: 'ws_0002',
          workspace: '/projects/demo/ws_0002',
          detail: 'workspace directory does not exist',
        },
      ],
    }

    it('checks a backend project explicitly without scanning hidden workspaces on load', async () => {
      vi.mocked(checkProjectConsistency).mockResolvedValue(inconsistentReport)

      const wrapper = shallowMount(ProjectsView)
      await flushPromises()

      expect(checkProjectConsistency).not.toHaveBeenCalled()
      await wrapper.get('button[aria-label="More actions for demo"]').trigger('click')
      await wrapper
        .findAll('.row-action-menu-item')
        .find((item) => item.text() === 'Check project')!
        .trigger('click')
      await flushPromises()

      expect(checkProjectConsistency).toHaveBeenCalledWith('/projects/demo')
      expect(useProjectConsistencyStore().inconsistentProjects).toHaveLength(1)
      expect(
        wrapper.findComponent({ name: 'ProjectConsistencyRepairStrip' }).exists(),
      ).toBe(true)
    })

    it('refreshes the displayed project data after a repair', async () => {
      vi.mocked(checkProjectConsistency).mockResolvedValue(inconsistentReport)
      const wrapper = shallowMount(ProjectsView)
      await flushPromises()
      await useProjectConsistencyStore().check('/projects/demo')
      await flushPromises()
      vi.mocked(readProjectManagementManifest).mockClear()

      wrapper
        .findComponent({ name: 'ProjectConsistencyRepairStrip' })
        .vm.$emit('repaired', '/projects/demo')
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

      shallowMount(ProjectsView)
      await flushPromises()

      expect(checkProjectConsistency).not.toHaveBeenCalled()
    })

    it('stays silent when the runtime does not support the consistency check', async () => {
      vi.mocked(checkProjectConsistency).mockRejectedValue(
        new Error('unknown method: project.doctor.check'),
      )

      shallowMount(ProjectsView)
      await flushPromises()

      expect(useProjectConsistencyStore().inconsistentProjects).toHaveLength(0)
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
      const wrapper = shallowMount(ProjectsView)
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
      expect((popoverRow(wrapper, 'place').element as HTMLButtonElement).disabled).toBe(
        true,
      )
      expect(
        (popoverRow(wrapper, 'Floorplan').element as HTMLButtonElement).disabled,
      ).toBe(true)
      // A def-only row has no origin verilog for the new workspace.
      const ctsRow = popoverRow(wrapper, 'CTS')
      expect((ctsRow.element as HTMLButtonElement).disabled).toBe(true)
      expect(ctsRow.find('.popover-step-add').exists()).toBe(false)

      const routeRow = popoverRow(wrapper, 'route')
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
  })
})
