import { describe, expect, it } from 'vitest'
import { parseWorkspaceParamsToml } from './workspaceParamsToml'

describe('parseWorkspaceParamsToml', () => {
  it('reads dotted project geometry settings like the corresponding params table', () => {
    expect(parseWorkspaceParamsToml('params.geometry.mode = "lazy"')).toEqual(
      parseWorkspaceParamsToml('[params.geometry]\nmode = "lazy"'),
    )
  })

  it('flattens ECC params.toml sections, multi-line arrays, and workspace_param_overrides', () => {
    const content = `
schema_version = 4

[design]
name = "gcd"
frequency_mhz = 100.0

[flow]
skip_steps = [
  "lec",
]

[params]
run_analysis = true
sta_max_paths = 1000
workspace_param_overrides = [
  { key = "floorplan.core_util", baseline = 0.78, value = 0.55 },
]

[params.core]
size = [
  47.4,
  48.6,
]
area = 2303.64
utilitization = 0.55
`

    const parsed = parseWorkspaceParamsToml(content)
    expect(parsed).toEqual({
      'design.name': 'gcd',
      'design.frequency_mhz': 100,
      'flow.skip_steps': ['lec'],
      run_analysis: true,
      sta_max_paths: 1000,
      'core.size': [47.4, 48.6],
      'core.area': 2303.64,
      'core.utilitization': 0.55,
      'floorplan.core_util': 0.55,
    })
  })
})

it('isolates repeated ECC array tables from sdc and applies overrides last', () => {
  expect(
    parseWorkspaceParamsToml(`
[params.sdc]
period = 10
[[params.workspace_param_overrides]]
key = "place.target_density"
baseline = 0.5
step = "placement"
stored = true
value = 0.65
[[params.workspace_param_overrides]]
value = false
key = "other"
[[params.macro.placements]]
instance = "ram0"
x = 0
[[params.macro.placements]]
instance = "ram1"
x = 40
[[params.config_overrides.sta.liberty]]
path = "ram.lib"
[params.place]
target_density = 0.5
`),
  ).toEqual({
    'sdc.period': 10,
    'place.target_density': 0.65,
    other: false,
    'macro.placements': [
      { instance: 'ram0', x: 0 },
      { instance: 'ram1', x: 40 },
    ],
    'config_overrides.sta.liberty': [{ path: 'ram.lib' }],
  })
})
