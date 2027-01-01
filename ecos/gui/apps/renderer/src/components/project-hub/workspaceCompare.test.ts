import { describe, expect, it } from 'vitest'
import { buildParameterDiff, selectedParameterSets } from './workspaceCompare'

describe('workspace comparison', () => {
  it('compares editable keys once across legacy, derived and step-scoped records', () => {
    const rows = buildParameterDiff(
      {
        '_param_sources.place.target_density': 'pdk',
        'place._private': true,
        'core.area': 140,
        'core.size': [10, 14],
        'core.bounding_box.lower': [0, 0],
        'core.utilitization': 0.55,
        'step_params.placement.place.target_density': 0.5,
      },
      {
        'core.bounding_box': [0, 0, 10, 14],
        'core.utilization': 0.55,
        'place.target_density': 0.5,
        'step_params.placement.place.target_density': 0.65,
        _internal: 1,
      },
    )
    expect(rows).toMatchObject([
      { key: 'floorplan.core_util', changed: false },
      { key: 'place.target_density', valueA: 0.5, valueB: 0.65, changed: true },
    ])
    expect(
      selectedParameterSets(
        rows,
        rows.map((row) => row.key),
      ),
    ).toEqual(['place.target_density=0.65'])
  })

  it('compares effective placement densities regardless of key order or alias', () => {
    const rows = buildParameterDiff(
      { 'place.target_density': 0.5, 'step_params.placement.place.target_density': 0.6 },
      { 'placement:place.target_density': 0.7, 'place.target_density': 0.5 },
    )
    expect(rows).toEqual([
      {
        key: 'place.target_density',
        valueA: 0.6,
        valueB: 0.7,
        changed: true,
        selectable: true,
      },
    ])
  })

  it('exports selected B values without inventing values for removed keys', () => {
    const diff = buildParameterDiff(
      {
        'place.target_density': 0.5,
        'cts.deleted': true,
        'place.options': { b: 2, a: 1 },
      },
      {
        'place.target_density': 0.6,
        'place.options': { a: 1, b: 2 },
        'design.clock': 'sys=clk',
      },
    )
    expect(diff.find(({ key }) => key === 'cts.deleted')).toMatchObject({
      changed: true,
      selectable: false,
    })
    expect(diff.find(({ key }) => key === 'place.options')?.changed).toBe(false)
    expect(
      selectedParameterSets(
        diff,
        diff.map(({ key }) => key),
      ),
    ).toEqual(['design.clock="sys=clk"', 'place.target_density=0.6'])
  })
})
