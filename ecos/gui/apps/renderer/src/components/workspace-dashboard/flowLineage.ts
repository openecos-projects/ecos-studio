interface LineageEdge {
  from: string
  to: string
}

export type FlowZoomTier = 'compact' | 'standard' | 'detailed'
export type FlowLineageState = 'none' | 'focus' | 'upstream' | 'downstream' | 'dimmed'

export function resolveFlowZoomTier(zoom: number): FlowZoomTier {
  if (zoom < 0.5) return 'compact'
  if (zoom <= 0.85) return 'standard'
  return 'detailed'
}

export function flowEdgeId(from: string, to: string): string {
  return JSON.stringify([from, to])
}

export function computeLineageSets(
  edges: readonly LineageEdge[],
  focusId: string | null,
) {
  const activeEdges = new Set<string>()

  function traverse(source: 'from' | 'to', target: 'from' | 'to'): Set<string> {
    const visited = new Set<string>()
    if (focusId === null) return visited

    const adjacency = new Map<string, LineageEdge[]>()
    for (const edge of edges) {
      const neighbors = adjacency.get(edge[source])
      if (neighbors) neighbors.push(edge)
      else adjacency.set(edge[source], [edge])
    }

    const pending = [focusId]
    visited.add(focusId)
    while (pending.length) {
      for (const edge of adjacency.get(pending.pop()!) ?? []) {
        activeEdges.add(flowEdgeId(edge.from, edge.to))
        const neighbor = edge[target]
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        pending.push(neighbor)
      }
    }
    visited.delete(focusId)
    return visited
  }

  return {
    focusId,
    upstream: traverse('to', 'from'),
    downstream: traverse('from', 'to'),
    activeEdges,
  }
}
