import { describe, expect, it } from 'vitest'
import { flowEdgePath } from './flowEdgeGeometry'
import { flowGraphLayout } from './flowGraphLayout'
import { buildFlowTopology, withSignoffMilestone } from './flowTopology'

describe('flow edge geometry', () => {
  it('uses the edges of adjacent cards for horizontal and vertical chains', () => {
    expect(flowEdgePath({ x: 0, y: 0 }, { x: 188, y: 0 }, undefined, 0)).toBe(
      'M 156 82 H 188',
    )
    expect(flowEdgePath({ x: 0, y: 0 }, { x: 0, y: 192 }, undefined, 0)).toBe(
      'M 78 164 V 192',
    )
  })

  it.each(
    [
      [
        'Synthesis',
        'preFloorplan',
        'postFloorplan',
        'preplace',
        'place',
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
      ],
      ['filler', 'drc', 'lvs', 'Harden'],
      Array.from({ length: 12 }, (_, index) => `custom-${index}`),
    ].flatMap((ids) => [false, true].map((compact) => ({ ids, compact }))),
  )(
    'routes every segment outside the card interiors (compact $compact)',
    ({ ids, compact }) => {
      const steps = ids.map((id) => ({ id }))
      const topology = withSignoffMilestone(buildFlowTopology(steps), steps)
      const layout = flowGraphLayout(topology, compact)
      for (const edge of topology.edges) {
        const from = layout.positions.get(edge.from)!
        const to = layout.positions.get(edge.to)!
        const heading = layout.lanes.find((lane) => lane.rowTop === to.y)?.heading
        const path = flowEdgePath(
          from,
          to,
          edge.route,
          layout.collectorY,
          heading,
          layout.card,
        )
        let [x, y] = path
          .match(/^M ([\d.]+) ([\d.]+)/)!
          .slice(1)
          .map(Number)
        for (const [, command, raw] of path.matchAll(/([HV]) ([\d.]+)/g)) {
          const endX = command === 'H' ? Number(raw) : x
          const endY = command === 'V' ? Number(raw) : y
          for (const [id, card] of layout.positions) {
            const intersects =
              Math.max(x, endX) > card.x &&
              Math.min(x, endX) < card.x + layout.card.width &&
              Math.max(y, endY) > card.y &&
              Math.min(y, endY) < card.y + layout.card.height
            expect(intersects, `${edge.from} → ${edge.to} crosses ${id}`).toBe(false)
          }
          for (const lane of layout.lanes) {
            const { heading } = lane
            const intersects =
              Math.max(x, endX) >= heading.x &&
              Math.min(x, endX) <= heading.x + heading.width &&
              Math.max(y, endY) >= heading.y &&
              Math.min(y, endY) <= heading.y + heading.height
            expect(
              intersects,
              `${edge.from} → ${edge.to} crosses the ${lane.id} heading`,
            ).toBe(false)
          }
          x = endX
          y = endY
        }
      }
    },
  )
})
