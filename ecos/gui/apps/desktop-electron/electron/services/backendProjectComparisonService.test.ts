import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  projectManifestFlowSteps,
  validateEngineeringSnapshot,
  type EccEngineeringSnapshot,
  type EccEngineeringMetric,
  type EccRuntimeOperation,
  type ProjectManifest,
} from '@ecos-studio/shared'
import type { ProjectEngineeringSnapshotReadResult } from './projectManagementReadService'
import { electronLogger } from './logger'
import { representativeProjectComparisonFixture } from './backendProjectComparison.fixture'
import { BackendProjectComparisonService } from './backendProjectComparisonService'
import type { ProjectComparisonFileWatcherCallbacks } from './projectComparisonFileWatcher'

class FakeProjectComparisonWatcher {
  close = vi.fn(async () => undefined)
  reconcile = vi.fn(
    async (_projectRoot: string, _workspaceRoots: readonly string[]) => undefined,
  )
  startProject = vi.fn(async (_projectRoot: string) => undefined)

  constructor(readonly callbacks: ProjectComparisonFileWatcherCallbacks) {}
}

function watcherHarness(startError?: Error) {
  let watcher: FakeProjectComparisonWatcher | null = null
  return {
    create: (callbacks: ProjectComparisonFileWatcherCallbacks) => {
      watcher = new FakeProjectComparisonWatcher(callbacks)
      if (startError) watcher.startProject.mockRejectedValueOnce(startError)
      return watcher as never
    },
    get current(): FakeProjectComparisonWatcher {
      if (!watcher) throw new Error('watcher not created')
      return watcher
    },
  }
}

function manifest(root = '/projects/demo'): ProjectManifest {
  return {
    schema_version: 1,
    project_type: 'backend',
    project_id: 'project-1',
    name: 'demo',
    design_name: 'gcd',
    description: '',
    root_path: root,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    base_design: {},
    objectives: { primary: 'timing', directions: {} },
    workspaces: [
      {
        workspace_id: 'ws_1',
        name: 'baseline',
        workspace_path: `${root}/ws_1`,
        source_workspace_id: null,
        branch_from: null,
        start_step: 'Synth',
        end_step: 'Harden',
        status: 'success',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        parameter_patch: {},
        metrics_summary: {},
        step_metrics: {},
      },
      {
        workspace_id: 'ws_2',
        name: 'candidate',
        workspace_path: `${root}/ws_2`,
        source_workspace_id: 'ws_1',
        branch_from: { source_workspace_id: 'ws_1', source_step: 'Route' },
        start_step: 'Route',
        end_step: 'Harden',
        status: 'success',
        created_at: '2026-01-02T00:00:00Z',
        updated_at: '2026-01-02T00:00:00Z',
        parameter_patch: {},
        metrics_summary: {},
        step_metrics: {},
      },
    ],
    mpc: null,
    best_workspace: null,
    qor_baseline: { workspace_id: 'ws_1', reason: 'reference' },
  }
}

function engineeringSnapshot(
  workspacePath: string,
  step = 'Route',
): EccEngineeringSnapshot {
  const value = workspacePath.endsWith('ws_1') ? 120 : 100
  const metric = {
    analysis_group: 'route',
    category: 'routability_physical' as const,
    confidence: 'high' as const,
    corner: null,
    corner_context: null,
    direction: 'lower_is_better' as const,
    display_name: 'Wire length',
    id: 'wire_length',
    project_role: 'final' as const,
    rating: { gate: false, score: true, trend: true },
    scope: 'route',
    source: { kind: 'feature', path: 'feature/Route.step.json', selector: '/wire' },
    step_role: 'primary' as const,
    value,
  }
  return {
    artifacts: [],
    cause: 'flow_step.success',
    checklist: { items: [] },
    flow: { steps: [{ name: step, state: 'Success' }] },
    hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
    metrics: [metric],
    parameters: {},
    schemaVersion: 6,
    signoffAssessment: { groups: [], risks: [], status: 'ready' },
    timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
    workspaceId: workspacePath,
    workspaceRevision: 1,
  }
}

function snapshotResult(
  snapshot: EccEngineeringSnapshot,
): ProjectEngineeringSnapshotReadResult {
  const validated = validateEngineeringSnapshot(snapshot)
  if (!validated.ok) throw new Error(validated.issue.code)
  return { ...validated, readBytes: Buffer.byteLength(JSON.stringify(snapshot)) }
}

function serviceFixture() {
  const watchers = watcherHarness()
  const project = manifest()
  const readManifest = vi.fn().mockResolvedValue(project)
  const readEngineeringSnapshot = vi
    .fn()
    .mockImplementation(async ({ workspacePath }) =>
      snapshotResult(engineeringSnapshot(workspacePath)),
    )
  return {
    project,
    readEngineeringSnapshot,
    readManifest,
    service: new BackendProjectComparisonService(
      {
        readEngineeringSnapshot,
        readManifest,
        resolveProjectRoot: async (path) => path,
      },
      watchers.create,
    ),
    watchers,
  }
}

function activeOperation(
  overrides: Partial<EccRuntimeOperation> = {},
): EccRuntimeOperation {
  return {
    cancelRequested: false,
    createdAt: 1,
    currentStep: 'Route',
    currentTool: 'openroad',
    error: null,
    kind: 'step',
    operationId: 'operation-1',
    origin: 'gui',
    rerun: false,
    result: null,
    state: 'running',
    step: 'Route',
    updatedAt: 2,
    workspaceId: '/projects/demo/ws_1',
    workspaceRevision: 1,
    ...overrides,
  }
}

