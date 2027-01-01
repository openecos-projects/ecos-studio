// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import {
  createProjectManifestDraft,
  type EccWorkspaceCreateValidationResult,
  type MpcSpecReadResult,
  type ProjectEccPdkConfigReadResult,
  type ProjectManifest,
  type StudioTemplateScaffoldResult,
} from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import type { WorkspaceWizardInitialConfig } from '@/utils/workspaceNavigation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NewProjectWizard from './NewProjectWizard.vue'
import WorkspaceWizard from './WorkspaceWizard.vue'
import FrontendProjectWizard from './FrontendProjectWizard.vue'
import PdkResourcePickerDialog from './PdkResourcePickerDialog.vue'
import RtlImportStep from './RtlImportStep.vue'
import DesignTemplatePicker from './wizard/DesignTemplatePicker.vue'

const wizardMocks = vi.hoisted(() => {
  // Mirrors the live ECC rtl2gds discovery payload
  // (ecc chipcompiler/engine/workspace_spec.py describe_workspace_spec).
  const rtl2gdsStepIds = [
    'Synthesis',
    'lec',
    'preFloorplan',
    'macroPlacement',
    'postFloorplan',
    'place',
    'CTS',
    'route',
    'filler',
    'lvs',
    'drc',
    'antennaCheck',
    'postRouteLec',
    'RCX',
    'sta',
    'powerAnalysis',
    'emir',
    'Harden',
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
      parameterCatalog: [
        { id: 'replay.enabled', display_key: 'replay_enabled' },
        { id: 'geometry.mode', display_key: 'geometry_mode' },
        { id: 'geometry.snapshot', display_key: 'geometry_snapshot' },
        { id: 'geometry.clock_tree', display_key: 'clock_tree' },
      ],
      flowDefinitions: [
        {
          flowId: 'rtl2gds',
          stepIds: rtl2gdsStepIds,
          skippableStepIds: ['lec', 'postRouteLec'],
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
    readProjectManagementManifest: vi.fn<
      (path: string) => Promise<ProjectManifest | null>
    >(async () => null),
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
    listResources: vi.fn(),
    readMpcSpec: vi.fn(),
    pickFiles: vi.fn(),
    pickDirectory: vi.fn(),
    scaffoldTemplate: vi.fn<() => Promise<StudioTemplateScaffoldResult>>(),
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
    readOptionalProjectTextFile: vi.fn<() => Promise<string | null>>(async () => null),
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

vi.mock('@/api/studioSources', () => ({
  studioSourcesApi: { scaffoldTemplate: wizardMocks.scaffoldTemplate },
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    pdkInventory: { resolveBinding: wizardMocks.resolveBinding },
    resources: { list: wizardMocks.listResources, readMpcSpec: wizardMocks.readMpcSpec },
    projectEccConfig: {
      read: wizardMocks.readProjectEccPdkConfig,
      write: wizardMocks.writeProjectEccPdkConfig,
    },
    dialog: {
      pickFiles: wizardMocks.pickFiles,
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
      readOptionalProjectTextFile: wizardMocks.readOptionalProjectTextFile,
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

const readyPdk = {
  id: 'managed-ics55',
  name: 'Managed ICS55',
  pdkId: 'ics55',
  path: '/managed/ics55',
  source: 'managed',
  readiness: 'ready',
  supportsEccDefaults: true,
  defaultResources: {
    techLef: '/managed/ics55/tech.lef',
    cellLefs: ['/managed/ics55/cell.lef'],
    liberty: ['/managed/ics55/cell.lib'],
  },
}

async function chooseCustomRange(wrapper: ReturnType<typeof mount>) {
  const custom = wrapper
    .findAll('button')
    .find((button) => button.text() === 'Custom Step Range')
  await custom?.trigger('click')
  await flushPromises()
}

describe('NewProjectWizard behavior', () => {
  function mountNewWorkspace(initialConfig: WorkspaceWizardInitialConfig = {}) {
    wizardMocks.importedPdks.value = [readyPdk]
    return mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          parameters: { design: 'gcd' },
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
  }

  function wizardControl(wrapper: ReturnType<typeof mount>, label: string) {
    const control = wrapper
      .findAll('button')
      .find((button) => button.text().includes(label))
    if (!control) throw new Error(`Missing wizard control: ${label}`)
    return control
  }

  async function continueWizard(wrapper: ReturnType<typeof mount>) {
    const next = wrapper.get<HTMLButtonElement>(
      '[data-testid="workspace-wizard-continue"]',
    )
    expect(next.element.disabled).toBe(false)
    await next.trigger('click')
    await flushPromises()
  }

  it('inherits the project design name and preserves a design edit when the workspace is renamed', async () => {
    const wrapper = mountNewWorkspace({
      parameters: {},
      project_context: {
        mode: 'select',
        project_root: '/projects/gcd',
        project_name: 'chip',
        project_json_path: '/projects/gcd/project.json',
      },
    })
    const wizard = wrapper.vm as unknown as {
      workspaceName: string
      config: { parameters: { design: string } }
    }
    expect(wizard.config.parameters.design).toBe('chip')
    wizard.config.parameters.design = 'custom_chip'
    wizard.workspaceName = 'ws_0002'
    await flushPromises()
    expect(wizard.config.parameters.design).toBe('custom_chip')
    wrapper.unmount()
  })

  it('debounces HDL discovery for project-name edits without delaying the source load', async () => {
    const wrapper = mountNewWorkspace({ parameters: {}, rtl_list: ['/project/chip.v'] })
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      projectContext: { project_name: string }
    }
    try {
      wizard.currentStep = 2
      await flushPromises()
      wizardMocks.discoverHdlModules.mockClear()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      wizard.projectContext.project_name = 'chip'
      await vi.advanceTimersByTimeAsync(150)
      wizard.projectContext.project_name = 'chip2'
      await vi.advanceTimersByTimeAsync(249)
      expect(wizardMocks.discoverHdlModules).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(wizardMocks.discoverHdlModules).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ designName: 'chip2' }),
      )
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  const templateRoot = '/projects/my-starter'
  const templateRtl = `${templateRoot}/rtl/gcd.v`
  const templateSdc = `${templateRoot}/constraints/design.sdc`
  const scaffoldResult: StudioTemplateScaffoldResult = {
    targetDir: templateRoot,
    templateId: 'gcd',
    projectName: 'gcd',
    topModule: 'gcd',
    frequencyMhz: 100,
    rtlFiles: [templateRtl],
    sdcFile: templateSdc,
    writtenFiles: [templateRtl, templateSdc],
  }

  it('scaffolds into a picked project root and carries the RTL and timing inputs forward', async () => {
    wizardMocks.pickDirectory.mockResolvedValueOnce(templateRoot)
    wizardMocks.scaffoldTemplate.mockResolvedValueOnce(scaffoldResult)
    wizardMocks.discoverHdlModules.mockResolvedValueOnce({
      candidates: ['gcd'],
      status: 'complete',
      suggested: 'gcd',
    })
    const wrapper = mountNewWorkspace({ directory: undefined })
    await flushPromises()
    expect(wrapper.findComponent(DesignTemplatePicker).exists()).toBe(false)
    await wizardControl(wrapper, 'Create Project').trigger('click')
    await wizardControl(wrapper, 'Use Template').trigger('click')
    await flushPromises()
    expect(wizardMocks.pickDirectory).toHaveBeenLastCalledWith({
      title: 'Select Project Root',
    })
    expect(wizardMocks.scaffoldTemplate).toHaveBeenLastCalledWith(templateRoot, 'gcd')
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="gcd_backend"]').element.value,
    ).toBe('gcd')
    expect(wrapper.get(`p[title="${templateRoot}"]`).text()).toBe(templateRoot)
    expect(
      wrapper.getComponent(DesignTemplatePicker).get('[role="status"]').text(),
    ).toContain('Template gcd applied.')
    expect(wrapper.getComponent(RtlImportStep).props('verilog')).toEqual([templateRtl])
    const config = (wrapper.vm as unknown as { $: { setupState: { config: unknown } } }).$
      .setupState.config
    expect(config).toMatchObject({
      rtl_list: [templateRtl],
      sdc: templateSdc,
      parameters: { top_module: 'gcd', frequency_max: 100 },
      project_context: { project_root: templateRoot, project_name: 'gcd' },
    })
    await continueWizard(wrapper)
    expect(wrapper.findComponent(DesignTemplatePicker).exists()).toBe(false)
    wrapper.unmount()
  })

  it('leaves the form alone when the template directory chooser is canceled', async () => {
    wizardMocks.pickDirectory.mockResolvedValueOnce(null)
    wizardMocks.scaffoldTemplate.mockClear()
    const wrapper = mountNewWorkspace({ directory: undefined })
    await wizardControl(wrapper, 'Create Project').trigger('click')
    await wizardControl(wrapper, 'Use Template').trigger('click')
    await flushPromises()
    expect(wizardMocks.scaffoldTemplate).not.toHaveBeenCalled()
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="gcd_backend"]').element.value,
    ).toBe('')
    expect(
      wrapper.getComponent(DesignTemplatePicker).find('[role="status"]').exists(),
    ).toBe(false)
    wrapper.unmount()
  })

  it('uses the current project root and retains the project name', async () => {
    wizardMocks.pickDirectory.mockClear()
    wizardMocks.scaffoldTemplate.mockResolvedValueOnce(scaffoldResult)
    const wrapper = mountNewWorkspace({ directory: `${templateRoot}/ws_0001` })
    await flushPromises()
    await wizardControl(wrapper, 'Create Project').trigger('click')
    await wizardControl(wrapper, 'Use Template').trigger('click')
    await flushPromises()
    expect(wizardMocks.pickDirectory).not.toHaveBeenCalled()
    expect(wizardMocks.scaffoldTemplate).toHaveBeenLastCalledWith(templateRoot, 'gcd')
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="gcd_backend"]').element.value,
    ).toBe('my-starter')
    const { setLocale } = useI18n()
    try {
      setLocale('zh-CN')
      await flushPromises()
      expect(
        wrapper.getComponent(DesignTemplatePicker).get('[role="status"]').text(),
      ).toContain('已应用模板 gcd')
    } finally {
      setLocale('en')
      wrapper.unmount()
    }
  })

  it.each<WorkspaceWizardInitialConfig>([
    { standaloneWorkspace: true },
    { source_context: { workspaceId: 'ws_0001' } },
  ])(
    'omits the template picker for other workspace workflows (%j)',
    async (initialConfig) => {
      const wrapper = mountNewWorkspace(initialConfig)
      await flushPromises()
      if (!initialConfig.standaloneWorkspace)
        await wizardControl(wrapper, 'Create Project').trigger('click')
      expect(wrapper.findComponent(DesignTemplatePicker).exists()).toBe(false)
      wrapper.unmount()
    },
  )

  it('requires visible confirmation to override an unavailable declaration with the sole eligible PDK', async () => {
    wizardMocks.readProjectEccPdkConfig.mockResolvedValueOnce({
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/unavailable/ics55',
      externalPaths: [],
      overrides: {},
    })
    wizardMocks.scanPdkDirectory.mockRejectedValueOnce(new Error('PDK root unavailable'))
    const wrapper = mountNewWorkspace({ rtl_list: ['/rtl/gcd.v'] })
    await flushPromises()
    await continueWizard(wrapper)
    const next = wrapper.get<HTMLButtonElement>(
      '[data-testid="workspace-wizard-continue"]',
    )
    expect(next.element.disabled).toBe(true)
    const { setLocale } = useI18n()
    try {
      setLocale('zh-CN')
      await flushPromises()
      expect(wrapper.text()).toContain('ecc.toml 中的 PDK 与任何可用安装均不匹配')
      expect(wrapper.text()).toContain('复用项目中已导入的 RTL 文件')
    } finally {
      setLocale('en')
      await flushPromises()
    }
    await wizardControl(wrapper, 'Use this installation').trigger('click')
    await continueWizard(wrapper)
    await wrapper.get('[data-testid="workspace-wizard-create"]').trigger('click')
    expect(wrapper.emitted('create')).toEqual([
      [
        expect.objectContaining({
          pdk_installation_id: readyPdk.id,
          pdk_root: readyPdk.path,
        }),
        false,
      ],
    ])
    wrapper.unmount()
  })

  it('requires PDK override confirmation again after switching away from a project and back', async () => {
    const declaration = {
      exists: true,
      pdkName: 'ics55',
      pdkRoot: '/unavailable/ics55',
      externalPaths: [],
      overrides: {},
    }
    let finishRead!: (value: ProjectEccPdkConfigReadResult) => void
    wizardMocks.readProjectEccPdkConfig
      .mockClear()
      .mockResolvedValueOnce(declaration)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRead = resolve
          }),
      )
    wizardMocks.scanPdkDirectory
      .mockRejectedValueOnce(new Error('PDK root unavailable'))
      .mockRejectedValueOnce(new Error('PDK root unavailable'))
    const wrapper = mountNewWorkspace({ rtl_list: ['/rtl/gcd.v'] })
    await flushPromises()
    await continueWizard(wrapper)
    const next = () =>
      wrapper.get<HTMLButtonElement>('[data-testid="workspace-wizard-continue"]')
    expect(next().element.disabled).toBe(true)
    await wizardControl(wrapper, 'Use this installation').trigger('click')
    expect(next().element.disabled).toBe(false)
    await wizardControl(wrapper, 'Back').trigger('click')

    for (const root of ['/projects/other', '/projects/gcd']) {
      wizardMocks.pickDirectory.mockResolvedValueOnce(root)
      await wizardControl(wrapper, 'Browse').trigger('click')
      await flushPromises()
    }
    await continueWizard(wrapper)
    expect(wizardMocks.readProjectEccPdkConfig.mock.calls).toHaveLength(2)
    expect(wizardMocks.readProjectEccPdkConfig).toHaveBeenLastCalledWith('/projects/gcd')
    expect(next().element.disabled).toBe(true)

    finishRead(declaration)
    await flushPromises()
    expect(wrapper.text()).toContain('/unavailable/ics55')
    expect(next().element.disabled).toBe(true)
    await wizardControl(wrapper, 'Use this installation').trigger('click')
    await continueWizard(wrapper)
    expect(
      wrapper.get<HTMLButtonElement>('[data-testid="workspace-wizard-create"]').element
        .disabled,
    ).toBe(false)
    wrapper.unmount()
  })

  it('creates a post-synthesis workspace through the visible stage and file controls', async () => {
    const wrapper = mountNewWorkspace({ standaloneWorkspace: true })
    await flushPromises()
    const panel = wrapper.get('.new-workspace-wizard-panel')
    const stage = wrapper.get<HTMLSelectElement>('#wizard-starting-stage')
    expect(stage.element.value).toBe('Synthesis')
    expect(
      wrapper.get<HTMLButtonElement>('[data-testid="workspace-wizard-continue"]').element
        .disabled,
    ).toBe(true)
    await stage.setValue('CTS')
    expect(wrapper.findComponent(RtlImportStep).exists()).toBe(false)
    expect(wrapper.text()).toContain('Import a synthesized netlist and a starting DEF')
    await continueWizard(wrapper)
    expect(panel.attributes('data-current-step')).toBe('2')

    const next = wrapper.get('[data-testid="workspace-wizard-continue"]')
    expect(next.attributes('title')).toBe('Select the post-synthesis Verilog netlist.')
    expect(wrapper.text()).toContain(next.attributes('title'))
    await wizardControl(wrapper, 'Verilog').trigger('click')
    wizardMocks.discoverHdlModules.mockResolvedValueOnce({
      candidates: [],
      status: 'complete',
      suggested: '',
    })
    wizardMocks.pickFiles.mockResolvedValueOnce(['/inputs/netlist.v'])
    await wizardControl(wrapper, 'Import Verilog').trigger('click')
    await flushPromises()
    expect(next.attributes('title')).toBe('Select the input DEF file.')
    await wizardControl(wrapper, 'DEF').trigger('click')
    wizardMocks.pickFiles.mockResolvedValueOnce(['/inputs/start.def'])
    await wizardControl(wrapper, 'Import DEF').trigger('click')
    await flushPromises()
    await continueWizard(wrapper)
    expect(panel.attributes('data-current-step')).toBe('3')
    expect(wizardControl(wrapper, 'Custom Step Range').attributes('aria-pressed')).toBe(
      'true',
    )
    const flowStart = wrapper.get<HTMLSelectElement>('#workspace-flow-start')
    expect(flowStart.element.value).toBe('CTS')
    await flowStart.setValue('route')
    await wizardControl(wrapper, 'Project & Inputs').trigger('click')
    expect(wrapper.get<HTMLSelectElement>('#wizard-starting-stage').element.value).toBe(
      'route',
    )
    await continueWizard(wrapper)
    await continueWizard(wrapper)
    await wrapper.get('[data-testid="workspace-wizard-create"]').trigger('click')
    expect(wrapper.emitted('create')).toEqual([
      [
        expect.objectContaining({
          design_input_mode: 'post_synthesis',
          origin_def: '/inputs/start.def',
          origin_verilog: '/inputs/netlist.v',
          rtl_list: [],
          flow_config: expect.objectContaining({ start_step: 'route' }),
        }),
        false,
      ],
    ])
    wrapper.unmount()
  })

  it('opens a template-only request in create mode with the selected MPC design', async () => {
    const mpc = {
      resource_id: 'mpc:Frame',
      installed_version: '1.0.0',
      display_name: 'Frame',
      path: '/mpcs/Frame',
      spec_path: '/mpcs/Frame/spec/spec.json.in',
      design: { index: 1, design_name: 'Second' },
      core_template: { module: 'Second' },
    }
    wizardMocks.readMpcSpec.mockResolvedValueOnce({
      resource_id: mpc.resource_id,
      installed_version: mpc.installed_version,
      spec_path: mpc.spec_path,
      spec: {
        designs: [
          { design_name: 'First', core_template: { module: 'First' } },
          { design_name: 'Second', core_template: mpc.core_template },
        ],
      },
    })
    const wrapper = mountNewWorkspace({
      directory: undefined,
      designTool: 'backend',
      mpc,
    })
    await flushPromises()
    const selection = wrapper.getComponent({ name: 'WorkspaceMpcSelection' })
    expect(selection.props('modelValue')).toEqual(mpc)
    expect(selection.get('summary').text()).toContain('Frame / Second')
    wrapper.unmount()
  })

  it('clears the catalog MPC when selecting an existing project without RTL', async () => {
    wizardMocks.readMpcSpec.mockResolvedValueOnce({
      resource_id: 'mpc:Frame',
      installed_version: '1.0.0',
      spec_path: '/mpcs/Frame/spec/spec.json.in',
      spec: { designs: [{ design_name: 'Frame', core_template: { module: 'Frame' } }] },
    })
    const wrapper = mountNewWorkspace({
      directory: undefined,
      designTool: 'backend',
      mpc: {
        resource_id: 'mpc:Frame',
        installed_version: '1.0.0',
        display_name: 'Catalog Frame',
        path: '/mpcs/Frame',
        spec_path: '/mpcs/Frame/spec/spec.json.in',
        design: { index: 0, design_name: 'Frame' },
        core_template: { module: 'Frame' },
      },
    })
    await flushPromises()
    expect(
      wrapper.getComponent({ name: 'WorkspaceMpcSelection' }).props('modelValue'),
    ).toMatchObject({
      resource_id: 'mpc:Frame',
    })
    const projectRoot = '/projects/existing'
    wizardMocks.pickDirectory.mockResolvedValueOnce(projectRoot)
    const manifest: ProjectManifest = {
      schema_version: 1,
      project_type: 'backend',
      project_id: 'proj_existing',
      name: 'existing',
      design_name: 'existing',
      description: '',
      root_path: projectRoot,
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      base_design: { rtl_list: [], top_module: '' },
      objectives: { primary: 'timing', directions: {} },
      workspaces: [],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
    }
    wizardMocks.readProjectManagementManifest.mockImplementation(async (path: string) =>
      path === projectRoot ? manifest : null,
    )
    await wizardControl(wrapper, 'Select Project').trigger('click')
    await wizardControl(wrapper, 'Browse').trigger('click')
    await flushPromises()
    const state = (
      wrapper.vm as unknown as { $: { setupState: Record<string, unknown> } }
    ).$.setupState
    expect(state.projectMpc).toBeNull()
    expect(state.mpcDesignProject).toBe(false)
    expect(
      wrapper.get<HTMLButtonElement>('[data-testid="workspace-wizard-continue"]').element
        .disabled,
    ).toBe(true)
    wrapper.unmount()
  })

  it('blocks Continue while a newly selected MPC spec is pending and ignores older responses', async () => {
    const template = (name: string) => ({
      id: `mpc:${name}`,
      name,
      display_name: name,
      type: 'mpc',
      status: 'installed',
      path: `/mpcs/${name}`,
      installed_version: '1.0.0',
      health: { status: 'ok', managed: true },
    })
    const spec = (name: string): MpcSpecReadResult => ({
      resource_id: `mpc:${name}`,
      installed_version: '1.0.0',
      spec_path: `/mpcs/${name}/spec/spec.json.in`,
      spec: { designs: [{ design_name: name, core_template: { module: name } }] },
    })
    let finishB!: (value: MpcSpecReadResult) => void
    let finishStaleA!: (value: MpcSpecReadResult) => void
    wizardMocks.listResources.mockResolvedValueOnce({
      diagnostics: [],
      resources: [template('TemplateA'), template('TemplateB')],
    })
    wizardMocks.readMpcSpec
      .mockResolvedValueOnce(spec('TemplateA'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStaleA = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishB = resolve
          }),
      )

    const wrapper = mountNewWorkspace()
    await flushPromises()
    await wizardControl(wrapper, 'Create Project').trigger('click')
    const selection = wrapper.getComponent({ name: 'WorkspaceMpcSelection' })
    const details = selection.get<HTMLDetailsElement>('details')
    details.element.open = true
    await details.trigger('toggle')
    await flushPromises()
    const packageSelect = selection.get('select')
    const next = wrapper.get<HTMLButtonElement>(
      '[data-testid="workspace-wizard-continue"]',
    )
    await packageSelect.setValue('mpc:TemplateA')
    await flushPromises()
    expect(next.element.disabled).toBe(false)
    expect(selection.get('summary').text()).toContain('TemplateA')

    await packageSelect.setValue('')
    await packageSelect.setValue('mpc:TemplateA')
    await packageSelect.setValue('mpc:TemplateB')
    expect(selection.get('summary').text()).not.toContain('TemplateA')
    expect(wrapper.text()).toContain('Reading the MPC specification')
    expect(next.element.disabled).toBe(true)
    await next.trigger('click')
    expect(
      wrapper.get('.new-workspace-wizard-panel').attributes('data-current-step'),
    ).toBe('1')
    expect(wrapper.emitted('create')).toBeUndefined()

    finishB(spec('TemplateB'))
    await flushPromises()
    finishStaleA(spec('TemplateA'))
    await flushPromises()
    expect(selection.get('summary').text()).toContain('TemplateB')
    await continueWizard(wrapper)
    await continueWizard(wrapper)
    await wrapper.get('[data-testid="workspace-wizard-create"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      mpc: { resource_id: 'mpc:TemplateB' },
      parameters: { top_module: 'TemplateB' },
    })
    wrapper.unmount()
  })

  it('restores the multi-design MPC selector and its selected design on returning to Step 1', async () => {
    const resourceId = 'mpc:Frame'
    const spec: MpcSpecReadResult = {
      resource_id: resourceId,
      installed_version: '1.0.0',
      spec_path: '/mpcs/Frame/spec/spec.json.in',
      spec: {
        designs: ['First', 'Second'].map((name) => ({
          design_name: name,
          core_template: { module: name },
        })),
      },
    }
    const catalog = {
      diagnostics: [],
      resources: [
        {
          id: resourceId,
          name: 'Frame',
          display_name: 'Frame',
          type: 'mpc',
          status: 'installed',
          path: '/mpcs/Frame',
          installed_version: '1.0.0',
          health: { status: 'ok', managed: true },
        },
      ],
    }
    wizardMocks.listResources
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce(catalog)
    wizardMocks.readMpcSpec
      .mockClear()
      .mockResolvedValueOnce(spec)
      .mockResolvedValueOnce(spec)
    const wrapper = mountNewWorkspace()
    await flushPromises()
    await wizardControl(wrapper, 'Create Project').trigger('click')
    const selection = () => wrapper.getComponent({ name: 'WorkspaceMpcSelection' })
    const openCatalog = async () => {
      const details = selection().get<HTMLDetailsElement>('details')
      details.element.open = true
      await details.trigger('toggle')
      await flushPromises()
    }
    await openCatalog()
    const selects = () => selection().findAll<HTMLSelectElement>('select')
    await selects()[0].setValue(resourceId)
    await flushPromises()
    await selects()[1].setValue('1')
    expect(selection().get('summary').text()).toContain('Second')
    await continueWizard(wrapper)
    expect(wrapper.findComponent({ name: 'WorkspaceMpcSelection' }).exists()).toBe(false)

    await wizardControl(wrapper, 'Back').trigger('click')
    await flushPromises()
    expect(wizardMocks.readMpcSpec.mock.calls).toEqual([[resourceId], [resourceId]])
    await openCatalog()
    expect(selects()[1].isVisible()).toBe(true)
    expect(
      selects()[1]
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['First', 'Second'])
    expect(selects()[1].element.value).toBe('1')
    await selects()[1].setValue('0')
    expect(selection().get('summary').text()).toContain('First')
    wrapper.unmount()
  })

  it.each(['version mismatch', 'read failure'])(
    'clears a stale MPC selection and blocks Continue on a %s when returning to Step 1',
    async (failure) => {
      const resourceId = 'mpc:Frame'
      const catalog = (version: string) => ({
        diagnostics: [],
        resources: [
          {
            id: resourceId,
            name: 'Frame',
            display_name: 'Frame',
            type: 'mpc',
            status: 'installed',
            path: '/mpcs/Frame',
            installed_version: version,
            health: { status: 'ok', managed: true },
          },
        ],
      })
      const spec = (version: string): MpcSpecReadResult => ({
        resource_id: resourceId,
        installed_version: version,
        spec_path: '/mpcs/Frame/spec/spec.json.in',
        spec: { designs: [{ design_name: 'Frame', core_template: { module: 'frame' } }] },
      })
      wizardMocks.listResources.mockResolvedValueOnce(catalog('1.0.0'))
      wizardMocks.readMpcSpec.mockResolvedValueOnce(spec('1.0.0'))

      const wrapper = mountNewWorkspace({ rtl_list: ['/rtl/gcd.v'] })
      await flushPromises()
      await wizardControl(wrapper, 'Create Project').trigger('click')
      const selection = () => wrapper.getComponent({ name: 'WorkspaceMpcSelection' })
      const openCatalog = async () => {
        const details = selection().get<HTMLDetailsElement>('details')
        details.element.open = true
        await details.trigger('toggle')
        await flushPromises()
      }
      await openCatalog()
      await selection().get('select').setValue(resourceId)
      await flushPromises()
      expect(selection().props('modelValue')).toMatchObject({
        resource_id: resourceId,
        installed_version: '1.0.0',
      })
      await continueWizard(wrapper)
      expect(
        wrapper.get('.new-workspace-wizard-panel').attributes('data-current-step'),
      ).toBe('2')

      wizardMocks.listResources.mockResolvedValueOnce(catalog('2.0.0'))
      if (failure === 'read failure') {
        wizardMocks.readMpcSpec.mockRejectedValueOnce(new Error('MPC spec unavailable'))
      } else {
        wizardMocks.readMpcSpec.mockResolvedValueOnce(spec('2.0.0'))
      }
      await wizardControl(wrapper, 'Back').trigger('click')
      await flushPromises()

      const alert = () => selection().get('[role="alert"]')
      const { t } = useI18n()
      const expectedError =
        failure === 'read failure'
          ? t('mpcReadError', { error: 'Error: MPC spec unavailable' })
          : t('mpcTemplateChanged')
      expect(alert().text()).toBe(expectedError)
      expect(alert().isVisible()).toBe(true)
      expect(selection().props('modelValue')).toBeNull()
      const next = wrapper.get<HTMLButtonElement>(
        '[data-testid="workspace-wizard-continue"]',
      )
      expect(next.element.disabled).toBe(true)

      await openCatalog()
      expect(alert().text()).toBe(expectedError)
      const packageSelect = selection().get<HTMLSelectElement>('select')
      expect(packageSelect.element.selectedIndex).toBe(-1)
      if (failure === 'read failure') {
        await packageSelect.setValue('')
        expect(selection().props('modelValue')).toBeNull()
      } else {
        wizardMocks.readMpcSpec.mockResolvedValueOnce(spec('2.0.0'))
        await packageSelect.setValue(resourceId)
        await flushPromises()
        expect(selection().props('modelValue')).toMatchObject({
          installed_version: '2.0.0',
        })
      }
      expect(selection().find('[role="alert"]').exists()).toBe(false)
      expect(next.element.disabled).toBe(false)
      wrapper.unmount()
    },
  )

  it.each([true, false])(
    'preserves execution mode %s across Flow Setup edits and submission',
    async (mode) => {
      wizardMocks.importedPdks.value = [readyPdk]

      const wrapper = mount(NewProjectWizard, {
        props: {
          initialConfig: {
            standaloneWorkspace: true,
            directory: '/workspace/gcd',
            lockWorkspaceDirectory: true,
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
      wizard.currentStep = 2
      await flushPromises()
      wizard.currentStep = 3
      await flushPromises()
      await chooseCustomRange(wrapper)
      const control = wrapper.get('#workspace-step-execution')
      expect((control.element as HTMLSelectElement).value).toBe(String(mode))
      expect(wizard.config.flow_config.step_subprocess).toBe(mode)
      await control.setValue(String(!mode))
      await wrapper.get('[data-flow-step-card="postFloorplan"] button').trigger('click')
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
          false,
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)
    expect(wrapper.get('#workspace-step-execution').attributes('disabled')).toBeDefined()
    expect(wizard.config.flow_config).not.toHaveProperty('step_subprocess')
    wrapper.unmount()
  })

  it('accepts the preselected GCD source on Import RTL', async () => {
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
    const wizardWrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          rtl_list: ['/resources/gcd/gcd.v'],
          flow_config: { start_step: 'Synthesis', end_step: 'Harden', steps: [] },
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
    const wizard = wizardWrapper.vm as unknown as { currentStep: number }
    wizard.currentStep = 1
    await flushPromises()

    expect(wizardWrapper.text()).toContain('/resources/gcd/gcd.v')
    const continueButton = wizardWrapper
      .findAll('button')
      .find((button) => button.text() === 'Continue')
    expect(continueButton?.attributes('disabled')).toBeUndefined()
    wizardWrapper.unmount()
  })

  it('discovers RTL on step one and reviews a single-PDK Quick Prototype with opt-in configuration', async () => {
    wizardMocks.importedPdks.value = [readyPdk]
    wizardMocks.discoverHdlModules.mockClear()
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          directory: '/projects/gcd/ws_0001',
          lockWorkspaceDirectory: true,
          standaloneWorkspace: true,
          parameters: { design: 'gcd' },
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
    const wizardPanel = wrapper.get('.new-workspace-wizard-panel')
    const next = () =>
      wrapper.get<HTMLButtonElement>('[data-testid="workspace-wizard-continue"]')
    const button = (text: string) =>
      wrapper.findAll('button').find((item) => item.text() === text)!
    expect(wizardPanel.attributes('data-current-step')).toBe('1')
    expect(wrapper.findAll('aside button')).toHaveLength(3)
    expect(next().element.disabled).toBe(true)

    wrapper.getComponent(RtlImportStep).vm.$emit('update:selection', {
      verilog: ['/rtl/gcd.v'],
      filelist: '',
    })
    await flushPromises()
    expect(wizardMocks.discoverHdlModules).toHaveBeenCalledWith(
      expect.objectContaining({ rtlPaths: ['/rtl/gcd.v'] }),
    )
    await next().trigger('click')
    await flushPromises()
    expect(wizardPanel.attributes('data-current-step')).toBe('2')
    expect(wrapper.get('[aria-label="Top Module Name"]').text()).toContain('gcd_top')
    expect(wrapper.get('[title="/managed/ics55"].rounded-full').text()).toContain(
      'Managed ICS55',
    )
    const overrides = wrapper.get<HTMLDetailsElement>('[data-testid="advanced-pdk"]')
    const constraints = wrapper.get<HTMLDetailsElement>(
      '[data-testid="advanced-design-files"]',
    )
    expect(overrides.element.open).toBe(false)
    expect(constraints.element.open).toBe(false)
    overrides.element.open = true
    constraints.element.open = true
    expect(overrides.text()).toContain('Manual Config')
    expect(constraints.text()).toContain('Import Timing Constraints')
    expect(
      wrapper
        .findAll('#wizard-clock-names option')
        .map((option) => option.attributes('value')),
    ).toContain('sys_clk')

    const utilization = wrapper
      .findAll<HTMLInputElement>('input[type="number"]')
      .find((input) => input.attributes('max') === '1')!
    await utilization.setValue('0.8')
    expect(wrapper.text()).toContain('above 70%')
    await utilization.setValue('0.05')
    expect(wrapper.text()).toContain('below 10%')
    await button('Width / Height').trigger('click')
    expect(wrapper.text()).toContain('Width (µm)')
    await button('Core Utilization').trigger('click')

    await next().trigger('click')
    await flushPromises()
    expect(wizardPanel.attributes('data-current-step')).toBe('3')
    expect(button('Full RTL-to-GDS').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('#workspace-flow-start').exists()).toBe(false)
    await button('Quick Prototype').trigger('click')
    expect(button('Quick Prototype').attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('Synthesis → Routing')
    await chooseCustomRange(wrapper)
    expect(wrapper.get('select[aria-label="End Step"]').element).toBeTruthy()
    expect(wrapper.text()).toContain('Skipped by default')

    const optIn = wrapper
      .findAll('label')
      .find((label) => label.text().includes('Open Step Configuration'))!
    const checkbox = optIn.get<HTMLInputElement>('input')
    expect(checkbox.element.checked).toBe(false)
    await checkbox.setValue(true)
    await wrapper.get('[data-testid="workspace-wizard-create"]').trigger('click')
    expect(wrapper.emitted('create')).toEqual([
      [
        expect.objectContaining({
          pdk_installation_id: readyPdk.id,
          flow_config: expect.objectContaining({
            start_step: 'Synthesis',
            end_step: 'route',
          }),
        }),
        true,
      ],
    ])
    wrapper.unmount()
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
    wizard.currentStep = 2
    await flushPromises()
    await wrapper.find('button[aria-label="Maximize window"]').trigger('click')
    expect(wrapper.find('.new-workspace-wizard-panel').classes()).toContain('max-w-none')
    expect(wrapper.find('.new-workspace-wizard-overlay').classes()).toContain('p-0')
    expect(wizard.currentStep).toBe(2)
    await wrapper.find('button[aria-label="Restore window"]').trigger('click')
    expect(wrapper.find('.new-workspace-wizard-panel').classes()).not.toContain(
      'max-w-none',
    )
    expect(wizard.currentStep).toBe(2)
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
    wizard.currentStep = 2
    await flushPromises()
    wizard.pdkConfigMode = 'manual'
    wizard.activePdkWizardStep = 'liberty'
    await flushPromises()
    const pickerButton = wrapper.get('button[aria-label^="Select Files for "]')
    expect(pickerButton.text()).toBe('Select Files')
    expect(pickerButton.find('.ri-folder-open-line').exists()).toBe(true)
    await pickerButton.trigger('click')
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
    wizard.currentStep = 2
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
    wizard.currentStep = 2
    await flushPromises()
    expect(wizard.externalPdkPaths).toEqual(['/old/macros'])

    wizard.projectContext.project_root = '/projects/new'
    await flushPromises()
    expect(wizard.externalPdkPaths).toEqual([])
    wrapper.unmount()
  })

  it('retries PDK discovery on returning to step two after a rejected load', async () => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true } },
      global: { stubs: { DesignFileTransfer: true, ...primevueStubs } },
    })
    await flushPromises()
    const wizard = wrapper.vm as unknown as {
      currentStep: number
      hasLoadedPdks: boolean
    }
    wizardMocks.loadPdks.mockClear().mockRejectedValueOnce(Error('inventory unavailable'))
    wizard.currentStep = 2
    await flushPromises()
    expect(wizard.hasLoadedPdks).toBe(false)
    wizard.currentStep = 1
    await flushPromises()
    wizard.currentStep = 2
    await flushPromises()
    expect(wizardMocks.loadPdks).toHaveBeenCalledTimes(2)
    expect(wizard.hasLoadedPdks).toBe(true)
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
      pdkReady: boolean
      config: { pdk_effective_resources?: unknown }
    }
    await wizard.ensurePdksLoaded()
    wizard.currentStep = 2
    await flushPromises()
    expect(wrapper.text()).toContain('/pdks/ics55')
    expect(wrapper.text()).toContain('/pdks/ics55/prtech/tech.lef')
    expect(wrapper.text()).toContain('3 selected')
    expect(wrapper.text()).toContain('No external PDK paths declared.')
    expect(wizard.pdkReady).toBe(true)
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
      pdkReady: boolean
    }
    wizard.currentStep = 2
    await flushPromises()
    expect(wizard.selectedPdkId).toBe('pdk:ics55:canonical')
    expect(wrapper.text()).toContain('/link/pdk')
    expect(wizard.pdkReady).toBe(true)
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
      pdkReady: boolean
    }
    wizard.currentStep = 2
    await flushPromises()
    expect(wizardMocks.readProjectEccPdkConfig).toHaveBeenCalled()
    expect(wizardMocks.scanPdkDirectory).toHaveBeenCalled()
    expect(wizard.pdkOptions).toHaveLength(1)
    expect(wizard.selectedPdkId).toBe('pdk:ics55:relative')
    expect(wizard.pdkReady).toBe(true)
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
    wizard.currentStep = 2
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
    wizard.currentStep = 2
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
            origin_def: '/rtl/demo.def',
            origin_verilog: '/rtl/demo.v',
            parameters: { design: 'demo', clock: 'clk' },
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
      wizard.currentStep = 2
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
        wizard.currentStep = 3
        await flushPromises()
        await chooseCustomRange(wrapper)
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
      expect(wizard.currentStep).toBe(1)
      await button('Continue').trigger('click')
      await flushPromises()
      expect(wizard.currentStep).toBe(2)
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

    for (let step = 1; step < 2; step += 1) {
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

  it('keeps the selected PDK requirement after going Back and switching to Create Project', async () => {
    wizardMocks.resolveBinding.mockReset()
    wizardMocks.readProjectManagementManifest.mockResolvedValueOnce(
      createProjectManifestDraft({
        rootPath: '/projects/gcd',
        name: 'gcd',
        designName: 'gcd',
        projectType: 'backend',
      }),
    )
    const wrapper = mountNewWorkspace({ rtl_list: ['/rtl/gcd.v'] })
    await flushPromises()
    await continueWizard(wrapper)
    expect((wrapper.vm as unknown as { selectedPdkId: string }).selectedPdkId).toBe(
      readyPdk.id,
    )
    await wizardControl(wrapper, 'Back').trigger('click')
    await wizardControl(wrapper, 'Create Project').trigger('click')
    await continueWizard(wrapper)
    await continueWizard(wrapper)
    await wrapper.get('[data-testid="workspace-wizard-create"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      project_context: { mode: 'create' },
      pdk_installation_id: readyPdk.id,
      pdk_requirement: { familyId: readyPdk.pdkId, version: null, manualConfig: null },
    })
    expect(wizardMocks.resolveBinding).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('locks the existing project when Project Hub locks the workspace directory', async () => {
    wizardMocks.pickDirectory.mockClear()
    const wrapper = mountNewWorkspace({ lockWorkspaceDirectory: true })
    await flushPromises()
    const labels = wrapper.findAll('button').map((button) => button.text())
    expect(labels).not.toContain('Create Project')
    expect(labels).not.toContain('Select Project')
    const root = wrapper.get<HTMLInputElement>(
      'input[placeholder="/projects/gcd_backend"]',
    )
    expect(root.element.value).toBe('/projects/gcd')
    await root.trigger('click')
    expect(wizardMocks.pickDirectory).not.toHaveBeenCalled()
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="gcd_backend"]').element.readOnly,
    ).toBe(true)
    wrapper.unmount()
  })

  it.each(['manifest', 'initialConfig'])(
    'switches to Create without resolving a fabricated Project ID for a %s Requirement',
    async (source) => {
      const projectRoot = '/projects/existing'
      const inherited = { familyId: 'old-pdk', manualConfig: null, version: null }
      const explicit = { familyId: 'ics55', manualConfig: null, version: null }
      const manifest = createProjectManifestDraft({
        rootPath: projectRoot,
        name: 'existing',
        designName: 'gcd',
        projectType: 'backend',
      })
      manifest.base_design.pdk_requirement = inherited
      wizardMocks.readProjectManagementManifest.mockResolvedValueOnce(manifest)
      wizardMocks.resolveBinding.mockReset()
      const wrapper = mountNewWorkspace({
        project_context: {
          mode: 'select',
          project_name: 'existing',
          project_root: projectRoot,
          project_json_path: `${projectRoot}/project.json`,
        },
        ...(source === 'initialConfig' ? { pdk_requirement: explicit } : {}),
      })
      await flushPromises()
      const wizard = wrapper.vm as unknown as {
        config: { pdk_requirement?: unknown }
        projectContext: { project_id?: string }
        ensurePdksLoaded(): Promise<void>
        selectedPdkId: string
      }
      expect(wizard.projectContext.project_id).toBe(manifest.project_id)
      expect(wizard.config.pdk_requirement).toEqual(
        source === 'manifest' ? inherited : explicit,
      )
      await wizardControl(wrapper, 'Create Project').trigger('click')
      expect(wizard.projectContext.project_id).toBeUndefined()
      expect(wizard.config.pdk_requirement).toEqual(
        source === 'manifest' ? undefined : explicit,
      )
      await wizard.ensurePdksLoaded()
      expect(wizardMocks.resolveBinding).not.toHaveBeenCalled()
      expect(wizard.selectedPdkId).toBe(readyPdk.id)
      wrapper.unmount()
    },
  )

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

  it('offers Locate and exposes Remove on hover or keyboard focus for an unselected imported PDK', async () => {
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
    wizardMocks.importedPdks.value.push({
      ...wizardMocks.importedPdks.value[0]!,
      id: 'pdk:other:local:missing',
      name: 'Other Missing PDK',
      pdkId: 'other-pdk',
      path: '/pdks/other',
    })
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
    wizard.currentStep = 2
    await flushPromises()

    const locate = wrapper.findAll('button').find((button) => button.text() === 'Locate')
    expect(locate).toBeDefined()
    await locate!.trigger('click')
    expect(wizardMocks.locatePdk).toHaveBeenCalledWith('pdk:vendor:local:missing')
    const remove = wrapper
      .findAll('button[title="Remove PDK"]')
      .find((button) =>
        button.element.closest('.group')?.textContent?.includes('Other Missing PDK'),
      )
    expect(remove?.classes()).toContain('group-hover:opacity-100')
    expect(remove?.classes()).toContain('focus-visible:opacity-100')
    await remove!.trigger('click')
    expect(wizardMocks.removePdk).toHaveBeenCalledWith('pdk:other:local:missing')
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
      pdkBlockedReason: string
    }
    await wizard.ensurePdksLoaded()
    wizard.currentStep = 2
    await flushPromises()

    expect(wrapper.text()).toContain('Unverified')
    expect(wizard.canProceed).toBe(false)
    expect(wizard.pdkBlockedReason).toContain('Tech LEF, Cell LEF, Liberty')
    const footer = wrapper.get('footer')
    expect(footer.text()).toContain('Back')
    expect(footer.get('[role="status"]').text()).toContain(wizard.pdkBlockedReason)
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
    wizard.currentStep = 1
    await flushPromises()
    expect(wizard.importedDesignSource).toBeNull()
    expect(wizard.canProceed).toBe(false)
    expect(wrapper.text()).toContain(
      'Select RTL files or a filelist to import into the project rtl/ folder.',
    )
    wrapper.unmount()
  })

  it('reuses design files, chip identity and flow settings from the selected Project', async () => {
    wizardMocks.readOptionalProjectTextFile.mockResolvedValueOnce(`
      [params.replay]
      enabled = false
      [params.geometry]
      mode = "lazy"
      clock_tree = false
      [params.sta]
      max_parallel_corners = 2
    `)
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
      parameters: {
        top_module: 'gcd_top',
        clock: 'clk_i',
        replay_enabled: false,
        geometry_mode: 'lazy',
        clock_tree: false,
        sta_max_parallel_corners: 2,
      },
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
      designFilesReady(): boolean
      config: { rtl_list: string[] }
      currentStep: number
      filelistPath: string
      effectiveSynthesisDesignInputs(): {
        rtlPaths: string[]
        filelistPath: string
      } | null
    }
    wizard.currentStep = 2
    wizard.config.rtl_list = ['/rtl/top.v']
    wizard.filelistPath = '/rtl/sources.f'
    await flushPromises()
    // Exclusivity is enforced by the Import RTL step; a programmatic both-set
    // state deterministically resolves to the filelist.
    expect(wizard.effectiveSynthesisDesignInputs()).toMatchObject({
      filelistPath: '/rtl/sources.f',
    })
    expect(wizard.designFilesReady()).toBe(true)
    wrapper.unmount()
  })

  it.each(['toml', 'tcl', 'sdc', 'sdc.gz'])(
    'imports timing constraints with a %s extension from the picker',
    async (extension) => {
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
      const wizard = wrapper.vm as unknown as {
        currentStep: number
        config: { sdc?: string }
      }
      await flushPromises()
      wizard.currentStep = 2
      await flushPromises()
      const button = wrapper
        .findAll('button')
        .find((item) => item.text() === 'Import Timing Constraints')!
      wizardMocks.pickFiles.mockResolvedValueOnce(['/constraints/clocks.pdf'])
      await button.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain(
        'Please select a TOML, TCL, or SDC timing constraints file.',
      )
      const path = `/constraints/clocks.${extension}`
      wizardMocks.pickFiles.mockResolvedValueOnce([path])
      await button.trigger('click')
      await flushPromises()
      expect(wizard.config.sdc).toBe(path)
      expect(wrapper.text()).not.toContain(
        'Please select a TOML, TCL, or SDC timing constraints file.',
      )
      wrapper.unmount()
    },
  )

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
    wizard.currentStep = 1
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
    wizard.currentStep = 2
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
      specReady(): boolean
      currentStep: number
      refreshTopModuleDiscovery(): Promise<void>
      topModuleDiscovery: { status: string; candidates: string[]; suggested: string }
    }
    wizard.currentStep = 2
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()

    expect(wizardMocks.discoverHdlModules).not.toHaveBeenCalled()
    expect(wizard.topModuleDiscovery).toMatchObject({
      status: 'complete',
      candidates: ['gcd'],
      suggested: 'gcd',
    })
    expect(wizard.specReady()).toBe(true)
    expect(wrapper.text()).not.toContain('Return to Import RTL')
    wrapper.unmount()
  })

  describe('ECC pre-creation check', () => {
    async function mountAtSpecSetting(initialConfig: WorkspaceWizardInitialConfig = {}) {
      wizardMocks.importedPdks.value = [readyPdk]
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
        currentStep: number
      }
      wizard.currentStep = 2
      await flushPromises()
      return wrapper
    }

    async function mountAtReview(initialConfig: WorkspaceWizardInitialConfig = {}) {
      const wrapper = await mountAtSpecSetting(initialConfig)
      const wizard = wrapper.vm as unknown as {
        canProceed: boolean
        currentStep: number
        refreshTopModuleDiscovery(): Promise<void>
      }
      wizard.currentStep = 3
      await wizard.refreshTopModuleDiscovery()
      await flushPromises()
      expect(wizard.canProceed).toBe(true)
      return wrapper
    }

    const createButton = (wrapper: Awaited<ReturnType<typeof mountAtReview>>) =>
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

    it('edits, reviews, and submits the target frequency in MHz', async () => {
      const wrapper = await mountAtSpecSetting()
      try {
        const input = wrapper.get<HTMLInputElement>('#workspace-target-frequency')
        expect(wrapper.get('label[for="workspace-target-frequency"]').text()).toContain(
          'Target Frequency (MHz)',
        )
        expect(wrapper.text()).not.toContain('Target Clock Period (ns)')
        expect(input.element.value).toBe('50')
        expect(input.element.readOnly).toBe(false)

        await input.setValue('125.5')
        await continueWizard(wrapper)
        expect(wrapper.get('dd[title="clk · 125.5 MHz"]').text()).toBe('clk · 125.5 MHz')

        const create = createButton(wrapper)
        await vi.waitFor(() => expect(create.attributes('disabled')).toBeUndefined())
        await create.trigger('click')
        expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
          parameters: { frequency_max: 125.5 },
        })
      } finally {
        wrapper.unmount()
      }
    })

    it('translates the target frequency label when switching to Chinese', async () => {
      const wrapper = await mountAtSpecSetting()
      const { locale, setLocale } = useI18n()
      const originalLocale = locale.value
      try {
        setLocale('zh-CN')
        await flushPromises()
        expect(wrapper.get('label[for="workspace-target-frequency"]').text()).toContain(
          '目标频率（MHz）',
        )
      } finally {
        setLocale(originalLocale)
        wrapper.unmount()
      }
    })

    it('locks the target frequency when timing constraints define the clock', async () => {
      const wrapper = await mountAtSpecSetting({
        reconfigureWorkspace: true,
        sdc: '/projects/gcd/constraints/design.sdc',
        parameters: { frequency_max: 100 },
      })
      try {
        const input = wrapper.get<HTMLInputElement>('#workspace-target-frequency')
        expect(input.element.value).toBe('100')
        expect(input.element.readOnly).toBe(true)
        expect(input.attributes('title')).toBe(
          'Set the clock frequency in Design Files → Timing Constraints.',
        )
      } finally {
        wrapper.unmount()
      }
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
      expect(input.attributes()).toMatchObject({
        min: '1',
        max: '200',
        step: '1',
        'aria-describedby': 'workspace-max-fanout-hint',
      })
      expect(wrapper.get('#workspace-max-fanout-hint').text()).toBe(
        'Integer from 1 to 200.',
      )
      await input.setValue(fanout)

      expect(input.attributes('aria-invalid')).toBe(String(!valid))
      const next = wrapper
        .findAll('footer button')
        .find((button) => button.text() === 'Continue')!
      expect(next.attributes('disabled') === undefined).toBe(valid)
      await next.trigger('click')
      if (valid) {
        await vi.waitFor(() =>
          expect(createButton(wrapper).attributes('disabled')).toBeUndefined(),
        )
        await createButton(wrapper).trigger('click')
      } else {
        expect(wrapper.find('#workspace-max-fanout').exists()).toBe(true)
      }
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
      const wrapper = await mountAtReview()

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
          workspaceSpec: expect.objectContaining({
            parameters: expect.objectContaining({
              'replay.enabled': true,
              'geometry.mode': 'eager',
              'geometry.clock_tree': true,
              'sta.max_parallel_corners': 5,
            }),
          }),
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
      const wrapper = await mountAtReview()

      await vi.waitFor(() =>
        expect(
          wrapper.find('[data-testid="workspace-create-check-warning"]').exists(),
        ).toBe(true),
      )
      expect(wrapper.get('[data-testid="workspace-create-check-plan"]').text()).toBe(
        'ECC steps: Synthesis → Floorplan',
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
      const wrapper = await mountAtReview()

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
      const wrapper = await mountAtReview({ lockWorkspaceDirectory: true })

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
    wizard.currentStep = 2
    await wizard.refreshTopModuleDiscovery()
    await flushPromises()
    expect(wizardMocks.discoverHdlModules).toHaveBeenLastCalledWith(
      expect.objectContaining({ rtlPaths: ['/rtl/empty.v'] }),
    )
    expect(wizard.canProceed).toBe(false)
    expect(wrapper.text()).toContain('Return to Import RTL')
    expect(wrapper.get('footer').text()).toContain('Back')
    expect(wrapper.get('footer [role="status"]').text()).toMatch(/module/i)
    const returnButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Return to Import RTL'))
    expect(returnButton).toBeTruthy()
    await returnButton!.trigger('click')
    await flushPromises()
    expect(wizard.currentStep).toBe(1)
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
    wizard.currentStep = 2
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
    wizard.currentStep = 2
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    const startSelect = wrapper.get('#workspace-flow-start')
    const parallelCorners = wrapper.get('#sta-max-parallel-corners')
    expect(wizardMocks.getWorkspaceCreationModel).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: 'rtl2gds' }),
    )
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('5')
    expect(
      parallelCorners.findAll('option').map((option) => option.element.value),
    ).toEqual(Array.from({ length: 13 }, (_, index) => String(index + 1)))
    await parallelCorners.setValue('13')
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('13')
    expect(wizard.flowStartStep).toBe('Synthesis')
    await startSelect.setValue('CTS')
    await flushPromises()

    expect(wizard.flowStartStep).toBe('CTS')
    expect(wizard.selectedFlowSteps[0]).toBe('CTS')
    expect(wizard.isFlowStepSelected('Synthesis')).toBe(false)
    expect(wizard.isFlowStepSelected('CTS')).toBe(true)
    const checkboxState = () =>
      Object.fromEntries(
        wrapper
          .findAll('[data-flow-step-card]')
          .map((card) => [
            card.attributes('data-flow-step-card'),
            (card.get('input[type="checkbox"]').element as HTMLInputElement).checked,
          ]),
      )
    expect(checkboxState()).toMatchObject({ Synthesis: false, CTS: true })

    const routeCheckbox = wrapper.get(
      '[data-flow-step-card="route"] input[type="checkbox"]',
    )
    expect((routeCheckbox.element as HTMLInputElement).checked).toBe(true)
    await routeCheckbox.trigger('click')
    await flushPromises()
    expect(wizard.flowEndStep).toBe('route')
    expect((routeCheckbox.element as HTMLInputElement).checked).toBe(true)

    await startSelect.setValue('filler')
    await flushPromises()
    expect(wizard.flowStartStep).toBe('filler')
    expect(wizard.flowEndStep).toBe('filler')
    expect(wizard.selectedFlowSteps).toEqual(['filler'])
    expect(checkboxState()).toMatchObject({
      CTS: false,
      route: false,
      filler: true,
    })
    wrapper.unmount()
  })

  it.each([
    { 'geometry.snapshot': false },
    { geometry: { snapshot: false } },
    { geometry_snapshot: false },
    { 'geometry.mode': 'off' },
    { geometry: { mode: 'off' } },
  ])('restores disabled geometry snapshots from %j', async (parameters) => {
    const wrapper = mount(NewProjectWizard, {
      props: { initialConfig: { standaloneWorkspace: true, parameters } },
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
    wizard.currentStep = 3
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('#geometry-mode').element.value).toBe('off')
    const replay = wrapper.get<HTMLInputElement>('[data-testid="replay-capture-toggle"]')
    expect(replay.element.disabled).toBe(true)
    expect(replay.attributes('aria-describedby')).toBe('geometry-mode-description')
    expect(wrapper.get('#geometry-mode-description').text()).toContain(
      'disables Replay and clock-tree visualization',
    )
    wrapper.unmount()
  })

  it('offers only eager and off on a snapshot-only runtime and respects overrides over source settings', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.parameterCatalog = model.discovery.parameterCatalog.filter(
      (entry) => entry.id !== 'geometry.mode',
    )
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          source_config: { parameters: { geometry_mode: 'lazy' } },
          parameters: { 'geometry.snapshot': false },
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
    try {
      await flushPromises()
      const wizard = wrapper.vm as unknown as { currentStep: number }
      wizard.currentStep = 3
      await flushPromises()
      const mode = wrapper.get<HTMLSelectElement>('#geometry-mode')
      expect(mode.element.value).toBe('off')
      expect(Array.from(mode.element.options, (option) => option.value)).toEqual([
        'eager',
        'off',
      ])
      const replay = wrapper.get<HTMLInputElement>(
        '[data-testid="replay-capture-toggle"]',
      )
      await mode.setValue('eager')
      for (const preference of [false, true]) {
        await replay.setValue(preference)
        await mode.setValue('off')
        expect(replay.element.disabled).toBe(true)
        await mode.setValue('eager')
        expect(replay.element.disabled).toBe(false)
        expect(replay.element.checked).toBe(preference)
      }
    } finally {
      wrapper.unmount()
      wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
        wizardMocks.defaultWorkspaceCreationModel(),
      )
    }
  })

  it('keeps clock-tree and Replay preferences across geometry changes and STA settings in its card', async () => {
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
          geometry_mode: string
          replay_enabled: boolean
          sta_max_parallel_corners: number
        }
      }
    }
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    const replay = wrapper.get<HTMLInputElement>('[data-testid="replay-capture-toggle"]')
    expect(replay.element.checked).toBe(true)

    const clockTree = wrapper.get<HTMLInputElement>('#clock-tree-visualization')
    expect(clockTree.element.checked).toBe(true)
    const mode = wrapper.get<HTMLSelectElement>('#geometry-mode')
    expect(mode.element.value).toBe('eager')
    expect(Array.from(mode.element.options, (option) => option.value)).toEqual([
      'eager',
      'lazy',
      'off',
    ])
    for (const preference of [false, true]) {
      await replay.setValue(preference)
      await clockTree.setValue(!preference)
      await mode.setValue('off')
      expect(wizard.config.parameters.geometry_mode).toBe('off')
      expect(clockTree.element.disabled).toBe(true)
      expect(clockTree.attributes('aria-describedby')).toBe('geometry-mode-description')
      expect(replay.element.disabled).toBe(true)
      expect(replay.attributes('aria-describedby')).toBe('geometry-mode-description')
      expect(wizard.config.parameters.clock_tree).toBe(!preference)
      expect(wizard.config.parameters.replay_enabled).toBe(preference)

      await mode.setValue('lazy')
      expect(wrapper.get('#geometry-mode-description').text()).toContain(
        'mainly when Replay is off',
      )
      expect(wizard.config.parameters.geometry_mode).toBe('lazy')
      expect(clockTree.element.disabled).toBe(false)
      expect(clockTree.element.checked).toBe(!preference)
      expect(replay.element.disabled).toBe(false)
      expect(replay.attributes('aria-describedby')).toBeUndefined()
      expect(replay.element.checked).toBe(preference)
      expect(wizard.config.parameters.replay_enabled).toBe(preference)
    }

    const staCard = wrapper.get('[data-flow-step-card="sta"]')
    const parallelCorners = staCard.get('#sta-max-parallel-corners')
    expect((parallelCorners.element as HTMLSelectElement).value).toBe('5')
    await parallelCorners.setValue('1')
    expect(wizard.config.parameters.sta_max_parallel_corners).toBe(1)

    await wrapper.get('[data-flow-step-card="postFloorplan"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#clock-tree-visualization').exists()).toBe(true)
    expect(wrapper.find('#sta-max-parallel-corners').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="preFloorplan"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#clock-tree-visualization').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="CTS"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#clock-tree-visualization').exists()).toBe(true)
    expect(wrapper.find('#sta-max-parallel-corners').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="sta"] button').trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.get('[data-flow-step-card="sta"] #sta-max-parallel-corners')
          .element as HTMLSelectElement
      ).value,
    ).toBe('1')

    wizard.currentStep = 2
    await flushPromises()
    expect(wrapper.text()).not.toContain('Import the starting DEF file')
    expect(wizard.designInputTypes).toEqual([
      expect.objectContaining({ key: 'sdc', required: false }),
    ])

    wizard.currentStep = 2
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    const macroCard = wrapper.get('[data-flow-step-card="macroPlacement"]')
    const manualPlacement = macroCard.get('#macro-manual-placement')
    expect(macroCard.text()).toContain('Manual macro placement')
    expect((manualPlacement.element as HTMLInputElement).checked).toBe(false)

    await manualPlacement.setValue(true)
    expect(wizard.config.parameters.manual_macro_placement).toBe(true)

    await wrapper.get('[data-flow-step-card="preFloorplan"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('#macro-manual-placement').exists()).toBe(false)

    await wrapper.get('[data-flow-step-card="macroPlacement"] button').trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.get('[data-flow-step-card="macroPlacement"] #macro-manual-placement')
          .element as HTMLInputElement
      ).checked,
    ).toBe(true)
    wrapper.unmount()
  })

  it('starts the flow range at a discovered start step and disables earlier cards', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.flowDefinitions[0]!.stepIds = [
      'Synthesis',
      'preFloorplan',
      'preplace',
      'postFloorplan',
      'place',
      'CTS',
      'Harden',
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    await wrapper.get('#workspace-flow-start').setValue('postFloorplan')
    await flushPromises()

    expect(wizard.flowStartStep).toBe('postFloorplan')
    expect(wizard.flowEndStep).toBe('Harden')
    expect(wizard.selectedFlowSteps).toEqual(['postFloorplan', 'place', 'CTS', 'Harden'])
    expect(wizard.isFlowStepSelected('Synthesis')).toBe(false)
    expect(
      (
        wrapper.get('[data-flow-step-card="Synthesis"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked,
    ).toBe(false)
    expect(
      (
        wrapper.get('[data-flow-step-card="postFloorplan"] input[type="checkbox"]')
          .element as HTMLInputElement
      ).checked,
    ).toBe(true)
    expect(
      wrapper.get('[data-flow-step-card="Synthesis"] button').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.get('[data-flow-step-card="postFloorplan"] button').attributes('disabled'),
    ).toBeUndefined()

    await wrapper.get('[data-flow-step-card="Synthesis"]').trigger('click')
    expect(wizard.flowStartStep).toBe('postFloorplan')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('restores a persisted start step from ECC discovery', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.discovery.flowDefinitions[0]!.stepIds = [
      'Synthesis',
      'preFloorplan',
      'preplace',
      'postFloorplan',
      'place',
      'CTS',
      'Harden',
    ]
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(model)
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          flow_config: { start_step: 'preplace', end_step: 'Harden', steps: [] },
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    expect(wrapper.find('[data-flow-step-card="preplace"]').exists()).toBe(false)
    expect(wizard.flowStartStep).toBe('place')
    expect(wizard.selectedFlowSteps[0]).toBe('place')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it('caps the new workspace default when discovery reports a single STA corner', async () => {
    const model = wizardMocks.defaultWorkspaceCreationModel()
    model.parameters[0]!.definition.range = [1, 1]
    wizardMocks.getWorkspaceCreationModel.mockResolvedValueOnce(model)
    const wrapper = mountNewWorkspace({ standaloneWorkspace: true })
    await flushPromises()
    const wizard = wrapper.vm as unknown as { currentStep: number }
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)
    expect(
      wrapper.get<HTMLSelectElement>('#sta-max-parallel-corners').element.value,
    ).toBe('1')
    wrapper.unmount()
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    expect(wizard.flowStepOptions).toEqual([])
    expect(wrapper.text()).toContain('Flow steps are unavailable')
    expect(wrapper.text()).not.toContain('Pre-floorplan')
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
            stepIds: ['Synthesis', 'preFloorplan', 'macroPlacement', 'Harden'],
            skippableStepIds: [],
            defaultSkippedStepIds: [],
          },
          {
            flowId: 'harden',
            stepIds: ['Synthesis', 'customStep', 'Harden'],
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    expect(wizard.flowStepOptions.map((step) => step.name)).toEqual([
      'Synthesis',
      'customStep',
      'Harden',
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
            stepIds: ['Synthesis', 'lec', 'preFloorplan', 'postRouteLec', 'Harden'],
            skippableStepIds: ['lec', 'postRouteLec'],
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    expect([...wizard.skippableFlowStepNames]).toEqual(['lec', 'postRouteLec'])
    expect([...wizard.defaultSkippedFlowStepNames]).toEqual(['lec'])
    expect(wizard.runnableFlowSteps).toEqual([
      'Synthesis',
      'preFloorplan',
      'postRouteLec',
      'Harden',
    ])
    const cards = wrapper.findAll('[data-flow-step-card]')
    const skippedCards = cards.filter((card) => card.text().includes('Skipped'))
    expect(skippedCards).toHaveLength(1)
    expect(skippedCards[0].text()).toContain('LEC')
    expect(skippedCards[0].classes()).toContain('border-dashed')
    const lecCheckbox = skippedCards[0].find('input[type="checkbox"]')
    expect((lecCheckbox.element as HTMLInputElement).checked).toBe(false)
    const skippableCards = cards.filter((card) => card.text().includes('Skippable'))
    expect(skippableCards).toHaveLength(1)
    expect(skippableCards[0].text()).toContain('Post-route LEC')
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
            stepIds: ['Synthesis', 'preFloorplan', 'place', 'sta'],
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    // Default end step 'Harden' is absent from the discovered chain, so the
    // boundary resets to the last discovered step.
    expect(wizard.flowStepOptions.map((step) => step.name)).toEqual([
      'Synthesis',
      'preFloorplan',
      'place',
      'sta',
    ])
    expect(wizard.flowEndStep).toBe('sta')
    expect(wrapper.text()).toContain('Pre-floorplan')
    wrapper.unmount()
    wizardMocks.getWorkspaceCreationModel.mockResolvedValue(
      wizardMocks.defaultWorkspaceCreationModel(),
    )
  })

  it("maps a persisted 'Floorplan' start step to preFloorplan", async () => {
    const wrapper = mount(NewProjectWizard, {
      props: {
        initialConfig: {
          standaloneWorkspace: true,
          flow_config: { start_step: 'Floorplan', end_step: 'Harden', steps: [] },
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
    wizard.currentStep = 3
    await flushPromises()
    await chooseCustomRange(wrapper)

    expect(wizard.flowStartStep).toBe('preFloorplan')
    expect(wizard.selectedFlowSteps[0]).toBe('preFloorplan')
    wrapper.unmount()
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
      expect(wrapper.text()).not.toContain('Pre-floorplan')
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
      replaceExistingWorkspace: true,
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
    expect(wrapper.get('#frontend-wizard-title').text()).toBe('Reconfigure Workspace')
    const frontend = wrapper.getComponent(FrontendProjectWizard)
    ;(frontend.vm as unknown as { currentStep: number }).currentStep = 3
    await flushPromises()
    expect(frontend.findAll('button').map((button) => button.text())).toContain(
      'Save Changes',
    )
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
    wizardMocks.importedPdks.value = [readyPdk]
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
    for (let step = 0; step < 2; step += 1) {
      await wrapper
        .findAll('button')
        .find((item) => item.text() === 'Continue')!
        .trigger('click')
      await flushPromises()
    }
    expect(wrapper.findComponent(FrontendProjectWizard).exists()).toBe(false)
    await chooseCustomRange(wrapper)
    expect(wrapper.text()).toContain('Pre-floorplan')
    wrapper.unmount()
  })

  it('exposes optional Design Spec in Create Project mode and includes it in the created config', async () => {
    const wrapper = mount(NewProjectWizard, {
      global: {
        stubs: {
          DesignFileTransfer: true,
          PdkResourcePickerDialog: true,
          ...primevueStubs,
        },
      },
    })
    await flushPromises()

    // Hidden in Select Project mode
    expect(wrapper.find('[data-project-spec-draft]').exists()).toBe(false)

    // Switch to Create Project mode
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Create Project')!
      .trigger('click')
    await flushPromises()

    const specSection = wrapper.get('[data-project-spec-draft]')
    await specSection
      .findAll('button')
      .find((b) => b.text() === 'Enable Recommended Signoff Spec')!
      .trigger('click')
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      createConfig(): { project_spec_targets?: unknown }
    }
    expect(vm.createConfig().project_spec_targets).toEqual({
      targetFrequencyMhz: 50,
      minSetupWnsNs: 0,
      minHoldWnsNs: 0,
      maxDrcCount: 0,
    })
    wrapper.unmount()
  })
})
