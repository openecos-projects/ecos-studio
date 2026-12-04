import { FLOW_CARD } from './flowGraphLayout'
import type { FlowEdge } from './flowTopology'

interface Point {
  x: number
  y: number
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
  if (route === 'bypass') {
    return `M ${fromCenter} ${fromBottom} V ${collectorY} H ${toCenter} V ${to.y + card.height}`
  }
  if (route === 'collector') {
    const entry = to.x - 12
    return `M ${fromCenter} ${fromBottom} V ${collectorY} H ${entry} V ${toMiddle} H ${to.x}`
  }
  if (from.y === to.y) {
    return `M ${from.x + card.width} ${toMiddle} H ${to.x}`
  }
  if (heading && toCenter >= heading.x && toCenter <= heading.x + heading.width) {
    const entry = to.x - 4
    const corridor = (fromBottom + heading.y) / 2
    return `M ${fromCenter} ${fromBottom} V ${corridor} H ${entry} V ${toMiddle} H ${to.x}`
  }
  if (from.x === to.x) {
    return `M ${fromCenter} ${fromBottom} V ${to.y}`
  }
  // Stay above the next lane's heading and outside both rows of cards.
  const corridor = fromBottom + (to.y - fromBottom) / 4
  return `M ${fromCenter} ${fromBottom} V ${corridor} H ${toCenter} V ${to.y}`
}
