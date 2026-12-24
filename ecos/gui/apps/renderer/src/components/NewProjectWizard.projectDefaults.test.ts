// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createProjectManifestDraft, type DesktopApi } from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NewProjectWizard from './NewProjectWizard.vue'

const desktopMocks = vi.hoisted(() => ({
  readManifest: vi.fn<NonNullable<DesktopApi['projectManagement']>['readManifest']>(),
  discover: vi.fn<DesktopApi['workspace']['discoverHdlModules']>(),
  exists: vi.fn<DesktopApi['workspace']['pathExists']>(),
}))

vi.mock('@/composables/usePdkManager', () => ({
  usePdkManager: () => ({
    importedPdks: { value: [] },
    loadPdks: vi.fn(),
  }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ showToast: vi.fn() }),
}))
vi.mock('@/utils/projectHistory', () => ({ loadProjectHistory: async () => [] }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    projectManagement: { readManifest: desktopMocks.readManifest },
    workspaceCreationModel: {
      get: async () => ({
        discovery: {
          flowDefinitions: [{ flowId: 'rtl2gds', stepIds: ['Synthesis', 'Harden'] }],
        },
        parameters: [],
        pdkInstallations: [],
      }),
    },
    workspace: {
      discoverHdlModules: desktopMocks.discover,
      pathExists: desktopMocks.exists,
    },
  }),
}))

afterEach(() => {
  vi.clearAllMocks()
})

describe('new workspace from persisted project design defaults', () => {
  it.each(['rtl', 'filelist'] as const)(
    'retains top-module discovery after a workspace was created from %s',
    async (mode) => {
      const root = '/projects/top'
      const frozenFilelist = `${root}/ws_0001/origin/${mode === 'rtl' ? 'filelist' : 'sources.f'}`
      desktopMocks.readManifest.mockResolvedValue({
        ...createProjectManifestDraft({ rootPath: root, name: 'top', designName: 'top' }),
        base_design: {
          top_module: 'top',
          clock: 'clk',
          parameters: { utilization: 0.47, margin: 6 },
          rtl_list: mode === 'rtl' ? ['rtl/top.v', 'rtl/helper.v'] : ['rtl/sources.f'],
          filelist: frozenFilelist,
        },
      })
      desktopMocks.discover.mockResolvedValue({
        status: 'complete',
        candidates: ['top', 'helper'],
        suggested: 'top',
      })
      desktopMocks.exists.mockResolvedValue(true)
      const wrapper = mount(NewProjectWizard, {
        props: {
          initialConfig: {
            directory: `${root}/ws_0002`,
            managedWorkspaceRoot: root,
            lockProjectContext: true,
            lockWorkspaceDirectory: true,
            project_context: {
              mode: 'select',
              project_name: 'top',
              project_root: root,
              project_json_path: `${root}/project.json`,
            },
          },
        },
        global: {
          stubs: {
            RtlImportStep: true,
            PdkResourcePickerDialog: true,
            TopModuleField: true,
          },
        },
      })
      try {
        const wizard = wrapper.vm as unknown as {
          lockWorkspaceDirectory: boolean
          workspaceName: string
          workspaceLocation: string
          currentStep: number
          isLoadingProjectManifest: boolean
          topModuleDiscovery: { status: string; candidates: string[]; suggested: string }
          config: { parameters: { top_module: string } }
          refreshTopModuleDiscovery(): Promise<void>
        }
        await vi.waitFor(() => expect(wizard.isLoadingProjectManifest).toBe(false))
        expect(wizard.lockWorkspaceDirectory).toBe(false)
        wizard.workspaceName = 'ws_custom'
        expect(wizard.workspaceLocation).toBe(root + '/ws_custom')
        wizard.currentStep = 2
        await flushPromises()
        await wizard.refreshTopModuleDiscovery()

        expect(wizard.config.parameters).toMatchObject({ utilization: 0.47, margin: 6 })
        expect(wizard.config.parameters.top_module).toBe('top')
        expect(wizard.topModuleDiscovery).toMatchObject({
          status: 'complete',
          candidates: ['top', 'helper'],
          suggested: 'top',
        })
        expect(desktopMocks.discover).toHaveBeenLastCalledWith(
          expect.objectContaining({
            filelistPath: frozenFilelist,
            manifestTopModule: 'top',
          }),
        )
        desktopMocks.discover.mockResolvedValue({
          status: 'complete',
          candidates: [],
          suggested: '',
        })
        await wizard.refreshTopModuleDiscovery()
        expect(wizard.config.parameters.top_module).toBe('top')
        expect(wizard.topModuleDiscovery.candidates).toEqual(['top'])
      } finally {
        wrapper.unmount()
      }
    },
  )
})
