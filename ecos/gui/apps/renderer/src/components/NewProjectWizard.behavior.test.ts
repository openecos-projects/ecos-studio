// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import {
  createProjectManifestDraft,
  type EccWorkspaceCreateValidationResult,
  type ProjectEccPdkConfigReadResult,
  type ProjectManifest,
} from '@ecos-studio/shared'
import type { Project } from '@/types'
import type { WorkspaceWizardInitialConfig } from '@/utils/workspaceNavigation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NewProjectWizard from './NewProjectWizard.vue'
import WorkspaceWizard from './WorkspaceWizard.vue'
import FrontendProjectWizard from './FrontendProjectWizard.vue'
import PdkResourcePickerDialog from './PdkResourcePickerDialog.vue'
import RtlImportStep from './RtlImportStep.vue'

const wizardMocks = vi.hoisted(() => {
  // Mirrors the live ECC rtl2gds discovery payload
  // (ecc chipcompiler/engine/workspace_spec.py describe_workspace_spec).
  const rtl2gdsStepIds = [
    'synthesis',
    'lec',
    'pre_floorplan',
    'macro_placement',
    'post_floorplan',
    'placement',
    'cts',
    'legalization',
    'timing_optimization',
    'routing',
    'filler',
    'rcx',
    'sta',
    'power_analysis',
    'lvs',
    'post_route_lec',
    'drc',
    'harden',
  ]
  const defaultWorkspaceCreationModel = () => ({
    controls: {
      flowBoundaries: true,
      manualPdkFiles: true,
      mpc: true,
      pdkVersion: true,
    },
    discovery: {
      workspaceExecutionConfig: true,
      flowDefinitions: [
        {
          flowId: 'rtl2gds',
          stepIds: rtl2gdsStepIds,
          skippableStepIds: ['lec', 'timing_optimization', 'post_route_lec'],
          defaultSkippedStepIds: ['lec'],
        },
      ],
    },
    parameters: [
      {
        definition: { id: 'sta.max_parallel_corners', default: 1, range: [1, 13] },
        state: 'defaulted',
        source: 'catalogDefault',
        value: 1,
      },
    ],
    pdkInstallations: [],
  })
  return {
    defaultWorkspaceCreationModel,
    importedPdks: { value: [] as Array<Record<string, unknown>> },
    loadPdks: vi.fn(async () => undefined),
    importPdk: vi.fn(),
    importPdkByPath: vi.fn(),
    removePdk: vi.fn(),
    validatePdk: vi.fn(),
    locatePdk: vi.fn(),
    showToast: vi.fn(),
    loadProjectHistory: vi.fn<() => Promise<Project[]>>(async () => []),
    readProjectManagementManifest: vi.fn<() => Promise<ProjectManifest | null>>(
      async () => null,
    ),
    resolveBinding: vi.fn(),
    readProjectEccPdkConfig: vi.fn<() => Promise<ProjectEccPdkConfigReadResult>>(
      async () => ({
        exists: false,
        pdkName: '',
        pdkRoot: '',
        externalPaths: [],
        overrides: {},
      }),
    ),
    writeProjectEccPdkConfig: vi.fn(),
    scanPdkDirectory: vi.fn(),
    pickFiles: vi.fn(),
    pathForDroppedFile: vi.fn(),
    pickDirectory: vi.fn(),
    discoverHdlModules: vi.fn(async (request: { rtlPaths?: string[] }) => {
      if (request.rtlPaths?.includes('/rtl/empty.v')) {
        return { candidates: [], status: 'complete', suggested: '' }
      }
      return {
        candidates: ['gcd_top', 'child'],
        status: 'complete',
        suggested: 'gcd_top',
      }
    }),
    getWorkspaceCreationModel: vi.fn(async () => defaultWorkspaceCreationModel()),
    pathExists: vi.fn(async () => true),
    validateWorkspaceCreate: vi.fn(
      async (): Promise<EccWorkspaceCreateValidationResult> => ({
        availability: 'unavailable',
        issues: [],
      }),
    ),
  }
})

vi.mock('../composables/usePdkManager', () => ({
  usePdkManager: () => wizardMocks,
}))

vi.mock('../composables/useWorkspace', () => ({
  useWorkspace: () => ({ showToast: wizardMocks.showToast }),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    pdkInventory: { resolveBinding: wizardMocks.resolveBinding },
    projectEccConfig: {
      read: wizardMocks.readProjectEccPdkConfig,
      write: wizardMocks.writeProjectEccPdkConfig,
    },
    dialog: {
      pickFiles: wizardMocks.pickFiles,
      pathForDroppedFile: wizardMocks.pathForDroppedFile,
      pickDirectory: wizardMocks.pickDirectory,
    },
    workspaceCreationModel: {
      get: wizardMocks.getWorkspaceCreationModel,
      validate: wizardMocks.validateWorkspaceCreate,
    },
    workspace: {
      scanPdkDirectory: wizardMocks.scanPdkDirectory,
      discoverHdlModules: wizardMocks.discoverHdlModules,
      pathExists: wizardMocks.pathExists,
    },
  }),
}))

vi.mock('@/utils/projectHistory', () => ({
  loadProjectHistory: wizardMocks.loadProjectHistory,
}))

vi.mock('@/utils/projectManagementRead', () => ({
  readProjectManagementManifest: wizardMocks.readProjectManagementManifest,
}))

vi.mock('@/api/frontendCatalog', () => ({
  listFrontendCatalogApi: vi.fn(async () => ({
    response: 'success',
    data: {
      version: 1,
      defaults: { core_id: '', soc_harness_id: '', toolchain_id: '', test_suite_id: '' },
      cores: [],
      soc_harnesses: [],
      toolchains: [],
      test_suites: [],
    },
  })),
  validateFrontendConfigApi: vi.fn(),
}))

const primevueStubs = {
  Select: {
    props: ['modelValue', 'options', 'placeholder', 'ariaLabel', 'filter'],
    inheritAttrs: false,
    template: `<div role="combobox" :aria-label="ariaLabel || $attrs['aria-label']">{{
      modelValue || placeholder || ''
    }}</div>`,
  },
}

