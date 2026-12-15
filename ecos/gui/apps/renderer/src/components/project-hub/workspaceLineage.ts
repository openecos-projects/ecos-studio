import type { WorkspaceAnnotation } from '@ecos-studio/shared'

export interface LineageWorkspace {
  id: string
  name?: string
  branchFrom?: { source_workspace_id: string; source_step: string } | null
  status: string
  qorScore?: number | null
  parameterOverrides?: Record<string, unknown>
}

export interface LineageNode extends LineageWorkspace {
  parentId: string | null
  depth: number
  baseline: boolean
  pinned: boolean
  tags: string[]
  parameterSummary: string
  children: LineageNode[]
}

export function buildWorkspaceLineage(
  workspaces: readonly LineageWorkspace[],
  baselineId?: string | null,
  annotations: Record<string, WorkspaceAnnotation> = {},
): LineageNode[] {
  const nodes = new Map<string, LineageNode>()
  for (const workspace of workspaces) {
    nodes.set(workspace.id, {
      ...workspace,
      parentId: workspace.branchFrom?.source_workspace_id ?? null,
      depth: 0,
      baseline: workspace.id === baselineId,
      pinned: annotations[workspace.id]?.pinned ?? false,
      tags: annotations[workspace.id]?.tags ?? [],
      parameterSummary: Object.entries(workspace.parameterOverrides ?? {})
        .map(
          ([key, value]) =>
            `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`,
        )
        .join(' · '),
      children: [],
    })
  }
  const visited = new Set<string>()
  for (const node of nodes.values()) {
    const chain = new Set<string>()
    let cursor: LineageNode | undefined = node
    while (cursor && !visited.has(cursor.id)) {
      chain.add(cursor.id)
      const parent: LineageNode | undefined = nodes.get(cursor.parentId ?? '')
      if (!parent || chain.has(parent.id)) {
        cursor.parentId = null
        break
      }
      cursor = parent
    }
    for (const id of chain) visited.add(id)
  }
  const roots: LineageNode[] = []
  for (const node of nodes.values()) {
    const parent = nodes.get(node.parentId ?? '')
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const pending = [...roots]
  while (pending.length) {
    const node = pending.pop()!
    for (const child of node.children) {
      child.depth = node.depth + 1
      pending.push(child)
    }
  }
  return roots
}

export function flattenWorkspaceLineage(roots: readonly LineageNode[]): LineageNode[] {
  const result: LineageNode[] = []
  const pending = [...roots].reverse()
  while (pending.length) {
    const node = pending.pop()!
    result.push(node)
    for (let index = node.children.length - 1; index >= 0; index--) {
      pending.push(node.children[index]!)
    }
  }
  return result
}
