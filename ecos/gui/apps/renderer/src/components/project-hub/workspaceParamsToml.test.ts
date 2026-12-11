import { describe, expect, it } from 'vitest'
import { parseWorkspaceParamsToml } from './workspaceParamsToml'

describe('parseWorkspaceParamsToml', () => {
  it('flattens ECC params.toml sections, multi-line arrays, and workspace_param_overrides', () => {
    const content = `
schema_version = 4

[design]
name = "gcd"
frequency_mhz = 100.0

[flow]
skip_steps = [
  "diff_opt",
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
      'flow.skip_steps': ['diff_opt'],
      run_analysis: true,
      sta_max_paths: 1000,
      'core.size': [47.4, 48.6],
      'core.area': 2303.64,
      'core.utilitization': 0.55,
      'floorplan.core_util': 0.55,
    })
  })
})
