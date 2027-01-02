import { describe, expect, it } from 'vitest'
import { projectWorkspaceResults } from './backendWorkspaceResultProjection'
import type { ProjectEngineeringSnapshotReadResult } from './projectManagementReadService'

function section<T>(data: T) {
  return { status: 'ready' as const, data, issues: [] }
}

function readResult(
  revision: number,
  stalePredecessor?: { workspaceRevision: number; invalidatedStepIds: string[] },
) {
  return {
    ok: true as const,
    readBytes: 1,
    snapshot: {
      cause: 'flow_step.success',
      parameters: {},
      schemaVersion: 6 as const,
      workspaceId: 'workspace-1',
      workspaceRevision: revision,
      ...(stalePredecessor ? { stalePredecessor } : {}),
    },
    sections: {
      artifacts: section([] as unknown[]),
      checklist: section({
        items: [] as Array<{
          id: string
          step: string
          category: string
          state: string
          blocked: boolean
          title: string
          summary: string
        }>,
      }),
      flow: section({ steps: [] as Array<{ name: string; state: string }> }),
      hotspotPreview: section({
        hotspotCount: 0,
        hotspots: [],
        hotspotsTruncated: false,
      }),
      metrics: section([]),
      qorSnapshotExtension: { status: 'unavailable' as const, issues: [] },
      signoff: section({ groups: [], risks: [], status: 'ready' }),
      timingPreview: section({ issueCount: 0, issues: [], issuesTruncated: false }),
    },
  }
}

