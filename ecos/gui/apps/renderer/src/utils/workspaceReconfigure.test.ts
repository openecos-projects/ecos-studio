import { describe, expect, it } from 'vitest'
import {
  workspaceReconfigureInitialConfig,
  workspaceReconfigureOptions,
} from './workspaceReconfigure'

describe('workspaceReconfigureOptions', () => {
  const legacy = { replay_enabled: 'replay.enabled' }
  const withMode = { ...legacy, geometry_mode: 'geometry.mode' }
  const off = { geometry_mode: 'off', replay_enabled: true } as const

  function update(baseline: Record<string, unknown>, catalog = legacy) {
    const config = {
      directory: '/ws',
      pdk: 'ics55',
      pdk_root: '/pdk',
      origin_def: '',
      origin_verilog: '',
      rtl_list: [],
      parameters: off,
      updateBaseline: { parameters: baseline },
    }
    return workspaceReconfigureOptions(config, config.directory, catalog).workspaceSpec
      .parameters
  }

  it('turns off legacy capture even when the Replay preference did not change', () => {
    expect(update({ 'geometry.snapshot': true, 'replay.enabled': true })).toEqual({
      'geometry.snapshot': false,
      'replay.enabled': false,
    })
  })

  it('repairs a legacy Off workspace only if Replay was still enabled', () => {
    expect(update({ 'geometry.snapshot': false, 'replay.enabled': true })).toEqual({
      'replay.enabled': false,
    })
    expect(update({ 'geometry.snapshot': false, 'replay.enabled': false })).toEqual({})
  })

  it('keeps the Replay preference on runtimes that gate capture by mode', () => {
    expect(
      update({ 'geometry.mode': 'eager', 'replay.enabled': true }, withMode),
    ).toEqual({
      'geometry.mode': 'off',
    })
  })
})

describe('workspaceReconfigureInitialConfig', () => {
  it.each([
    [{ 'geometry.snapshot': false }, 'off'],
    [{ 'geometry.mode': 'lazy', 'geometry.snapshot': true }, 'lazy'],
    [{}, 'eager'],
  ] as const)('maps the ECC projection %j', (geometry, mode) => {
    const result = workspaceReconfigureInitialConfig(
      {
        configuration: {
          workspaceSpec: {
            schemaVersion: 1,
            design: { name: 'gcd', topModule: 'gcd_top', clockPort: 'clk' },
            inputMode: 'rtl',
            inputs: [
              { inputId: 'rtl-main', role: 'rtl' },
              { inputId: 'constraints', role: 'sdc' },
            ],
            parameters: {
              'design.frequency_mhz': 250,
              ...geometry,
              'floorplan.core_margin': [3, 4],
              'macro.manual_placement': true,
              'cts.max_fanout': '32',
              'placement:place.stop_overflow': 0.13,
              'place.target_density': 0.4,
              'placement:place.target_density': 0.25,
              'floorplan.die_builder.mode': 'die_util',
              'floorplan.die_builder.die_size.width_micron': 100,
              'floorplan.die_builder.die_size.height_micron': 200,
            },
            pdk: {
              familyId: 'ics55',
              mode: 'manual',
              files: [
                { fileId: 'tech', role: 'tech' },
                { fileId: 'cells', role: 'lef' },
                { fileId: 'lib', role: 'liberty' },
              ],
            },
            flow: {
              flowId: 'rtl2gds',
              fromStepId: 'Synthesis',
              throughStepId: 'STA',
              stepSubprocess: false,
            },
          },
          workspaceBindings: {
            inputs: {
              'rtl-main': '/ws/origin/gcd.v',
              constraints: '/ws/origin/gcd.sdc',
            },
            pdk: {
              root: '/pdk',
              files: {
                tech: '/pdk/tech.lef',
                cells: '/pdk/cells.lef',
                lib: '/pdk/typ.lib',
              },
            },
          },
        },
        directory: '/ws',
        flow: {
          steps: [
            {
              name: 'Synthesis',
              tool: 'yosys',
              state: 'Success',
              runtime: '',
              peakMemory: 0,
            },
            {
              name: 'FixFanout',
              tool: 'ecc',
              state: 'Success',
              runtime: '',
              peakMemory: 0,
            },
            { name: 'STA', tool: 'ecc', state: 'Unstart', runtime: '', peakMemory: 0 },
          ],
        },
        lastEventId: 'event-1',
        operations: [],
        parameters: {},
        workspaceHandle: 'workspace-1',
      },
      '/ws',
      null,
    )

    expect(result).toMatchObject({
      reconfigureWorkspace: true,
      pdk: 'ics55',
      pdk_root: '/pdk',
      rtl_list: ['/ws/origin/gcd.v'],
      sdc: '',
      parameters: {
        design: 'gcd',
        top_module: 'gcd_top',
        frequency_max: 250,
        geometry_mode: mode,
        clock_tree: true,
        replay_enabled: true,
        margin: 3,
        manual_macro_placement: true,
        max_fanout: 32,
        target_overflow: 0.13,
        target_density: 0.25,
        die_area_mode: 'utilization_margin',
      },
      flow_config: { steps: ['Synthesis', 'STA'], step_subprocess: false },
      pdk_config: {
        tech_lef: ['/pdk/tech.lef'],
        cell_lef: ['/pdk/cells.lef'],
        liberty: ['/pdk/typ.lib'],
      },
    })
  })
})
