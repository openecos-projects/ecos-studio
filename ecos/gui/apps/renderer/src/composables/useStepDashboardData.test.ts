import { effectScope, reactive, ref, type EffectScope, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendWorkspaceStepDetailResult } from '@ecos-studio/shared'

const testState = vi.hoisted(() => ({
  currentProject: null as Ref<{ path: string }> | null,
  getArtifact: vi.fn(),
  getStepDetail: vi.fn(),
  route: { params: { step: 'Place' }, path: '/workspace/Place' },
  session: null as Record<string, any> | null,
}))

vi.mock('vue-router', () => ({ useRoute: () => testState.route }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject: testState.currentProject }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    backendWorkspace: {
      getArtifact: testState.getArtifact,
      getStepDetail: testState.getStepDetail,
    },
  }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => testState.session,
}))

import { notifyWorkspaceRerunPrepared } from './homeRunArtifacts'
import { clearStepDashboardDataCache, useStepDashboardData } from './useStepDashboardData'

const metric = {
  analysis_group: 'place',
  category: 'area_cost' as const,
  confidence: 'high' as const,
  corner: null,
  direction: 'lower_is_better' as const,
  display_name: 'Core Area',
  id: 'core_area',
  project_role: 'trend' as const,
  rating: { gate: false, score: false, trend: true },
  scope: 'workspace',
  source: {},
  step_role: 'secondary' as const,
  unit: 'um2',
  value: 1200,
}

function detailResult(revision = 9): BackendWorkspaceStepDetailResult {
  return {
    detail: {
      status: 'ready' as const,
      issues: [] as [],
      data: {
        analysis: {
          metrics: [metric],
          summary: {
            quality_status: 'pass',
            gates: [{ id: 'area', state: 'pass', metrics: [] }],
          },
          hotspots: [],
          drc: {
            totalCount: null,
            hotspots: [],
            reportedCount: 0,
            truncated: false,
          },
          sta: null,
          congestion: [],
          database: null,
          lvs: null,
          rcx: null,
        },
        artifacts: [],
        checklist: {
          findings: [
            {
              blocked: false,
              category: 'flow',
              id: 'place-complete',
              state: 'pass',
              step: 'Place',
              summary: 'done',
              title: 'Place complete',
            },
          ],
        },
        step: {
          name: 'Place',
          order: 3,
          runtimeSeconds: 2,
          state: 'succeeded' as const,
          stepId: 'Place',
          toolId: 'ecc',
        },
        subflow: { status: 'available' as const, steps: [] },
      },
    },
    generation: 0,
    workspaceContextId: 'context-a',
    workspaceId: 'engineering-a',
    workspaceRevision: revision,
  }
}

