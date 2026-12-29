import { describe, expect, it } from 'vitest'
import { buildParameterDiff, selectedParameterSets } from './workspaceCompare'

describe('workspace comparison', () => {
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
