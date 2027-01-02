import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import {
  backendWorkspaceOptions,
  closeWorkspaceApi,
  createWorkspaceApi,
} from './workspace'

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

function setWindow(value: unknown) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
    writable: true,
  })
}

function restoreWindow() {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow)
    return
  }

  delete (globalThis as { window?: unknown }).window
}

describe('workspace desktop bridge', () => {
  it('sends explicit copy and flat folder options only with RTL selections', async () => {
    const create = vi.fn().mockResolvedValue({ directory: '/demo', workspaceHandle: 'h' })
    setWindow({ ecosDesktop: { runtime: { workspace: { create } } } })
    const options = {
      designTool: 'frontend',
      frontend_design_kind: 'generic_rtl',
      rtl_import_mode: 'copy',
      rtl_preserve_structure: false,
    } as const
    await createWorkspaceApi({ ...options, rtl_list: ['/a.v'] })
    expect(create.mock.calls[0][0].payload).toMatchObject(options)
    await createWorkspaceApi({ ...options, filelist: '/a.f' })
    expect(create.mock.calls[1][0].payload).not.toHaveProperty('rtl_import_mode')
    expect(create.mock.calls[1][0].payload).not.toHaveProperty('rtl_preserve_structure')
  })
  it('sends the generic RTL profile and inputs through the frontend RPC bridge', async () => {
    const create = vi.fn(async (payload: unknown) => {
      expect(() => structuredClone(payload)).not.toThrow()
      return { directory: '/project/ws_0001', workspaceHandle: 'generic-handle' }
    })
    setWindow({ ecosDesktop: { runtime: { workspace: { create } } } })
    await createWorkspaceApi({
      designTool: 'frontend',
      directory: '/project/ws_0001',
      frontend_design_kind: 'generic_rtl',
      filelist: '/rtl/design.f',
      parameters: { top_module: 'counter', clock: '', frequency_max: 75 },
    })
    expect(create).toHaveBeenCalledWith({
      designTool: 'frontend',
      payload: {
        directory: '/project/ws_0001',
        designTool: 'frontend',
        frontend_design_kind: 'generic_rtl',
        filelist: '/rtl/design.f',
        origin_verilog: '',
        rtl_list: [],
        parameters: {
          frontend_design_kind: 'generic_rtl',
          top_module: 'counter',
          clock: '',
          frequency_max: 75,
        },
      },
    })
  })

  afterEach(() => {
    restoreWindow()
  })

  it.each([0, 201, 1.5, NaN])(
    'rejects Max Fanout %s before creation IPC',
    async (fanout) => {
      const execute = vi.fn()
      setWindow({ ecosDesktop: { productCommands: { execute } } })
      const draft = backendWorkspaceOptions(
        {
          directory: '/project/ws_0001',
          pdk: 'ics55',
          pdk_root: '/pdks/ics55',
          origin_def: '',
          origin_verilog: '',
          rtl_list: [],
          parameters: {
            clock: 'clk',
            core_utilization: 0.5,
            design: 'demo',
            frequency_max: 100,
            max_fanout: fanout,
            target_density: 0.6,
            top_module: 'top',
          },
        },
        '/project/ws_0001',
      )

      expect(() => createWorkspaceApi(draft)).toThrow(
        'Max Fanout must be an integer from 1 to 200.',
      )
      expect(execute).not.toHaveBeenCalled()
    },
  )

  it('sends a structured-cloneable request when wizard config is reactive', async () => {
    const create = vi.fn(async (request: unknown) => {
      expect(() => structuredClone(request)).not.toThrow()
      return {
        directory: '/workspace/demo',
        workspaceHandle: 'workspace-handle-1',
      }
    })

    setWindow({
      ecosDesktop: {
        productCommands: {
          execute: create,
        },
      },
    })

    const config = reactive({
      directory: '/workspace/demo',
      filelist: '',
      origin_def: '',
      origin_verilog: '/rtl/top.v',
      parameters: {
        clock: 'clk',
        core_utilization: 0.5,
        design: 'demo',
        frequency_max: 100,
        max_fanout: 20,
        target_density: 0.6,
        top_module: 'top',
      },
      pdk: 'ics55',
      pdk_root: '/pdks/ics55',
      pdk_requirement: {
        familyId: 'ics55',
        manualConfig: null,
        version: null,
      },
      rtl_list: ['/rtl/top.v'],
      sdc: '/constraints/top.sdc',
      flow_config: {
        start_step: 'Synthesis',
        end_step: 'Harden',
        steps: [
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
        ],
      },
    })

    await expect(
      createWorkspaceApi(backendWorkspaceOptions(config, config.directory)),
    ).resolves.toMatchObject({
      response: 'success',
      data: {
        workspace_handle: 'workspace-handle-1',
      },
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'workspace.create',
        payload: expect.objectContaining({
          targetDirectory: '/workspace/demo',
          workspaceBindings: expect.objectContaining({
            inputs: {
              'rtl-1': '/rtl/top.v',
              sdc: '/constraints/top.sdc',
            },
          }),
          workspaceSpec: expect.objectContaining({
            design: expect.objectContaining({ name: 'demo', topModule: 'top' }),
            flow: {
              flowId: 'rtl2gds',
              fromStepId: 'Synthesis',
              throughStepId: 'Harden',
            },
            parameters: {
              'cts.max_fanout': 20,
              'geometry.snapshot': true,
              'sta.max_parallel_corners': 5,
              'design.frequency_mhz': 100,
              'floorplan.core_margin': [0, 0],
              'floorplan.core_util': 0.5,
              'floorplan.die_builder.mode': 'die_util',
              'placement:place.target_density': 0.6,
              'placement:place.stop_overflow': 0.1,
            },
          }),
        }),
      }),
    )
  })

  it('maps wizard display keys onto spec keys through the parameter catalog index', async () => {
    const options = backendWorkspaceOptions(
      {
        directory: '/workspace/catalog',
        origin_def: '',
        origin_verilog: '/rtl/top.v',
        parameters: {
          design: 'demo',
          top_module: 'top',
          frequency_max: 200,
          sta_max_parallel_corners: 3,
          utilization: 0.7,
          max_fanout: 20,
          margin: 2,
          target_density: 0.4,
        },
        pdk: 'ics55',
        pdk_root: '/pdks/ics55',
        rtl_list: ['/rtl/top.v'],
      },
      '/workspace/catalog',
      {
        frequency_max: 'design.frequency_mhz',
        utilization: 'floorplan.core_util',
        die_area_mode: 'floorplan.die_builder.mode',
        margin: 'floorplan.core_margin',
        max_fanout: 'cts.max_fanout',
        target_density: 'place.target_density',
      },
    )

    expect(options.workspaceSpec.parameters).toEqual({
      'geometry.snapshot': true,
      'sta.max_parallel_corners': 3,
      'design.frequency_mhz': 200,
      'floorplan.core_util': 0.7,
      'floorplan.die_builder.mode': 'die_util',
      'floorplan.core_margin': [2, 2],
      'cts.max_fanout': 20,
      'placement:place.target_density': 0.4,
      'placement:place.stop_overflow': 0.1,
    })
  })

  it('falls back to built-in spec keys and reads the legacy utilization alias', async () => {
    const options = backendWorkspaceOptions(
      {
        directory: '/workspace/legacy',
        origin_def: '',
        origin_verilog: '/rtl/top.v',
        parameters: {
          design: 'demo',
          top_module: 'top',
          utilitization: 0.45,
          die_area_mode: 'utilitization_margin',
        },
        pdk: 'ics55',
        pdk_root: '/pdks/ics55',
        rtl_list: ['/rtl/top.v'],
      },
      '/workspace/legacy',
      null,
    )

    expect(options.workspaceSpec.parameters).toMatchObject({
      'floorplan.core_util': 0.45,
      'floorplan.die_builder.mode': 'die_util',
    })
  })

  it('keeps explicit ICS55 settings and starts a blank v2 form at the shared core utilization', () => {
    const payload = (values: Record<string, unknown>, version: string | null = 'v2') =>
      backendWorkspaceOptions(
        {
          directory: '/workspace/candidate',
          origin_def: '',
          origin_verilog: '/rtl/top.v',
          rtl_list: [],
          parameters: values,
          pdk: 'ics55',
          pdk_root: '/pdks/ics55',
          pdk_requirement: { familyId: 'ics55', manualConfig: null, version },
        },
        '/workspace/candidate',
      ).workspaceSpec.parameters
    expect(payload({})).toMatchObject({ 'floorplan.core_util': 0.45 })
    expect(payload({}, null)).toMatchObject({ 'floorplan.core_util': 0.45 })
    expect(payload({ core_utilization: 0.48 })).toMatchObject({
      'floorplan.core_util': 0.48,
    })
    expect(payload({ utilization: 0.37 })).toMatchObject({ 'floorplan.core_util': 0.37 })
    expect(
      payload({ die_area_mode: 'width_height', die_height: 800, die_width: 950 }),
    ).toMatchObject({
      'floorplan.die_builder.mode': 'die_size',
      'floorplan.die_builder.die_size.width_micron': 950,
      'floorplan.die_builder.die_size.height_micron': 800,
    })
  })

  it('omits RTL inputs when a filelist is present', async () => {
    const options = backendWorkspaceOptions(
      {
        directory: '/workspace/filelist',
        filelist: '/design/sources.f',
        origin_def: '',
        origin_verilog: '/rtl/top.v',
        parameters: { design: 'demo', top_module: 'top' },
        pdk: 'ics55',
        pdk_root: '/pdks/ics55',
        rtl_list: ['/rtl/top.v'],
        sdc: '/constraints/top.sdc',
      },
      '/workspace/filelist',
    )

    expect(options.workspaceSpec.inputs).toEqual([
      { inputId: 'filelist', role: 'filelist' },
      { inputId: 'sdc', role: 'sdc' },
    ])
    expect(options.workspaceBindings.inputs).toEqual({
      filelist: '/design/sources.f',
      sdc: '/constraints/top.sdc',
    })
  })

  it('keeps the clock budget for a new netlist project without an SDC', () => {
    const config = {
      directory: '/projects/minirv/ws_0001',
      project_context: {
        mode: 'create' as const,
        project_name: 'minirv',
        project_root: '/projects/minirv',
        project_json_path: '/projects/minirv/project.json',
      },
      design_input_mode: 'post_synthesis' as const,
      flow_config: {
        start_step: 'pre_floorplan',
        end_step: 'harden',
        steps: ['pre_floorplan', 'harden'],
      },
      origin_def: '',
      origin_verilog: '/source/MiniRV_Synthesis.v.gz',
      parameters: { design: 'minirv', top_module: 'MiniRV', frequency_max: 75 },
      pdk: 'ics55',
      pdk_root: '/pdks/ics55',
      rtl_list: [],
    }
    const options = backendWorkspaceOptions(config, config.directory)
    expect(options.workspaceSpec.parameters).toMatchObject({ 'design.frequency_mhz': 75 })
    const constrained = backendWorkspaceOptions(
      { ...config, sdc: '/source/design.sdc' },
      config.directory,
    )
    expect(constrained.workspaceSpec.parameters).not.toHaveProperty([
      'design.frequency_mhz',
    ])
  })

  it('omits parameters inapplicable to a branched flow range', async () => {
    const options = backendWorkspaceOptions(
      {
        directory: '/workspace/branch',
        design_input_mode: 'post_synthesis',
        flow_config: {
          start_step: 'routing',
          end_step: 'Harden',
          steps: [
            'routing',
            'filler',
            'lvs',
            'drc',
            'antenna_check',
            'post_route_lec',
            'rcx',
            'sta',
            'power_analysis',
            'emir',
            'Harden',
          ],
        },
        origin_def: '/source/06_cts_placeopt/output/gcd_CTS.def.gz',
        origin_verilog: '/source/06_cts_placeopt/output/gcd_CTS.v.gz',
        parameters: {
          design: 'gcd',
          frequency_max: 50,
          max_fanout: 32,
          target_density: 0.2,
          target_overflow: 0.1,
          top_module: 'gcd',
          utilitization: 0.3,
        },
        pdk: 'ics55',
        pdk_root: '/pdks/ics55',
        rtl_list: [],
        sdc: '/source/origin/gcd.sdc',
      },
      '/workspace/branch',
    )

    expect(options.workspaceSpec).toMatchObject({
      inputMode: 'postSynthesis',
      inputs: [
        { inputId: 'netlist', role: 'netlist' },
        { inputId: 'def', role: 'def' },
        { inputId: 'sdc', role: 'sdc' },
      ],
      flow: {
        flowId: 'rtl2gds',
        fromStepId: 'routing',
        throughStepId: 'Harden',
      },
    })
    expect(options.workspaceSpec.parameters).toEqual({
      'geometry.snapshot': true,
      'sta.max_parallel_corners': 5,
    })
  })

  it('keeps a synthesis-only Flow range when endpoints are inferred', async () => {
    const options = backendWorkspaceOptions(
      {
        directory: '/workspace/synth',
        flow_config: { start_step: '', end_step: '', steps: ['Synthesis'] },
        origin_def: '',
        origin_verilog: '/rtl/top.v',
        parameters: { design: 'demo', top_module: 'top' },
        pdk: 'ics55',
        pdk_root: '/pdks/ics55',
        rtl_list: [],
      },
      '/workspace/synth',
    )

    expect(options.workspaceSpec).toMatchObject({
      design: { clockPort: 'clk' },
      flow: {
        flowId: 'syn_sta',
        fromStepId: 'Synthesis',
        throughStepId: 'Synthesis',
      },
    })
  })

  it('forwards the CPU module independently from the frontend SoC top', async () => {
    const create = vi.fn(async () => ({
      directory: '/workspace/frontend-demo',
      workspaceHandle: 'workspace-frontend-1',
    }))
    setWindow({
      ecosDesktop: {
        runtime: {
          workspace: {
            create,
          },
        },
      },
    })

    await createWorkspaceApi({
      cpu_top_module: 'ysyx_00000000',
      designTool: 'frontend',
      directory: '/workspace/frontend-demo',
      parameters: {
        'Top module': 'ecos_sim_top',
        cpu_top_module: 'ysyx_00000000',
      },
    })

    expect(create).toHaveBeenCalledWith({
      designTool: 'frontend',
      payload: expect.objectContaining({
        cpu_top_module: 'ysyx_00000000',
        parameters: {
          'Top module': 'ecos_sim_top',
          cpu_top_module: 'ysyx_00000000',
        },
      }),
    })
  })

  it('forwards workspace close requests with the GUI handle', async () => {
    const close = vi.fn(async () => ({ ok: true }))
    setWindow({
      ecosDesktop: {
        runtime: {
          workspace: {
            close,
          },
        },
      },
    })

    await expect(closeWorkspaceApi('workspace-handle-1')).resolves.toEqual({ ok: true })
    expect(close).toHaveBeenCalledWith({
      designTool: 'backend',
      workspaceHandle: 'workspace-handle-1',
    })
  })
})
