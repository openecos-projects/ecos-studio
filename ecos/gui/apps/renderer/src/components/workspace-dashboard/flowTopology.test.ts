import { describe, expect, it } from 'vitest'
import {
  buildFlowTopology,
  withSignoffMilestone,
  SIGNOFF_MILESTONE_ID,
} from './flowTopology'
import { flowGraphLayout } from './flowGraphLayout'

const ids = [
  'Synthesis',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
  'preplace',
  'place',
  'customPlacement',
  'cts',
  'legalize',
  'sizer',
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
    expect(result.lanes.find((lane) => lane.id === 'verification')?.colSpan).toBe(6)
    const existing = buildFlowTopology(steps)
    expect(withSignoffMilestone(existing, steps)).toBe(existing)
    const empty = buildFlowTopology([])
    expect(withSignoffMilestone(empty, [])).toBe(empty)
  })
  it('forks six verification branches and joins every tail before Harden', () => {
    const topology = buildFlowTopology(steps)
    expect(topology.rows).toBe(5)
    expect(topology.columns).toBe(6)
    expect(
      topology.lanes.map(({ id, rowStart, rowSpan, colStart, colSpan }) => [
        id,
        rowStart,
        rowSpan,
        colStart,
        colSpan,
      ]),
    ).toEqual([
      ['floorplan', 0, 1, 0, 4],
      ['placement', 1, 1, 0, 4],
      ['routing', 2, 1, 0, 4],
      ['verification', 3, 2, 0, 6],
    ])
    expect(topology.edges).toContainEqual({ from: 'postFloorplan', to: 'preplace' })
    expect(topology.edges).toContainEqual({ from: 'place', to: 'customPlacement' })
    expect(topology.edges).toContainEqual({ from: 'customPlacement', to: 'cts' })
    expect(topology.edges).toContainEqual({ from: 'cts', to: 'legalize' })
    expect(topology.nodes.map((node) => node.id).sort()).toEqual([...ids].sort())
    expect(
      topology.edges.filter((edge) => edge.from === 'filler').map((edge) => edge.to),
    ).toEqual(['lvs', 'drc', 'antennaCheck', 'postRouteLec', 'RCX', 'powerAnalysis'])
    expect(
      topology.edges.filter((edge) => edge.to === 'Harden').map((edge) => edge.from),
    ).toEqual(['lvs', 'drc', 'antennaCheck', 'postRouteLec', 'sta', 'emir'])
    for (const [index, id] of ['lvs', 'drc', 'antennaCheck', 'postRouteLec'].entries()) {
      const bottomRow = index % 2 === 1
      expect(topology.nodes).toContainEqual({
        id,
        column: Math.floor(index / 2),
        row: 3 + Number(bottomRow),
      })
      expect(topology.edges).toContainEqual(
        bottomRow
          ? { from: 'filler', to: id, route: 'stacked-entry' }
          : { from: 'filler', to: id },
      )
      expect(topology.edges).toContainEqual({
        from: id,
        to: 'Harden',
        route: bottomRow ? 'collector' : 'mid-collector',
      })
      expect(topology.edges.filter((edge) => edge.from === id)).toHaveLength(1)
    }
    expect(topology.edges).toContainEqual({ from: 'powerAnalysis', to: 'emir' })
    expect(topology.edges).toContainEqual({ from: 'RCX', to: 'sta' })
    expect(topology.edges).toContainEqual({ from: 'Harden', to: 'Signoff' })
    expect(topology.nodes.find((node) => node.id === 'Harden')).toMatchObject({
      column: 4,
      row: 3.5,
    })
    expect(topology.nodes.find((node) => node.id === 'Signoff')).toMatchObject({
      column: 5,
      row: 3.5,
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

  it.each(['legalization', 'Timing optimization'])(
    'groups partial flows ending at %s',
    (routing) => {
      const ids = ['custom1', 'custom2', 'diff_sizing', 'cts', routing]
      expect(
        buildFlowTopology(ids.map((id) => ({ id }))).lanes.map((lane) => lane.id),
      ).toEqual(['placement', 'routing'])
    },
  )

  it('recognizes diff_sizing as the start of implementation', () => {
    const ids = [
      'Synthesis',
      'preFloorplan',
      'macroPlacement',
      'postFloorplan',
      'diff_sizing',
    ]
    expect(
      buildFlowTopology(ids.map((id) => ({ id }))).lanes.map((lane) => lane.id),
    ).toEqual(['floorplan', 'implementation'])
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

  it('keeps four physical steps in one stage even when both halves are present', () => {
    const flow = buildFlowTopology(
      ['postFloorplan', 'preplace', 'cts', 'route', 'filler'].map((id) => ({ id })),
    )
    expect(flow.lanes.map(({ id, colSpan }) => [id, colSpan])).toEqual([
      ['floorplan', 1],
      ['implementation', 4],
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

  it.each([17, 22])(
    'positions all %i steps and the signoff milestone without dangling edges',
    (count) => {
      const npcStepIds = [
        'synthesis',
        'pre_floorplan',
        'macro_placement',
        'post_floorplan',
        ...(count === 22 ? ['preplace'] : []),
        'placement',
        ...(count === 22 ? ['diff_opt', 'diff_sizing'] : []),
        'cts',
        ...(count === 22 ? ['legalization', 'timing_optimization'] : []),
        'routing',
        'filler',
        'lvs',
        'drc',
        'antenna_check',
        'post_route_lec',
        'rcx',
        'sta',
        'power_analysis',
        'emir',
        'harden',
      ]
      const npcSteps = npcStepIds.map((id) => ({ id }))
      const topology = withSignoffMilestone(buildFlowTopology(npcSteps), npcSteps)

      expect(topology.lanes.map((lane) => lane.id)).toEqual([
        'floorplan',
        ...(count === 22 ? ['placement', 'routing'] : ['implementation']),
        'verification',
      ])
      expect(topology.nodes.map((node) => node.id).sort()).toEqual(
        [...npcStepIds, SIGNOFF_MILESTONE_ID].sort(),
      )
      expect(
        topology.edges.filter((edge) => edge.from === 'filler').map((edge) => edge.to),
      ).toEqual([
        'lvs',
        'drc',
        'antenna_check',
        'post_route_lec',
        'rcx',
        'power_analysis',
      ])
      expect(
        topology.edges.filter((edge) => edge.to === 'harden').map((edge) => edge.from),
      ).toEqual(['lvs', 'drc', 'antenna_check', 'post_route_lec', 'sta', 'emir'])
      expect(topology.edges).toContainEqual({ from: 'harden', to: SIGNOFF_MILESTONE_ID })

      for (const compact of [false, true]) {
        const layout = flowGraphLayout(topology, compact)
        for (const id of [...npcStepIds, SIGNOFF_MILESTONE_ID]) {
          const position = layout.positions.get(id)
          expect(position).toBeDefined()
          expect(Number.isFinite(position!.x)).toBe(true)
          expect(Number.isFinite(position!.y)).toBe(true)
        }
        for (const edge of topology.edges) {
          expect(layout.positions.has(edge.from)).toBe(true)
          expect(layout.positions.has(edge.to)).toBe(true)
        }
      }
    },
  )
})
