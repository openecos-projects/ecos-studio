import { describe, expect, it } from 'vitest'
import { computeElkFlowLayout, createFallbackFlowLayout } from './elkFlowLayout'
import { SIGNOFF_MILESTONE_ID, type TopologyStep } from './flowTopology'

const parallelSteps: TopologyStep[] = [
  { id: 'filler', stage: 1, category: 'PNR' },
  { id: 'lvs', stage: 2, category: 'CHECKER' },
  { id: 'antenna_check', stage: 2, category: 'CHECKER' },
  { id: 'rcx', stage: 2, category: 'CHECKER' },
  { id: 'sta', stage: 3, category: 'CHECKER', designSource: 'rcx' },
  { id: 'power_analysis', stage: 3, category: 'CHECKER', designSource: 'rcx' },
  {
    id: 'emir',
    stage: 4,
    category: 'CHECKER',
    inputProducers: { parasitics: 'rcx', power: 'power_analysis' },
  },
  { id: 'harden', stage: 5, category: 'PNR' },
]

function assertOrthogonalPath(path: string) {
  const points = [...path.matchAll(/([ML]) ([\d.e+-]+) ([\d.e+-]+)/g)]
  expect(points.map(([segment]) => segment).join(' ')).toBe(path)
  expect(points.length).toBeGreaterThanOrEqual(2)
  expect(points[0]![1]).toBe('M')
  for (const [index, [, command, x, y]] of points.entries()) {
    expect(Number.isFinite(Number(x)) && Number.isFinite(Number(y))).toBe(true)
    if (!index) continue
    const [, , previousX, previousY] = points[index - 1]!
    expect(command).toBe('L')
    expect(x === previousX || y === previousY).toBe(true)
  }
}