describe('BackendProjectComparisonService', () => {
  afterEach(() => vi.restoreAllMocks())

  it('retains timing risks and clock delays from bounded previews including omitted rows', async () => {
    const { service, readEngineeringSnapshot } = serviceFixture()
    readEngineeringSnapshot.mockImplementation(async ({ workspacePath }) => {
      const snapshot = engineeringSnapshot(workspacePath, 'STA')
      snapshot.timingPreview = {
        issueCount: 12,
        issuesTruncated: true,
        issues: workspacePath.endsWith('ws_1')
          ? []
          : [
              {
                issue_id: 'path_a',
                severity: 'critical',
                analysis_type: 'setup',
                corner: 'slow',
                path_group: 'clk',
                check_type: 'setup',
                slack_ns: -0.2,
                clock_network_delay_delta_ns: 0.13,
              },
            ],
      }
      return snapshotResult(snapshot)
    })
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    const result = await service.getComparison(11, selected.projectComparisonContextId)
    if (!result.ok || !('data' in result.data.trend)) throw new Error('comparison failed')
    expect(result.data.trend.data.timingClosure).toMatchObject({
      cleanWorkspaceCount: 0,
      atRiskWorkspaceCount: 2,
      issues: [
        { workspaceId: 'ws_2', issueId: 'path_a', clockNetworkDelayDeltaNs: 0.13 },
      ],
      triage: [],
    })
  })

  it('builds a lightweight forward-tolerant execution overlay', async () => {
    const fixture = serviceFixture()
    const activeOperations = vi.fn(() => [
      activeOperation(),
      activeOperation({ operationId: 'ahead', workspaceRevision: 2 }),
      activeOperation({ operationId: 'stale', workspaceRevision: 0 }),
      activeOperation({ operationId: 'other', workspaceId: 'engineering-other' }),
    ])
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: fixture.readEngineeringSnapshot,
        readManifest: fixture.readManifest,
        resolveProjectRoot: async (path) => path,
      },
      fixture.watchers.create,
      activeOperations,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    const readsBeforeExecution = fixture.readEngineeringSnapshot.mock.calls.length

    await expect(
      service.getExecutionSnapshot(11, selected.projectComparisonContextId),
    ).resolves.toEqual({
      ok: true,
      projectComparisonContextId: selected.projectComparisonContextId,
      generation: 0,
      data: {
        operations: [
          expect.objectContaining({
            engineeringWorkspaceId: '/projects/demo/ws_1',
            operationId: 'operation-1',
            projectWorkspaceId: 'ws_1',
            step: null,
            workspaceRevision: 1,
          }),
          expect.objectContaining({
            operationId: 'ahead',
            projectWorkspaceId: 'ws_1',
            workspaceRevision: 2,
          }),
        ],
      },
    })
    expect(fixture.readEngineeringSnapshot).toHaveBeenCalledTimes(readsBeforeExecution)
    expect(activeOperations).toHaveBeenCalledOnce()
  })

  it('builds the comparison when the manifest declares a Workspace outside the Project root', async () => {
    const fixture = serviceFixture()
    fixture.project.workspaces.push({
      workspace_id: 'ws_ext',
      name: 'external',
      workspace_path: '/external/ws_ext',
      source_workspace_id: 'ws_1',
      branch_from: { source_workspace_id: 'ws_1', source_step: 'Route' },
      start_step: 'Route',
      end_step: 'Harden',
      status: 'success',
      created_at: '2026-01-03T00:00:00Z',
      updated_at: '2026-01-03T00:00:00Z',
      parameter_patch: {},
      metrics_summary: {},
      step_metrics: {},
    })
    const selected = await fixture.service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await fixture.service.getComparison(
      11,
      selected.projectComparisonContextId,
    )

    expect(result.ok).toBe(true)
    if (!result.ok || !('data' in result.data.workspaceSnapshots)) {
      throw new Error('comparison unavailable')
    }
    expect(Object.keys(result.data.workspaceSnapshots.data.flowStates).sort()).toEqual([
      'ws_1',
      'ws_2',
      'ws_ext',
    ])
    expect(fixture.watchers.current.reconcile).toHaveBeenCalledWith('/projects/demo', [
      '/projects/demo/ws_1',
      '/projects/demo/ws_2',
      '/external/ws_ext',
    ])
  })

  it('invalidates execution snapshots for every selected window independently', async () => {
    const fixture = serviceFixture()
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: fixture.readEngineeringSnapshot,
        readManifest: fixture.readManifest,
        resolveProjectRoot: async (path) => path,
      },
      fixture.watchers.create,
      () => [],
    )
    const first = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    const second = await service.selectProject(12, {
      projectRootLocator: '/projects/demo',
    })
    if (!first.ok || !second.ok) throw new Error('selection failed')
    const listener = vi.fn()
    service.onExecutionInvalidated(listener)

    service.invalidateExecution()

    expect(listener.mock.calls).toEqual([
      [
        11,
        { generation: 1, projectComparisonContextId: first.projectComparisonContextId },
      ],
      [
        12,
        { generation: 1, projectComparisonContextId: second.projectComparisonContextId },
      ],
    ])
  })

  it('freezes representative Project Comparison behavior and deterministic read costs', async () => {
    const fixture = representativeProjectComparisonFixture()
    const readManifest = vi.fn().mockResolvedValue(fixture.manifest)
    const readEngineeringSnapshot = vi
      .fn()
      .mockImplementation(async ({ workspacePath }) => {
        const workspaceId = workspacePath.split('/').at(-1)!
        return snapshotResult(fixture.engineeringSnapshots[workspaceId]!)
      })
    const debug = vi.spyOn(electronLogger, 'debug').mockImplementation(() => undefined)
    const watchers = watcherHarness()
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot,
        readManifest,
        resolveProjectRoot: async (path) => path,
      },
      watchers.create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')

    const [first, coalesced] = await Promise.all([
      service.getComparison(11, selected.projectComparisonContextId),
      service.getComparison(11, selected.projectComparisonContextId),
    ])

    expect(coalesced).toEqual(first)
    if (
      !first.ok ||
      !('data' in first.data.workspaceSnapshots) ||
      !('data' in first.data.trend) ||
      !('data' in first.data.stepComparisons)
    ) {
      throw new Error('representative comparison was unavailable')
    }
    expect(first.data.identity).toEqual({
      projectId: 'proj_gcd',
      projectName: 'gcd',
      designName: 'gcd',
      baselineWorkspaceId: 'ws_0001',
    })
    const successfulFlow = Object.fromEntries(
      projectManifestFlowSteps.map((step) => [step, 'success']),
    )
    expect(first.data.workspaceSnapshots.data.flowStates).toEqual({
      ws_0001: successfulFlow,
      ws_0002: successfulFlow,
    })
    // The v6 flat metrics projection feeds the comparison directly: every
    // record carries producer step attribution, so comparison records, data
    // quality, and the recommendation are all rebuilt from the snapshot alone.
    expect(
      first.data.trend.data.workspaces.map((workspace) => ({
        id: workspace.workspaceId,
        score: workspace.overallScore,
        status: workspace.status,
        metrics: workspace.comparisonRecords?.length,
        quality: workspace.dataQuality.status,
        signoff: workspace.signoffReadiness.status,
      })),
    ).toEqual([
      {
        id: 'ws_0001',
        score: 72,
        status: 'Orange',
        metrics: 251,
        quality: 'complete',
        signoff: 'pass',
      },
      {
        id: 'ws_0002',
        score: 84,
        status: 'Yellow',
        metrics: 251,
        quality: 'complete',
        signoff: 'pass',
      },
    ])
    expect(first.data.trend.data.workspaces[1]?.qorSnapshotExtension).toMatchObject({
      scoringEngine: 'qor-v3',
      score: 84,
    })
    expect(first.ok && first.data.recommendation).toMatchObject({
      status: 'ready',
      data: {
        workspaceId: 'ws_0002',
        score: 84,
        reasons: ['Highest eligible QoR score: 84.0'],
      },
    })
    expect(first.ok && first.data.risks).toMatchObject({
      data: { items: [] },
    })
    expect(first.ok && first.data.timingTriage).toMatchObject({
      data: { items: [] },
    })
    expect(first.data.stepComparisons.data.steps).toHaveLength(
      projectManifestFlowSteps.length,
    )
    expect(first.data.workspaceSnapshots.data.items[1]?.steps.Route).toMatchObject({
      flowStatus: 'success',
      metrics: [],
      hotspots: [],
    })
    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(2)
    expect(debug).toHaveBeenCalledWith(
      '[backend-project-comparison] query metrics',
      expect.objectContaining({
        coalescedRequests: 1,
        fileCount: 2,
        ipcPayloadBytes: expect.any(Number),
        readBytes: expect.any(Number),
        workspaceCount: 2,
      }),
    )
    expect(fixture.engineeringSnapshots.ws_0001.workspaceId).not.toBe('ws_0001')
  })

  it('serves Step Compare metrics from the Snapshot projection without file scans', async () => {
    // Snapshot v6 carries one flat metrics projection with producer step
    // attribution; Step Compare reads it without touching per-step artifacts.
    const fixture = representativeProjectComparisonFixture()
    const readVerifiedArtifacts = vi.fn()
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    if (!result.ok || !('data' in result.data.stepComparisons)) {
      throw new Error('Step Compare unavailable')
    }
    const route = result.data.stepComparisons.data.steps.find(
      (step) => step.stepId === 'Route',
    )

    expect(route?.workspaces).toMatchObject([
      { workspaceId: 'ws_0001', status: 'success' },
      { workspaceId: 'ws_0002', status: 'success' },
    ])
    expect(route?.workspaces[0]?.metrics).toHaveLength(14)
    expect(route?.workspaces[0]?.metrics[0]).toMatchObject({
      metricName: 'route_wirelength',
      step: 'Route',
      scope: 'final_route',
      analysisGroup: 'route_metrics',
      polarity: 'lower_is_better',
      value: 1140,
    })
    // Metrics carry their corner context; the baseline workspace leads nothing
    // it owns, and the candidate compares against it under the same context.
    const sta = result.data.stepComparisons.data.steps.find(
      (step) => step.stepId === 'STA',
    )
    expect(sta?.workspaces[1]?.metrics[0]).toMatchObject({
      metricName: 'sta_setup_wns',
      step: 'STA',
      corner: 'typical',
      cornerContext: { label: 'TT 1.8V 25C' },
      unit: 'ns',
      baselineComparison: { verdict: 'improvement' },
    })
    expect(readVerifiedArtifacts).not.toHaveBeenCalled()
  })

  it('keeps an invalid-QoR Workspace column but excludes it from metrics and ranking', async () => {
    const { readEngineeringSnapshot, service } = serviceFixture()
    readEngineeringSnapshot.mockImplementation(async ({ workspacePath }) => {
      const snapshot = engineeringSnapshot(workspacePath)
      if (workspacePath.endsWith('ws_2')) {
        snapshot.metrics = [
          {
            ...snapshot.metrics[0]!,
            step_role: 'unknown',
          } as unknown as EccEngineeringMetric,
        ]
      }
      return snapshotResult(snapshot)
    })
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    if (
      !result.ok ||
      !('data' in result.data.stepComparisons) ||
      !('data' in result.data.trend) ||
      !('data' in result.data.workspaceSnapshots)
    ) {
      throw new Error('comparison unavailable')
    }
    const route = result.data.stepComparisons.data.steps.find(
      (step) => step.stepId === 'Route',
    )

    expect(route?.workspaces).toEqual([
      expect.objectContaining({ workspaceId: 'ws_1' }),
      { workspaceId: 'ws_2', status: 'unavailable', metrics: [] },
    ])
    expect(
      result.data.trend.data.workspaces.map((workspace) => workspace.workspaceId),
    ).toEqual(['ws_1'])
    expect(result.data.workspaceSnapshots.data.flowStates).toMatchObject({
      ws_1: { Route: 'success' },
      ws_2: { Route: 'success' },
    })
  })

  it('does not project QoR v3 facts from a snapshot with stale predecessors', async () => {
    const fixture = representativeProjectComparisonFixture()
    fixture.engineeringSnapshots.ws_0002!.stalePredecessor = {
      workspaceRevision: 13,
      invalidatedStepIds: ['Route'],
    }
    const watchers = watcherHarness()
    const service = new BackendProjectComparisonService(
      {
        readManifest: vi.fn().mockResolvedValue(fixture.manifest),
        readEngineeringSnapshot: vi.fn().mockImplementation(async ({ workspacePath }) => {
          const workspaceId = workspacePath.split('/').at(-1)!
          return snapshotResult(fixture.engineeringSnapshots[workspaceId]!)
        }),
        resolveProjectRoot: async (path) => path,
      },
      watchers.create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)

    expect(result.ok).toBe(true)
    if (!result.ok || result.data.trend.status !== 'ready') return
    expect(result.data.trend.data.workspaces[1]).not.toHaveProperty(
      'qorSnapshotExtension',
    )
  })

  it('marks an invalid QoR v3 extension unavailable without report fallback', async () => {
    const fixture = representativeProjectComparisonFixture()
    fixture.engineeringSnapshots.ws_0002!.qorSnapshotExtension!.profile =
      'invalid' as never
    const watchers = watcherHarness()
    const service = new BackendProjectComparisonService(
      {
        readManifest: vi.fn().mockResolvedValue(fixture.manifest),
        readEngineeringSnapshot: vi.fn().mockImplementation(async ({ workspacePath }) => {
          const workspaceId = workspacePath.split('/').at(-1)!
          return snapshotResult(fixture.engineeringSnapshots[workspaceId]!)
        }),
        resolveProjectRoot: async (path) => path,
      },
      watchers.create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)

    expect(result.ok).toBe(true)
    if (!result.ok || result.data.trend.status !== 'ready') return
    const candidate = result.data.trend.data.workspaces.find(
      (workspace) => workspace.workspaceId === 'ws_0002',
    )
    expect(candidate).toBeDefined()
    expect(candidate).not.toHaveProperty('qorSnapshotExtension')
  })

  it('captures the no-HMR initial-load failure when a lifecycle event invalidates the query', async () => {
    const { service } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const query = service.getComparison(11, selected.projectComparisonContextId)
    service.invalidateWorkspace('/projects/demo/ws_1')

    await expect(query).resolves.toEqual({ ok: false, code: 'unknown-context' })
  })

  it('selects an opaque context and coalesces comparison reads in one generation', async () => {
    const { readEngineeringSnapshot, readManifest, service, watchers } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.projectComparisonContextId).not.toContain('/projects/demo')

    const [left, right] = await Promise.all([
      service.getComparison(11, selected.projectComparisonContextId),
      service.getComparison(11, selected.projectComparisonContextId),
    ])
    expect(left).toEqual(right)
    expect(left.ok && left.data.identity).toMatchObject({
      projectId: 'project-1',
      baselineWorkspaceId: 'ws_1',
    })
    expect(
      left.ok &&
        (left.data.stepComparisons.status === 'ready' ||
          left.data.stepComparisons.status === 'partial') &&
        left.data.stepComparisons.data.steps,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ stepId: 'Route' })]))
    expect(JSON.stringify(left)).not.toContain('/projects/demo/ws_')
    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(2)
    expect(watchers.current.startProject.mock.invocationCallOrder[0]).toBeLessThan(
      readManifest.mock.invocationCallOrder[0]!,
    )
    expect(watchers.current.reconcile.mock.invocationCallOrder[0]).toBeLessThan(
      readEngineeringSnapshot.mock.invocationCallOrder[0]!,
    )

    await expect(
      service.getComparison(11, selected.projectComparisonContextId),
    ).resolves.toEqual(left)
    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(2)
  })

  it('rereads only the changed Snapshot and ignores an unchanged revision', async () => {
    const { readEngineeringSnapshot, service, watchers } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    const invalidated = vi.fn()
    service.onInvalidated(invalidated)
    readEngineeringSnapshot.mockImplementation(async ({ workspacePath }) => {
      const snapshot = engineeringSnapshot(workspacePath)
      if (workspacePath.endsWith('ws_1')) snapshot.workspaceRevision = 2
      return snapshotResult(snapshot)
    })

    watchers.current.callbacks.onSnapshotChanged('/projects/demo/ws_1')
    await vi.waitFor(() => expect(invalidated).toHaveBeenCalledOnce())
    await service.getComparison(11, selected.projectComparisonContextId)
    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(3)

    invalidated.mockClear()
    watchers.current.callbacks.onSnapshotChanged('/projects/demo/ws_1')
    await vi.waitFor(() => expect(readEngineeringSnapshot).toHaveBeenCalledTimes(4))
    expect(invalidated).not.toHaveBeenCalled()

    service.invalidateWorkspace('/projects/demo/ws_2')
    expect(invalidated).toHaveBeenCalledOnce()
    await service.getComparison(11, selected.projectComparisonContextId)
    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(5)
  })

  it('preserves verified data and reports watcher failure without retry polling', async () => {
    const { service, watchers } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    const invalidated = vi.fn()
    service.onInvalidated(invalidated)

    watchers.current.callbacks.onError(new Error('watch failed'))
    expect(invalidated).toHaveBeenCalledOnce()
    const result = await service.getComparison(11, selected.projectComparisonContextId)

    expect(result.ok && result.data.refresh).toEqual({
      automatic: 'unavailable',
      issue: { code: 'PROJECT_COMPARISON_AUTO_REFRESH_UNAVAILABLE' },
    })
    expect(watchers.current.startProject).toHaveBeenCalledOnce()
  })

  it('checks revisions on focus without invalidating unchanged data', async () => {
    const { readEngineeringSnapshot, service } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    const invalidated = vi.fn()
    service.onInvalidated(invalidated)

    await service.checkForUpdates(11)

    expect(readEngineeringSnapshot).toHaveBeenCalledTimes(4)
    expect(invalidated).not.toHaveBeenCalled()
  })

  it('reconciles Workspace watchers after a Manifest change and closes them on dispose', async () => {
    const { project, readManifest, service, watchers } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    readManifest.mockResolvedValue({
      ...project,
      updated_at: '2026-01-03T00:00:00Z',
      workspaces: project.workspaces.slice(0, 1),
    })
    const invalidated = vi.fn()
    service.onInvalidated(invalidated)

    watchers.current.callbacks.onManifestChanged()
    await vi.waitFor(() => expect(invalidated).toHaveBeenCalledOnce())
    await service.getComparison(11, selected.projectComparisonContextId)
    expect(watchers.current.reconcile).toHaveBeenLastCalledWith('/projects/demo', [
      '/projects/demo/ws_1',
    ])

    service.disposeWindow(11)
    expect(watchers.current.close).toHaveBeenCalledOnce()
  })

  it('continues initial loading when watcher startup fails and uses a fresh watcher on reopen', async () => {
    const readers = serviceFixture()
    const failingWatchers = watcherHarness(new Error('watch unavailable'))
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: readers.readEngineeringSnapshot,
        readManifest: readers.readManifest,
        resolveProjectRoot: async (path) => path,
      },
      failingWatchers.create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    expect(result.ok && result.data.refresh.automatic).toBe('unavailable')
    const failedWatcher = failingWatchers.current

    await service.selectProject(11, { projectRootLocator: '/projects/demo' })
    expect(failedWatcher.close).toHaveBeenCalledOnce()
    expect(failingWatchers.current).not.toBe(failedWatcher)
  })

  it('releases a Project context only when the window and context identity match', async () => {
    const { service, watchers } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    await service.closeProject(22, selected.projectComparisonContextId)
    expect(watchers.current.close).not.toHaveBeenCalled()
    await service.closeProject(11, selected.projectComparisonContextId)

    expect(watchers.current.close).toHaveBeenCalledOnce()
    await expect(
      service.getComparison(11, selected.projectComparisonContextId),
    ).resolves.toEqual({ ok: false, code: 'unknown-context' })
  })

  it('keeps readable workspaces when one Engineering Snapshot is invalid', async () => {
    const { service, readEngineeringSnapshot } = serviceFixture()
    readEngineeringSnapshot.mockResolvedValueOnce({
      ok: false,
      readBytes: 0,
      issue: { code: 'ENGINEERING_SNAPSHOT_INVALID' },
    })
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    expect(result.ok && result.data.workspaceSnapshots.status).toBe('partial')
    expect(
      result.ok &&
        result.data.workspaceSnapshots.status === 'partial' &&
        result.data.workspaceSnapshots.data.items,
    ).toHaveLength(1)
    expect(result.ok && result.data.workspaceSnapshots.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ENGINEERING_SNAPSHOT_INVALID' }),
      ]),
    )
  })

  it('rejects a changed Engineering Workspace identity at the same Project locator', async () => {
    const { service, readEngineeringSnapshot } = serviceFixture()
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)
    readEngineeringSnapshot.mockImplementation(async ({ workspacePath }) => {
      const snapshot = engineeringSnapshot(workspacePath)
      if (workspacePath.endsWith('ws_1')) snapshot.workspaceId = 'replacement-id'
      return snapshotResult(snapshot)
    })

    const result = await service.refreshComparison(
      11,
      selected.projectComparisonContextId,
    )

    expect(result.ok && result.data.workspaceSnapshots).toMatchObject({
      status: 'partial',
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'ENGINEERING_WORKSPACE_ID_MISMATCH' }),
      ]),
    })
  })

  it('rejects a manifest that redirects the selected Project root', async () => {
    const { service, readManifest } = serviceFixture()
    readManifest.mockResolvedValue(manifest('/projects/other'))

    await expect(
      service.selectProject(11, { projectRootLocator: '/projects/demo' }),
    ).resolves.toMatchObject({ ok: false, code: 'invalid-project' })
  })

  it('preserves an unknown Flow Step as an opaque comparison identity', async () => {
    const { readEngineeringSnapshot, service } = serviceFixture()
    readEngineeringSnapshot.mockImplementation(async ({ workspacePath }) =>
      snapshotResult(engineeringSnapshot(workspacePath, 'CustomSignoff')),
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    expect(
      result.ok &&
        (result.data.stepComparisons.status === 'ready' ||
          result.data.stepComparisons.status === 'partial') &&
        result.data.stepComparisons.data.steps,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ stepId: 'CustomSignoff' })]),
    )
  })

  it('reports the configured baseline when it is unavailable', async () => {
    const { service, project, readManifest } = serviceFixture()
    readManifest.mockResolvedValue({
      ...project,
      qor_baseline: { workspace_id: 'ws_missing', reason: 'configured' },
    })
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/demo',
    })
    if (!selected.ok) throw new Error('selection failed')

    const result = await service.getComparison(11, selected.projectComparisonContextId)
    expect(result.ok && result.data.trend).toMatchObject({
      status: 'partial',
      issues: [{ code: 'PROJECT_BASELINE_UNAVAILABLE', detail: 'ws_missing' }],
    })
  })

  it('invalidates only contexts that depend on the committed workspace', async () => {
    const first = serviceFixture()
    const secondProject = manifest('/projects/other')
    first.readManifest
      .mockResolvedValueOnce(first.project)
      .mockResolvedValueOnce(secondProject)
    const events: Array<{ windowId: number; generation: number }> = []
    first.service.onInvalidated((windowId, event) => {
      events.push({ windowId, generation: event.generation })
    })
    await first.service.selectProject(11, { projectRootLocator: '/projects/demo' })
    await first.service.selectProject(22, { projectRootLocator: '/projects/other' })

    first.service.invalidateWorkspace('/projects/demo/ws_2')
    expect(events).toEqual([{ windowId: 11, generation: 1 }])
  })

  it('lazy-loads only declared Step Findings and keeps same-revision verified cache', async () => {
    const fixture = representativeProjectComparisonFixture()
    const readVerifiedArtifacts = vi.fn().mockResolvedValue({ ok: true, texts: {} })
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    const current = await service.getStepFindings(11, {
      projectComparisonContextId: selected.projectComparisonContextId,
      projectWorkspaceId: 'ws_0002',
      step: 'Route',
    })

    expect(current).toMatchObject({
      ok: true,
      freshness: 'current',
      data: {
        engineeringWorkspaceId: fixture.engineeringSnapshots.ws_0002!.workspaceId,
        projectWorkspaceId: 'ws_0002',
        step: 'Route',
        workspaceRevision: 14,
      },
    })
    // Findings metrics come from the committed comparison projection, not from
    // re-reading the step's analysis files.
    expect(current.ok && current.data.details.metrics).toHaveLength(14)
    expect(
      current.ok && current.data.details.metrics.map((metric) => metric.step),
    ).toEqual(Array.from({ length: 14 }, () => 'Route'))
    expect(
      readVerifiedArtifacts.mock.calls[0]?.[0].artifacts.map(
        (artifact: { reference: string }) => artifact.reference,
      ),
    ).toEqual([
      '12_routing_ecc/analysis/qor_metrics.json',
      '12_routing_ecc/analysis/qor_summary.json',
      '12_routing_ecc/analysis/qor_hotspots.json',
    ])

    readVerifiedArtifacts.mockResolvedValueOnce({
      ok: false,
      code: 'FINDINGS_READ_FAILED',
      reference: '12_routing_ecc/analysis/qor_metrics.json',
    })
    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'ws_0002',
        step: 'Route',
      }),
    ).resolves.toMatchObject({
      ok: true,
      freshness: 'last-committed',
      issue: { code: 'FINDINGS_READ_FAILED' },
    })

    fixture.engineeringSnapshots.ws_0002!.workspaceRevision = 15
    await service.refreshComparison(11, selected.projectComparisonContextId)
    readVerifiedArtifacts.mockResolvedValueOnce({
      ok: false,
      code: 'FINDINGS_READ_FAILED',
      reference: '12_routing_ecc/analysis/qor_metrics.json',
    })
    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'ws_0002',
        step: 'Route',
      }),
    ).resolves.toEqual({
      ok: false,
      code: 'FINDINGS_READ_FAILED',
      detail: '12_routing_ecc/analysis/qor_metrics.json',
    })
  })

  it('projects overview status from the artifact index and bounded summaries', async () => {
    const fixture = representativeProjectComparisonFixture()
    const summaryText = JSON.stringify({
      schema_version: 4,
      analysis_status: 'valid',
      quality_status: 'pass',
      gates: [],
      missing_metrics: [],
    })
    const readStepAnalysisSummaries = vi
      .fn()
      .mockImplementation(
        async ({ artifacts }: { artifacts: Array<{ reference: string }> }) => ({
          ok: true,
          texts: Object.fromEntries(
            artifacts.map(({ reference }) => [reference, summaryText]),
          ),
        }),
      )
    const readVerifiedArtifacts = vi.fn()
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readStepAnalysisSummaries,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    const comparison = await service.getComparison(
      11,
      selected.projectComparisonContextId,
    )
    if (!comparison.ok || !('data' in comparison.data.workspaceSnapshots)) {
      throw new Error('comparison failed')
    }

    expect(comparison.data.workspaceSnapshots.data.items[0]?.steps.Route).toMatchObject({
      artifactStatus: 'available',
      summaryArtifactStatus: 'available',
      hotspotArtifactStatus: 'available',
      analysisSummaryLoaded: true,
      artifactStatusProbed: true,
      analysisStatus: 'valid',
      summaryStatus: 'pass',
    })
    expect(readStepAnalysisSummaries).toHaveBeenCalled()
    expect(readVerifiedArtifacts).not.toHaveBeenCalled()
  })

  it('rehydrates Step Findings from verified artifact text', async () => {
    const fixture = representativeProjectComparisonFixture()
    const metricsText = JSON.stringify({
      schema_version: 3,
      integrity: {
        invalid_detail_ids: [],
        invalid_metric_source_ids: [],
        status: 'pass',
      },
      metrics: [
        {
          analysis_group: 'route_quality',
          category: 'routability_physical',
          confidence: 'high',
          corner: null,
          corner_context: null,
          direction: 'lower_is_better',
          display_name: 'Route Wirelength',
          id: 'route_wirelength',
          project_role: 'final',
          rating: { gate: false, score: true, trend: true },
          scope: 'final_route',
          source: {
            kind: 'feature',
            path: 'feature/route.step.json',
            selector: '/metrics/route_wirelength',
          },
          step_role: 'primary',
          unit: 'um',
          value: 4210,
        },
      ],
    })
    const summaryText = JSON.stringify({
      schema_version: 4,
      analysis_status: 'incomplete',
      quality_status: 'pass',
      gates: [],
      missing_metrics: [
        {
          metric_id: 'route_congestion',
          reason: 'The congestion report is unavailable.',
          evidence: {
            availability: 'source_file_missing',
            diagnosis: 'Required congestion report is unavailable.',
            source: {
              kind: 'feature',
              path: 'feature/route.step.json',
              selector: '/metrics/congestion',
            },
          },
        },
      ],
    })
    const hotspotsText = JSON.stringify({
      schema_version: 3,
      hotspots: [
        {
          metric_id: 'route_wirelength',
          display_name: 'Long route',
          severity: 'warning',
          value: 4210,
          source: {
            kind: 'feature',
            path: 'feature/route.step.json',
            selector: '/metrics/route_wirelength',
          },
          description: 'The longest route exceeds the review threshold.',
        },
      ],
    })
    const readVerifiedArtifacts = vi.fn().mockResolvedValue({
      ok: true,
      texts: {
        '12_routing_ecc/analysis/qor_metrics.json': metricsText,
        '12_routing_ecc/analysis/qor_summary.json': summaryText,
        '12_routing_ecc/analysis/qor_hotspots.json': hotspotsText,
      },
    })
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    const findings = await service.getStepFindings(11, {
      projectComparisonContextId: selected.projectComparisonContextId,
      projectWorkspaceId: 'ws_0002',
      step: 'Route',
    })

    expect(findings).toMatchObject({
      ok: true,
      data: {
        details: {
          analysisStatus: 'incomplete',
          artifactStatus: 'available',
          hotspotArtifactStatus: 'available',
          metrics: [{ metricName: 'route_wirelength', value: 4210 }],
          missingMetrics: [
            {
              metricName: 'route_congestion',
              reason: 'The congestion report is unavailable.',
            },
          ],
          hotspots: [
            {
              metric: 'route_wirelength',
              severity: 'warning',
              value: 4210,
            },
          ],
          summaryArtifactStatus: 'available',
          summaryStatus: 'pass',
        },
      },
    })
  })

  it('returns available Findings with per-artifact read warnings', async () => {
    const fixture = representativeProjectComparisonFixture()
    const readVerifiedArtifacts = vi.fn().mockResolvedValue({
      ok: true,
      texts: {},
      issues: [
        {
          code: 'ARTIFACT_REFERENCE_MISSING',
          reference: '12_routing_ecc/analysis/qor_hotspots.json',
        },
      ],
    })
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'ws_0002',
        step: 'Route',
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        artifactIssues: [
          {
            code: 'ARTIFACT_REFERENCE_MISSING',
            reference: '12_routing_ecc/analysis/qor_hotspots.json',
          },
        ],
      },
    })
  })

  it('rejects undeclared Findings and a Snapshot revision changed during the read', async () => {
    const fixture = representativeProjectComparisonFixture()
    let finishRead!: (value: { ok: true; texts: {} }) => void
    const readVerifiedArtifacts = vi.fn(
      (_request: { artifacts: unknown[] }) =>
        new Promise<{ ok: true; texts: {} }>((resolveRead) => {
          finishRead = resolveRead
        }),
    )
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'other',
        step: 'Route',
      }),
    ).resolves.toEqual({ ok: false, code: 'FINDINGS_WORKSPACE_UNAVAILABLE' })
    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'ws_0001',
        step: 'Future',
      }),
    ).resolves.toEqual({ ok: false, code: 'FINDINGS_STEP_UNAVAILABLE' })

    const pending = service.getStepFindings(11, {
      projectComparisonContextId: selected.projectComparisonContextId,
      projectWorkspaceId: 'ws_0001',
      step: 'STA',
    })
    service.invalidateWorkspace('/projects/gcd/ws_0001')
    finishRead({ ok: true, texts: {} })

    await expect(pending).resolves.toEqual({
      ok: false,
      code: 'FINDINGS_SNAPSHOT_REVISION_CHANGED',
    })
    expect(readVerifiedArtifacts.mock.calls.at(-1)?.[0].artifacts).toHaveLength(4)
  })

  it('keeps readable Step Findings when one declared detail is missing', async () => {
    for (const [stepId, kind] of [
      ['Route', 'qor_summary'],
      ['STA', 'sta_timing_issues'],
    ] as const) {
      const fixture = representativeProjectComparisonFixture()
      const producerStepId = stepId === 'Route' ? 'route' : 'sta'
      const artifact = fixture.engineeringSnapshots.ws_0001!.artifacts.find(
        (candidate) => candidate.stepId === producerStepId && candidate.kind === kind,
      )
      if (!artifact) throw new Error(`missing ${stepId} ${kind} artifact`)
      artifact.availability = 'missing'
      const readVerifiedArtifacts = vi.fn().mockResolvedValue({ ok: true, texts: {} })
      const service = new BackendProjectComparisonService(
        {
          readEngineeringSnapshot: async ({ workspacePath }) =>
            snapshotResult(
              fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!,
            ),
          readManifest: async () => fixture.manifest,
          readVerifiedArtifacts,
          resolveProjectRoot: async (path) => path,
        },
        watcherHarness().create,
      )
      const selected = await service.selectProject(11, {
        projectRootLocator: '/projects/gcd',
      })
      if (!selected.ok) throw new Error('selection failed')
      await service.getComparison(11, selected.projectComparisonContextId)

      await expect(
        service.getStepFindings(11, {
          projectComparisonContextId: selected.projectComparisonContextId,
          projectWorkspaceId: 'ws_0001',
          step: stepId,
        }),
      ).resolves.toMatchObject({
        ok: true,
        data: {
          artifactIssues: [
            expect.objectContaining({
              code: 'ARTIFACT_REFERENCE_MISSING',
              reference: artifact.reference,
            }),
          ],
        },
      })
      expect(readVerifiedArtifacts).toHaveBeenCalledOnce()
      expect(
        readVerifiedArtifacts.mock.calls[0]?.[0].artifacts.map(
          (candidate: { reference: string }) => candidate.reference,
        ),
      ).not.toContain(artifact.reference)
    }
  })

  it('keeps an optional hotspot omission out of Step Findings artifact issues', async () => {
    const fixture = representativeProjectComparisonFixture()
    const artifact = fixture.engineeringSnapshots.ws_0001!.artifacts.find(
      (candidate) => candidate.stepId === 'route' && candidate.kind === 'qor_hotspots',
    )
    if (!artifact) throw new Error('missing Route qor_hotspots artifact')
    artifact.availability = 'missing'
    const readVerifiedArtifacts = vi.fn().mockResolvedValue({ ok: true, texts: {} })
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    const result = await service.getStepFindings(11, {
      projectComparisonContextId: selected.projectComparisonContextId,
      projectWorkspaceId: 'ws_0001',
      step: 'Route',
    })

    expect(result).toMatchObject({ ok: true })
    expect(result.ok && result.data.artifactIssues).toBeUndefined()
    expect(
      readVerifiedArtifacts.mock.calls[0]?.[0].artifacts.map(
        (candidate: { reference: string }) => candidate.reference,
      ),
    ).not.toContain(artifact.reference)
  })

  it('keeps projection metrics visible when the step metrics artifact is missing', async () => {
    const fixture = representativeProjectComparisonFixture()
    const artifact = fixture.engineeringSnapshots.ws_0001!.artifacts.find(
      (candidate) => candidate.stepId === 'route' && candidate.kind === 'qor_metrics',
    )
    if (!artifact) throw new Error('missing Route qor_metrics artifact')
    artifact.availability = 'missing'
    const readVerifiedArtifacts = vi.fn()
    const service = new BackendProjectComparisonService(
      {
        readEngineeringSnapshot: async ({ workspacePath }) =>
          snapshotResult(fixture.engineeringSnapshots[workspacePath.split('/').at(-1)!]!),
        readManifest: async () => fixture.manifest,
        readVerifiedArtifacts,
        resolveProjectRoot: async (path) => path,
      },
      watcherHarness().create,
    )
    const selected = await service.selectProject(11, {
      projectRootLocator: '/projects/gcd',
    })
    if (!selected.ok) throw new Error('selection failed')
    await service.getComparison(11, selected.projectComparisonContextId)

    await expect(
      service.getStepFindings(11, {
        projectComparisonContextId: selected.projectComparisonContextId,
        projectWorkspaceId: 'ws_0001',
        step: 'Route',
      }),
    ).resolves.toMatchObject({ ok: true, data: { resultState: 'current' } })
    // The missing metrics artifact blocks the verified detail read, but the
    // committed comparison projection still supplies the step's metrics.
    expect(readVerifiedArtifacts).not.toHaveBeenCalled()
  })
})
