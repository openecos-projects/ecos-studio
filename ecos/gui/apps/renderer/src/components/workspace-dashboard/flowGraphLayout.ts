import type { FlowTopology } from './flowTopology'

export const FLOW_CARD = { width: 156, height: 164 } as const
const GAP = { x: 32, y: 28 }
const PADDING = 16
const LANE_HEADER = 28

export function flowGraphLayout(topology: FlowTopology) {
  const rowTop = (row: number) =>
    PADDING +
    row * (FLOW_CARD.height + GAP.y) +
    topology.lanes.filter((lane) => lane.rowStart <= row).length * LANE_HEADER
  const width =
    PADDING * 2 +
    Math.max(0, topology.columns - 1) * (FLOW_CARD.width + GAP.x) +
    FLOW_CARD.width
  const cardsBottom = rowTop(topology.rows - 1) + FLOW_CARD.height
  const collectorY = cardsBottom + GAP.y / 2
  return {
    positions: new Map(
      topology.nodes.map((node) => [
        node.id,
        { x: PADDING + node.column * (FLOW_CARD.width + GAP.x), y: rowTop(node.row) },
      ]),
    ),
    lanes: topology.lanes.map((lane) => {
      const top = rowTop(lane.rowStart) - LANE_HEADER
      return {
        ...lane,
        top,
        rowTop: top + LANE_HEADER,
        // The CSS pill starts at the lane border plus its margins.
        heading: { x: 17, y: top + 4, width: 192, height: 22 },
        height: rowTop(lane.rowStart + lane.rowSpan - 1) + FLOW_CARD.height + 8 - top,
      }
    }),
    width,
    height:
      (topology.edges.some((edge) => edge.route) ? collectorY : cardsBottom) + PADDING,
    collectorY,
  }
}