describe('useStepDashboardData', () => {
  let scope: EffectScope

  beforeEach(() => {
    clearStepDashboardDataCache()
    scope = effectScope()
    testState.currentProject = ref({ path: '/projects/gcd/ws_0004' })
    testState.session = reactive({
      generation: 0,
      projection: {
        data: {
          revision: {
            status: 'ready',
            data: { workspaceId: 'engineering-a', workspaceRevision: 9 },
            issues: [],
          },
        },
      },
      workspaceContextId: 'context-a',
    })
    testState.getStepDetail.mockReset()
    testState.getStepDetail.mockResolvedValue(detailResult())
    testState.getArtifact.mockReset()
  })

  afterEach(() => {
    scope.stop()
    clearStepDashboardDataCache()
    vi.restoreAllMocks()
  })

  it('loads normalized Step facts through the revision-bound Backend API', async () => {
    const dashboard = scope.run(() => useStepDashboardData())!

    await vi.waitFor(() => expect(dashboard.data.value?.step).toBe('Place'))

    expect(testState.getStepDetail).toHaveBeenCalledWith({
      stepId: 'Place',
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    expect(dashboard.data.value).toMatchObject({
      checklist: { passed: 1, total: 1 },
      measurements: { metrics: [{ id: 'core_area', value: 1200 }] },
      stepBars: [{ id: 'core_area', value: 1200 }],
      dataCharts: [{ bars: [{ id: 'core_area', value: 1200 }] }],
      qor: { status: 'pass' },
      run: { runtimeSeconds: 2, state: 'succeeded' },
    })
  })

  it('retains the last committed data while a newer revision refreshes', async () => {
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.data.value?.step).toBe('Place'))

    let resolveCurrent!: (result: BackendWorkspaceStepDetailResult) => void
    testState.getStepDetail.mockReturnValue(
      new Promise<BackendWorkspaceStepDetailResult>((resolve) => {
        resolveCurrent = resolve
      }),
    )
    testState.session!.projection.data.revision.data.workspaceRevision = 10

    await vi.waitFor(() => expect(dashboard.loading.value).toBe(true))
    expect(dashboard.data.value?.step).toBe('Place')

    resolveCurrent(detailResult(10))
    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))
    expect(dashboard.data.value?.staleRevision).toBeNull()
  })

  it('retains the last committed data while the revision is temporarily unavailable', async () => {
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.data.value?.step).toBe('Place'))

    testState.session!.projection.data.revision = {
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_SNAPSHOT_READ_FAILED' }],
    }

    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))
    expect(dashboard.data.value?.step).toBe('Place')
    expect(dashboard.error.value).toBe('WORKSPACE_REVISION_UNAVAILABLE')
  })

  it('bounds concurrent artifact reads and invalidates same-revision data on generation changes', async () => {
    const result = detailResult()
    if (result.detail.status !== 'ready') throw new Error('expected fixture detail')
    result.detail.data.artifacts = Array.from({ length: 12 }, (_, index) => ({
      kind: 'timing_summary',
      availability: 'available',
      artifactId: `summary-${index}`,
      name: 'summary',
      stepId: 'Place',
    }))
    testState.getStepDetail.mockResolvedValue(result)
    let active = 0
    let peak = 0
    testState.getArtifact.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      --active
      return {
        workspaceContextId: 'context-a',
        workspaceRevision: 9,
        artifact: { status: 'unavailable' },
      }
    })
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))
    expect(peak).toBe(4)
    expect(testState.getArtifact).toHaveBeenCalledTimes(12)
    testState.session!.generation++
    await vi.waitFor(() => expect(testState.getArtifact).toHaveBeenCalledTimes(24))
    expect(testState.getStepDetail).toHaveBeenCalledTimes(2)
  })

  it('rejects a response from another Snapshot revision', async () => {
    testState.getStepDetail.mockResolvedValue(detailResult(8))
    const dashboard = scope.run(() => useStepDashboardData())!

    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))

    expect(dashboard.data.value).toBeNull()
    expect(dashboard.error.value).toBe('WORKSPACE_STEP_DETAIL_UNAVAILABLE')
  })

  it('drops the affected Step immediately when rerun preparation is committed', async () => {
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.data.value?.step).toBe('Place'))

    notifyWorkspaceRerunPrepared({
      affectedSteps: ['Place'],
      projectPath: '/projects/gcd/ws_0004',
      scope: 'step',
      targetStep: 'Place',
    })

    expect(dashboard.data.value).toBeNull()
  })

  it('does not reuse cached Step data for a replacement Workspace context', async () => {
    const first = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(first.data.value?.step).toBe('Place'))
    scope.stop()

    testState.session!.workspaceContextId = 'context-b'
    testState.getStepDetail.mockReturnValue(new Promise(() => {}))
    scope = effectScope()
    const replacement = scope.run(() => useStepDashboardData())!
    await Promise.resolve()

    expect(replacement.loading.value).toBe(true)
    expect(replacement.data.value).toBeNull()
  })

  it('marks a declared layout stale when its bytes fail verification', async () => {
    const result = detailResult()
    if (result.detail.status !== 'ready') throw new Error('expected fixture detail')
    result.detail.data.artifacts = [
      {
        artifactId: 'layout-place',
        availability: 'available',
        kind: 'layout_image',
        name: 'gcd_Place.png',
        stepId: 'Place',
      },
    ]
    testState.getStepDetail.mockResolvedValue(result)
    testState.getArtifact.mockResolvedValue({
      artifact: { status: 'unavailable', issues: [{ code: 'ARTIFACT_HASH_MISMATCH' }] },
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    const dashboard = scope.run(() => useStepDashboardData())!

    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))

    expect(dashboard.data.value?.layoutAvailability).toBe('stale')
    expect(dashboard.data.value?.layoutUrl).toBeNull()
  })

  it('loads and coalesces a timing-path Artifact only when its corner is requested', async () => {
    const result = detailResult()
    if (result.detail.status !== 'ready') throw new Error('expected fixture detail')
    result.detail.data.artifacts = [
      {
        artifactId: 'timing-paths-tt',
        availability: 'available',
        kind: 'timing_paths',
        name: 'TT/typical/timing_paths.json',
        stepId: 'Place',
        timingCorner: 'TT/typical',
      },
    ]
    testState.getStepDetail.mockResolvedValue(result)
    let resolveArtifact!: (value: unknown) => void
    testState.getArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveArtifact = resolve
      }),
    )
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))

    expect(testState.getArtifact).not.toHaveBeenCalled()
    const first = dashboard.loadTimingCorner('TT/typical')
    const duplicate = dashboard.loadTimingCorner('TT/typical')
    expect(testState.getArtifact).toHaveBeenCalledTimes(1)

    resolveArtifact({
      artifact: {
        status: 'ready',
        issues: [],
        data: {
          artifactId: 'timing-paths-tt',
          kind: 'timing_paths',
          mimeType: 'application/json',
          name: 'timing_paths.json',
          timingPaths: {
            corner: 'TT/typical',
            pathLimit: 20,
            paths: [
              {
                pathId: 'setup-1',
                analysisType: 'setup',
                pathGroup: 'clk',
                startPoint: 'u0/Q',
                endPoint: 'u1/D',
                slackNs: -0.1,
                stages: [],
              },
            ],
          },
        },
      },
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    await Promise.all([first, duplicate])

    expect(dashboard.data.value?.timingAnalysis?.pathsByCorner).toMatchObject([
      { corner: 'TT/typical', paths: [{ id: 'TT/typical:setup-1' }] },
    ])
    expect(dashboard.timingDetailLoading.value).toEqual([])
    expect(dashboard.timingDetailErrors.value).toEqual({})
    scope.stop()
    scope = effectScope()
    const restored = scope.run(() => useStepDashboardData())!
    await restored.loadTimingCorner('TT/typical')
    expect(restored.data.value?.timingAnalysis?.pathsByCorner).toEqual(
      dashboard.data.value?.timingAnalysis?.pathsByCorner,
    )
    expect(testState.getStepDetail).toHaveBeenCalledTimes(1)
    expect(testState.getArtifact).toHaveBeenCalledTimes(1)
    expect(restored.timingDetailErrors.value).toEqual({})
  })

  it('loads per-step QoR summary and hotspots through the artifact channel', async () => {
    const result = detailResult()
    if (result.detail.status !== 'ready') throw new Error('expected fixture detail')
    result.detail.data.analysis.summary = null
    result.detail.data.artifacts = [
      {
        artifactId: 'qor-summary-place',
        availability: 'available',
        kind: 'qor_summary',
        name: 'qor_summary.json',
        stepId: 'Place',
      },
      {
        artifactId: 'qor-hotspots-place',
        availability: 'available',
        kind: 'qor_hotspots',
        name: 'qor_hotspots.json',
        stepId: 'Place',
      },
    ]
    testState.getStepDetail.mockResolvedValue(result)
    testState.getArtifact.mockImplementation(({ artifactId, workspaceRevision }) => ({
      artifact: {
        status: 'ready',
        issues: [],
        data: {
          artifactId,
          kind: artifactId.startsWith('qor_summary') ? 'qor_summary' : 'qor_hotspots',
          mimeType: 'application/json',
          name: `${artifactId}.json`,
          ...(artifactId.startsWith('qor-summary')
            ? {
                summary: {
                  quality_status: 'blocked',
                  gates: [{ id: 'area', state: 'failed', blocking: true, metrics: [] }],
                },
              }
            : {}),
          ...(artifactId.startsWith('qor-hotspots')
            ? { hotspots: [{ kind: 'congestion', severity: 'warning' }] }
            : {}),
        },
      },
      workspaceContextId: 'context-a',
      workspaceRevision,
    }))
    const dashboard = scope.run(() => useStepDashboardData())!

    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))

    expect(dashboard.data.value?.qor).toMatchObject({
      status: 'blocked',
      blocked: 1,
      hotspotCount: 1,
      gates: [{ id: 'area', state: 'failed', blocking: true }],
    })
  })

  it('does not refetch or error on timing corners that bulk-loaded without a corner directory', async () => {
    const result = detailResult()
    if (result.detail.status !== 'ready') throw new Error('expected fixture detail')
    result.detail.data.artifacts = [
      {
        artifactId: 'timing-summary-synthesis',
        availability: 'available',
        kind: 'timing_summary',
        name: 'qor_summary.json',
        stepId: 'Place',
      },
      {
        artifactId: 'timing-paths-synthesis',
        availability: 'available',
        kind: 'timing_paths',
        name: 'timing_paths.json',
        stepId: 'Place',
      },
    ]
    testState.getStepDetail.mockResolvedValue(result)
    testState.getArtifact.mockImplementation(({ artifactId, workspaceRevision }) => ({
      artifact: {
        status: 'ready',
        issues: [],
        data: {
          artifactId,
          kind: artifactId.startsWith('timing-summary')
            ? 'timing_summary'
            : 'timing_paths',
          mimeType: 'application/json',
          name: `${artifactId}.json`,
          ...(artifactId.startsWith('timing-summary')
            ? {
                timingSummary: {
                  corner: 'post_synthesis',
                  meetsTiming: false,
                  setup: { wns: 18.4, tns: 0, violationCount: 0, frequencyMhz: 640 },
                  hold: { wns: -0.038, tns: -0.2, violationCount: 12 },
                },
              }
            : {}),
          ...(artifactId.startsWith('timing-paths')
            ? {
                timingPaths: {
                  corner: 'post_synthesis',
                  pathLimit: 20,
                  paths: [
                    {
                      pathId: 'setup-1',
                      analysisType: 'setup',
                      pathGroup: 'clk',
                      startPoint: 'u0/Q',
                      endPoint: 'u1/D',
                      slackNs: 18.4,
                      stages: [],
                    },
                  ],
                },
              }
            : {}),
        },
      },
      workspaceContextId: 'context-a',
      workspaceRevision,
    }))
    const dashboard = scope.run(() => useStepDashboardData())!
    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))
    expect(testState.getArtifact).toHaveBeenCalledTimes(2)

    await dashboard.loadTimingCorner('post_synthesis')

    expect(testState.getArtifact).toHaveBeenCalledTimes(2)
    expect(dashboard.timingDetailErrors.value).toEqual({})
    expect(dashboard.data.value?.timingAnalysis?.pathsByCorner).toMatchObject([
      { corner: 'post_synthesis', paths: [{ id: 'post_synthesis:setup-1' }] },
    ])
  })

  it.each(['succeeded', 'skipped'] as const)(
    'keeps stale artifacts and Checklist until the current Step is %s',
    async (state) => {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:layout-place')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const previous = detailResult()
      const current = detailResult(10)
      if (previous.detail.status !== 'ready' || current.detail.status !== 'ready') {
        throw new Error('expected fixture detail')
      }
      previous.detail.data.artifacts = [
        'layout_image',
        'timing_summary',
        'timing_paths',
      ].map((kind) => ({
        artifactId: `${kind}-old`,
        availability: 'available',
        kind,
        name: kind,
        stepId: 'Place',
        ...(kind === 'timing_paths' ? { timingCorner: 'TT' } : {}),
      }))
      current.detail.data.step.state = 'not-started'
      current.detail.data.analysis.metrics = []
      current.detail.data.checklist.findings = []
      current.detail.data.staleEvidence = {
        ...previous.detail.data,
        workspaceRevision: 9,
      }
      testState.getStepDetail.mockResolvedValue(previous)
      testState.getArtifact.mockImplementation(({ artifactId, workspaceRevision }) => ({
        artifact: {
          status: 'ready',
          issues: [],
          data: {
            artifactId,
            bytes: new Uint8Array([1, 2, 3]),
            mimeType: 'image/png',
            ...(artifactId.startsWith('timing_summary')
              ? {
                  timingSummary: {
                    corner: 'TT',
                    meetsTiming: true,
                    setup: { wns: 0.1, tns: 0, violationCount: 0, frequencyMhz: 100 },
                    hold: { wns: 0.2, tns: 0, violationCount: 0 },
                  },
                }
              : {}),
            ...(artifactId.startsWith('timing_paths')
              ? { timingPaths: { corner: 'TT', pathLimit: 10, paths: [] } }
              : {}),
          },
        },
        workspaceContextId: 'context-a',
        workspaceRevision,
      }))
      const dashboard = scope.run(() => useStepDashboardData())!
      await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))
      expect(dashboard.data.value?.layoutUrl).toBe('blob:layout-place')

      testState.getArtifact.mockClear()
      testState.getStepDetail.mockResolvedValue(current)
      testState.session!.projection.data.revision.data.workspaceRevision = 10
      await vi.waitFor(() => expect(dashboard.data.value?.staleRevision).toBe(9))

      expect(dashboard.data.value).toMatchObject({
        checklist: { passed: 1, total: 1 },
        measurements: { metrics: [{ id: 'core_area', value: 1200 }] },
        layoutAvailability: 'available',
        layoutUrl: 'blob:layout-place',
        timingAnalysis: {
          overview: { worstSetup: { corner: 'TT', wns: 0.1 } },
          pathsByCorner: [],
        },
      })
      expect(testState.getArtifact.mock.calls.map(([request]) => request)).toEqual(
        previous.detail.data.artifacts
          .filter(({ kind }) => kind !== 'timing_paths')
          .map(({ artifactId }) => ({
            artifactId,
            workspaceContextId: 'context-a',
            workspaceRevision: 9,
          })),
      )

      scope.stop()
      scope = effectScope()
      const cached = scope.run(() => useStepDashboardData())!
      expect(cached.data.value?.staleRevision).toBe(9)
      expect(testState.getStepDetail).toHaveBeenCalledTimes(2)
      let fail!: (error: Error) => void
      testState.getArtifact.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject
        }),
      )
      const pending = cached.loadTimingCorner('TT')
      expect(testState.getArtifact).toHaveBeenLastCalledWith({
        artifactId: 'timing_paths-old',
        workspaceContextId: 'context-a',
        workspaceRevision: 9,
      })
      current.detail.data.step.state = state
      current.detail.data.artifacts = previous.detail.data.artifacts.map((artifact) => ({
        ...artifact,
        artifactId: artifact.artifactId.replace('-old', '-current'),
      }))
      testState.getArtifact.mockClear()
      await cached.refresh()
      fail(new Error('superseded'))
      await pending
      expect(cached.timingDetailErrors.value).toEqual({})

      expect(cached.data.value?.staleRevision).toBeNull()
      expect(cached.data.value?.layoutUrl).toBe('blob:layout-place')
      expect(cached.data.value?.checklist.total).toBe(0)
      expect(testState.getArtifact.mock.calls.map(([request]) => request)).toEqual(
        current.detail.data.artifacts
          .filter(({ kind }) => kind !== 'timing_paths')
          .map(({ artifactId }) => ({
            artifactId,
            workspaceContextId: 'context-a',
            workspaceRevision: 10,
          })),
      )
    },
  )

  it.each(['failed', 'blocked', 'cancelled'] as const)(
    'uses current diagnostic artifacts and blocking checklist when a rerun ends %s',
    async (state) => {
      const previous = detailResult(9)
      const current = detailResult(10)
      if (previous.detail.status !== 'ready' || current.detail.status !== 'ready') {
        throw new Error('expected fixture detail')
      }
      previous.detail.data.artifacts = [
        {
          artifactId: 'route-report-old',
          availability: 'missing',
          kind: 'report_text',
          name: 'route.rpt',
          stepId: 'Place',
        },
      ]
      current.detail.data.step.state = state
      current.detail.data.checklist.findings = [
        {
          id: 'place.failed',
          step: 'Place',
          category: 'quality',
          state: 'fail',
          blocked: true,
          title: 'Place failed',
          summary: 'Placement failed',
        },
      ]
      current.detail.data.artifacts = [
        {
          artifactId: 'place-summary-current',
          availability: 'available',
          kind: 'qor_summary',
          name: 'summary.json',
          stepId: 'Place',
        },
        {
          artifactId: 'route-report-current',
          availability: 'available',
          kind: 'report_text',
          name: 'route.rpt',
          stepId: 'Place',
        },
      ]
      current.detail.data.staleEvidence = {
        ...previous.detail.data,
        workspaceRevision: 9,
      }
      testState.getStepDetail.mockResolvedValue(current)
      testState.getArtifact.mockResolvedValue({
        artifact: {
          status: 'ready',
          issues: [],
          data: {
            artifactId: 'place-summary-current',
            summary: { step: 'Place' },
          },
        },
        workspaceContextId: 'context-a',
        workspaceRevision: 10,
      })
      testState.session!.projection.data.revision.data.workspaceRevision = 10

      const dashboard = scope.run(() => useStepDashboardData())!
      await vi.waitFor(() => expect(dashboard.loading.value).toBe(false))

      expect(dashboard.data.value?.staleRevision).toBeNull()
      expect(dashboard.data.value?.checklist).toMatchObject({
        passed: 0,
        total: 1,
        blocked: 1,
        passingPercent: 0,
      })
      expect(dashboard.data.value?.reports).toEqual([
        expect.objectContaining({
          artifactId: 'route-report-current',
          label: 'route.rpt',
        }),
      ])
      expect(testState.getArtifact.mock.calls.map(([request]) => request)).toEqual([
        {
          artifactId: 'place-summary-current',
          workspaceContextId: 'context-a',
          workspaceRevision: 10,
        },
      ])
    },
  )
})
