import { describe, expect, it } from 'vitest'
import {
  buildWorkspaceLineage,
  flattenWorkspaceLineage,
  type LineageWorkspace,
} from './workspaceLineage'

function workspace(id: string, parent?: string): LineageWorkspace {
  return {
    id,
    status: 'queued',
    qorScore: 84,
    branchFrom: parent ? { source_workspace_id: parent, source_step: 'Place' } : null,
    parameterOverrides: { 'place.target_density': 0.6 },
  }
}

describe('workspace lineage', () => {
  it('orders descendants by lineage even for child-first inputs', () => {
    const forest = buildWorkspaceLineage(
      [workspace('c', 'b'), workspace('b', 'a'), workspace('a')],
      'a',
      {
        b: { tags: ['density'], note: '', pinned: true },
      },
    )
    expect(flattenWorkspaceLineage(forest).map(({ id, depth }) => [id, depth])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ])
    expect(forest[0]).toMatchObject({
      baseline: true,
      children: [
        {
          pinned: true,
          tags: ['density'],
          qorScore: 84,
          parameterSummary: 'place.target_density=0.6',
        },
      ],
    })
  })

  it('breaks cycles, handles self-references and preserves missing-parent workspaces', () => {
    const roots = buildWorkspaceLineage([
      workspace('a', 'b'),
      workspace('b', 'a'),
      workspace('orphan', 'missing'),
      workspace('self', 'self'),
    ])
    expect(roots).toHaveLength(3)
    expect(
      flattenWorkspaceLineage(roots)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['a', 'b', 'orphan', 'self'])
  })
})
