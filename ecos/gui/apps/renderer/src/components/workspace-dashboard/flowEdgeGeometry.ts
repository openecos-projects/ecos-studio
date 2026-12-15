import { FLOW_CARD } from './flowGraphLayout'
import type { FlowEdge } from './flowTopology'

interface Point {
  x: number
  y: number
}

function roundedOrthogonalPath(points: Point[], radius = 9): string {
  const [start, ...rest] = points.filter(
    (point, index) =>
      index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y,
  )
  const path = [`M ${start.x} ${start.y}`]
  rest.forEach((corner, index) => {
    const previous = index === 0 ? start : rest[index - 1]
    const next = rest[index + 1]
    if (!next || previous.x === next.x || previous.y === next.y) {
      path.push(`L ${corner.x} ${corner.y}`)
      return
    }
    const length = (point: Point) =>
      Math.abs(point.x - corner.x) + Math.abs(point.y - corner.y)
    const inset = Math.min(radius, length(previous) / 2, length(next) / 2)
    const toward = (point: Point) =>
      `${corner.x + Math.sign(point.x - corner.x) * inset} ${corner.y + Math.sign(point.y - corner.y) * inset}`
    path.push(`L ${toward(previous)} Q ${corner.x} ${corner.y} ${toward(next)}`)
  })
  return path.join(' ')
}

export function flowEdgePath(
  from: Point,
  to: Point,
  route: FlowEdge['route'],
  collectorY: number,
  heading?: Point & { width: number; height: number },
  card: { width: number; height: number } = FLOW_CARD,
): string {
  const fromCenter = from.x + card.width / 2
  const toCenter = to.x + card.width / 2
  const fromBottom = from.y + card.height
  const toMiddle = to.y + card.height / 2
  const start = { x: fromCenter, y: fromBottom }
  if (route === 'bypass') {
    return roundedOrthogonalPath([
      start,
      { x: fromCenter, y: collectorY },
      { x: toCenter, y: collectorY },
      { x: toCenter, y: to.y + card.height },
    ])
  }
  if (route === 'collector') {
    const entryX = to.x - 14
    return roundedOrthogonalPath([
      start,
      { x: fromCenter, y: collectorY },
      { x: entryX, y: collectorY },
      { x: entryX, y: toMiddle },
      { x: to.x, y: toMiddle },
    ])
  }
  if (route === 'mid-collector') {
    return roundedOrthogonalPath([
      start,
      { x: fromCenter, y: toMiddle },
      { x: to.x, y: toMiddle },
    ])
  }
  if (from.y === to.y) {
    return `M ${from.x + card.width} ${toMiddle} H ${to.x}`
  }
  const corridorY = (fromBottom + (heading?.y ?? to.y)) / 2
  if (
    route === 'stacked-entry' ||
    (heading && toCenter >= heading.x && toCenter <= heading.x + heading.width)
  ) {
    const gutterX = to.x - 12
    const headingRight = heading ? heading.x + heading.width : 0
    if (
      route === 'stacked-entry' &&
      heading &&
      gutterX >= heading.x &&
      gutterX <= headingRight
    ) {
      // Enter the gutter just below the heading when it spans this column gap.
      const clearX = headingRight + 10
      const belowHeading = heading.y + heading.height + 1.5
      return roundedOrthogonalPath([
        start,
        { x: fromCenter, y: corridorY },
        { x: clearX, y: corridorY },
        { x: clearX, y: belowHeading },
        { x: gutterX, y: belowHeading },
        { x: gutterX, y: toMiddle },
        { x: to.x, y: toMiddle },
      ])
    }
    return roundedOrthogonalPath([
      start,
      { x: fromCenter, y: corridorY },
      { x: gutterX, y: corridorY },
      { x: gutterX, y: toMiddle },
      { x: to.x, y: toMiddle },
    ])
  }
  if (from.x === to.x) {
    return `M ${fromCenter} ${fromBottom} V ${to.y}`
  }
  return roundedOrthogonalPath([
    start,
    { x: fromCenter, y: corridorY },
    { x: toCenter, y: corridorY },
    { x: toCenter, y: to.y },
  ])
}
