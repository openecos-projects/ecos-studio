import { expect, it } from 'vitest'
import type { WorkspaceConfig } from '@ecos-studio/shared'
import { backendWorkspaceOptions } from './workspace'

it('passes the Replay toggle using the ECC catalog key and preserves the selected flow', () => {
  const config: WorkspaceConfig = {
    directory: '/work/demo',
    pdk: 'ics55',
    pdk_root: '/pdks/ics55',
    origin_def: '',
    origin_verilog: '/rtl/top.v',
    rtl_list: ['/rtl/top.v'],
    parameters: { replay_enabled: true },
    flow_config: {
      start_step: 'postFloorplan',
      end_step: 'place',
      steps: ['postFloorplan', 'place'],
    },
  }
  const baseline = backendWorkspaceOptions(
    { ...config, parameters: {} },
    config.directory,
  )
  const result = backendWorkspaceOptions(config, config.directory, {
    replay_enabled: 'replay.enabled',
  })
  expect(result.workspaceSpec.parameters).toHaveProperty('replay.enabled', true)
  expect(result.workspaceSpec.flow).toEqual(baseline.workspaceSpec.flow)
  expect(() => backendWorkspaceOptions(config, config.directory)).toThrow(
    'does not support Replay',
  )

  config.parameters.geometry_snapshot = false
  const legacy = backendWorkspaceOptions(config, config.directory)
  expect(legacy.workspaceSpec.parameters).toHaveProperty('geometry.snapshot', false)
  expect(legacy.workspaceSpec.parameters).not.toHaveProperty('replay.enabled')
  expect(legacy.workspaceSpec.parameters).not.toHaveProperty('geometry.mode')
})

const workspace: WorkspaceConfig = {
  directory: '/work/demo',
  pdk: 'ics55',
  pdk_root: '/pdks/ics55',
  origin_def: '',
  origin_verilog: '',
  rtl_list: [],
  parameters: {},
}

it.each([
  { geometry_mode: 'off', replay_enabled: true },
  { 'geometry.snapshot': false, 'replay.enabled': true },
  { geometry: { snapshot: false } },
] as const)('stops legacy Replay capture when geometry is off: %j', (parameters) => {
  const { workspaceSpec } = backendWorkspaceOptions(
    { ...workspace, parameters },
    workspace.directory,
    { replay_enabled: 'replay.enabled' },
  )
  expect(workspaceSpec.parameters).toMatchObject({
    'geometry.snapshot': false,
    'replay.enabled': false,
  })
  expect(workspaceSpec.parameters).not.toHaveProperty('geometry.mode')
})

it.each(['eager', 'lazy', 'off'] as const)(
  'submits only the advertised mode (%s) and retains Replay',
  (mode) => {
    const { parameters } = backendWorkspaceOptions(
      {
        ...workspace,
        parameters: {
          geometry_mode: mode,
          geometry_snapshot: false,
          replay_enabled: true,
        },
      },
      workspace.directory,
      { geometry_mode: 'geometry.mode', replay_enabled: 'replay.enabled' },
    ).workspaceSpec
    expect(parameters).toMatchObject({ 'geometry.mode': mode, 'replay.enabled': true })
    expect(parameters).not.toHaveProperty('geometry.snapshot')
  },
)

it('projects equivalent baseline and draft aliases identically for each runtime', () => {
  for (const index of [null, { geometry_mode: 'geometry.mode' }]) {
    const project = (parameters: WorkspaceConfig['parameters']) =>
      backendWorkspaceOptions({ ...workspace, parameters }, workspace.directory, index)
        .workspaceSpec.parameters
    const baseline = project({ 'geometry.snapshot': false, 'replay.enabled': true })
    expect(project({ geometry_mode: 'off', replay_enabled: true })).toEqual(baseline)
    expect(baseline).toHaveProperty(
      index ? 'geometry.mode' : 'geometry.snapshot',
      index ? 'off' : false,
    )
  }
})

it('never silently submits inherited lazy mode as a legacy boolean', () => {
  expect(() =>
    backendWorkspaceOptions(
      { ...workspace, parameters: { geometry: { mode: 'lazy' } } },
      workspace.directory,
      { geometry_snapshot: 'geometry.snapshot' },
    ),
  ).toThrow('does not support lazy geometry')
})
