import type { FlowTopology } from './flowTopology'

export const FLOW_CARD = { width: 156, height: 164 } as const
const COMPACT_FLOW_CARD = { width: 156, height: 112 } as const
const COLUMN_GAP = 32
const LANE_HEADER = 28

export function flowGraphLayout(topology: FlowTopology, compact = false) {
  const card = compact ? COMPACT_FLOW_CARD : FLOW_CARD
  const rowGap = compact ? 16 : 28
  const padding = compact ? 12 : 16
  const rowTop = (row: number) =>
    padding +
    row * (card.height + rowGap) +
    topology.lanes.filter((lane) => lane.rowStart <= row).length * LANE_HEADER
  const width =
    padding * 2 +
    Math.max(0, topology.columns - 1) * (card.width + COLUMN_GAP) +
    card.width
  const cardsBottom = rowTop(topology.rows - 1) + card.height
  const collectorY = cardsBottom + rowGap / 2
  return {
    card,
    positions: new Map(
      topology.nodes.map((node) => [
        node.id,
        { x: padding + node.column * (card.width + COLUMN_GAP), y: rowTop(node.row) },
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
        height: rowTop(lane.rowStart + lane.rowSpan - 1) + card.height + 8 - top,
      }
    }),
    width,
    height:
      (topology.edges.some((edge) => edge.route) ? collectorY : cardsBottom) + padding,
    collectorY,
  }
}
