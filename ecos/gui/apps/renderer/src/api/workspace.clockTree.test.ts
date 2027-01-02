import { describe, expect, it } from 'vitest'
import type { WorkspaceConfig } from '@ecos-studio/shared'
import { backendWorkspaceOptions } from './workspace'

function config(clockTree: boolean): WorkspaceConfig {
  return {
    directory: '/workspace/clock-tree',
    origin_def: '',
    origin_verilog: '/rtl/top.v',
    parameters: {
      design: 'top',
      top_module: 'top',
      clock: 'clk',
      clock_tree: clockTree,
    },
    pdk: 'ics55',
    pdk_root: '/pdks/ics55',
    rtl_list: ['/rtl/top.v'],
  }
}

describe('clock-tree workspace parameter projection', () => {
  it.each([false, true])(
    'submits legacy geometry.snapshot=%s and gates Replay outside clock-tree stages',
    (enabled) => {
      const workspace = config(false)
      workspace.parameters.geometry_snapshot = enabled
      workspace.parameters.replay_enabled = true
      workspace.flow_config = {
        start_step: 'pre_floorplan',
        end_step: 'pre_floorplan',
        steps: ['pre_floorplan'],
      }
      const { parameters } = backendWorkspaceOptions(workspace, workspace.directory, {
        clock_tree: 'geometry.clock_tree',
        replay_enabled: 'replay.enabled',
      }).workspaceSpec
      expect(parameters).toMatchObject({
        'geometry.snapshot': enabled,
        'replay.enabled': enabled,
      })
      expect(parameters).not.toHaveProperty('geometry.clock_tree')
    },
  )

  it('uses the catalog display key and preserves an enabled toggle', () => {
    const options = backendWorkspaceOptions(config(true), '/workspace/clock-tree', {
      clock_tree: 'geometry.clock_tree',
    })

    const parameters = options.workspaceSpec.parameters as Record<string, unknown>
    expect(parameters['geometry.clock_tree']).toBe(true)
  })

  it('omits global placement parameters for a macro-only range', () => {
    const workspace = config(false)
    workspace.flow_config = {
      start_step: 'macro_placement',
      end_step: 'macro_placement',
      steps: ['macro_placement'],
    }
    const { parameters } = backendWorkspaceOptions(
      workspace,
      workspace.directory,
    ).workspaceSpec
    expect(Object.keys(parameters ?? {}).filter((key) => key.includes('place.'))).toEqual(
      [],
    )
  })

  it('omits the parameter when an older ECC catalog does not advertise it', () => {
    const options = backendWorkspaceOptions(config(true), '/workspace/clock-tree')

    expect(options.workspaceSpec.parameters).not.toHaveProperty('geometry.clock_tree')
  })

  it('submits clock-tree and Replay options alongside scoped placement settings', () => {
    const workspaceConfig = config(true)
    workspaceConfig.parameters.replay_enabled = true
    workspaceConfig.flow_config = {
      start_step: 'synthesis',
      end_step: 'filler',
      steps: ['synthesis', 'pre_floorplan', 'placement', 'cts', 'routing', 'filler'],
    }
    const options = backendWorkspaceOptions(workspaceConfig, '/workspace/clock-tree', {
      clock_tree: 'geometry.clock_tree',
      replay_enabled: 'replay.enabled',
      target_density: 'place.target_density',
      target_overflow: 'place.stop_overflow',
    })

    expect(options.workspaceSpec.parameters).toMatchObject({
      'geometry.clock_tree': true,
      'replay.enabled': true,
      'placement:place.target_density': 0.2,
      'placement:place.stop_overflow': 0.1,
    })
  })

  it('includes the clock-tree preference for filler without CTS', () => {
    const workspaceConfig = config(true)
    workspaceConfig.flow_config = {
      start_step: 'route',
      end_step: 'Harden',
      steps: ['route', 'filler', 'RCX', 'sta', 'powerAnalysis', 'Harden'],
    }

    const options = backendWorkspaceOptions(workspaceConfig, '/workspace/clock-tree', {
      clock_tree: 'geometry.clock_tree',
    })

    expect(options.workspaceSpec.parameters).toHaveProperty('geometry.clock_tree', true)
  })

  it.each(['post_floorplan', 'postFloorplan', 'cts', 'filler'])(
    'keeps clock-tree preferences for %s alone even with geometry off',
    (step) => {
      const workspace = config(false)
      workspace.parameters.geometry_mode = 'off'
      workspace.flow_config = { start_step: step, end_step: step, steps: [step] }
      const { parameters } = backendWorkspaceOptions(workspace, workspace.directory, {
        geometry_mode: 'geometry.mode',
        clock_tree: 'geometry.clock_tree',
      }).workspaceSpec
      expect(parameters).toMatchObject({
        'geometry.mode': 'off',
        'geometry.clock_tree': false,
      })
      if (step !== 'cts') expect(parameters).not.toHaveProperty('cts.max_fanout')
    },
  )

  it('detects clock-tree stages inside a range without an enumerated step list', () => {
    const workspace = config(true)
    workspace.flow_config = { start_step: 'routing', end_step: 'harden', steps: [] }
    const { parameters } = backendWorkspaceOptions(workspace, workspace.directory, {
      clock_tree: 'geometry.clock_tree',
    }).workspaceSpec
    expect(parameters).toHaveProperty('geometry.clock_tree', true)
  })
})
