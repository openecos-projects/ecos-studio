import { describe, expect, it } from 'vitest'
import type { ProjectQorMetricRecord } from '@ecos-studio/shared'
import {
  buildParameterDiff,
  buildPpaDeltas,
  buildQorRadar,
  paretoWorkspaceIds,
  selectedParameterSets,
} from './workspaceCompare'

describe('workspace comparison', () => {
  it('applies metric polarity and handles zero and unavailable comparisons', () => {
    const deltas = buildPpaDeltas(
      { setupWnsNs: -0.4, dieAreaUm2: 100, drcCount: 0 },
      { setupWnsNs: -0.2, dieAreaUm2: 120, drcCount: 2 },
    )
    expect(deltas.find(({ id }) => id === 'setup')).toMatchObject({
      delta: 0.2,
      relativePct: 50,
      verdict: 'improvement',
    })
    expect(deltas.find(({ id }) => id === 'area')).toMatchObject({
      delta: 20,
      relativePct: 20,
      verdict: 'regression',
    })
    expect(deltas.find(({ id }) => id === 'drc')).toMatchObject({
      relativePct: null,
      verdict: 'regression',
    })
    expect(deltas.find(({ id }) => id === 'power')?.verdict).toBe('not-comparable')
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

  it('uses shared measured radar axes and derives a Pareto front', () => {
    const a = {
      workspaceId: 'a',
      records: [{ metricName: 'drc_count', value: 0 } as ProjectQorMetricRecord],
      qorSnapshotExtension: { qphys: { timing: { value: 75 }, area: { value: 72 } } },
    }
    const b = {
      ...a,
      workspaceId: 'b',
      qorSnapshotExtension: {
        qphys: { timing: { value: 81 }, area: { value: 76 }, power: { value: 95 } },
      },
    }
    expect(buildQorRadar([a, b])).toMatchObject({
      indicators: [{ name: 'timing' }, { name: 'area' }, { name: 'drc' }],
      series: [{ value: [75, 72, 100] }, { value: [81, 76, 100] }],
    })
    expect([
      ...paretoWorkspaceIds([
        { id: 'a', metrics: { powerMw: 20, dieAreaUm2: 50 } },
        { id: 'b', metrics: { powerMw: 15, dieAreaUm2: 50 } },
        { id: 'c', metrics: { powerMw: 12, dieAreaUm2: 60 } },
        { id: 'missing', metrics: {} },
      ]),
    ]).toEqual(['b', 'c'])
  })
})