describe('NewProjectWizard behavior', () => {
  it.each([true, false])(
    'preserves execution mode %s across Flow Setup edits and submission',
    async (mode) => {
      const wrapper = mount(NewProjectWizard, {
        props: {
          initialConfig: {
            standaloneWorkspace: true,
            rtl_list: ['/rtl/gcd.v'],
            parameters: { design: 'gcd', clock: 'clk' },
            flow_config: {
              start_step: 'Synthesis',
              end_step: 'Harden',
              steps: [],
              step_subprocess: mode,
            },
          },
        },
        global: {
          stubs: {
            DesignFileTransfer: true,
            PdkResourcePickerDialog: true,
            ...primevueStubs,
          },
        },
      })
      await flushPromises()
      const wizard = wrapper.vm as unknown as {
        currentStep: number
        steps: unknown[]
        config: {
          flow_config: { step_subprocess?: boolean }
          parameters: Record<string, unknown>
        }
      }
      wizard.currentStep = 4
      await flushPromises()
      const control = wrapper.get('#workspace-step-execution')
      expect((control.element as HTMLSelectElement).value).toBe(String(mode))
      expect(wizard.config.flow_config.step_subprocess).toBe(mode)
      await control.setValue(String(!mode))
      await wrapper.get('[data-flow-step-card="post_floorplan"] button').trigger('click')
      expect(wizard.config.flow_config.step_subprocess).toBe(!mode)
      expect(wizard.config.parameters).not.toHaveProperty('step_subprocess')
      wizard.currentStep = wizard.steps.length
      await flushPromises()
      const submit = wrapper
        .findAll('button')
        .find((button) => button.text() === 'Create Workspace')
      expect(submit?.attributes('disabled')).toBeUndefined()
      await submit?.trigger('click')
      expect(wrapper.emitted('create')).toEqual([
        [
          expect.objectContaining({
            flow_config: expect.objectContaining({ step_subprocess: !mode }),
          }),
        ],
      ])
      wrapper.unmount()
    },
  )

  it('inherits execution mode on derivation until the user chooses an override', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          source_context: {
            workspaceId: 'source',
            workspacePath: '/work/source',
            step: 'route',
            startStep: 'filler',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      config: { flow_config: { step_subprocess?: boolean } }
    }
    wizard.currentStep = 4
    await flushPromises()
    expect(wizard.config.flow_config).not.toHaveProperty('step_subprocess')
    const control = wrapper.get('#workspace-step-execution')
    expect(control.text()).toContain('Inherit source workspace')
    await control.setValue('false')
    expect(wizard.config.flow_config.step_subprocess).toBe(false)
    wrapper.unmount()
  })

  it('omits execution options when ECC does not advertise support', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.workspaceExecutionConfig = false
    wizardMocks.getWorkspaceCreationModel.mockResolvedValueOnce(model)
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      config: { flow_config: { step_subprocess?: boolean } }
    }
    wizard.currentStep = 4
    await flushPromises()
    expect(wrapper.get('#workspace-step-execution').attributes('disabled')).toBeDefined()
    expect(wizard.config.flow_config).not.toHaveProperty('step_subprocess')
    wrapper.unmount()
  })

  it('accepts the preselected Quick Start GCD RTL on Import RTL', async () => {
    const projectContext = {
      mode: 'select' as const,
      project_name: 'gcd',
      project_root: '/projects/gcd',
      project_json_path: '/projects/gcd/project.json',
    }
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          project_context: projectContext,
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    wrapper.unmount()
    const quickStartWizard = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          rtl_list: ['/resources/gcd/gcd.v'],
          flow_config: { start_step: 'synthesis', end_step: 'harden', steps: [] },
          project_context: projectContext,
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = quickStartWizard.vm as unknown as { currentStep: number }
    wizard.currentStep = 2
    await flushPromises()

    expect(quickStartWizard.text()).toContain('/resources/gcd/gcd.v')
    const continueButton = quickStartWizard
      .findAll('button')
      .find((button) => button.text() === 'Continue')
    expect(continueButton?.attributes('disabled')).toBeUndefined()
    quickStartWizard.unmount()
  })

  it('maximizes and restores the wizard without losing its current step', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as { currentStep: number }
    wizard.currentStep = 6
    await flushPromises()
    await wrapper.find('button[aria-label="Maximize window"]').trigger('click')
    expect(wrapper.find('.new-workspace-wizard-panel').classes()).toContain('max-w-none')
    expect(wrapper.find('.new-workspace-wizard-overlay').classes()).toContain('p-0')
    expect(wizard.currentStep).toBe(6)
    await wrapper.find('button[aria-label="Restore window"]').trigger('click')
    expect(wrapper.find('.new-workspace-wizard-panel').classes()).not.toContain(
      'max-w-none',
    )
    expect(wizard.currentStep).toBe(6)
    wrapper.unmount()
  })

  it('offers ecc.toml external paths and their files in the Manual resource picker', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:ready',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/tech.lef',
          cellLefs: ['/pdks/ics55/cell.lef'],
          liberty: ['/pdks/ics55/cell.lib'],
        },
      },
    ]
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/pdks/ics55',
      externalPaths: ['/macros/sram'],
      overrides: {},
    })
    wizardMocks.scanPdkDirectory.mockReset()
    wizardMocks.scanPdkDirectory.mockImplementation(async (path: string) => ({
      canonicalPath: path,
      detectedFiles: {
        directories: [],
        files: path === '/macros/sram' ? ['sram.lib'] : ['cell.lib'],
      },
    }))
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { directory: '/projects/demo/ws_0001' } },
      global: { stubs: { DesignFileTransfer: true, ...primevueStubs } },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      pdkConfigMode: 'default' | 'manual'
      activePdkWizardStep: 'tech_lef' | 'cell_lef' | 'liberty'
      pdkSelections: Record<'tech_lef' | 'cell_lef' | 'liberty', string[]>
    }
    wizard.currentStep = 6
    await flushPromises()
    wizard.pdkConfigMode = 'manual'
    wizard.activePdkWizardStep = 'liberty'
    await flushPromises()
    await wrapper.find('button[title="Update selection"]').trigger('click')
    await flushPromises()
    const picker = wrapper.findComponent(PdkResourcePickerDialog)
    expect(picker.exists()).toBe(true)
    await picker.find('button[title="/macros/sram"]').trigger('click')
    expect(picker.text()).toContain('/macros/sram')
    expect(picker.text()).toContain('sram.lib')
    await picker.find('button[title*="sram.lib"]').trigger('click')
    await picker.find('button[title="Add to selection"]').trigger('click')
    await picker
      .findAll('button')
      .find((button) => button.text() === 'Save')!
      .trigger('click')
    expect(wizard.pdkSelections.liberty).toContain('/macros/sram/sram.lib')
    wrapper.unmount()
  })

  it('ignores an older project ecc.toml read after switching projects', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:ready',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/tech.lef',
          cellLefs: ['/pdks/ics55/cell.lef'],
          liberty: ['/pdks/ics55/cell.lib'],
        },
      },
    ]
    let resolveOld!: (result: ProjectEccPdkConfigReadResult) => void
    wizardMocks.readProjectEccPdkConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/pdks/ics55',
      externalPaths: [],
      overrides: { tech: 'new/tech.lef' },
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { directory: '/projects/old/ws_0001' } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      projectContext: { project_root: string; project_name: string }
    }
    wizard.currentStep = 6
    await flushPromises()
    expect(wizardMocks.readProjectEccPdkConfig).toHaveBeenCalledWith('/projects/old')
    wizard.projectContext.project_root = '/projects/new'
    wizard.projectContext.project_name = 'new'
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55/new/tech.lef')
    resolveOld({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/pdks/ics55',
      externalPaths: [],
      overrides: { tech: 'old/tech.lef' },
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('/pdks/ics55/old/tech.lef')
    expect(wrapper.text()).toContain('/pdks/ics55/new/tech.lef')
    wrapper.unmount()
  })

  it('clears external PDK paths when switching to another project', async () => {
    wizardMocks.readProjectEccPdkConfig.mockResolvedValue({
      exists: false,
      pdkName: '',
      pdkRoot: '',
      externalPaths: [],
      overrides: {},
    })
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/old/ws_0001',
          pdk_external_paths: ['/old/macros'],
          project_context: {
            mode: 'select',
            project_name: 'old',
            project_root: '/projects/old',
            project_json_path: '/projects/old/project.json',
          },
        },
      },
      global: { stubs: { DesignFileTransfer: true, ...primevueStubs } },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      externalPdkPaths: string[]
      projectContext: { project_root: string }
    }
    wizard.currentStep = 6
    await flushPromises()
    expect(wizard.externalPdkPaths).toEqual(['/old/macros'])

    wizard.projectContext.project_root = '/projects/new'
    await flushPromises()
    expect(wizard.externalPdkPaths).toEqual([])
    wrapper.unmount()
  })

  it('reports external PDK persistence failures except for missing new project roots', async () => {
    wizardMocks.writeProjectEccPdkConfig.mockRejectedValueOnce(
      new Error('external PDK path does not exist: /missing/macros'),
    )
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: { stubs: { DesignFileTransfer: true, ...primevueStubs } },
    })
    const wizard = wrapper.vm as unknown as {
      persistExternalPdkPaths(
        projectRoot: string,
        externalPaths: string[],
        pdkRoot: string,
      ): Promise<void>
    }
    await wizard.persistExternalPdkPaths('/projects/demo', ['/missing/macros'], '')
    expect(wizardMocks.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        summary: 'External PDK Update Failed',
      }),
    )
    wrapper.unmount()
  })

  it('shows the selected PDK root and ECC default files without a project override', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:default',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/prtech/tech.lef',
          cellLefs: ['/pdks/ics55/lef/cell.lef'],
          liberty: ['/pdks/ics55/lib/cell.lib'],
        },
      },
    ]
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          pdk_installation_id: 'pdk:ics55:default',
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      ensurePdksLoaded(): Promise<void>
      canProceed: boolean
      config: { pdk_effective_resources?: unknown }
    }
    await wizard.ensurePdksLoaded()
    wizard.currentStep = 6
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55')
    expect(wrapper.text()).toContain('/pdks/ics55/prtech/tech.lef')
    expect(wrapper.text()).toContain('3 selected')
    expect(wrapper.text()).toContain('No external PDK paths declared.')
    expect(wizard.canProceed).toBe(true)
    expect(wizard.config.pdk_effective_resources).toBeUndefined()
    wrapper.unmount()
  })

  it('matches a declared PDK root symlink to the installed canonical root', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:canonical',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/tech.lef',
          cellLefs: ['/pdks/ics55/cell.lef'],
          liberty: ['/pdks/ics55/cell.lib'],
        },
      },
    ]
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/link/pdk',
      externalPaths: [],
      overrides: {},
    })
    wizardMocks.scanPdkDirectory.mockResolvedValueOnce({ canonicalPath: '/pdks/ics55' })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { directory: '/projects/demo/ws_0001' } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      selectedPdkId: string
      canProceed: boolean
    }
    wizard.currentStep = 6
    await flushPromises()
    expect(wizard.selectedPdkId).toBe('pdk:ics55:canonical')
    expect(wrapper.text()).toContain('/link/pdk')
    expect(wizard.canProceed).toBe(true)
    wrapper.unmount()
  })

  it('resolves a relative declared PDK root against the project root', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:relative',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/tech.lef',
          cellLefs: ['/pdks/ics55/cell.lef'],
          liberty: ['/pdks/ics55/cell.lib'],
        },
      },
    ]
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '../pdks/ics55',
      externalPaths: [],
      overrides: {},
    })
    wizardMocks.scanPdkDirectory.mockImplementationOnce(async (path: string) => {
      expect(path).toBe('/projects/pdks/ics55')
      return { canonicalPath: '/pdks/ics55' }
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { directory: '/projects/demo/ws_0001' } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      pdkOptions: Array<{ id: string; path: string }>
      selectedPdkId: string
      canProceed: boolean
    }
    wizard.currentStep = 6
    await flushPromises()
    expect(wizardMocks.readProjectEccPdkConfig).toHaveBeenCalled()
    expect(wizardMocks.scanPdkDirectory).toHaveBeenCalled()
    expect(wizard.pdkOptions).toHaveLength(1)
    expect(wizard.selectedPdkId).toBe('pdk:ics55:relative')
    expect(wizard.canProceed).toBe(true)
    wrapper.unmount()
  })

  it('shows effective defaults and project paths across configuration modes', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:local',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/default/tech.lef',
          cellLefs: ['/pdks/ics55/default/cell.lef'],
          liberty: ['/pdks/ics55/default/cell.lib'],
        },
      },
    ]
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/pdks/ics55',
      externalPaths: ['/macros/sram'],
      overrides: { tech: 'custom/tech.lef', libs: ['/macros/sram/sram.lib'] },
    })
    wizardMocks.scanPdkDirectory.mockResolvedValueOnce({
      canonicalPath: '/macros/sram',
      detectedFiles: { directories: [], files: [] },
    })
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/demo/ws_0001',
          pdk_external_paths: ['/macros/stale'],
          project_context: {
            mode: 'select',
            project_id: 'proj_demo',
            project_name: 'demo',
            project_root: '/projects/demo',
            project_json_path: '/projects/demo/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      pdkConfigMode: 'default' | 'manual'
      selectedPdkId: string
      config: {
        pdk_effective_resources?: {
          tech_lef: string[]
          cell_lef: string[]
          liberty: string[]
        }
      }
      updatePdkResourceSelection(files: string[]): void
    }
    wizard.currentStep = 6
    await flushPromises()
    expect(wizard.selectedPdkId).toBe('pdk:ics55:local')
    expect(wrapper.text()).toContain('/pdks/ics55')
    expect(wrapper.text()).toContain('/macros/sram')
    expect(wrapper.text()).not.toContain('/macros/stale')
    expect(wrapper.text()).toContain('/pdks/ics55/custom/tech.lef')
    expect(wizard.config.pdk_effective_resources).toEqual({
      tech_lef: ['/pdks/ics55/custom/tech.lef'],
      cell_lef: ['/pdks/ics55/default/cell.lef'],
      liberty: ['/macros/sram/sram.lib'],
    })

    wizard.pdkConfigMode = 'manual'
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55/custom/tech.lef')
    wizard.updatePdkResourceSelection(['/pdks/ics55/user/tech.lef'])
    wizard.pdkConfigMode = 'default'
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55/custom/tech.lef')
    wizard.pdkConfigMode = 'manual'
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55/user/tech.lef')
    wrapper.unmount()
  })

  it('shows ECC defaults without ecc.toml overrides and blocks a mismatched project PDK', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:local',
        name: 'ICS55',
        path: '/pdks/ics55',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
        defaultResources: {
          techLef: '/pdks/ics55/default/tech.lef',
          cellLefs: ['/pdks/ics55/default/cell.lef'],
          liberty: ['/pdks/ics55/default/cell.lib'],
        },
      },
    ]
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/pdks/other',
      externalPaths: ['/macros/memory'],
      overrides: {},
    })
    wizardMocks.scanPdkDirectory.mockResolvedValueOnce({
      canonicalPath: '/macros/memory',
      detectedFiles: { directories: [], files: [] },
    })
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/demo/ws_0001',
          project_context: {
            mode: 'select',
            project_id: 'proj_demo',
            project_name: 'demo',
            project_root: '/projects/demo',
            project_json_path: '/projects/demo/project.json',
          },
          pdk_installation_id: 'pdk:ics55:local',
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as { currentStep: number; canProceed: boolean }
    wizard.currentStep = 6
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/other')
    expect(wrapper.text()).toContain('/macros/memory')
    expect(wizard.canProceed).toBe(false)
    expect(wrapper.text()).toContain('does not match an available installation')
    wrapper.unmount()
  })

  describe('PDK selection in an existing project', () => {
    const installed = {
      id: 'managed-ics55',
      name: 'Managed ICS55',
      pdkId: 'ics55',
      path: '/managed/ics55',
      readiness: 'ready',
      supportsEccDefaults: true,
      defaultResources: {
        techLef: '/managed/ics55/tech.lef',
        cellLefs: ['/managed/ics55/cell.lef'],
        liberty: ['/managed/ics55/cell.lib'],
      },
    }
    const declaration = {
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/cli/ics55',
      externalPaths: ['/project/macros'],
      overrides: { tech: 'cli-tech.lef' },
    }

    async function openPdkStep(initialConfig: WorkspaceWizardInitialConfig = {}) {
      wizardMocks.importedPdks.value = [installed]
      const wrapper = mount(NewProjectWizard, {
        props: {
          initialConfig: {
            directory: '/projects/demo/ws_0001',
            lockWorkspaceDirectory: true,
            project_context: {
              mode: 'select',
              project_root: '/projects/demo',
              project_id: 'proj_demo',
              project_name: 'demo',
              project_json_path: '/projects/demo/project.json',
            },
            pdk_installation_id: installed.id,
            rtl_list: ['/rtl/demo.v'],
            ...initialConfig,
          },
        },
        global: {
          stubs: {
            DesignFileTransfer: true,
            PdkResourcePickerDialog: true,
            ...primevueStubs,
          },
        },
      })
      const wizard = wrapper.vm as unknown as {
        currentStep: number
        config: { pdk_installation_id: string; pdk_effective_resources?: unknown }
      }
      wizard.currentStep = 6
      await flushPromises()
      const button = (label: string) => {
        const found = wrapper
          .findAll('button')
          .find((item) => item.text().startsWith(label))
        if (!found) throw new Error(`Missing button: ${label}`)
        return found
      }
      return { wrapper, wizard, button }
    }

    it.each([false, true])(
      'applies PDK locks for a fixed directory with reconfigureWorkspace=%s',
      async (reconfigure) => {
        wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
          ...declaration,
          pdkRoot: installed.path,
        })
        const { wrapper, wizard, button } = await openPdkStep(
          reconfigure ? { reconfigureWorkspace: true } : {},
        )
        const card = button(installed.name)
        expect(card.element.closest('section')!.hasAttribute('inert')).toBe(reconfigure)
        expect(card.attributes('disabled')).toBeUndefined()
        expect(button('Import PDK').attributes('disabled')).toBeUndefined()
        for (const control of [
          button('Default Config'),
          button('Manual Config'),
          button('Add External Path'),
          wrapper.get('[title="Remove external PDK path"]'),
        ]) {
          expect(control.element.hasAttribute('disabled')).toBe(reconfigure)
        }
        wizard.currentStep = 7
        await flushPromises()
        expect(
          button(reconfigure ? 'Rebuild Workspace' : 'Create Workspace').exists(),
        ).toBe(true)
        wrapper.unmount()
      },
    )

    it('uses the explicitly selected installation and its defaults across step navigation', async () => {
      wizardMocks.readProjectEccPdkConfig
        .mockResolvedValueOnce(declaration)
        .mockResolvedValueOnce(declaration)
      const { wrapper, wizard, button } = await openPdkStep({ pdk_root: installed.path })
      expect(button('Continue').element.disabled).toBe(true)
      expect(wrapper.text()).toContain('does not match an available installation')
      await button(installed.name).trigger('click')
      const checkSelection = () => {
        expect(button('Continue').element.disabled).toBe(false)
        expect(wrapper.text()).not.toContain('does not match an available installation')
        expect(wrapper.get('[role="status"]').text()).toContain(declaration.pdkRoot)
        expect(wrapper.find(`p[title="${installed.path}"]`).exists()).toBe(true)
        expect(wrapper.text()).toContain(installed.defaultResources.techLef)
        expect(wrapper.text()).not.toContain('cli-tech.lef')
        expect(wizard.config.pdk_effective_resources).toBeUndefined()
      }
      checkSelection()
      await button('Back').trigger('click')
      expect(wizard.currentStep).toBe(5)
      await button('Continue').trigger('click')
      await flushPromises()
      expect(wizard.currentStep).toBe(6)
      checkSelection()
      wrapper.unmount()
    })

    it.each([false, true])(
      'imports the PDK declared in ecc.toml for derived=%s',
      async (derived) => {
        wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce(declaration)
        const { wrapper, wizard, button } = await openPdkStep(
          derived
            ? {
                source_context: {
                  workspaceId: 'source',
                  workspacePath: '/projects/demo/source',
                  step: 'route',
                  startStep: 'filler',
                },
              }
            : {},
        )
        const card = button(installed.name)
        expect(card.element.closest('section')!.hasAttribute('inert')).toBe(false)
        if (derived) await card.trigger('click')
        expect(button('Continue').element.disabled).toBe(true)
        const imported = { ...installed, id: 'cli-ics55', path: declaration.pdkRoot }
        wizardMocks.importPdkByPath.mockImplementationOnce(async () => {
          wizardMocks.importedPdks.value.push(imported)
          return imported
        })
        await wrapper.get('[data-testid="import-declared-pdk-button"]').trigger('click')
        await flushPromises()
        expect(wizardMocks.importPdkByPath).toHaveBeenCalledWith(declaration.pdkRoot)
        expect(wizard.config.pdk_installation_id).toBe(imported.id)
        expect(button('Continue').element.disabled).toBe(false)
        expect(wrapper.text()).not.toContain('does not match an available installation')
        wrapper.unmount()
      },
    )
  })

  it('loads the ECC-backed Workspace Creation Model', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()

    expect(wizardMocks.getWorkspaceCreationModel).toHaveBeenCalled()
    wrapper.unmount()
  })
  it('reuses an imported PDK after resolving a configured symlink path', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:ics55:local:canonical',
        name: 'ics55',
        path: '/real/pdk',
        description: '',
        techNode: '55nm',
        pdkId: 'ics55',
        importedAt: '',
        detectedFiles: { directories: [], files: [] },
        source: 'local',
        version: '',
        readiness: 'ready',
        supportsEccDefaults: true,
      },
    ]
    wizardMocks.loadPdks.mockClear()
    wizardMocks.resolveBinding.mockReset()
    wizardMocks.scanPdkDirectory.mockReset()
    wizardMocks.scanPdkDirectory.mockResolvedValue({
      canonicalPath: '/real/pdk',
      name: 'ics55',
      description: '',
      techNode: '55nm',
      pdkId: 'ics55',
      detectedFiles: { directories: [], files: [] },
    })

    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          lockWorkspaceDirectory: true,
          directory: '/workspace/ws_0001',
          pdk: 'ics55',
          pdk_root: '/link/pdk',
          rtl_list: ['/workspace/top.v'],
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()

    for (let step = 1; step < 6; step += 1) {
      const continueButton = wrapper
        .findAll('button')
        .find((button) => button.text().includes('Continue'))
      expect(continueButton).toBeDefined()
      await continueButton!.trigger('click')
    }
    await flushPromises()

    expect(wizardMocks.loadPdks).toHaveBeenCalledWith(true)
    expect(wizardMocks.scanPdkDirectory).toHaveBeenCalledWith('/link/pdk')
    expect(wrapper.find('button[aria-pressed="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Project Pinned')
    wrapper.unmount()
  })

  it('keeps Import PDK interactive in New Workspace when only the workspace directory is locked', async () => {
    wizardMocks.importPdk.mockClear()
    const wrapper = mount(NewProjectWizard, {
      props: {
        title: 'New Workspace',
        initialConfig: {
          directory: '/projects/gcd/ws_0002',
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: '/projects/gcd',
          parameters: { design: 'gcd' },
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_root: '/projects/gcd',
            project_name: 'gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()
    const wizard = wrapper.vm as unknown as { currentStep: number }
    wizard.currentStep = 6
    await flushPromises()

    const importButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Import PDK'))
    expect(importButton).toBeDefined()
    expect(importButton!.element.closest('section')?.hasAttribute('inert')).toBe(false)
    await importButton!.trigger('click')
    expect(wizardMocks.importPdk).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('restores the backend Binding when multiple Installations match', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:vendor:local:first',
        name: 'Vendor PDK First',
        path: '/pdks/vendor-first',
        description: '',
        techNode: '',
        pdkId: 'vendor-pdk',
        importedAt: '',
        source: 'imported',
        version: '',
        readiness: 'unverified',
        supportsEccDefaults: false,
      },
      {
        id: 'pdk:vendor:local:second',
        name: 'Vendor PDK Second',
        path: '/pdks/vendor-second',
        description: '',
        techNode: '',
        pdkId: 'vendor-pdk',
        importedAt: '',
        source: 'imported',
        version: '',
        readiness: 'unverified',
        supportsEccDefaults: false,
      },
    ]
    wizardMocks.resolveBinding.mockResolvedValue({
      installationId: 'pdk:vendor:local:second',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
    })

    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/demo/ws_0001',
          pdk: 'vendor-pdk',
          pdk_root: '',
          pdk_requirement: {
            familyId: 'vendor-pdk',
            version: null,
            manualConfig: null,
          },
          project_context: {
            mode: 'select',
            project_id: 'proj_demo',
            project_name: 'demo',
            project_root: '/projects/demo',
            project_json_path: '/projects/demo/project.json',
          },
          rtl_list: ['/projects/demo/top.v'],
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()

    const wizard = wrapper.vm as unknown as {
      ensurePdksLoaded(): Promise<void>
      selectedPdkId: string
    }
    await wizard.ensurePdksLoaded()

    expect(wizardMocks.resolveBinding).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement: {
        familyId: 'vendor-pdk',
        version: null,
        manualConfig: null,
      },
    })
    // The wizard config is reactive; the desktop bridge payload must stay
    // structured-cloneable or ipcRenderer.invoke throws "could not be cloned".
    expect(() =>
      structuredClone(wizardMocks.resolveBinding.mock.calls[0]?.[0]),
    ).not.toThrow()
    expect(wizard.selectedPdkId).toBe('pdk:vendor:local:second')
    wrapper.unmount()
  })

  it('offers Locate for a missing Installation', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:vendor:local:missing',
        name: 'Missing Vendor PDK',
        path: '/pdks/missing',
        description: 'PDK root is unavailable',
        techNode: '',
        pdkId: 'vendor-pdk',
        importedAt: '',
        source: 'imported',
        version: '',
        readiness: 'missing',
        supportsEccDefaults: false,
      },
    ]
    wizardMocks.locatePdk.mockReset()
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          pdk: 'vendor-pdk',
          pdk_installation_id: 'pdk:vendor:local:missing',
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      ensurePdksLoaded(): Promise<void>
    }
    await wizard.ensurePdksLoaded()
    wizard.currentStep = 6
    await flushPromises()

    const locate = wrapper.findAll('button').find((button) => button.text() === 'Locate')
    expect(locate).toBeDefined()
    await locate!.trigger('click')
    expect(wizardMocks.locatePdk).toHaveBeenCalledWith('pdk:vendor:local:missing')
    wrapper.unmount()
  })

  it('blocks Manual configuration until every resource category is selected', async () => {
    wizardMocks.importedPdks.value = [
      {
        id: 'pdk:vendor:local:manual',
        name: 'Vendor PDK',
        path: '/pdks/vendor',
        description: '',
        techNode: '',
        pdkId: 'vendor-pdk',
        importedAt: '',
        source: 'imported',
        version: '',
        readiness: 'unverified',
        supportsEccDefaults: false,
      },
    ]
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          pdk: 'vendor-pdk',
          pdk_installation_id: 'pdk:vendor:local:manual',
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as {
      canProceed: boolean
      currentStep: number
      ensurePdksLoaded(): Promise<void>
      stepFiveBlockedReason: string
    }
    await wizard.ensurePdksLoaded()
    wizard.currentStep = 6
    await flushPromises()

    expect(wrapper.text()).toContain('Unverified')
    expect(wizard.canProceed).toBe(false)
    expect(wizard.stepFiveBlockedReason).toContain('Tech LEF, Cell LEF, Liberty')
    wrapper.unmount()
  })

  it('requires RTL import when the project only has the init placeholder RTL', async () => {
    wizardMocks.readProjectManagementManifest.mockResolvedValueOnce({
      schema_version: 1,
      project_type: 'backend',
      project_id: 'proj_gcd',
      name: 'gcd',
      design_name: 'gcd',
      description: '',
      root_path: '/projects/gcd',
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      // ecc init scaffolds rtl/<design>.v without creating the file.
      base_design: {
        rtl_list: ['rtl/gcd.v'],
        parameters: { design: 'gcd' },
      },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
    })
    wizardMocks.pathExists.mockResolvedValueOnce(false)
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0002',
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_name: 'gcd',
            project_root: '/projects/gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()

    const wizard = wrapper.vm as unknown as {
      canProceed: boolean
      currentStep: number
      importedDesignSource: { rtlList: string[]; filelist: string } | null
    }
    wizard.currentStep = 2
    await flushPromises()
    expect(wizard.importedDesignSource).toBeNull()
    expect(wizard.canProceed).toBe(false)
    expect(wrapper.text()).toContain(
      'Select RTL files or a filelist to import into the project rtl/ folder.',
    )
    wrapper.unmount()
  })

  it('reuses design files and chip identity from the selected Project', async () => {
    wizardMocks.readProjectManagementManifest.mockResolvedValueOnce({
      schema_version: 1,
      project_type: 'backend',
      project_id: 'proj_gcd',
      name: 'gcd',
      design_name: 'gcd',
      description: '',
      root_path: '/projects/gcd',
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      base_design: {
        rtl_list: ['/projects/gcd/ws_0001/origin/gcd.v'],
        sdc: '/projects/gcd/ws_0001/origin/gcd.sdc',
        top_module: 'gcd_top',
        clock: 'clk_i',
        parameters: { design: 'gcd' },
      },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
    })
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0002',
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: '/projects/gcd',
          parameters: { design: 'gcd' },
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_name: 'gcd',
            project_root: '/projects/gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })

    await flushPromises()

    const wizard = wrapper.vm as unknown as {
      config: {
        parameters: Record<string, unknown>
        rtl_list: string[]
        sdc?: string
      }
      importedDesignSource: { rtlList: string[]; filelist: string } | null
    }
    // The project's imported RTL is reused as the design source; it is not
    // resubmitted as a pending import selection.
    expect(wizard.config).toMatchObject({
      parameters: { top_module: 'gcd_top', clock: 'clk_i' },
      rtl_list: [],
      sdc: '/projects/gcd/ws_0001/origin/gcd.sdc',
    })
    expect(wizard.importedDesignSource).toMatchObject({
      rtlList: ['/projects/gcd/ws_0001/origin/gcd.v'],
    })
    wrapper.unmount()
  })

  it('reuses the project filelist when the manifest declares both RTL and filelist', async () => {
    wizardMocks.readProjectManagementManifest.mockResolvedValueOnce({
      schema_version: 1,
      project_type: 'backend',
      project_id: 'proj_gcd',
      name: 'gcd',
      design_name: 'gcd',
      description: '',
      root_path: '/projects/gcd',
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      base_design: {
        rtl_list: ['/projects/gcd/ws_0001/origin/gcd.v'],
        filelist: '/projects/gcd/sources.f',
        sdc: '/projects/gcd/ws_0001/origin/gcd.sdc',
        top_module: 'gcd_top',
        clock: 'clk_i',
        parameters: { design: 'gcd' },
      },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
    })
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0002',
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: '/projects/gcd',
          parameters: { design: 'gcd' },
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_name: 'gcd',
            project_root: '/projects/gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      config: { rtl_list: string[]; filelist?: string }
      filelistPath: string
      importedDesignSource: { rtlList: string[]; filelist: string } | null
      effectiveSynthesisDesignInputs(): {
        rtlPaths: string[]
        filelistPath: string
      } | null
    }
    // Reuse, not a pending import: both manifest sources are exposed and the
    // filelist wins as the effective design source.
    expect(wizard.config.rtl_list).toEqual([])
    expect(wizard.filelistPath).toBe('')
    expect(wizard.importedDesignSource).toMatchObject({
      rtlList: ['/projects/gcd/ws_0001/origin/gcd.v'],
      filelist: '/projects/gcd/sources.f',
    })
    expect(wizard.effectiveSynthesisDesignInputs()).toMatchObject({
      filelistPath: '/projects/gcd/sources.f',
    })
    wrapper.unmount()
  })

  it('prefers the filelist as the design source when both sources are pending', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      canProceed: boolean
      config: { rtl_list: string[] }
      currentStep: number
      filelistPath: string
      effectiveSynthesisDesignInputs(): {
        rtlPaths: string[]
        filelistPath: string
      } | null
    }
    wizard.currentStep = 5
    wizard.config.rtl_list = ['/rtl/top.v']
    wizard.filelistPath = '/rtl/sources.f'
    await flushPromises()
    // Exclusivity is enforced by the Import RTL step; a programmatic both-set
    // state deterministically resolves to the filelist.
    expect(wizard.effectiveSynthesisDesignInputs()).toMatchObject({
      filelistPath: '/rtl/sources.f',
    })
    expect(wizard.canProceed).toBe(true)
    wrapper.unmount()
  })

  it('accepts the ECC timing template from Browse and drop with the same rules', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    const wizard = wrapper.vm as unknown as { currentStep: number; sdcPath: string }
    wizard.currentStep = 5
    await flushPromises()
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === 'Import Timing Inputs')!
    const template = '/project/timing_constraints_template.tcl'
    wizardMocks.pickFiles.mockResolvedValueOnce([template])
    await button.trigger('click')
    await flushPromises()
    expect(wizardMocks.pickFiles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: [{ name: 'ECC Timing Inputs', extensions: ['tcl', 'toml'] }],
      }),
    )
    expect(wizard.sdcPath).toBe(template)

    const input = wrapper.get('input[placeholder="No file imported"]')
    const dropZone = input.element.parentElement!.parentElement!
    const drop = (path: string) => {
      wizardMocks.pathForDroppedFile.mockReturnValueOnce(path)
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', {
        value: { files: [new File([], 'timing')] },
      })
      dropZone.dispatchEvent(event)
    }
    drop('/project/full-script.sdc')
    await flushPromises()
    expect(wizard.sdcPath).toBe(template)
    expect(wrapper.text()).toContain('Convert full SDC scripts')
    drop('/project/custom.toml')
    expect(wizard.sdcPath).toBe('/project/custom.toml')
    wrapper.unmount()
  })

  it('accepts an extensionless filelist picked from the dialog', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      config: { rtl_list: string[] }
      currentStep: number
      filelistPath: string
    }
    wizard.currentStep = 2
    await flushPromises()
    const picker = wrapper.findComponent(RtlImportStep)
    expect(picker.exists()).toBe(true)
    const pickerVm = picker.vm as unknown as {
      pickFilelist(): Promise<void>
      manualFilePickError: string
    }

    wizardMocks.pickFiles.mockResolvedValueOnce(['/projects/gcd/ws_0001/origin/filelist'])
    await pickerVm.pickFilelist()
    await flushPromises()
    expect(wizard.filelistPath).toBe('/projects/gcd/ws_0001/origin/filelist')
    expect(pickerVm.manualFilePickError).toBe('')

    wizardMocks.pickFiles.mockResolvedValueOnce(['/projects/gcd/design.exe'])
    await pickerVm.pickFilelist()
    await flushPromises()
    expect(wizard.filelistPath).toBe('/projects/gcd/ws_0001/origin/filelist')
    expect(pickerVm.manualFilePickError).toContain('filelist')
    wrapper.unmount()
  })

  it('shows discovered Top Module candidates instead of a free-text field', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          rtl_list: ['/rtl/gcd.v'],
          parameters: { design: 'gcd', clock: 'clk', top_module: '' },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
    }
    wizard.currentStep = 7
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()
    expect(wizardMocks.discoverHdlModules).toHaveBeenCalled()
    expect(wrapper.text()).toContain('gcd_top')
    expect(wrapper.find('input[placeholder="top"]').exists()).toBe(false)
    expect(wrapper.find('input[placeholder="Filter modules"]').exists()).toBe(false)
    expect(wrapper.get('[aria-label="Top Module Name"]').text()).toContain('gcd_top')
    wrapper.unmount()
  })

  it('uses the manifest top module for an MPC project without user HDL', async () => {
    wizardMocks.readProjectManagementManifest.mockResolvedValueOnce({
      schema_version: 1,
      project_type: 'backend',
      project_id: 'proj_gcd',
      name: 'gcd',
      design_name: 'gcd',
      description: '',
      root_path: '/projects/gcd',
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      base_design: {
        rtl_list: ['rtl/gcd.v'],
        top_module: 'gcd',
        clock: 'clk',
      },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [],
      mpc: {
        resource_id: 'mpc:mpc-frame',
        display_name: 'MPC Frame',
        design: { design_name: 'mpc-frame-template' },
      } as never,
      best_workspace: null,
      qor_baseline: null,
    })
    wizardMocks.pathExists.mockResolvedValueOnce(false)
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_name: 'gcd',
            project_root: '/projects/gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    wizardMocks.discoverHdlModules.mockClear()
    const wizard = wrapper.vm as unknown as {
      canProceed: boolean
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
      topModuleDiscovery: { status: string; candidates: string[]; suggested: string }
    }
    wizard.currentStep = 7
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()

    expect(wizardMocks.discoverHdlModules).not.toHaveBeenCalled()
    expect(wizard.topModuleDiscovery).toMatchObject({
      status: 'complete',
      candidates: ['gcd'],
      suggested: 'gcd',
    })
    expect(wizard.canProceed).toBe(true)
    expect(wrapper.text()).not.toContain('Return to Import RTL')
    wrapper.unmount()
  })

  describe('ECC pre-creation check', () => {
    async function mountAtSpecSetting(initialConfig: WorkspaceWizardInitialConfig = {}) {
      wizardMocks.readProjectManagementManifest.mockResolvedValueOnce({
        schema_version: 1,
        project_type: 'backend',
        project_id: 'proj_gcd',
        name: 'gcd',
        design_name: 'gcd',
        description: '',
        root_path: '/projects/gcd',
        created_at: '2026-09-01T00:00:00.000Z',
        updated_at: '2026-09-01T00:00:00.000Z',
        base_design: { rtl_list: ['rtl/gcd.v'], top_module: 'gcd', clock: 'clk' },
        objectives: { primary: 'timing', directions: {} },
        workspaces: [],
        mpc: {
          resource_id: 'mpc:mpc-frame',
          display_name: 'MPC Frame',
          design: { design_name: 'mpc-frame-template' },
        } as never,
        best_workspace: null,
        qor_baseline: null,
      })
      wizardMocks.pathExists.mockResolvedValueOnce(false)
      const wrapper = mount(NewProjectWizard, {
        props: {
          initialConfig: {
            directory: '/projects/gcd/ws_0001',
            project_context: {
              mode: 'select',
              project_id: 'proj_gcd',
              project_name: 'gcd',
              project_root: '/projects/gcd',
              project_json_path: '/projects/gcd/project.json',
            },
            ...initialConfig,
          },
        },
        global: {
          stubs: {
            DesignFileTransfer: true,
            PdkResourcePickerDialog: true,
            ...primevueStubs,
          },
        },
      })
      await flushPromises()
      const wizard = wrapper.vm as unknown as {
        canProceed: boolean
        currentStep: number
        refreshTopModuleDiscovery(): Promise<void>
      }
      wizard.currentStep = 7
      await wizard.refreshTopModuleDiscovery()
      await flushPromises()
      expect(wizard.canProceed).toBe(true)
      return wrapper
    }

    const createButton = (wrapper: Awaited<ReturnType<typeof mountAtSpecSetting>>) =>
      wrapper
        .findAll('footer button')
        .find((button) => button.text() === 'Create Workspace')!

    const checkResult = (
      issues: EccWorkspaceCreateValidationResult['issues'],
    ): EccWorkspaceCreateValidationResult => ({
      availability: 'checked',
      issues,
      plan: { steps: ['synthesis', 'floorplan'] },
    })

    it.each([
      [1, true],
      [200, true],
      [0, false],
      [-1, false],
      [201, false],
      [1.5, false],
    ])('validates Max Fanout %s before submitting', async (fanout, valid) => {
      const wrapper = await mountAtSpecSetting()
      const input = wrapper.get('#workspace-max-fanout')
      expect(input.attributes()).toMatchObject({ min: '1', max: '200', step: '1' })
      await input.setValue(fanout)

      expect(input.attributes('aria-invalid')).toBe(String(!valid))
      if (valid) {
        await vi.waitFor(() =>
          expect(createButton(wrapper).attributes('disabled')).toBeUndefined(),
        )
      } else {
        expect(createButton(wrapper).attributes('disabled')).toBeDefined()
      }
      await createButton(wrapper).trigger('click')
      expect(wrapper.emitted('create')?.length ?? 0).toBe(valid ? 1 : 0)
      wrapper.unmount()
    })

    it('checks the Workspace Create would make and blocks on ECC errors', async () => {
      wizardMocks.validateWorkspaceCreate.mockResolvedValueOnce(
        checkResult([
          {
            code: 'rtl_target_exists',
            details: {
              path: '/projects/gcd/rtl/gcd.v',
              reason: 'target exists; use --force to replace it',
            },
            path: 'rtl import',
            severity: 'error',
          },
        ]),
      )
      const wrapper = await mountAtSpecSetting()

      await vi.waitFor(() =>
        expect(
          wrapper.find('[data-testid="workspace-create-check-error"]').exists(),
        ).toBe(true),
      )
      expect(wizardMocks.validateWorkspaceCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          projectMode: 'select',
          projectRoot: '/projects/gcd',
          targetDirectory: '/projects/gcd/ws_0001',
        }),
      )
      expect(
        wrapper.get('[data-testid="workspace-create-check-error"]').text(),
      ).toContain(
        'rtl_target_exists: target exists; use --force to replace it /projects/gcd/rtl/gcd.v',
      )
      expect(createButton(wrapper).attributes('disabled')).toBeDefined()
      await createButton(wrapper).trigger('click')
      expect(wrapper.emitted('create')).toBeUndefined()
      wrapper.unmount()
    })

    it('shows warnings and the ECC plan without blocking Create', async () => {
      wizardMocks.validateWorkspaceCreate.mockResolvedValueOnce(
        checkResult([
          {
            code: 'config_error',
            details: { reason: 'pdk.root is required' },
            path: 'workspace create',
            severity: 'warning',
          },
        ]),
      )
      const wrapper = await mountAtSpecSetting({ lockWorkspaceDirectory: true })

      await vi.waitFor(() =>
        expect(
          wrapper.find('[data-testid="workspace-create-check-warning"]').exists(),
        ).toBe(true),
      )
      expect(wrapper.get('[data-testid="workspace-create-check-plan"]').text()).toBe(
        'ECC steps: synthesis → floorplan',
      )
      expect(createButton(wrapper).attributes('disabled')).toBeUndefined()
      await createButton(wrapper).trigger('click')
      expect(wrapper.emitted('create')).toHaveLength(1)
      wrapper.unmount()
    })

    it('shows a quiet note when ECC cannot check before creation', async () => {
      wizardMocks.validateWorkspaceCreate.mockResolvedValueOnce({
        availability: 'unavailable',
        issues: [],
        reason: 'Project PDK Requirement is unbound',
      })
      const wrapper = await mountAtSpecSetting()

      await vi.waitFor(() =>
        expect(
          wrapper.find('[data-testid="workspace-create-check-unavailable"]').text(),
        ).toBe('Project PDK Requirement is unbound'),
      )
      expect(createButton(wrapper).attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    })

    it('does not check a rebuild of the existing Workspace', async () => {
      wizardMocks.validateWorkspaceCreate.mockClear()
      const wrapper = await mountAtSpecSetting({
        lockWorkspaceDirectory: true,
        replaceExistingWorkspace: true,
      })

      expect(wrapper.find('[data-testid="workspace-create-check"]').exists()).toBe(false)
      wrapper.unmount()
      expect(wizardMocks.validateWorkspaceCreate).not.toHaveBeenCalled()
    })
  })

  it('blocks create when discovery finds no modules', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          rtl_list: ['/rtl/empty.v'],
          parameters: { design: 'gcd', clock: 'clk' },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      canProceed: boolean
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
    }
    wizard.currentStep = 7
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()
    expect(wizardMocks.discoverHdlModules).toHaveBeenLastCalledWith(
      expect.objectContaining({ rtlPaths: ['/rtl/empty.v'] }),
    )
    expect(wizard.canProceed).toBe(false)
    expect(wrapper.text()).toContain('Return to Import RTL')
    const returnButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Return to Import RTL'))
    expect(returnButton).toBeTruthy()
    await returnButton!.trigger('click')
    await flushPromises()
    expect(wizard.currentStep).toBe(2)
    wrapper.unmount()
  })

  it('keeps Top Module read-only when Update Workspace does not change input paths', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        title: 'Update Workspace',
        initialConfig: {
          lockWorkspaceDirectory: true,
          directory: '/projects/gcd/ws_0001',
          rtl_list: ['/rtl/gcd.v'],
          parameters: { design: 'gcd', top_module: 'gcd_top', clock: 'clk' },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
      topModuleIsReadOnly: boolean
      config: { parameters: Record<string, unknown> }
    }
    wizard.currentStep = 7
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()
    expect(wizard.topModuleIsReadOnly).toBe(true)
    expect(wizard.config.parameters.top_module).toBe('gcd_top')
    expect(wrapper.find('.p-select').exists()).toBe(false)
    const topInput = wrapper.get('input[aria-label="Top Module Name"]')
    expect(topInput.attributes('readonly')).toBeDefined()
    expect((topInput.element as HTMLInputElement).value).toBe('gcd_top')
    wrapper.unmount()
  })

  it('requires reconfirmation after Update Workspace changes RTL paths', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        title: 'Update Workspace',
        initialConfig: {
          lockWorkspaceDirectory: true,
          directory: '/projects/gcd/ws_0001',
          rtl_list: ['/rtl/gcd.v'],
          parameters: { design: 'gcd', top_module: 'gcd_top', clock: 'clk' },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      config: { rtl_list: string[] }
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
    }
    wizard.config.rtl_list = ['/rtl/new.v']
    wizard.currentStep = 7
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()
    expect(wrapper.find('input[placeholder="top"]').exists()).toBe(false)
    expect(wrapper.get('[aria-label="Top Module Name"]').text()).toContain('gcd_top')
    wrapper.unmount()
  })

  it('lets a project-managed workspace choose its flow start step', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0002',
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: '/projects/gcd',
          parameters: { design: 'gcd' },
          project_context: {
            mode: 'select',
            project_id: 'proj_gcd',
            project_name: 'gcd',
            project_root: '/projects/gcd',
            project_json_path: '/projects/gcd/project.json',
          },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowStartStep: string
      flowEndStep: string
      selectedFlowSteps: string[]
      isFlowStepSelected(stepName: string): boolean
    }
    wizard.currentStep = 4
    await flushPromises()

    const startSelect = wrapper.get('#workspace-flow-start')
    const parallelCorners = wrapper.get('#sta-max-parallel-corners')
    expect(wizardMocks.getWorkspaceCreationModel).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: 'rtl2gds' }),
    )
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('1')
    expect(
      parallelCorners.findAll('option').map((option) => option.element.value),
    ).toEqual(Array.from({ length: 13 }, (_, index) => String(index + 1)))
    await parallelCorners.setValue('13')
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('13')
    expect(wizard.flowStartStep).toBe('synthesis')
    await startSelect.setValue('cts')
    await flushPromises()

    expect(wizard.flowStartStep).toBe('cts')
    expect(wizard.selectedFlowSteps[0]).toBe('cts')
    expect(wizard.isFlowStepSelected('synthesis')).toBe(false)
    expect(wizard.isFlowStepSelected('cts')).toBe(true)
    const checkboxState = () =>
      Object.fromEntries(
        wrapper
          .findAll('[data-flow-step-card]')
          .map((card) => [
            card.attributes('data-flow-step-card'),
            (card.get('input[type="checkbox"]').element as HTMLInputElement).checked,
          ]),
      )
    expect(checkboxState()).toMatchObject({ synthesis: false, cts: true })

    const legalizationCheckbox = wrapper.get(
      '[data-flow-step-card="legalization"] input[type="checkbox"]',
    )
    expect((legalizationCheckbox.element as HTMLInputElement).checked).toBe(true)
    await legalizationCheckbox.trigger('click')
    await flushPromises()
    expect(wizard.flowEndStep).toBe('legalization')
    expect((legalizationCheckbox.element as HTMLInputElement).checked).toBe(true)

    await startSelect.setValue('timing_optimization')
    await flushPromises()
    expect(wizard.flowStartStep).toBe('timing_optimization')
    expect(wizard.flowEndStep).toBe('timing_optimization')
    expect(wizard.selectedFlowSteps).toEqual(['timing_optimization'])
    expect(checkboxState()).toMatchObject({
      cts: false,
      legalization: false,
      timing_optimization: true,
    })
    wrapper.unmount()
  })

  it('keeps CTS and STA settings inside their selected flow cards', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    const flow = model.discovery.flowDefinitions[0]!
    flow.stepIds = flow.stepIds.map((id) =>
      id === 'Synthesis' || id === 'CTS' ? id.toLowerCase() : id,
    )
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      designInputTypes: Array<{ key: string; required: boolean }>
      currentStep: number
      config: {
        parameters: {
          clock_tree: boolean
          replay_enabled: boolean
          sta_max_parallel_corners: number
        }
      }
    }
    wizard.currentStep = 4
    await flushPromises()

    const replay = wrapper.get('[data-testid="replay-capture-toggle"]')
    expect((replay.element as HTMLInputElement).checked).toBe(false)
    await replay.setValue(true)
    expect(wizard.config.parameters.replay_enabled).toBe(true)

    const ctsCard = wrapper.get('[data-flow-step-card="cts"]')
    const clockTree = ctsCard.get('#cts-clock-tree-visualization')
    expect(ctsCard.text()).toContain('Clock-tree visualization')
    expect((clockTree.element as HTMLInputElement).checked).toBe(false)
    await clockTree.setValue(true)
    expect(wizard.config.parameters.clock_tree).toBe(true)

    const staCard = wrapper.get('[data-flow-step-card="sta"]')
    const parallelCorners = staCard.get('#sta-max-parallel-corners')
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('1')
    await parallelCorners.setValue('5')
    expect(wizard.config.parameters.sta_max_parallel_corners).toBe(5)

    await wrapper.get('[data-flow-step-card="post_floorplan"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#cts-clock-tree-visualization').exists()).toBe(false)
    expect(wrapper.find('#sta-max-parallel-corners').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="cts"] button').trigger('click')
    await flushPromises()
    expect(
      wrapper.find('[data-flow-step-card="cts"] #cts-clock-tree-visualization').exists(),
    ).toBe(true)
    expect(wrapper.find('#sta-max-parallel-corners').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="sta"] button').trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.get('[data-flow-step-card="sta"] #sta-max-parallel-corners')
          .element as HTMLSelectElement
      ).value,
    ).toBe('5')

    wizard.currentStep = 5
    await flushPromises()
    expect(wrapper.text()).not.toContain('Import the starting DEF file')
    expect(wizard.designInputTypes).toEqual([expect.objectContaining({ key: 'sdc' })])

    wizard.currentStep = 7
    await flushPromises()
    expect(wrapper.text()).not.toContain('Clock-tree visualization')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('keeps manual macro placement inside the MacroPlacement flow card', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      config: { parameters: { manual_macro_placement: boolean } }
    }
    wizard.currentStep = 4
    await flushPromises()

    const macroCard = wrapper.get('[data-flow-step-card="macro_placement"]')
    const manualPlacement = macroCard.get('#macro-manual-placement')
    expect(macroCard.text()).toContain('Manual macro placement')
    expect((manualPlacement.element as HTMLInputElement).checked).toBe(false)

    await manualPlacement.setValue(true)
    expect(wizard.config.parameters.manual_macro_placement).toBe(true)

    await wrapper.get('[data-flow-step-card="pre_floorplan"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#macro-manual-placement').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="macro_placement"] button').trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.get('[data-flow-step-card="macro_placement"] #macro-manual-placement')
          .element as HTMLInputElement
      ).checked,
    ).toBe(true)
    wrapper.unmount()
  })

  it('starts the flow range at a discovered start step and disables earlier cards', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.flowDefinitions[0]!.stepIds = [
      'synthesis',
      'pre_floorplan',
      'preplace',
      'placement',
      'cts',
      'harden',
    ]
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowStartStep: string
      flowEndStep: string
      selectedFlowSteps: string[]
      isFlowStepSelected(stepName: string): boolean
    }
    wizard.currentStep = 4
    await flushPromises()

    await wrapper.get('#workspace-flow-start').setValue('preplace')
    await flushPromises()

    expect(wizard.flowStartStep).toBe('preplace')
    expect(wizard.flowEndStep).toBe('harden')
    expect(wizard.selectedFlowSteps).toEqual(['preplace', 'placement', 'cts', 'harden'])
    expect(wizard.isFlowStepSelected('synthesis')).toBe(false)
    expect(
      (
        wrapper.get('[data-flow-step-card="synthesis"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked,
    ).toBe(false)
    expect(
      (
        wrapper.get('[data-flow-step-card="preplace"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked,
    ).toBe(true)
    expect(
      wrapper.get('[data-flow-step-card="synthesis"] button').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.get('[data-flow-step-card="preplace"] button').attributes('disabled'),
    ).toBeUndefined()

    await wrapper.get('[data-flow-step-card="synthesis"]').trigger('click')
    expect(wizard.flowStartStep).toBe('preplace')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('restores a persisted start step from ECC discovery', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.flowDefinitions[0]!.stepIds = [
      'synthesis',
      'pre_floorplan',
      'preplace',
      'placement',
      'cts',
      'harden',
    ]
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          flow_config: { start_step: 'preplace', end_step: 'harden', steps: [] },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowStartStep: string
      selectedFlowSteps: string[]
    }
    wizard.currentStep = 4
    await flushPromises()

    expect(wizard.flowStartStep).toBe('preplace')
    expect(wizard.selectedFlowSteps[0]).toBe('preplace')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('reduces the STA selection when the effective signoff limit shrinks', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          parameters: { sta_max_parallel_corners: 13 },
        },
      },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      config: { parameters: { sta_max_parallel_corners: number } }
      refreshWorkspaceCreationModel(): Promise<void>
    }
    wizard.currentStep = 4
    await flushPromises()
    expect(
      (wrapper.get('#sta-max-parallel-corners').element as HTMLSelectElement).value,
    ).toBe('13')
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.parameters[0]!.definition.range = [1, 2]
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    await wizard.refreshWorkspaceCreationModel()
    await flushPromises()
    expect(wizard.config.parameters.sta_max_parallel_corners).toBe(2)
    expect(wrapper.get('#sta-max-parallel-corners').findAll('option')).toHaveLength(2)
    expect(
      (wrapper.get('#sta-max-parallel-corners').element as HTMLSelectElement).value,
    ).toBe('2')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('shows a discovery failure and restores flow steps after retry', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const message = 'Could not load the ECC flow definition.'
    wizardMocks.getWorkspaceCreationModel.mockRejectedValue(new Error(message))
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    try {
      const wizard = wrapper.vm as unknown as { currentStep: number }
      wizard.currentStep = 4
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toBe(message)
      expect(wrapper.get('select[aria-label="Start Step"]').attributes()).toHaveProperty(
        'disabled',
      )
      expect(wrapper.text()).not.toContain('did not provide a flow definition')

      wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
        wizardMocks.defaultWorkspaceCreationModel(),
      )
      await wrapper.get('[role="alert"] + button').trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.find('option[value="synthesis"]').exists()).toBe(true)
    } finally {
      warning.mockRestore()
      wrapper.unmount()
      wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
        wizardMocks.defaultWorkspaceCreationModel(),
      )
    }
  })

  it('leaves flow steps unavailable when discovery has no flow definitions', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue({
      controls: {
        flowBoundaries: true,
        manualPdkFiles: true,
        mpc: true,
        pdkVersion: true,
      },
      discovery: {
        ...wizardMocks.defaultWorkspaceCreationModel().discovery,
        flowDefinitions: [],
      },
      parameters: [],
      pdkInstallations: [],
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowStepOptions: Array<{ name: string; description: string }>
    }
    wizard.currentStep = 4
    await flushPromises()

    expect(wizard.flowStepOptions).toEqual([])
    expect(wrapper.text()).toContain('Flow steps are unavailable')
    expect(wrapper.text()).not.toContain('pre_floorplan')
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no usable flow definition'),
    )
    warn.mockRestore()
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('prefers the flow definition matching the current flowId', async () => {
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue({
      controls: {
        flowBoundaries: true,
        manualPdkFiles: true,
        mpc: true,
        pdkVersion: true,
      },
      discovery: {
        ...wizardMocks.defaultWorkspaceCreationModel().discovery,
        flowDefinitions: [
          {
            flowId: 'rtl2gds',
            stepIds: ['synthesis', 'pre_floorplan', 'macro_placement', 'harden'],
            skippableStepIds: [],
            defaultSkippedStepIds: [],
          },
          {
            flowId: 'harden',
            stepIds: ['synthesis', 'customStep', 'harden'],
            skippableStepIds: [],
            defaultSkippedStepIds: [],
          },
        ],
      },
      parameters: [],
      pdkInstallations: [],
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowStepOptions: Array<{ name: string; description: string }>
    }
    wizard.currentStep = 4
    await flushPromises()

    expect(wizard.flowStepOptions.map((step) => step.name)).toEqual([
      'synthesis',
      'customStep',
      'harden',
    ])
    expect(wrapper.text()).toContain('customStep step.')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('marks steps reported as skippable by the flow definition', async () => {
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue({
      controls: {
        flowBoundaries: true,
        manualPdkFiles: true,
        mpc: true,
        pdkVersion: true,
      },
      discovery: {
        ...wizardMocks.defaultWorkspaceCreationModel().discovery,
        flowDefinitions: [
          {
            flowId: 'rtl2gds',
            stepIds: [
              'synthesis',
              'lec',
              'pre_floorplan',
              'timing_optimization',
              'harden',
            ],
            skippableStepIds: ['lec', 'timing_optimization'],
            defaultSkippedStepIds: ['lec'],
          },
        ],
      },
      parameters: [],
      pdkInstallations: [],
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      skippableFlowStepNames: ReadonlySet<string>
      defaultSkippedFlowStepNames: ReadonlySet<string>
      runnableFlowSteps: string[]
    }
    wizard.currentStep = 4
    await flushPromises()

    expect([...wizard.skippableFlowStepNames]).toEqual(['lec', 'timing_optimization'])
    expect([...wizard.defaultSkippedFlowStepNames]).toEqual(['lec'])
    expect(wizard.runnableFlowSteps).toEqual([
      'synthesis',
      'pre_floorplan',
      'timing_optimization',
      'harden',
    ])
    const cards = wrapper.findAll('[data-flow-step-card]')
    const skippedCards = cards.filter((card) => card.text().includes('Skipped'))
    expect(skippedCards).toHaveLength(1)
    expect(skippedCards[0].text()).toContain('lec')
    expect(skippedCards[0].classes()).toContain('border-dashed')
    const lecCheckbox = skippedCards[0].find('input[type="checkbox"]')
    expect((lecCheckbox.element as HTMLInputElement).checked).toBe(false)
    const skippableCards = cards.filter((card) => card.text().includes('Skippable'))
    expect(skippableCards).toHaveLength(1)
    expect(skippableCards[0].text()).toContain('timing_optimization')
    const skippableCheckbox = skippableCards[0].find('input[type="checkbox"]')
    expect((skippableCheckbox.element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('uses the rtl2gds definition for legacy preset flowIds and resets stale boundaries', async () => {
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue({
      controls: {
        flowBoundaries: true,
        manualPdkFiles: true,
        mpc: true,
        pdkVersion: true,
      },
      discovery: {
        ...wizardMocks.defaultWorkspaceCreationModel().discovery,
        flowDefinitions: [
          {
            flowId: 'rtl2gds',
            stepIds: ['synthesis', 'pre_floorplan', 'placement', 'sta'],
            skippableStepIds: [],
            defaultSkippedStepIds: [],
          },
        ],
      },
      parameters: [],
      pdkInstallations: [],
    })
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      flowEndStep: string
      flowStepOptions: Array<{ name: string; description: string }>
    }
    wizard.currentStep = 4
    await flushPromises()

    // Default end step 'harden' is absent from the discovered chain, so the
    // boundary resets to the last discovered step.
    expect(wizard.flowStepOptions.map((step) => step.name)).toEqual([
      'synthesis',
      'pre_floorplan',
      'placement',
      'sta',
    ])
    expect(wizard.flowEndStep).toBe('sta')
    expect(wrapper.text()).toContain('pre_floorplan')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })
})

describe('workspace wizard project type routing', () => {
  const projectRoot = '/projects/cpu'
  const frontendManifest = createProjectManifestDraft({
    rootPath: projectRoot,
    name: 'project_cpu_soc',
    designName: 'simple_cpu',
    projectType: 'frontend',
  })
  const global = {
    stubs: { DesignFileTransfer: true, PdkResourcePickerDialog: true, ...primevueStubs },
  }

  beforeEach(() => {
    wizardMocks.readProjectManagementManifest.mockReset()
    wizardMocks.readProjectManagementManifest.mockResolvedValue(frontendManifest)
    wizardMocks.loadProjectHistory.mockResolvedValue([
      {
        id: projectRoot,
        path: projectRoot,
        name: 'project_cpu_soc',
        // The on-disk manifest must decide the flow even when history is stale.
        projectType: 'backend',
        lastOpened: new Date(),
      },
    ])
    wizardMocks.pickDirectory.mockResolvedValue(projectRoot)
    wizardMocks.getWorkspaceCreationModel.mockClear()
  })

  it.each(['history', 'browse'])(
    'opens frontend setup when selecting a frontend project via %s',
    async (entry) => {
      const wrapper = mount(WorkspaceWizard, { global })
      await flushPromises()
      const button = wrapper
        .findAll('button')
        .find((item) =>
          entry === 'history'
            ? item.text().includes('project_cpu_soc')
            : item.text() === 'Browse',
        )
      expect(button).toBeDefined()
      await button!.trigger('click')
      await flushPromises()

      expect(wrapper.findComponent(NewProjectWizard).exists()).toBe(false)
      const frontend = wrapper.getComponent(FrontendProjectWizard)
      expect(frontend.props('initialConfig')).toEqual({
        designTool: 'frontend',
        directory: `${projectRoot}/ws_0001`,
        parameters: { design: 'simple_cpu' },
        project_context: {
          mode: 'select',
          project_id: frontendManifest.project_id,
          project_name: 'project_cpu_soc',
          project_root: projectRoot,
          project_json_path: `${projectRoot}/project.json`,
        },
      })
      const continueButton = frontend
        .findAll('button')
        .find((item) => item.text() === 'Continue')!
      expect(continueButton.attributes('disabled')).toBeUndefined()
      await continueButton.trigger('click')
      await flushPromises()
      expect(frontend.find('h2')?.text()).toBe('Verification Setup')
      expect(wrapper.text()).not.toContain('Flow Setup')
      expect(wrapper.text()).not.toContain('pre_floorplan')
      wrapper.unmount()
    },
  )

  it('opens frontend requests directly without querying the backend flow', async () => {
    const wrapper = mount(WorkspaceWizard, {
      props: {
        initialConfig: {
          designTool: 'frontend',
          directory: `${projectRoot}/ws_0003`,
          project_context: {
            mode: 'select',
            project_root: projectRoot,
            project_name: 'project_cpu_soc',
            project_json_path: `${projectRoot}/project.json`,
          },
        },
      },
      global,
    })
    await flushPromises()
    expect(wrapper.findComponent(NewProjectWizard).exists()).toBe(false)
    expect(
      wrapper.getComponent(FrontendProjectWizard).props('initialConfig')?.directory,
    ).toBe(`${projectRoot}/ws_0003`)
    expect(wizardMocks.getWorkspaceCreationModel).not.toHaveBeenCalled()
    await wrapper.get('input[placeholder="e.g. ws_0001"]').setValue('ws_0004')
    expect(wrapper.get(`p[title="${projectRoot}/ws_0004"]`).text()).toBe(
      `${projectRoot}/ws_0004`,
    )
    wrapper.unmount()
  })

  it('preserves loaded workspace configuration when discovering a frontend project', async () => {
    const initialConfig: WorkspaceWizardInitialConfig = {
      directory: `${projectRoot}/ws_0003`,
      lockWorkspaceDirectory: true,
      parameters: {
        design: 'simple_cpu',
        description: 'Existing workspace settings',
        clock: 'sys_clk',
        frequency_max: 150,
        cpu_filelist: '/rtl/cpu.f',
      },
      pdk: 'ics55',
      pdk_root: '/pdks/ics55',
      sdc: '/constraints/cpu.sdc',
      flow_config: {
        start_step: 'elab',
        end_step: 'sim',
        steps: ['elab', 'lint', 'sim'],
      },
      project_context: {
        mode: 'select',
        project_root: projectRoot,
        project_name: 'project_cpu_soc',
        project_json_path: `${projectRoot}/project.json`,
      },
    }
    const wrapper = mount(WorkspaceWizard, { props: { initialConfig }, global })
    await flushPromises()

    expect(wrapper.findComponent(NewProjectWizard).exists()).toBe(false)
    expect(
      wrapper.getComponent(FrontendProjectWizard).props('initialConfig'),
    ).toMatchObject({
      ...initialConfig,
      designTool: 'frontend',
    })
    expect(wrapper.get('textarea').element.value).toBe('Existing workspace settings')
    expect(initialConfig.parameters?.clock).toBe('sys_clk')
    expect(initialConfig.parameters?.frequency_max).toBe(150)
    wrapper.unmount()
  })

  it.each(['direct', 'manifest'])(
    'enforces the project management target lock for %s frontend routing',
    async (entry) => {
      const directory = `${projectRoot}/ws_0003`
      const wrapper = mount(WorkspaceWizard, {
        props: {
          initialConfig: {
            designTool: entry === 'direct' ? 'frontend' : undefined,
            directory,
            lockWorkspaceDirectory: true,
            project_context: {
              mode: 'select',
              project_root: projectRoot,
              project_name: 'project_cpu_soc',
              project_json_path: `${projectRoot}/project.json`,
            },
          },
        },
        global,
      })
      await flushPromises()

      expect(
        wrapper.getComponent(FrontendProjectWizard).props('lockWorkspaceDirectory'),
      ).toBe(true)
      expect(
        wrapper.get('input[placeholder="e.g. ws_0001"]').attributes('disabled'),
      ).toBeDefined()
      expect(
        wrapper.get('input[placeholder="e.g. project_fe"]').attributes('readonly'),
      ).toBeDefined()
      const buttonLabels = wrapper.findAll('button').map((button) => button.text())
      expect(buttonLabels).not.toContain('Browse')
      expect(buttonLabels).not.toContain('Create Project')
      expect(wrapper.get(`p[title="${directory}"]`).text()).toBe(directory)
      wrapper.unmount()
    },
  )

  it('keeps a locked target outside the project root at its supplied path', async () => {
    const directory = '/scratch/cpu/ws_0003'
    const wrapper = mount(WorkspaceWizard, {
      props: {
        initialConfig: {
          designTool: 'frontend',
          directory,
          lockWorkspaceDirectory: true,
          project_context: {
            mode: 'select',
            project_root: projectRoot,
            project_name: 'project_cpu_soc',
            project_json_path: `${projectRoot}/project.json`,
          },
        },
      },
      global,
    })
    await flushPromises()
    expect(wrapper.get(`p[title="${directory}"]`).text()).toBe(directory)
    expect(wrapper.find(`p[title="${projectRoot}/ws_0003"]`).exists()).toBe(false)
    wrapper.unmount()
  })

  it('blocks Continue until the selected manifest is read and reports read failures', async () => {
    let rejectRead!: (reason: Error) => void
    wizardMocks.readProjectManagementManifest.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectRead = reject
      }),
    )
    const wrapper = mount(WorkspaceWizard, {
      props: {
        initialConfig: {
          directory: `${projectRoot}/ws_0001`,
          project_context: {
            mode: 'select',
            project_root: projectRoot,
            project_name: 'cpu',
            project_json_path: `${projectRoot}/project.json`,
          },
        },
      },
      global,
    })
    await flushPromises()
    const continueButton = () =>
      wrapper.findAll('button').find((item) => item.text() === 'Continue')!
    expect(continueButton().attributes('disabled')).toBeDefined()
    rejectRead(new Error('Unreadable manifest'))
    await flushPromises()
    expect(wrapper.text()).toContain('could not be read')
    expect(continueButton().attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('keeps backend projects on the backend flow', async () => {
    wizardMocks.readProjectManagementManifest.mockResolvedValue({
      ...frontendManifest,
      project_type: 'backend',
      base_design: {
        ...frontendManifest.base_design,
        rtl_list: [`${projectRoot}/rtl/top.v`],
      },
    })
    const wrapper = mount(WorkspaceWizard, {
      props: {
        initialConfig: {
          directory: `${projectRoot}/ws_0001`,
          project_context: {
            mode: 'select',
            project_root: projectRoot,
            project_name: 'cpu',
            project_json_path: `${projectRoot}/project.json`,
          },
        },
      },
      global,
    })
    await flushPromises()
    for (let step = 0; step < 3; step += 1) {
      await wrapper
        .findAll('button')
        .find((item) => item.text() === 'Continue')!
        .trigger('click')
      await flushPromises()
    }
    expect(wrapper.findComponent(FrontendProjectWizard).exists()).toBe(false)
    expect(wrapper.text()).toContain('pre_floorplan')
    wrapper.unmount()
  })
})
