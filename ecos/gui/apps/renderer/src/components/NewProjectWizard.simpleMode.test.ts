// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import NewProjectWizard from './NewProjectWizard.vue'

const mocks = vi.hoisted(() => ({
  pick: vi.fn(),
  inspect: vi.fn(),
  create: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
  runAllFlow: vi.fn(),
  showToast: vi.fn(),
  readManifest: vi.fn(),
  discoverProject: vi.fn(),
  currentProject: {
    value: undefined as { path: string; designTool?: string } | undefined,
  },
}))

vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: {
    pickLocalRtl: mocks.pick,
    inspectLocalRtl: mocks.inspect,
    createProjectFromIntake: mocks.create,
  },
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: mocks.currentProject,
    openProject: mocks.openProject,
    showToast: mocks.showToast,
  }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ runAllFlow: mocks.runAllFlow }),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock('@/composables/usePdkManager', () => ({
  usePdkManager: () => ({
    importedPdks: { value: [] },
    loadPdks: vi.fn(),
  }),
}))
vi.mock('@/utils/projectHistory', () => ({ loadProjectHistory: async () => [] }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    projectManagement: {
      readManifest: mocks.readManifest,
      discoverProject: mocks.discoverProject,
    },
    workspaceCreationModel: {
      get: async () => ({
        discovery: {
          flowDefinitions: [{ flowId: 'rtl2gds', stepIds: ['Synthesis', 'Harden'] }],
        },
        parameters: [],
        pdkInstallations: [],
      }),
      validate: async () => ({ availability: 'unavailable', issues: [] }),
    },
    workspace: {
      discoverHdlModules: vi.fn(async () => ({
        candidates: [],
        status: 'complete',
        suggested: '',
      })),
      pathExists: vi.fn(async () => true),
    },
  }),
}))

enableAutoUnmount(afterEach)

const rtlFiles = [
  {
    path: 'gcd.v',
    content: 'module gcd(input clk, input a, output y); assign y = a; endmodule',
  },
]

