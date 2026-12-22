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
}))

vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: {
    pickLocalRtl: mocks.pick,
    inspectLocalRtl: mocks.inspect,
    createProjectFromIntake: mocks.create,
  },
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ openProject: mocks.openProject, showToast: mocks.showToast }),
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
    mocks.pick
      .mockResolvedValueOnce({ canceled: false, paths: ['/rtl/gcd.v'] })
      .mockResolvedValue({ canceled: false, paths: ['/projects'] })
    mocks.inspect.mockImplementation(({ runVerification, topModule, mpcContract }) => ({
      files: rtlFiles,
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
})
