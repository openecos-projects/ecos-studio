import type { ELK, ElkNode, ElkPoint } from 'elkjs/lib/elk.bundled.js'
import { FLOW_CARD, FLOW_GAP, flowGraphLayout } from './flowGraphLayout'
import { flowEdgeId } from './flowLineage'
import {
  buildFlowTopology,
  withSignoffMilestone,
  type FlowTopology,
  type TopologyStep,
} from './flowTopology'

export interface ElkPositionedNode {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface ElkRoutedEdge {
  id: string
  from: string
  to: string
  advisory: boolean
  path: string
}

export interface ElkStageGroup {
  stage: number
  stepIds: string[]
  x: number
  y: number
  width: number
  height: number
}

export interface ElkFlowLayoutResult {
  nodes: ElkPositionedNode[]
  edges: ElkRoutedEdge[]
  groups: ElkStageGroup[]
  width: number
  height: number
}

const CANVAS_PADDING = 16
const GROUP_PADDING = 6
const GROUP_HEADER_HEIGHT = 22
const NODE_PREFIX = 'step:'
let elk: ELK | undefined

function pathFromPoints(points: readonly ElkPoint[]): string {
  return points.map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ')
}

function fallbackEdgePath(
  from: ElkPositionedNode,
  to: ElkPositionedNode,
  bendNearSource = false,
): string {
  const start = { x: from.x + from.width, y: from.y + from.height / 2 }
  const end = { x: to.x - 3, y: to.y + to.height / 2 }
  if (start.y === end.y) return pathFromPoints([start, end])
  const bendX = bendNearSource ? start.x + FLOW_GAP.x / 2 : to.x - FLOW_GAP.x / 2
  return pathFromPoints([start, { x: bendX, y: start.y }, { x: bendX, y: end.y }, end])
}

function assembleLayout(
  topology: FlowTopology,
  nodes: ElkPositionedNode[],
  size: Pick<ElkFlowLayoutResult, 'width' | 'height'>,
  routedPaths?: ReadonlyMap<string, string>,
): ElkFlowLayoutResult {
  const positions = new Map(nodes.map((node) => [node.id, node]))
  const groups = topology.parallelGroups.map(({ stage, stepIds }) => {
    const members = stepIds.map((id) => positions.get(id)!)
    const x = Math.max(0, Math.min(...members.map((node) => node.x)) - GROUP_PADDING)
    const y = Math.max(
      0,
      Math.min(...members.map((node) => node.y)) - GROUP_HEADER_HEIGHT,
    )
    const right = Math.max(...members.map((node) => node.x + node.width)) + GROUP_PADDING
    const bottom =
      Math.max(...members.map((node) => node.y + node.height)) + GROUP_PADDING
    return { stage, stepIds, x, y, width: right - x, height: bottom - y }
  })

  const columns = new Map(topology.nodes.map((node) => [node.id, node.column]))
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, number>()
  for (const { from, to } of topology.edges) {
    incoming.set(to, (incoming.get(to) ?? 0) + 1)
    outgoing.set(from, (outgoing.get(from) ?? 0) + 1)
  }
  const edges = topology.edges.map(({ from, to, advisory }) => {
    const id = flowEdgeId(from, to)
    const bendNearSource =
      columns.get(to)! > columns.get(from)! + 1 &&
      incoming.get(to) === 1 &&
      outgoing.get(from)! > 1
    return {
      id,
      from,
      to,
      advisory: advisory === true,
      path:
        routedPaths?.get(id) ||
        fallbackEdgePath(positions.get(from)!, positions.get(to)!, bendNearSource),
    }
  })
  return { nodes, edges, groups, ...size }
}

export async function computeElkFlowLayout(
  steps: readonly TopologyStep[],
  {
    cardWidth = FLOW_CARD.width,
    cardHeight = FLOW_CARD.height,
  }: {
    cardWidth?: number
    cardHeight?: number
  } = {},
): Promise<ElkFlowLayoutResult> {
  if (!steps.length) return createFallbackFlowLayout(steps)
  const topology = withSignoffMilestone(buildFlowTopology(steps), steps)
  const topPadding =
    CANVAS_PADDING + (topology.parallelGroups.length ? GROUP_HEADER_HEIGHT : 0)
  // Load the in-process bundle after the dashboard can render its synchronous layout.
  const { default: Elk } = await import('elkjs/lib/elk.bundled.js')
  elk ??= new Elk({ algorithms: ['layered'] })
  const { children, edges, width, height } = await elk.layout<ElkNode>({
    id: 'flow',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.spacing.nodeNode': String(FLOW_GAP.y),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(FLOW_GAP.x),
      'elk.padding': `[top=${topPadding},left=${CANVAS_PADDING},bottom=${CANVAS_PADDING},right=${CANVAS_PADDING}]`,
      // Keep ECC waves in stage order, including nodes with no declared dependency.
      'elk.partitioning.activate': 'true',
      'elk.separateConnectedComponents': 'false',
    },
    children: topology.nodes.map(({ id, column }) => ({
      id: `${NODE_PREFIX}${id}`,
      width: cardWidth,
      height: cardHeight,
      layoutOptions: { 'elk.partitioning.partition': String(column) },
    })),
    edges: topology.edges.map(({ from, to }) => ({
      id: flowEdgeId(from, to),
      sources: [`${NODE_PREFIX}${from}`],
      targets: [`${NODE_PREFIX}${to}`],
    })),
  })
  if (
    children?.length !== topology.nodes.length ||
    width === undefined ||
    height === undefined
  ) {
    throw new Error('ELK returned an incomplete flow layout.')
  }
  const nodes = children.map(({ id, x, y }) => {
    if (x === undefined || y === undefined) {
      throw new Error('ELK returned a flow node without a position.')
    }
    return {
      id: id.slice(NODE_PREFIX.length),
      x,
      y,
      width: cardWidth,
      height: cardHeight,
    }
  })
  const paths = new Map(
    (edges ?? []).map(({ id, sections }) => [
      id,
      sections
        ?.map(({ startPoint, bendPoints, endPoint }) =>
          pathFromPoints([startPoint, ...(bendPoints ?? []), endPoint]),
        )
        .join(' ') ?? '',
    ]),
  )
  return assembleLayout(topology, nodes, { width, height }, paths)
}

export function createFallbackFlowLayout(
  steps: readonly TopologyStep[],
): ElkFlowLayoutResult {
  if (!steps.length) return { nodes: [], edges: [], groups: [], width: 0, height: 0 }
  const topology = withSignoffMilestone(buildFlowTopology(steps), steps)
  const { positions, width, height } = flowGraphLayout(topology)
  const nodes = topology.nodes.map(({ id }) => ({
    id,
    ...positions.get(id)!,
    ...FLOW_CARD,
  }))
  return assembleLayout(topology, nodes, { width, height })
}
