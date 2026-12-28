import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'
import { describe, expect, it } from 'vitest'
import { flowEdgePath } from './flowEdgeGeometry'
import { flowGraphLayout } from './flowGraphLayout'
import { buildFlowTopology, withSignoffMilestone } from './flowTopology'

type Point = [number, number]

function segmentBounds(path: string) {
  let current: Point = [0, 0]
  return path.split(/ (?=[MLHVQ] )/).flatMap((segment) => {
    const [command, ...coordinates] = segment.split(' ')
    const [x, y, endX, endY] = coordinates.map(Number)
    const start = current
    let points: Point[]
    switch (command) {
      case 'M':
        current = [x, y]
        return []
      case 'L':
        current = [x, y]
        points = [start, current]
        break
      case 'H':
        current = [x, start[1]]
        points = [start, current]
        break
      case 'V':
        current = [start[0], x]
        points = [start, current]
        break
      case 'Q':
        current = [endX, endY]
        // A quadratic Bézier is contained in the convex hull of its control points.
        points = [start, [x, y], current]
        break
      default:
        throw new Error(`Unexpected SVG segment: ${segment}`)
    }
    expect(points.flat().every(Number.isFinite)).toBe(true)
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    return [
      {
        left: Math.min(...xs),
        right: Math.max(...xs),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
      },
    ]
  })
}

describe('flow edge geometry', () => {
  it('uses the edges of adjacent cards for horizontal and vertical chains', () => {
    expect(flowEdgePath({ x: 0, y: 0 }, { x: 188, y: 0 }, undefined, 0)).toBe(
      'M 156 82 H 188',
    )
    expect(flowEdgePath({ x: 0, y: 0 }, { x: 0, y: 192 }, undefined, 0)).toBe(
      'M 78 164 V 192',
    )
  })

  it('rounds bends without using more than half of a short adjacent segment', () => {
    const path = flowEdgePath(
      { x: 0, y: 0 },
      { x: 188, y: 92 },
      'mid-collector',
      0,
      undefined,
      {
        width: 156,
        height: 164,
      },
    )
    expect(path).toBe('M 78 164 L 78 169 Q 78 174 83 174 L 188 174')
  })

  it.each([
    { compact: true, laneGap: 28, rowGap: 16 },
    { compact: false, laneGap: 36, rowGap: 28 },
  ])(
    'spaces stage lanes and centers Harden between rows (compact $compact)',
    ({ compact, laneGap, rowGap }) => {
      const steps = [
        'postFloorplan',
        'preplace',
        'place',
        'cts',
        'route',
        'filler',
        'lvs',
        'drc',
        'RCX',
        'sta',
        'Harden',
      ].map((id) => ({ id }))
      const layout = flowGraphLayout(buildFlowTopology(steps), compact)
      const [floorplan, placement] = layout.lanes
      expect(placement.top - (floorplan.top + floorplan.height)).toBe(laneGap)

      const topRow = layout.positions.get('RCX')!.y
      const bottomRow = layout.positions.get('sta')!.y
      expect(bottomRow - topRow - layout.card.height).toBe(rowGap)
      expect(layout.positions.get('Harden')!.y).toBe((topRow + bottomRow) / 2)
    },
  )

  it.each(
    [
      ECC_FLOW_STEPS.filter((id) => id !== 'lec').map(persistedStepName),
      [
        'Synthesis',
        'preFloorplan',
        'macroPlacement',
        'postFloorplan',
        'preplace',
        'place',
        'diffOpt',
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
      ],
      ['filler', 'drc', 'lvs', 'Harden'],
      ['route', 'filler', 'drc', 'RCX', 'sta', 'Harden'],
      ['postFloorplan', 'preplace', 'cts', 'route', 'filler'],
      Array.from({ length: 12 }, (_, index) => `custom-${index}`),
    ].flatMap((ids) => [false, true].map((compact) => ({ ids, compact }))),
  )(
    'routes every segment outside card interiors and lane headings (compact $compact, $ids)',
    ({ ids, compact }) => {
      const steps = ids.map((id) => ({ id }))
      const topology = withSignoffMilestone(buildFlowTopology(steps), steps)
      const layout = flowGraphLayout(topology, compact)
      for (const edge of topology.edges) {
        const from = layout.positions.get(edge.from)!
        const to = layout.positions.get(edge.to)!
        const heading = layout.lanes.find(
          (lane) => lane.rowTop > from.y && lane.rowTop <= to.y,
        )?.heading
        const path = flowEdgePath(
          from,
          to,
          edge.route,
          layout.collectorY,
          heading,
          layout.card,
        )
        if (edge.route || (from.y !== to.y && from.x !== to.x)) {
          expect(path).toContain(' Q ')
        }
        for (const { left, right, top, bottom } of segmentBounds(path)) {
          expect(left).toBeGreaterThanOrEqual(0)
          expect(right).toBeLessThanOrEqual(layout.width)
          for (const [id, card] of layout.positions) {
            const intersects =
              right > card.x &&
              left < card.x + layout.card.width &&
              bottom > card.y &&
              top < card.y + layout.card.height
            expect(intersects, `${edge.from} → ${edge.to} crosses ${id}`).toBe(false)
          }
          for (const lane of layout.lanes) {
            const { heading } = lane
            const intersects =
              right >= heading.x &&
              left <= heading.x + heading.width &&
              bottom >= heading.y &&
              top <= heading.y + heading.height
            expect(
              intersects,
              `${edge.from} → ${edge.to} crosses the ${lane.id} heading`,
            ).toBe(false)
          }
        }
      }
    },
  )
})
