import { describe, expect, it } from 'vitest'
import {
  buildFlowTopology,
  withSignoffMilestone,
  SIGNOFF_MILESTONE_ID,
} from './flowTopology'

const ids = [
  'Synthesis',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
  'preplace',
  'place',
  'customPlacement',
  'cts',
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
  'Signoff',
]
const steps = ids.map((id) => ({ id }))

describe('workspace flow topology', () => {
  it('adds a distinct delivery milestone only when the runtime ends at Harden', () => {
    const runtime = steps.filter((step) => step.id !== 'Signoff')
    const result = withSignoffMilestone(buildFlowTopology(runtime), runtime)
    expect(result.edges).toContainEqual({ from: 'Harden', to: SIGNOFF_MILESTONE_ID })
    expect(result.nodes).toHaveLength(runtime.length + 1)
    const harden = result.nodes.find((node) => node.id === 'Harden')!
    expect(result.nodes.find((node) => node.id === SIGNOFF_MILESTONE_ID)).toEqual({
      id: SIGNOFF_MILESTONE_ID,
      column: harden.column + 1,
      row: harden.row,
    })
    const existing = buildFlowTopology(steps)
    expect(withSignoffMilestone(existing, steps)).toBe(existing)
    const empty = buildFlowTopology([])
    expect(withSignoffMilestone(empty, [])).toBe(empty)
  })
  it('forks six verification branches and joins every tail before Harden', () => {
    const topology = buildFlowTopology(steps)
    expect(topology.rows).toBe(4)
    expect(
      topology.lanes.map(({ id, rowStart, rowSpan }) => [id, rowStart, rowSpan]),
    ).toEqual([
      ['floorplan', 0, 1],
      ['implementation', 1, 1],
      ['verification', 2, 2],
    ])
    expect(topology.edges).toContainEqual({ from: 'postFloorplan', to: 'preplace' })
    expect(topology.edges).toContainEqual({ from: 'place', to: 'customPlacement' })
    expect(topology.edges).toContainEqual({ from: 'customPlacement', to: 'cts' })
    expect(topology.nodes.map((node) => node.id).sort()).toEqual([...ids].sort())
    expect(
      topology.edges.filter((edge) => edge.from === 'filler').map((edge) => edge.to),
    ).toEqual(['lvs', 'drc', 'antennaCheck', 'postRouteLec', 'RCX', 'powerAnalysis'])
    expect(
      topology.edges.filter((edge) => edge.to === 'Harden').map((edge) => edge.from),
    ).toEqual(['lvs', 'drc', 'antennaCheck', 'postRouteLec', 'sta', 'emir'])
    const drc = topology.nodes.find((node) => node.id === 'drc')!
    const antenna = topology.nodes.find((node) => node.id === 'antennaCheck')!
    expect(antenna).toMatchObject({ column: drc.column + 1, row: drc.row })
    expect(topology.edges).not.toContainEqual({ from: 'drc', to: 'antennaCheck' })
    expect(topology.edges).toContainEqual({ from: 'powerAnalysis', to: 'emir' })
    expect(topology.edges).toContainEqual({ from: 'RCX', to: 'sta' })
    expect(topology.edges).toContainEqual({ from: 'Harden', to: 'Signoff' })
    expect(topology.nodes.find((node) => node.id === 'Harden')).toMatchObject({
      column: 6,
      row: 2.5,
    })
    expect(topology.nodes.find((node) => node.id === 'Signoff')).toMatchObject({
      column: 7,
      row: 2.5,
    })
    for (const [root, leaf] of [
      ['RCX', 'sta'],
      ['powerAnalysis', 'emir'],
    ]) {
      const from = topology.nodes.find((node) => node.id === root)!
      expect(topology.nodes.find((node) => node.id === leaf)).toMatchObject({
        column: from.column,
        row: from.row + 1,
      })
    }
  })

  it('keeps unknown steps and omits absent verification steps', () => {
    const topology = buildFlowTopology(
      ['filler', 'sta', 'customCheck', 'Harden'].map((id) => ({ id })),
    )
    expect(topology.nodes.map((node) => node.id).sort()).toEqual([
      'Harden',
      'customCheck',
      'filler',
      'sta',
    ])
    expect(topology.edges).toContainEqual({ from: 'customCheck', to: 'Harden' })
    expect(topology.edges).toContainEqual({ from: 'filler', to: 'sta' })
  })

  it('omits an empty floorplan lane in a backend-entry flow', () => {
    const flow = buildFlowTopology(
      ['route', 'filler', 'drc', 'RCX', 'sta', 'Harden'].map((id) => ({ id })),
    )
    expect(flow.lanes.map(({ id, rowStart }) => [id, rowStart])).toEqual([
      ['implementation', 0],
      ['verification', 1],
    ])
  })

  it('keeps short verification forks on one row with no edge between parallel checks', () => {
    const flow = buildFlowTopology(
      ['filler', 'drc', 'lvs', 'Harden'].map((id) => ({ id })),
    )
    expect(flow.rows).toBe(1)
    expect(flow.edges).toEqual([
      { from: 'filler', to: 'lvs', route: 'bypass' },
      { from: 'lvs', to: 'Harden' },
      { from: 'filler', to: 'drc' },
      { from: 'drc', to: 'Harden', route: 'collector' },
    ])
  })

  it('wraps a long custom flow in order and connects across the row boundary', () => {
    const flow = buildFlowTopology(
      Array.from({ length: 10 }, (_, i) => ({ id: `custom-${i}` })),
    )
    expect(flow.lanes).toEqual([])
    expect(flow.columns).toBe(8)
    expect(flow.nodes[8]).toEqual({ id: 'custom-8', row: 1, column: 0 })
    expect(flow.edges[7]).toEqual({ from: 'custom-7', to: 'custom-8' })
  })

  it.each([
    { ids: [] },
    { ids: ['Synthesis'] },
    { ids: ['Synthesis', 'sta'] },
    { ids: ['filler', 'Harden'] },
    { ids: ['custom', 'cts', 'route', 'filler', 'sta', 'Harden'] },
  ])('keeps incomplete or short flows linear: $ids', ({ ids }) => {
    const topology = buildFlowTopology(ids.map((id) => ({ id })))
    expect(topology.rows).toBe(1)
    expect(topology.columns).toBe(ids.length)
    expect(topology.nodes.map((node) => node.id)).toEqual(ids)
    expect(topology.edges).toHaveLength(Math.max(0, ids.length - 1))
  })
})
