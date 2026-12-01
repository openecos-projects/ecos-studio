import { describe, expect, it } from 'vitest'
import { computeLineageSets, flowEdgeId, resolveFlowZoomTier } from './flowLineage'

describe('flow lineage', () => {
  const edges = [
    { from: 'synthesis', to: 'floorplan' },
    { from: 'floorplan', to: 'placement' },
    { from: 'placement', to: 'routing' },
    { from: 'routing', to: 'sta' },
    { from: 'routing', to: 'drc' },
    { from: 'drc', to: 'signoff' },
    { from: 'sta', to: 'signoff' },
    { from: 'floorplan', to: 'floorplan-check' },
    { from: 'extra', to: 'standalone' },
  ]

  it('traces all upstream producers and downstream consumers through branches and joins', () => {
    const lineage = computeLineageSets(edges, 'placement')
    expect(lineage.focusId).toBe('placement')
    expect(lineage.upstream).toEqual(new Set(['synthesis', 'floorplan']))
    expect(lineage.downstream).toEqual(new Set(['routing', 'sta', 'drc', 'signoff']))
    expect(lineage.activeEdges).toEqual(
      new Set(edges.slice(0, 7).map(({ from, to }) => flowEdgeId(from, to))),
    )
  })

  it.each([null, 'isolated'])('returns empty lineage for focus %s', (focusId) => {
    expect(computeLineageSets(edges, focusId)).toEqual({
      focusId,
      upstream: new Set(),
      downstream: new Set(),
      activeEdges: new Set(),
    })
  })

  it('terminates a cycle without including the focus in either node set', () => {
    const lineage = computeLineageSets(
      [
        { from: 'placement', to: 'routing' },
        { from: 'routing', to: 'placement' },
      ],
      'placement',
    )
    expect(lineage.upstream).toEqual(new Set(['routing']))
    expect(lineage.downstream).toEqual(new Set(['routing']))
    expect(lineage.activeEdges.size).toBe(2)
  })
})

describe('flow zoom tier', () => {
  it.each([
    [0.49, 'compact'],
    [0.5, 'standard'],
    [0.85, 'standard'],
    [0.86, 'detailed'],
  ])('maps zoom %s to %s', (zoom, tier) => {
    expect(resolveFlowZoomTier(zoom)).toBe(tier)
  })
})