describe('NewProjectWizard simple mode integration', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.currentProject.value = undefined
    mocks.readManifest.mockResolvedValue(null)
    mocks.discoverProject.mockResolvedValue(null)
    mocks.pick
      .mockResolvedValueOnce({ canceled: false, paths: ['/rtl/gcd.v'] })
      .mockResolvedValue({ canceled: false, paths: ['/projects'] })
    mocks.inspect.mockImplementation(({ runVerification, topModule, mpcContract }) => ({
      files: rtlFiles.map((file) => ({
        path: '/projects/gcd/rtl/' + file.path,
        relativePath: 'rtl/' + file.path,
        sizeBytes: file.content.length,
        testbench: false,
      })),
      report: buildPhasedIntakeReport({
        files: rtlFiles,
        topModule,
        mpcContract,
        fastcheck: runVerification
          ? { available: false, executed: false, passed: false }
          : null,
      }),
    }))
    mocks.create.mockResolvedValue({ projectPath: '/projects/gcd', workspaceId: 'main' })
    mocks.openProject.mockResolvedValue(true)
    mocks.runAllFlow.mockResolvedValue({ operationId: 'op-gcd', state: 'queued' })
  })

  it('defaults to custom wizard while offering 1-click toggle to simple mode and back', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { designTool: 'backend' } },
      global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="wizard-mode-switcher"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="workspace-wizard-continue"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="simple-rtl-intake"]').exists()).toBe(false)

    await wrapper.get('[data-testid="wizard-mode-simple"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="simple-rtl-intake"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="workspace-wizard-continue"]').exists()).toBe(false)

    await wrapper.get('[data-testid="simple-switch-custom"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="simple-rtl-intake"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="workspace-wizard-continue"]').exists()).toBe(true)
  })

  it('completes end-to-end select RTL -> auto-create -> auto-run backend from simple mode', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { designTool: 'backend' }, initialMode: 'simple' },
      global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
    })
    await flushPromises()

    await wrapper.get('[data-testid="simple-pick-files"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="simple-summary-badges"]').text()).toContain('gcd')

    await wrapper.get('[data-testid="simple-create-and-run"]').trigger('click')
    await flushPromises()

    expect(mocks.create).toHaveBeenCalledWith({
      projectName: 'gcd',
      targetDirectory: '/projects',
      importMode: 'reference',
      sourcePaths: ['/rtl/gcd.v'],
      topModule: 'gcd',
      noClock: false,
      clockPort: 'clk',
      frequencyMhz: 100,
      mpcContract: 'generic',
    })
    expect(mocks.openProject).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/projects/gcd/main', name: 'gcd · main' }),
      { projectContext: { projectRoot: '/projects/gcd', projectName: 'gcd' } },
    )
    expect(mocks.push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: { projectRoot: '/projects/gcd', workspaceId: 'main', projectName: 'gcd' },
    })
    expect(mocks.runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it.each([
    { standaloneWorkspace: true },
    { lockProjectContext: true, directory: '/projects/gcd/ws_0002' },
    { reconfigureWorkspace: true, directory: '/projects/gcd/ws_0001' },
    { source_context: { workspaceId: 'ws_0001', step: 'place' } },
  ])(
    'hides simple mode switcher for constrained wizard flows (%j)',
    async (initialConfig) => {
      const wrapper = mount(NewProjectWizard, {
        props: { initialConfig, initialMode: 'simple' },
        global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
      })
      await flushPromises()

      expect(wrapper.find('[data-testid="wizard-mode-switcher"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="simple-rtl-intake"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="workspace-wizard-continue"]').exists()).toBe(
        true,
      )
    },
  )

  it('reuses the current project RTL automatically in simple mode and creates a workspace without picking files or target', async () => {
    mocks.readManifest.mockResolvedValue({
      version: 1,
      project_id: 'npc',
      name: 'NPC',
      design_name: 'gcd',
      root_path: '/projects/npc',
      project_type: 'backend',
      base_design: {
        rtl_list: ['rtl/gcd.v'],
        top_module: 'gcd',
        clock: 'clk',
        parameters: { frequency_max: 120 },
      },
      workspaces: [{ workspace_id: 'ws_0001', workspace_path: '/projects/npc/ws_0001' }],
    })
    mocks.create.mockResolvedValue({
      projectPath: '/projects/npc',
      workspaceId: 'ws_0002',
    })

    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          designTool: 'backend',
          directory: '/projects/npc/ws_0002',
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: '/projects/npc',
          project_context: {
            mode: 'select',
            project_name: 'NPC',
            project_root: '/projects/npc',
            project_json_path: '/projects/npc/project.json',
            project_id: 'npc',
          },
        },
      },
      global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
    })
    await flushPromises()

    await wrapper.get('[data-testid="wizard-mode-simple"]').trigger('click')
    await flushPromises()

    expect(mocks.pick).not.toHaveBeenCalled()
    expect(mocks.inspect).toHaveBeenCalledWith(
      expect.objectContaining({
        projectRoot: '/projects/npc',
        sourcePaths: [],
        runVerification: false,
      }),
    )
    expect(mocks.inspect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        projectRoot: '/projects/npc',
        sourcePaths: [],
        topModule: 'gcd',
        targetFrequencyMhz: 120,
        runVerification: true,
      }),
    )
    expect(wrapper.get('[data-testid="simple-project-rtl-banner"]').text()).toContain(
      'NPC',
    )
    expect(wrapper.get('[data-testid="simple-summary-badges"]').text()).toContain(
      'ws_0002',
    )
    expect(wrapper.get('[data-testid="simple-create-and-run"]').text()).toContain(
      'Create workspace and run backend',
    )

    await wrapper.get('[data-testid="simple-create-and-run"]').trigger('click')
    await flushPromises()

    expect(mocks.pick).not.toHaveBeenCalled()
    expect(mocks.create).toHaveBeenCalledWith({
      projectName: 'NPC',
      targetDirectory: '/projects/npc',
      existingProjectRoot: '/projects/npc',
      workspaceId: 'ws_0002',
      importMode: 'reference',
      sourcePaths: [],
      topModule: 'gcd',
      noClock: false,
      clockPort: 'clk',
      frequencyMhz: 120,
      mpcContract: 'generic',
    })
    expect(mocks.openProject).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/projects/npc/ws_0002', name: 'NPC · ws_0002' }),
      { projectContext: { projectRoot: '/projects/npc', projectName: 'NPC' } },
    )
    expect(mocks.runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
  })

  it('allows switching from reused project RTL to external RTL and restoring project RTL', async () => {
    mocks.readManifest.mockResolvedValue({
      version: 1,
      project_id: 'npc',
      name: 'NPC',
      design_name: 'gcd',
      root_path: '/projects/npc',
      project_type: 'backend',
      base_design: { rtl_list: ['rtl/gcd.v'] },
      workspaces: [],
    })

    const wrapper = mount(NewProjectWizard, {
      props: {
        initialMode: 'simple',
        initialConfig: {
          designTool: 'backend',
          managedWorkspaceRoot: '/projects/npc',
          project_context: {
            mode: 'select',
            project_name: 'NPC',
            project_root: '/projects/npc',
            project_json_path: '/projects/npc/project.json',
          },
        },
      },
      global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="simple-project-rtl-banner"]').exists()).toBe(true)

    await wrapper.get('[data-testid="simple-pick-files"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="simple-project-rtl-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="simple-reuse-project-rtl"]').exists()).toBe(true)
    expect(mocks.inspect).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourcePaths: ['/rtl/gcd.v'], runVerification: true }),
    )

    await wrapper.get('[data-testid="simple-reuse-project-rtl"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="simple-project-rtl-banner"]').exists()).toBe(true)
    expect(mocks.inspect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        projectRoot: '/projects/npc',
        sourcePaths: [],
        runVerification: true,
      }),
    )
  })

  it('reuses the active workspace project RTL when opening New Workspace without initialConfig', async () => {
    mocks.currentProject.value = { path: '/projects/npc/ws_0001', designTool: 'backend' }
    mocks.discoverProject.mockResolvedValue({
      version: 1,
      project_id: 'npc',
      name: 'NPC',
      design_name: 'gcd',
      root_path: '/projects/npc',
      project_type: 'backend',
      base_design: { rtl_list: ['rtl/gcd.v'], top_module: 'gcd', clock: 'clk' },
      workspaces: [{ workspace_id: 'ws_0001', workspace_path: '/projects/npc/ws_0001' }],
    })

    const wrapper = mount(NewProjectWizard, {
      props: { initialMode: 'simple' },
      global: { stubs: { RtlImportStep: true, PdkResourcePickerDialog: true } },
    })
    await flushPromises()

    expect(mocks.discoverProject).toHaveBeenCalledWith('/projects/npc/ws_0001')
    expect(mocks.inspect).toHaveBeenCalledWith(
      expect.objectContaining({ projectRoot: '/projects/npc', sourcePaths: [] }),
    )
    expect(wrapper.get('[data-testid="simple-summary-badges"]').text()).toContain(
      'ws_0002',
    )
  })
})
