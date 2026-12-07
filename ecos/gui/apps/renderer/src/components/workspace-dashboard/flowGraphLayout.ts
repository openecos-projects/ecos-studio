import type { FlowTopology } from './flowTopology'

export const FLOW_CARD = { width: 156, height: 164 } as const
const COMPACT_FLOW_CARD = { width: 172, height: 108 } as const
const COLUMN_GAP = 32
const LANE_HEADER = 24

export function flowGraphLayout(topology: FlowTopology, compact = false) {
  const card = compact ? COMPACT_FLOW_CARD : FLOW_CARD
  const rowGap = compact ? 16 : 28
  const laneGap = compact ? 22 : 18
  const padding = compact
    ? topology.edges.some((edge) => edge.route === 'stacked-entry')
      ? 18
      : 14
    : 20
  const rowTop = (row: number) => {
    const startedLanes = topology.lanes.filter((lane) => lane.rowStart <= row).length
    const laneBreaks = Math.max(0, startedLanes - 1)
    return (
      padding +
      row * (card.height + rowGap) +
      startedLanes * LANE_HEADER +
      laneBreaks * laneGap
    )
  }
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
      const left = padding + lane.colStart * (card.width + COLUMN_GAP) - 10
      const width =
        lane.colSpan * card.width + Math.max(0, lane.colSpan - 1) * COLUMN_GAP + 20
      const top = rowTop(lane.rowStart) - LANE_HEADER
      return {
        ...lane,
        left,
        width,
        top,
        rowTop: top + LANE_HEADER,
        heading: {
          x: left + 10,
          y: top + 3,
          width: Math.min(220, width - 20),
          height: 18,
        },
        height: rowTop(lane.rowStart + lane.rowSpan - 1) + card.height + 10 - top,
      }
    }),
    width,
    height:
      (topology.edges.some(
        (edge) => edge.route === 'collector' || edge.route === 'bypass',
      )
        ? collectorY
        : cardsBottom) + padding,
    collectorY,
  }
}