describe('ELK flow layout', () => {
  it('lays out a linear chain left to right with SVG paths and custom card sizes', async () => {
    const layout = await computeElkFlowLayout(
      ['first', 'second', 'third'].map((id) => ({ id })),
      { cardWidth: 180, cardHeight: 120 },
    )

    expect(layout.nodes.map((node) => node.id)).toEqual(['first', 'second', 'third'])
    expect(layout.groups).toEqual([])
    expect(layout.edges).toHaveLength(2)
    for (const [index, node] of layout.nodes.entries()) {
      expect(node.width).toBe(180)
      expect(node.height).toBe(120)
      if (index > 0) expect(node.x).toBeGreaterThan(layout.nodes[index - 1]!.x)
    }
    for (const edge of layout.edges) assertOrthogonalPath(edge.path)
  })

  it('frames each parallel wave inside the canvas without overlapping nodes', async () => {
    const { groups, nodes, edges, width, height } =
      await computeElkFlowLayout(parallelSteps)

    expect(groups.map(({ stage, stepIds }) => ({ stage, stepIds }))).toEqual([
      { stage: 2, stepIds: ['lvs', 'antenna_check', 'rcx'] },
      { stage: 3, stepIds: ['sta', 'power_analysis'] },
    ])
    for (const group of groups) {
      expect(group.x).toBeGreaterThanOrEqual(0)
      expect(group.y).toBeGreaterThanOrEqual(0)
      expect(group.x + group.width).toBeLessThanOrEqual(width)
      expect(group.y + group.height).toBeLessThanOrEqual(height)
      for (const id of group.stepIds) {
        const node = nodes.find((candidate) => candidate.id === id)!
        expect(node.x).toBeGreaterThan(group.x)
        expect(node.y).toBeGreaterThan(group.y)
        expect(node.x + node.width).toBeLessThan(group.x + group.width)
        expect(node.y + node.height).toBeLessThan(group.y + group.height)
      }
    }
    expect(groups[0]!.x + groups[0]!.width).toBeLessThan(groups[1]!.x)
    for (const [index, node] of nodes.entries()) {
      for (const other of nodes.slice(index + 1)) {
        const overlap =
          node.x < other.x + other.width &&
          node.x + node.width > other.x &&
          node.y < other.y + other.height &&
          node.y + node.height > other.y
        expect(overlap).toBe(false)
      }
    }
    expect(edges.some((edge) => edge.path.split(' L ').length > 2)).toBe(true)
    for (const edge of edges) assertOrthogonalPath(edge.path)
  })

  it('preserves advisory edges and removes transitive dependencies', async () => {
    const { edges } = await computeElkFlowLayout(parallelSteps)
    expect(
      edges.filter((edge) => edge.advisory).map(({ from, to }) => [from, to]),
    ).toEqual([
      ['antenna_check', 'harden'],
      ['emir', 'harden'],
    ])
    expect(edges).not.toContainEqual(expect.objectContaining({ from: 'rcx', to: 'emir' }))
  })

  it('connects terminal Harden to the Signoff milestone', async () => {
    const { nodes, edges } = await computeElkFlowLayout([
      { id: 'filler' },
      { id: 'harden' },
    ])
    const harden = nodes.find((node) => node.id === 'harden')!
    const signoff = nodes.find((node) => node.id === SIGNOFF_MILESTONE_ID)!
    expect(signoff.x).toBeGreaterThan(harden.x)
    expect(edges).toContainEqual(
      expect.objectContaining({
        from: 'harden',
        to: SIGNOFF_MILESTONE_ID,
        advisory: false,
      }),
    )
  })

  it('centers the linear PNR spine vertically beside the parallel checker fan-out', async () => {
    const pnrIds = [
      'synthesis',
      'pre_floorplan',
      'macro_placement',
      'post_floorplan',
      'preplace',
      'placement',
      'diff_sizing',
      'cts',
      'legalization',
      'timing_optimization',
      'routing',
      'filler',
    ]
    const fullRtl2Gds: TopologyStep[] = [
      ...pnrIds.map(
        (id, index): TopologyStep => ({
          id,
          stage: index + 1,
          category: 'PNR',
          designSource: index === 0 ? null : pnrIds[index - 1],
        }),
      ),
      { id: 'lvs', stage: 13, category: 'CHECKER', designSource: 'filler' },
      { id: 'drc', stage: 13, category: 'CHECKER', designSource: 'filler' },
      { id: 'antenna_check', stage: 13, category: 'CHECKER', designSource: 'filler' },
      { id: 'post_route_lec', stage: 13, category: 'CHECKER', designSource: 'filler' },
      { id: 'rcx', stage: 13, category: 'CHECKER', designSource: 'filler' },
      {
        id: 'sta',
        stage: 14,
        category: 'CHECKER',
        designSource: 'filler',
        inputProducers: { filled: 'filler', parasitics: 'rcx' },
      },
      {
        id: 'power_analysis',
        stage: 14,
        category: 'CHECKER',
        designSource: 'filler',
        inputProducers: { filled: 'filler', parasitics: 'rcx' },
      },
      {
        id: 'emir',
        stage: 15,
        category: 'CHECKER',
        designSource: 'filler',
        inputProducers: {
          filled: 'filler',
          parasitics: 'rcx',
          power: 'power_analysis',
        },
      },
      {
        id: 'harden',
        stage: 16,
        category: 'PNR',
        designSource: 'filler',
        inputProducers: { filled: 'filler', parasitics: 'rcx' },
      },
    ]

    const { nodes, edges, width, height } = await computeElkFlowLayout(fullRtl2Gds)
    const byId = new Map(nodes.map((node) => [node.id, node]))

    expect(byId.get('synthesis')!.y).toBe(byId.get('filler')!.y)
    // Keep the linear PNR spine centered near the middle checker rather than sunk to RCX.
    expect(byId.get('filler')!.y).toBeGreaterThan(byId.get('lvs')!.y)
    expect(byId.get('filler')!.y).toBeLessThan(byId.get('rcx')!.y)
    expect(width).toBeLessThan(3400)
    expect(height).toBeLessThan(1100)
    for (const edge of edges) assertOrthogonalPath(edge.path)
  })

  it('returns empty dimensions and geometry for an empty flow', async () => {
    const empty = { nodes: [], edges: [], groups: [], width: 0, height: 0 }
    expect(createFallbackFlowLayout([])).toEqual(empty)
    await expect(computeElkFlowLayout([])).resolves.toEqual(empty)
  })
})