describe('projectWorkspaceResults', () => {
  it('marks the QoR v3 extension unavailable when the display mixes stale facts', () => {
    const current = readResult(2, { workspaceRevision: 1, invalidatedStepIds: ['Route'] })
    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: readResult(1),
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.freshness.status).toBe('stale')
    expect(result.snapshot.sections.qorSnapshotExtension).toEqual({
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_STALE' }],
    })
  })

  it('replaces stale-step checklist items instead of doubling counts after a parameter edit', () => {
    const item = (id: string, step: string, summary: string) => ({
      id,
      step,
      category: 'quality',
      state: 'pass',
      blocked: false,
      title: id,
      summary,
    })
    const stale = readResult(1)
    stale.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'pre_floorplan', state: 'Success' },
        { name: 'harden', state: 'Success' },
      ],
    })
    stale.sections.checklist = section({
      items: [
        item('synth.ok', 'synthesis', 'stale synthesis'),
        item('fp.ok', 'pre_floorplan', 'stale floorplan'),
        item('harden.ok', 'harden', 'stale harden'),
      ],
    })

    const current = readResult(2, {
      workspaceRevision: 1,
      invalidatedStepIds: ['pre_floorplan', 'harden'],
    })
    current.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'pre_floorplan', state: 'Unstart' },
        { name: 'harden', state: 'Unstart' },
      ],
    })
    // ECC may retain previously persisted checklist items on invalidated steps.
    current.sections.checklist = section({
      items: [
        item('synth.ok', 'synthesis', 'current synthesis'),
        item('fp.ok', 'pre_floorplan', 'carried floorplan'),
        item('harden.ok', 'harden', 'carried harden'),
      ],
    })

    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: stale,
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.freshness.status).toBe('mixed')
    expect(result.snapshot.sections.checklist.status).toBe('ready')
    const items =
      result.snapshot.sections.checklist.status === 'ready'
        ? result.snapshot.sections.checklist.data.items
        : []
    expect(items).toHaveLength(3)
    expect(items.map((entry) => [entry.id, entry.summary])).toEqual([
      ['synth.ok', 'current synthesis'],
      ['fp.ok', 'stale floorplan'],
      ['harden.ok', 'stale harden'],
    ])
  })

  it('preserves failed rerun blocking checklist findings and current diagnostic artifacts', () => {
    const stale = readResult(1)
    stale.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'routing', state: 'Success' },
        { name: 'harden', state: 'Success' },
      ],
    })
    stale.sections.checklist = section({
      items: [
        {
          id: 'synth.ok',
          step: 'synthesis',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'synth',
          summary: 'stale synthesis',
        },
        {
          id: 'route.ok',
          step: 'routing',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'route',
          summary: 'stale passing route',
        },
        {
          id: 'harden.ok',
          step: 'harden',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'harden',
          summary: 'stale harden',
        },
      ],
    })
    stale.sections.artifacts = section([
      {
        artifactId: 'route-report',
        availability: 'missing',
        kind: 'report',
        name: 'route.rpt',
        reference: '07_routing/output/route.rpt',
        stepId: 'routing',
      },
      {
        artifactId: 'harden-gds',
        availability: 'available',
        kind: 'harden_output',
        name: 'gcd.gds',
        reference: '17_harden/output/gcd.gds',
        stepId: 'harden',
      },
    ])
    stale.sections.metrics = section([
      { id: 'route_drc_count', scope: 'final_route', value: 0 },
      { id: 'instance_count', scope: 'final_delivery', value: 400 },
    ] as never)

    const current = readResult(3, {
      workspaceRevision: 1,
      invalidatedStepIds: ['routing', 'harden'],
    })
    current.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'routing', state: 'Incomplete' },
        { name: 'harden', state: 'Unstart' },
      ],
    })
    current.sections.checklist = section({
      items: [
        {
          id: 'synth.ok',
          step: 'synthesis',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'synth',
          summary: 'current synthesis',
        },
        {
          id: 'route.failed',
          step: 'routing',
          category: 'quality',
          state: 'fail',
          blocked: true,
          title: 'route failed',
          summary: 'routing failed with congestion',
        },
        {
          id: 'harden.ok',
          step: 'harden',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'harden',
          summary: 'carried harden',
        },
      ],
    })
    current.sections.artifacts = section([
      {
        artifactId: 'route-report',
        availability: 'available',
        kind: 'report',
        name: 'route.rpt',
        reference: '07_routing/output/route.rpt',
        stepId: 'routing',
      },
    ])
    current.sections.metrics = section([
      { id: 'runtime_seconds', scope: 'routing_execution', value: 12 },
    ] as never)

    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: stale,
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.freshness.staleStepIds).toEqual(['routing', 'harden'])
    const checklistItems =
      result.snapshot.sections.checklist.status === 'ready'
        ? result.snapshot.sections.checklist.data.items
        : []
    expect(
      checklistItems.map((entry) => [entry.step, entry.id, entry.state, entry.blocked]),
    ).toEqual([
      ['synthesis', 'synth.ok', 'pass', false],
      ['routing', 'route.failed', 'fail', true],
      ['harden', 'harden.ok', 'pass', false],
    ])

    const artifacts =
      result.snapshot.sections.artifacts.status === 'ready'
        ? result.snapshot.sections.artifacts.data
        : []
    expect(artifacts.map((entry) => [entry.artifactId, entry.availability])).toEqual([
      ['route-report', 'available'],
      ['harden-gds', 'available'],
    ])
    expect([...result.staleArtifactIds]).toEqual(['harden-gds'])

    const metrics =
      result.snapshot.sections.metrics.status === 'ready'
        ? result.snapshot.sections.metrics.data
        : []
    expect(metrics.map((entry) => entry.id)).toEqual([
      'runtime_seconds',
      'instance_count',
    ])
  })

  it('does not throw when metrics carry Object.prototype property names as scopes', () => {
    const stale = readResult(1)
    stale.sections.metrics = section([
      { id: 'custom_a', scope: 'constructor', value: 1 },
      { id: 'custom_b', scope: '__proto__', value: 2 },
    ] as never)
    const current = readResult(2, {
      workspaceRevision: 1,
      invalidatedStepIds: ['routing'],
    })
    current.sections.flow = section({
      steps: [{ name: 'routing', state: 'Unstart' }],
    })
    current.sections.metrics = section([
      { id: 'custom_a', scope: 'constructor', value: 3 },
      { id: 'custom_b', scope: '__proto__', value: 4 },
    ] as never)

    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: stale,
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.snapshot.sections.metrics.status).toBe('ready')
    if (result.snapshot.sections.metrics.status === 'ready') {
      expect(result.snapshot.sections.metrics.data).toHaveLength(2)
    }
  })

  it('preserves current blocking evidence when the flow section is unavailable', () => {
    const stale = readResult(1)
    stale.sections.checklist = section({
      items: [
        {
          id: 'route.ok',
          step: 'routing',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'route',
          summary: 'stale passing route',
        },
      ],
    })
    stale.sections.artifacts = section([
      {
        artifactId: 'route-report',
        availability: 'missing',
        kind: 'report',
        name: 'route.rpt',
        reference: '07_routing/output/route.rpt',
        stepId: 'routing',
      },
    ])

    const current = readResult(2, {
      workspaceRevision: 1,
      invalidatedStepIds: ['routing'],
    })
    ;(current.sections as Record<string, unknown>).flow = {
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_FLOW_INVALID' }],
    }
    current.sections.checklist = section({
      items: [
        {
          id: 'route.failed',
          step: 'routing',
          category: 'quality',
          state: 'fail',
          blocked: true,
          title: 'route failed',
          summary: 'current blocking finding',
        },
      ],
    })
    current.sections.artifacts = section([
      {
        artifactId: 'route-report',
        availability: 'available',
        kind: 'report',
        name: 'route.rpt',
        reference: '07_routing/output/route.rpt',
        stepId: 'routing',
      },
    ])

    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: stale,
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.freshness.status).toBe('stale')
    expect(result.freshness.staleStepIds).toEqual(['routing'])
    expect(
      result.snapshot.sections.checklist.status === 'ready'
        ? result.snapshot.sections.checklist.data.items.map((entry) => [
            entry.id,
            entry.blocked,
          ])
        : [],
    ).toEqual([['route.failed', true]])
    expect(
      result.snapshot.sections.artifacts.status === 'ready'
        ? result.snapshot.sections.artifacts.data.map((entry) => [
            entry.artifactId,
            entry.availability,
          ])
        : [],
    ).toEqual([['route-report', 'available']])
    expect([...result.staleArtifactIds]).toEqual([])
  })

  it.each(['Unstart', 'Incomplete'] as const)(
    'keeps post_floorplan stale when earlier floorplan substages succeed (%s)',
    (postState) => {
      const stale = readResult(1)
      stale.sections.flow = section({
        steps: [
          { name: 'pre_floorplan', state: 'Success' },
          { name: 'macro_placement', state: 'Success' },
          { name: 'post_floorplan', state: 'Success' },
        ],
      })
      stale.sections.checklist = section({
        items: [
          {
            id: 'post.ok',
            step: 'post_floorplan',
            category: 'quality',
            state: 'pass',
            blocked: false,
            title: 'post floorplan',
            summary: 'stale post floorplan',
          },
        ],
      })
      stale.sections.metrics = section([
        { id: 'die_area', scope: 'pre_floorplan', value: 100 },
        { id: 'die_area', scope: 'floorplan', value: 110 },
      ] as never)

      const current = readResult(2, {
        workspaceRevision: 1,
        invalidatedStepIds: ['post_floorplan'],
      })
      current.sections.flow = section({
        steps: [
          { name: 'pre_floorplan', state: 'Success' },
          { name: 'macro_placement', state: 'Success' },
          { name: 'post_floorplan', state: postState },
        ],
      })
      current.sections.checklist = section({
        items:
          postState === 'Incomplete'
            ? [
                {
                  id: 'post.failed',
                  step: 'post_floorplan',
                  category: 'quality',
                  state: 'fail',
                  blocked: true,
                  title: 'post floorplan failed',
                  summary: 'post floorplan error',
                },
              ]
            : [],
      })
      current.sections.metrics = section([
        { id: 'die_area', scope: 'pre_floorplan', value: 200 },
      ] as never)

      const result = projectWorkspaceResults({
        ...current,
        staleSnapshot: stale,
      } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

      expect(result.freshness.status).toBe('mixed')
      expect(result.freshness.staleStepIds).toEqual(['post_floorplan'])
      expect(result.snapshot.sections.qorSnapshotExtension).toEqual({
        status: 'unavailable',
        issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_STALE' }],
      })
      const items =
        result.snapshot.sections.checklist.status === 'ready'
          ? result.snapshot.sections.checklist.data.items
          : []
      if (postState === 'Incomplete') {
        expect(items.map((entry) => [entry.id, entry.blocked])).toEqual([
          ['post.failed', true],
        ])
      } else {
        expect(items.map((entry) => [entry.id, entry.blocked])).toEqual([
          ['post.ok', false],
        ])
      }
      const metrics =
        result.snapshot.sections.metrics.status === 'ready'
          ? result.snapshot.sections.metrics.data
          : []
      expect(metrics.map((entry) => [entry.scope, entry.value])).toEqual(
        postState === 'Incomplete'
          ? [['pre_floorplan', 200]]
          : [
              ['pre_floorplan', 200],
              ['floorplan', 110],
            ],
      )
    },
  )

  it('preserves failed historical placement substage evidence when sibling substages remain Unstart', () => {
    const stale = readResult(1)
    stale.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'preplace', state: 'Success' },
        { name: 'placement', state: 'Success' },
        { name: 'diff_opt', state: 'Success' },
        { name: 'diff_sizing', state: 'Success' },
      ],
    })
    stale.sections.checklist = section({
      items: [
        {
          id: 'preplace.ok',
          step: 'preplace',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'preplace',
          summary: 'stale passing preplace',
        },
        {
          id: 'diff_sizing.ok',
          step: 'diff_sizing',
          category: 'quality',
          state: 'pass',
          blocked: false,
          title: 'diff sizing',
          summary: 'stale diff sizing',
        },
      ],
    })
    stale.sections.artifacts = section([
      {
        artifactId: 'preplace-report',
        availability: 'missing',
        kind: 'report_text',
        name: 'preplace.rpt',
        reference: '05_preplace/output/preplace.rpt',
        stepId: 'preplace',
      },
      {
        artifactId: 'diff-sizing-report',
        availability: 'available',
        kind: 'report_text',
        name: 'diff_sizing.rpt',
        reference: '08_diff_sizing/output/diff_sizing.rpt',
        stepId: 'diff_sizing',
      },
    ])
    stale.sections.metrics = section([
      { id: 'die_area', scope: 'preplace', value: 100 },
      { id: 'die_area', scope: 'diff_sizing', value: 120 },
    ] as never)

    const current = readResult(2, {
      workspaceRevision: 1,
      invalidatedStepIds: ['preplace', 'placement', 'diff_opt', 'diff_sizing'],
    })
    current.sections.flow = section({
      steps: [
        { name: 'synthesis', state: 'Success' },
        { name: 'preplace', state: 'Incomplete' },
        { name: 'placement', state: 'Unstart' },
        { name: 'diff_opt', state: 'Unstart' },
        { name: 'diff_sizing', state: 'Unstart' },
      ],
    })
    current.sections.checklist = section({
      items: [
        {
          id: 'preplace.failed',
          step: 'preplace',
          category: 'quality',
          state: 'fail',
          blocked: true,
          title: 'preplace failed',
          summary: 'preplace failed with density violation',
        },
      ],
    })
    current.sections.artifacts = section([
      {
        artifactId: 'preplace-report',
        availability: 'available',
        kind: 'report_text',
        name: 'preplace.rpt',
        reference: '05_preplace/output/preplace.rpt',
        stepId: 'preplace',
      },
    ])
    current.sections.metrics = section([
      { id: 'runtime_seconds', scope: 'preplace_execution', value: 9 },
    ] as never)

    const result = projectWorkspaceResults({
      ...current,
      staleSnapshot: stale,
    } as unknown as Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>)

    expect(result.freshness.status).toBe('mixed')
    expect(result.freshness.staleStepIds).toEqual([
      'preplace',
      'placement',
      'diff_opt',
      'diff_sizing',
    ])
    const checklistItems =
      result.snapshot.sections.checklist.status === 'ready'
        ? result.snapshot.sections.checklist.data.items
        : []
    expect(
      checklistItems.map((entry) => [entry.step, entry.id, entry.state, entry.blocked]),
    ).toEqual([
      ['preplace', 'preplace.failed', 'fail', true],
      ['diff_sizing', 'diff_sizing.ok', 'pass', false],
    ])
    const artifacts =
      result.snapshot.sections.artifacts.status === 'ready'
        ? result.snapshot.sections.artifacts.data
        : []
    expect(artifacts.map((entry) => [entry.artifactId, entry.availability])).toEqual([
      ['preplace-report', 'available'],
      ['diff-sizing-report', 'available'],
    ])
    expect([...result.staleArtifactIds]).toEqual(['diff-sizing-report'])
    const metrics =
      result.snapshot.sections.metrics.status === 'ready'
        ? result.snapshot.sections.metrics.data
        : []
    expect(metrics.map((entry) => [entry.scope, entry.id])).toEqual([
      ['preplace_execution', 'runtime_seconds'],
      ['diff_sizing', 'die_area'],
    ])
  })
})
