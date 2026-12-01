import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import {
  type BackendWorkspaceOverviewResult,
  type BackendWorkspaceArtifactRequest,
  type BackendWorkspaceArtifactResult,
  type BackendWorkspaceChecklistEvidenceRequest,
  type BackendWorkspaceChecklistEvidenceResult,
  type BackendWorkspaceStepDetailRequest,
  type BackendWorkspaceStepDetailResult,
  type EccRuntimeOperation,
  type EngineeringSnapshotValidationResult,
  type ProjectManifest,
  type ReadIssue,
  type ReadSection,
  type WorkspaceDashboardMetric,
  type WorkspaceFlowInsightsSummary,
  type WorkspaceOverviewCore,
  type WorkspaceArtifactDescriptor,
  type WorkspaceBaselineComparison,
  type WorkspaceQorSummary,
  type WorkspaceTopologyStatus,
} from '@ecos-studio/shared'
import { requireWindowScopeId } from './windowScopeContext'
import {
  analyzeWorkspaceQor,
  type WorkspaceEngineeringFacts,
} from './workspaceQorAnalysis'
import { electronLogger } from './logger'
import { workspaceDashboardMetrics } from './workspaceDashboardAnalysis'
import type { ProjectEngineeringSnapshotReadResult } from './projectManagementReadService'
import { artifactDescriptor, workspaceStepDetail } from './backendWorkspaceDetail'
import {
  readWorkspaceArtifact,
  readWorkspaceChecklistEvidence,
  readWorkspaceLecResult,
  readWorkspaceRcxInsights,
  readWorkspaceStepFacts,
  readWorkspaceSubflow,
  type WorkspaceArtifactReader,
} from './backendWorkspaceArtifact'
import type {
  ProjectComparisonFileWatcher,
  ProjectComparisonFileWatcherCallbacks,
} from './projectComparisonFileWatcher'
import {
  type ActiveFlowOperation,
  checklistSection,
  configurationSection,
  flowSection,
  identityFromManifest,
  overlayActiveOperationOnFlow,
  pathsEqual,
  projectActiveFlowOperation,
} from './backendWorkspaceOverviewProjection'
import { flowInsightsSection } from './backendWorkspaceFlowInsights'
import { isPathWithinRoot } from './pathScope'
import { projectWorkspaceResults } from './backendWorkspaceResultProjection'
import { readStepWorkerFailure, readWorkspaceFlowFile } from './eccCli/persistedState'
import { matchWorkspaceFlowPlan } from './backendWorkspaceFlowPlan'

interface BackendWorkspaceServiceOptions {
  readActiveOperation?: (
    workspaceRoot: string,
    workspaceId?: string,
  ) => EccRuntimeOperation | undefined
  onOperationProjectionInvalidated?: (listener: () => void) => () => void
  readWorkspaceFlowPlan?: (projectRoot: string, workspaceId: string) => Promise<unknown>
  workspaceRootProvider: {
    getProjectRoot(): Promise<string>
  }
  projectManagementReadService: {
    readManifest(projectRoot: string): Promise<ProjectManifest | null>
    readEngineeringSnapshot(request: {
      projectRoot: string
      workspacePath: string
    }): Promise<ProjectEngineeringSnapshotReadResult>
    readVerifiedArtifact?: WorkspaceArtifactReader
  }
  snapshotWatcherFactory?: (
    callbacks: ProjectComparisonFileWatcherCallbacks,
  ) => ProjectComparisonFileWatcher
}

interface WorkspaceContext {
  id: string
  generation: number
  cache?: BackendWorkspaceOverviewResult
  inFlight?: Promise<BackendWorkspaceOverviewResult>
  coalescedRequests: number
  snapshot?: ProjectEngineeringSnapshotReadResult
  workspaceRoot?: string
  workspaceId?: string
  activeOperation?: ActiveFlowOperation | null
  watchKey?: string
  watchedRoots?: string[]
  watcher?: ProjectComparisonFileWatcher
  flowInsights?: ReadSection<WorkspaceFlowInsightsSummary>
  flowPlan?: {
    key: string
    steps: ReturnType<typeof matchWorkspaceFlowPlan>
    topologyStatus: WorkspaceTopologyStatus
    topologyMessage?: string
  }
  windowId: number
}

interface BuiltWorkspaceOverview {
  activeOperation: ActiveFlowOperation | null
  flowPlan: WorkspaceContext['flowPlan']
  flowInsights: ReadSection<WorkspaceFlowInsightsSummary>
  result: BackendWorkspaceOverviewResult
  snapshot: ProjectEngineeringSnapshotReadResult | null
  workspaceRoot: string
  watchedRoots: string[]
}

export interface BackendWorkspaceInvalidation {
  windowId: number
  workspaceContextId: string
  generation: number
}

const NOT_MIGRATED_ISSUE: ReadIssue = { code: 'BACKEND_SECTION_NOT_MIGRATED' }
const SNAPSHOT_SECTIONS = ['artifacts', 'flow', 'metrics', 'signoff'] as const
type ValidEngineeringSnapshot = Extract<EngineeringSnapshotValidationResult, { ok: true }>

function unavailable<T>(): ReadSection<T> {
  return { status: 'unavailable', issues: [NOT_MIGRATED_ISSUE] }
}

function snapshotSectionItemCount(
  snapshot: ValidEngineeringSnapshot,
  section: (typeof SNAPSHOT_SECTIONS)[number],
): number {
  if (section === 'flow') {
    const value = snapshot.sections.flow
    if (value.status !== 'ready' && value.status !== 'partial') return 0
    const steps = value.data.steps
    return Array.isArray(steps) ? steps.length : 0
  }
  if (section === 'metrics') {
    const value = snapshot.sections.metrics
    return value.status === 'ready' || value.status === 'partial' ? value.data.length : 0
  }
  if (section === 'artifacts') {
    const value = snapshot.sections.artifacts
    return value.status === 'ready' || value.status === 'partial' ? value.data.length : 0
  }
  const value = snapshot.sections.signoff
  return value.status === 'ready' || value.status === 'partial'
    ? value.data.groups.length + value.data.risks.length
    : 0
}

function snapshotSectionRegressed(
  previous: ValidEngineeringSnapshot,
  current: ValidEngineeringSnapshot & {
    staleSnapshot?: ValidEngineeringSnapshot
  },
): boolean {
  return SNAPSHOT_SECTIONS.some((section) => {
    const previousStatus = previous.sections[section].status
    const currentStatus = current.sections[section].status
    const previousAvailable = previousStatus === 'ready' || previousStatus === 'partial'
    const currentAvailable =
      currentStatus === 'ready' ||
      currentStatus === 'partial' ||
      current.staleSnapshot?.sections[section].status === 'ready' ||
      current.staleSnapshot?.sections[section].status === 'partial'
    const currentHasData = snapshotSectionItemCount(current, section) > 0
    const previousHasData = snapshotSectionItemCount(previous, section) > 0
    const staleHasData = current.staleSnapshot
      ? snapshotSectionItemCount(current.staleSnapshot, section) > 0
      : false
    return (
      previousAvailable &&
      (!currentAvailable || (previousHasData && !currentHasData && !staleHasData))
    )
  })
}

export class BackendWorkspaceService {
  private readonly contexts = new Map<number, WorkspaceContext>()
  private readonly invalidationListeners = new Set<
    (event: BackendWorkspaceInvalidation) => void
  >()
  private unsubscribeOperationProjection?: () => void

  constructor(private readonly options: BackendWorkspaceServiceOptions) {
    this.unsubscribeOperationProjection = options.onOperationProjectionInvalidated?.(() =>
      this.invalidateOperationProjections(),
    )
  }

  async getOverview(): Promise<BackendWorkspaceOverviewResult> {
    const windowId = requireWindowScopeId()
    const context = this.contextForWindow(windowId)
    if (context.cache) return context.cache
    if (context.inFlight) {
      context.coalescedRequests += 1
      return await context.inFlight
    }

    const generation = context.generation
    let query: Promise<BackendWorkspaceOverviewResult>
    query = this.buildOverview(
      context,
      generation,
      ({
        activeOperation,
        flowPlan,
        flowInsights,
        result,
        snapshot,
        workspaceRoot,
        watchedRoots,
      }) => {
        const current = this.contexts.get(windowId)
        const canPublish =
          current === context &&
          (current.generation === generation || current.inFlight === query)
        if (canPublish) {
          const publishedResult =
            current.generation === result.generation
              ? result
              : { ...result, generation: current.generation }
          current.cache = publishedResult
          current.flowInsights = flowInsights
          current.flowPlan = flowPlan
          if (snapshot?.ok || !current.snapshot) current.snapshot = snapshot ?? undefined
          current.workspaceRoot = workspaceRoot
          current.workspaceId = result.overview.identity.workspaceId
          current.activeOperation = activeOperation
          this.observeWorkspace(current, workspaceRoot, watchedRoots)
          current.coalescedRequests = 0
        }
        return canPublish && current.generation !== result.generation
          ? { ...result, generation: current.generation }
          : result
      },
    ).finally(() => {
      if (context.inFlight === query) context.inFlight = undefined
    })
    context.inFlight = query
    return await query
  }

  async refreshOverview(): Promise<BackendWorkspaceOverviewResult> {
    const windowId = requireWindowScopeId()
    const context = this.contexts.get(windowId)
    if (context?.flowPlan && !context.flowPlan.steps) context.flowPlan = undefined
    this.invalidateWindow(windowId, false)
    return await this.getOverview()
  }

  async checkForUpdates(windowId: number): Promise<void> {
    const context = this.contexts.get(windowId)
    if (!context?.workspaceRoot || !context.snapshot?.ok) return
    const latest = await this.readEngineeringSnapshot(context.workspaceRoot)
    if (!latest?.ok) return
    const current = context.snapshot.snapshot
    if (
      latest.snapshot.workspaceId === current.workspaceId &&
      latest.snapshot.workspaceRevision === current.workspaceRevision
    ) {
      // A snapshot watcher cannot observe referenced artifact files. Bump only
      // the renderer artifact token on focus; the committed overview and any
      // in-flight overview read remain reusable.
      this.refreshArtifactGeneration(windowId)
      return
    }
    this.invalidateWindow(windowId)
  }

  async getStepDetail(
    request: BackendWorkspaceStepDetailRequest,
  ): Promise<BackendWorkspaceStepDetailResult> {
    const context = this.contextForWindow(requireWindowScopeId())
    if (
      !request ||
      typeof request.stepId !== 'string' ||
      !request.stepId.trim() ||
      typeof request.workspaceContextId !== 'string' ||
      !Number.isSafeInteger(request.workspaceRevision) ||
      request.workspaceRevision < 1
    ) {
      return this.unavailableStepDetail(context, 'BACKEND_WORKSPACE_REQUEST_INVALID')
    }
    if (request.workspaceContextId !== context.id) {
      return this.unavailableStepDetail(context, 'BACKEND_WORKSPACE_CONTEXT_MISMATCH')
    }
    if (!context.snapshot) await this.getOverview()
    const snapshot = context.snapshot
    if (!snapshot?.ok) {
      return this.unavailableStepDetail(
        context,
        snapshot?.issue.code ?? 'ENGINEERING_SNAPSHOT_READ_FAILED',
      )
    }
    if (snapshot.snapshot.workspaceRevision !== request.workspaceRevision) {
      return this.unavailableStepDetail(
        context,
        'ENGINEERING_SNAPSHOT_REVISION_MISMATCH',
        snapshot,
      )
    }
    const flow = flowSection(snapshot)
    const checklist = checklistSection(snapshot, flow)
    const insights = context.flowInsights
    const detail = workspaceStepDetail(
      snapshot,
      request.stepId,
      flow,
      checklist,
      insights?.status === 'ready' || insights?.status === 'partial'
        ? insights.data
        : null,
      snapshot.staleSnapshot,
    )
    if (
      (detail.status === 'ready' || detail.status === 'partial') &&
      context.workspaceRoot
    ) {
      const reader = this.options.projectManagementReadService.readVerifiedArtifact
        ? (artifactRequest: Parameters<WorkspaceArtifactReader>[0]) =>
            this.options.projectManagementReadService.readVerifiedArtifact!(
              artifactRequest,
            )
        : undefined
      detail.data.subflow = await readWorkspaceSubflow(
        snapshot,
        context.workspaceRoot,
        request.stepId,
        reader,
      )
      const analysis = detail.data.analysis
      if (!analysis.lec) {
        analysis.lec = await readWorkspaceLecResult(
          snapshot,
          context.workspaceRoot,
          request.stepId,
          reader,
        )
      }
      if (!analysis.rcx) {
        analysis.rcx = await readWorkspaceRcxInsights(
          snapshot,
          context.workspaceRoot,
          request.stepId,
          reader,
        )
      }
      if (!analysis.database || !analysis.lvs) {
        const facts = await readWorkspaceStepFacts(
          snapshot,
          context.workspaceRoot,
          request.stepId,
          reader,
        )
        if (!analysis.database) analysis.database = facts.database
        if (!analysis.lvs) analysis.lvs = facts.lvs
      }
      if (detail.data.staleEvidence && snapshot.staleSnapshot) {
        const stale = detail.data.staleEvidence
        stale.subflow = await readWorkspaceSubflow(
          snapshot.staleSnapshot,
          context.workspaceRoot,
          request.stepId,
          reader,
        )
        if (!stale.analysis.lec) {
          stale.analysis.lec = await readWorkspaceLecResult(
            snapshot.staleSnapshot,
            context.workspaceRoot,
            request.stepId,
            reader,
          )
        }
        if (!stale.analysis.rcx) {
          stale.analysis.rcx = await readWorkspaceRcxInsights(
            snapshot.staleSnapshot,
            context.workspaceRoot,
            request.stepId,
            reader,
          )
        }
        if (!stale.analysis.database || !stale.analysis.lvs) {
          const staleFacts = await readWorkspaceStepFacts(
            snapshot.staleSnapshot,
            context.workspaceRoot,
            request.stepId,
            reader,
          )
          if (!stale.analysis.database) stale.analysis.database = staleFacts.database
          if (!stale.analysis.lvs) stale.analysis.lvs = staleFacts.lvs
        }
      }
    }
    return {
      detail,
      generation: context.generation,
      workspaceContextId: context.id,
      workspaceId: snapshot.snapshot.workspaceId,
      workspaceRevision: snapshot.snapshot.workspaceRevision,
    }
  }

  async getArtifact(
    request: BackendWorkspaceArtifactRequest,
  ): Promise<BackendWorkspaceArtifactResult> {
    const context = this.contextForWindow(requireWindowScopeId())
    const unavailable = (code: string): BackendWorkspaceArtifactResult => ({
      artifact: { status: 'unavailable', issues: [{ code }] },
      generation: context.generation,
      workspaceContextId: context.id,
      ...(context.snapshot?.ok
        ? {
            workspaceId: context.snapshot.snapshot.workspaceId,
            workspaceRevision: context.snapshot.snapshot.workspaceRevision,
          }
        : {}),
    })
    if (
      !request ||
      typeof request.artifactId !== 'string' ||
      !request.artifactId ||
      typeof request.workspaceContextId !== 'string' ||
      !Number.isSafeInteger(request.workspaceRevision) ||
      request.workspaceRevision < 1
    ) {
      return unavailable('BACKEND_WORKSPACE_REQUEST_INVALID')
    }
    if (request.workspaceContextId !== context.id) {
      return unavailable('BACKEND_WORKSPACE_CONTEXT_MISMATCH')
    }
    const currentSnapshot = context.snapshot
    if (!currentSnapshot?.ok || !context.workspaceRoot) {
      return unavailable('ENGINEERING_SNAPSHOT_READ_FAILED')
    }
    const isCurrentSnapshot =
      currentSnapshot.snapshot.workspaceRevision === request.workspaceRevision
    const snapshot = isCurrentSnapshot
      ? currentSnapshot
      : currentSnapshot.staleSnapshot?.snapshot.workspaceRevision ===
          request.workspaceRevision
        ? currentSnapshot.staleSnapshot
        : null
    if (!snapshot) {
      return unavailable('ENGINEERING_SNAPSHOT_REVISION_MISMATCH')
    }
    const generation = context.generation
    const artifact = await readWorkspaceArtifact(
      snapshot,
      context.workspaceRoot,
      request.artifactId,
      this.options.projectManagementReadService.readVerifiedArtifact
        ? (artifactRequest) =>
            this.options.projectManagementReadService.readVerifiedArtifact!(
              artifactRequest,
            )
        : undefined,
    )
    if (
      this.contexts.get(context.windowId) !== context ||
      context.generation !== generation
    ) {
      return unavailable('BACKEND_WORKSPACE_REVISION_CHANGED')
    }
    return {
      artifact,
      generation: context.generation,
      workspaceContextId: context.id,
      workspaceId: snapshot.snapshot.workspaceId,
      workspaceRevision: snapshot.snapshot.workspaceRevision,
    }
  }

  async getChecklistEvidence(
    request: BackendWorkspaceChecklistEvidenceRequest,
  ): Promise<BackendWorkspaceChecklistEvidenceResult> {
    const context = this.contextForWindow(requireWindowScopeId())
    const unavailable = (code: string): BackendWorkspaceChecklistEvidenceResult => ({
      evidence: { status: 'unavailable', issues: [{ code }] },
      generation: context.generation,
      workspaceContextId: context.id,
      ...(context.snapshot?.ok
        ? {
            workspaceId: context.snapshot.snapshot.workspaceId,
            workspaceRevision: context.snapshot.snapshot.workspaceRevision,
          }
        : {}),
    })
    if (
      !request ||
      typeof request.findingId !== 'string' ||
      !request.findingId ||
      typeof request.workspaceContextId !== 'string' ||
      !Number.isSafeInteger(request.workspaceRevision) ||
      request.workspaceRevision < 1
    ) {
      return unavailable('BACKEND_WORKSPACE_REQUEST_INVALID')
    }
    if (request.workspaceContextId !== context.id) {
      return unavailable('BACKEND_WORKSPACE_CONTEXT_MISMATCH')
    }
    const currentSnapshot = context.snapshot
    if (!currentSnapshot?.ok || !context.workspaceRoot) {
      return unavailable('ENGINEERING_SNAPSHOT_READ_FAILED')
    }
    const isCurrentSnapshot =
      currentSnapshot.snapshot.workspaceRevision === request.workspaceRevision
    const snapshot = isCurrentSnapshot
      ? currentSnapshot
      : currentSnapshot.staleSnapshot?.snapshot.workspaceRevision ===
          request.workspaceRevision
        ? currentSnapshot.staleSnapshot
        : null
    if (!snapshot) {
      return unavailable('ENGINEERING_SNAPSHOT_REVISION_MISMATCH')
    }
    const generation = context.generation
    const evidence = await readWorkspaceChecklistEvidence(
      snapshot,
      context.workspaceRoot,
      request.findingId,
      this.options.projectManagementReadService.readVerifiedArtifact
        ? (artifactRequest) =>
            this.options.projectManagementReadService.readVerifiedArtifact!(
              artifactRequest,
            )
        : undefined,
    )
    if (
      this.contexts.get(context.windowId) !== context ||
      context.generation !== generation
    ) {
      return unavailable('BACKEND_WORKSPACE_REVISION_CHANGED')
    }
    return {
      evidence,
      generation: context.generation,
      workspaceContextId: context.id,
      workspaceId: snapshot.snapshot.workspaceId,
      workspaceRevision: snapshot.snapshot.workspaceRevision,
    }
  }

  invalidateWindow(windowId: number, notify = true): void {
    const context = this.contexts.get(windowId)
    if (!context) return
    context.generation += 1
    context.cache = undefined
    context.inFlight = undefined
    if (notify) this.notifyInvalidation(context, windowId)
  }

  private invalidateOperationProjections(): void {
    for (const context of this.contexts.values()) {
      if (!context.workspaceRoot) continue
      const operation = this.readActiveOperation(
        context.workspaceRoot,
        context.workspaceId,
      )
      if (isDeepStrictEqual(context.activeOperation, operation)) continue
      context.activeOperation = operation
      this.invalidateWindow(context.windowId)
    }
  }

  private readActiveOperation(workspaceRoot: string, workspaceId?: string) {
    return projectActiveFlowOperation(
      this.options.readActiveOperation?.(workspaceRoot, workspaceId),
    )
  }

  private refreshArtifactGeneration(windowId: number): void {
    const context = this.contexts.get(windowId)
    if (!context) return
    context.generation += 1
    if (context.cache) {
      context.cache = { ...context.cache, generation: context.generation }
    }
    this.notifyInvalidation(context, windowId)
  }

  private notifyInvalidation(context: WorkspaceContext, windowId: number): void {
    const event = {
      generation: context.generation,
      windowId,
      workspaceContextId: context.id,
    }
    for (const listener of this.invalidationListeners) listener(event)
  }

  onInvalidated(listener: (event: BackendWorkspaceInvalidation) => void): () => void {
    this.invalidationListeners.add(listener)
    return () => this.invalidationListeners.delete(listener)
  }

  clearWindow(windowId: number): void {
    const context = this.contexts.get(windowId)
    this.contexts.delete(windowId)
    void context?.watcher?.close()
    if (!context) return
    const event = {
      generation: context.generation + 1,
      windowId,
      workspaceContextId: context.id,
    }
    for (const listener of this.invalidationListeners) listener(event)
  }

  dispose(): void {
    this.unsubscribeOperationProjection?.()
    this.unsubscribeOperationProjection = undefined
    for (const context of this.contexts.values()) void context.watcher?.close()
    this.contexts.clear()
    this.invalidationListeners.clear()
  }

  private contextForWindow(windowId: number): WorkspaceContext {
    const existing = this.contexts.get(windowId)
    if (existing) return existing
    const context = {
      id: randomUUID(),
      generation: 0,
      coalescedRequests: 0,
      windowId,
    }
    this.contexts.set(windowId, context)
    return context
  }

  private async buildOverview(
    context: WorkspaceContext,
    generation: number,
    publish: (built: BuiltWorkspaceOverview) => BackendWorkspaceOverviewResult,
  ): Promise<BackendWorkspaceOverviewResult> {
    const startedAt = performance.now()
    const eventLoopDelay = eventLoopDelayMs()
    const readStartedAt = performance.now()
    const previousSnapshot = context.snapshot
    const previousWorkspaceRoot = context.workspaceRoot
    const workspaceRoot = await this.options.workspaceRootProvider.getProjectRoot()
    const [manifest, snapshot, liveFlow] = await Promise.all([
      this.readManifest(workspaceRoot),
      this.readEngineeringSnapshot(workspaceRoot),
      this.readWorkspaceFlow(workspaceRoot),
    ])
    if (!manifest && previousSnapshot?.ok && previousWorkspaceRoot) {
      throw new Error('PROJECT_MANIFEST_READ_FAILED')
    }
    const projectRoot = dirname(workspaceRoot)
    const baseline = manifest?.workspaces.find(
      (workspace) => workspace.workspace_id === manifest.qor_baseline?.workspace_id,
    )
    const baselineRoot = baseline ? resolve(baseline.workspace_path) : null
    const watchedRoots = [
      workspaceRoot,
      ...(baselineRoot &&
      baselineRoot !== projectRoot &&
      isPathWithinRoot(baselineRoot, projectRoot) &&
      !pathsEqual(baselineRoot, workspaceRoot)
        ? [baselineRoot]
        : []),
    ]
    if (!snapshot?.ok && previousSnapshot?.ok) {
      throw new Error(snapshot?.issue.code ?? 'ENGINEERING_SNAPSHOT_READ_FAILED')
    }
    if (
      snapshot?.ok &&
      previousSnapshot?.ok &&
      previousWorkspaceRoot &&
      pathsEqual(workspaceRoot, previousWorkspaceRoot)
    ) {
      if (snapshot.snapshot.workspaceId !== previousSnapshot.snapshot.workspaceId) {
        throw new Error('ENGINEERING_WORKSPACE_ID_MISMATCH')
      }
      if (
        snapshot.snapshot.workspaceRevision < previousSnapshot.snapshot.workspaceRevision
      ) {
        throw new Error('ENGINEERING_SNAPSHOT_REVISION_REGRESSION')
      }
      if (snapshotSectionRegressed(previousSnapshot, snapshot)) {
        throw new Error('ENGINEERING_SNAPSHOT_SECTION_INVALID')
      }
    }
    const resultProjection = snapshot?.ok ? projectWorkspaceResults(snapshot) : null
    const displaySnapshot = resultProjection?.snapshot ?? snapshot
    const failureMessages = new Map<string, string>()
    for (const step of liveFlow?.steps ?? []) {
      const message = await readStepWorkerFailure(workspaceRoot, step)
      if (message) failureMessages.set(step.name, message)
    }
    const flow = flowSection(snapshot, liveFlow ?? undefined, failureMessages)
    const workspaceEntry = manifest?.workspaces.find((entry) =>
      pathsEqual(entry.workspace_path, workspaceRoot),
    )
    let flowPlan: WorkspaceContext['flowPlan']
    const readPlan = this.options.readWorkspaceFlowPlan
    if (flow.status === 'ready' && workspaceEntry && readPlan) {
      const steps = flow.data.steps
      const config = await stat(join(projectRoot, 'ecc.toml')).catch(() => null)
      const key = JSON.stringify([
        workspaceRoot,
        workspaceEntry.workspace_id,
        config && [config.ino, config.mtimeMs, config.ctimeMs, config.size],
        steps.map(({ stepId, toolId, category, inputStep, state }) => [
          stepId,
          toolId,
          category,
          inputStep,
          state === 'skipped',
        ]),
      ])
      flowPlan = context.flowPlan
      if (flowPlan?.key !== key) {
        let plan: unknown = null
        try {
          plan = await readPlan(projectRoot, workspaceEntry.workspace_id)
        } catch {
          // The persisted step order is available while the topology plan is unavailable.
        }
        const plannedSteps = matchWorkspaceFlowPlan(
          plan,
          steps,
          workspaceEntry.workspace_id,
        )
        flowPlan = {
          key,
          steps: plannedSteps,
          topologyStatus: plannedSteps ? 'planned' : 'fallback-linear',
          ...(plannedSteps
            ? {}
            : {
                topologyMessage:
                  plan == null
                    ? 'Flow topology plan could not be loaded; displaying linear step order.'
                    : 'Flow topology plan did not match workspace steps; displaying linear step order.',
              }),
        }
      }
      const plan = flowPlan.steps
      if (plan)
        flow.data.steps = steps.map((step, index) => ({ ...step, ...plan[index] }))
    }
    const checklist = checklistSection(displaySnapshot, flow)
    const qor = await this.readQor(workspaceRoot, manifest, displaySnapshot)
    const flowInsights = flowInsightsSection(snapshot, flow, qor.qor)
    const displayFlowInsights = flowInsightsSection(displaySnapshot, flow, qor.qor)
    const displayArtifacts = artifactSection(
      displaySnapshot,
      resultProjection?.staleArtifactIds,
      resultProjection?.freshness.staleRevision,
    )
    const keyMetrics = this.readKeyMetrics(
      qor.qor,
      resultProjection?.freshness.currentStepIds,
    )
    const readMs = performance.now() - readStartedAt
    const eventLoopDelayValue = await eventLoopDelay
    const normalizeStartedAt = performance.now()
    // Read the runtime projection and publish the cache without yielding in between.
    const activeOperation = this.readActiveOperation(
      workspaceRoot,
      workspaceEntry?.workspace_id,
    )
    if (flow.status === 'ready' || flow.status === 'partial') {
      flow.data = overlayActiveOperationOnFlow(
        {
          ...flow.data,
          topologyStatus: flowPlan?.topologyStatus ?? 'unavailable',
          ...(flowPlan?.topologyMessage
            ? { topologyMessage: flowPlan.topologyMessage }
            : {}),
        },
        activeOperation,
      )
    }
    const overview: WorkspaceOverviewCore = {
      revision: snapshot?.ok
        ? {
            status: 'ready',
            data: {
              workspaceId: snapshot.snapshot.workspaceId,
              workspaceRevision: snapshot.snapshot.workspaceRevision,
              ...(snapshot.snapshot.stalePredecessor
                ? { stalePredecessor: snapshot.snapshot.stalePredecessor }
                : {}),
            },
            issues: [],
          }
        : {
            status: 'unavailable',
            issues: [snapshot?.issue ?? { code: 'ENGINEERING_SNAPSHOT_READ_FAILED' }],
          },
      ...(resultProjection ? { resultFreshness: resultProjection.freshness } : {}),
      artifacts: displayArtifacts,
      identity: identityFromManifest(workspaceRoot, manifest),
      configuration: configurationSection(snapshot),
      flow,
      flowInsights: displayFlowInsights,
      checklist,
      qor: qor.qor,
      keyMetrics,
      baselineComparison: qor.baselineComparison,
    }
    const result = {
      workspaceContextId: context.id,
      generation,
      overview,
    }
    electronLogger.debug('[backend-workspace] query metrics', {
      baselineSnapshotReads:
        manifest?.qor_baseline?.workspace_id &&
        manifest.qor_baseline.workspace_id !== overview.identity.workspaceId
          ? 1
          : 0,
      coalescedRequests: context.coalescedRequests,
      eventLoopDelayMs: roundMs(eventLoopDelayValue),
      snapshotFileCount: snapshot ? 1 : 0,
      snapshotBytes: snapshot?.readBytes ?? 0,
      ipcPayloadBytes: Buffer.byteLength(JSON.stringify(result)),
      normalizeMs: roundMs(performance.now() - normalizeStartedAt),
      readMs: roundMs(readMs),
      totalMs: roundMs(performance.now() - startedAt),
    })
    return publish({
      activeOperation,
      flowPlan,
      flowInsights,
      result,
      snapshot,
      workspaceRoot,
      watchedRoots,
    })
  }

  private async readManifest(workspaceRoot: string): Promise<ProjectManifest | null> {
    try {
      return await this.options.projectManagementReadService.readManifest(
        dirname(workspaceRoot),
      )
    } catch {
      return null
    }
  }

  private async readEngineeringSnapshot(
    workspaceRoot: string,
  ): Promise<ProjectEngineeringSnapshotReadResult | null> {
    try {
      return await this.options.projectManagementReadService.readEngineeringSnapshot({
        projectRoot: dirname(workspaceRoot),
        workspacePath: workspaceRoot,
      })
    } catch {
      return null
    }
  }

  private async readWorkspaceFlow(workspaceRoot: string) {
    try {
      return await readWorkspaceFlowFile(join(workspaceRoot, 'home', 'flow.json'))
    } catch {
      return null
    }
  }

  private async readQor(
    workspaceRoot: string,
    manifest: ProjectManifest | null,
    snapshot: ProjectEngineeringSnapshotReadResult | null,
  ): Promise<{
    qor: ReadSection<WorkspaceQorSummary>
    baselineComparison: ReadSection<WorkspaceBaselineComparison>
  }> {
    const currentWorkspace = manifest?.workspaces.find((workspace) =>
      pathsEqual(workspace.workspace_path, workspaceRoot),
    )
    if (!manifest || !currentWorkspace) {
      return { qor: unavailable(), baselineComparison: unavailable() }
    }

    const baselineWorkspaceId = manifest.qor_baseline?.workspace_id
    const requestedIds = [
      currentWorkspace.workspace_id,
      ...(baselineWorkspaceId && baselineWorkspaceId !== currentWorkspace.workspace_id
        ? [baselineWorkspaceId]
        : []),
    ]
    const snapshotsByWorkspaceId: Record<string, WorkspaceEngineeringFacts | null> = {}
    const failedIds = new Set<string>()
    await Promise.all(
      requestedIds.map(async (workspaceId) => {
        const workspace = manifest.workspaces.find(
          (candidate) => candidate.workspace_id === workspaceId,
        )
        if (!workspace) {
          failedIds.add(workspaceId)
          return
        }
        const projectRoot = dirname(workspaceRoot)
        const candidate = resolve(workspace.workspace_path)
        if (candidate === projectRoot || !isPathWithinRoot(candidate, projectRoot)) {
          failedIds.add(workspaceId)
          return
        }
        if (workspaceId === currentWorkspace.workspace_id && snapshot) {
          snapshotsByWorkspaceId[workspaceId] = engineeringFacts(snapshot)
          if (!snapshotsByWorkspaceId[workspaceId]) failedIds.add(workspaceId)
          return
        }
        try {
          snapshotsByWorkspaceId[workspaceId] = engineeringFacts(
            await this.readEngineeringSnapshot(workspace.workspace_path),
          )
          if (!snapshotsByWorkspaceId[workspaceId]) failedIds.add(workspaceId)
        } catch {
          snapshotsByWorkspaceId[workspaceId] = null
          failedIds.add(workspaceId)
        }
      }),
    )
    if (failedIds.has(currentWorkspace.workspace_id)) {
      return {
        qor: {
          status: 'unavailable',
          issues: [{ code: 'WORKSPACE_QOR_UNAVAILABLE' }],
        },
        baselineComparison: {
          status: 'unavailable',
          issues: [{ code: 'WORKSPACE_BASELINE_UNAVAILABLE' }],
        },
      }
    }

    const result = analyzeWorkspaceQor(
      manifest,
      currentWorkspace.workspace_id,
      snapshotsByWorkspaceId,
    )
    if (baselineWorkspaceId && failedIds.has(baselineWorkspaceId)) {
      result.baselineComparison = {
        status: 'unavailable',
        issues: [{ code: 'WORKSPACE_BASELINE_UNAVAILABLE' }],
      }
    }
    return result
  }

  private readKeyMetrics(
    qor: ReadSection<WorkspaceQorSummary>,
    currentStepIds: readonly string[] = [],
  ): ReadSection<{ items: WorkspaceDashboardMetric[] }> {
    const metrics =
      qor.status === 'ready' || qor.status === 'partial' ? qor.data.metrics : []
    return {
      status: 'ready',
      data: {
        items: workspaceDashboardMetrics(metrics, currentStepIds),
      },
      issues: [],
    }
  }

  private observeWorkspace(
    context: WorkspaceContext,
    workspaceRoot: string,
    watchedRoots: string[],
  ): void {
    const createWatcher = this.options.snapshotWatcherFactory
    const snapshotRoots = watchedRoots
    const watchKey = snapshotRoots
      .map((root) => resolve(root))
      .sort()
      .join('\0')
    if (!createWatcher || context.watchKey === watchKey) return
    void context.watcher?.close()
    const watcher = createWatcher({
      onError: (error) =>
        electronLogger.warn('[backend-workspace] snapshot watcher failed', error),
      onManifestChanged: () => this.invalidateWindow(context.windowId),
      onSnapshotChanged: (changedRoot) => {
        if (context.watchedRoots?.some((root) => pathsEqual(changedRoot, root))) {
          this.invalidateWindow(context.windowId)
        }
      },
    })
    context.watcher = watcher
    context.watchKey = watchKey
    context.watchedRoots = snapshotRoots
    void Promise.all([
      watcher.startProject(dirname(workspaceRoot), ['project.json', 'ecc.toml']),
      watcher.reconcile(dirname(workspaceRoot), snapshotRoots),
    ]).catch((error) => {
      if (context.watcher === watcher) {
        context.watcher = undefined
        context.watchKey = undefined
        context.watchedRoots = undefined
      }
      void watcher.close()
      electronLogger.warn('[backend-workspace] snapshot watcher start failed', error)
    })
  }

  private unavailableStepDetail(
    context: WorkspaceContext,
    code: string,
    snapshot?: ProjectEngineeringSnapshotReadResult,
  ): BackendWorkspaceStepDetailResult {
    return {
      detail: { status: 'unavailable', issues: [{ code }] },
      generation: context.generation,
      workspaceContextId: context.id,
      ...(snapshot?.ok
        ? {
            workspaceId: snapshot.snapshot.workspaceId,
            workspaceRevision: snapshot.snapshot.workspaceRevision,
          }
        : {}),
    }
  }
}

function engineeringFacts(
  result: ProjectEngineeringSnapshotReadResult | null,
): WorkspaceEngineeringFacts | null {
  if (!result?.ok || result.sections.metrics.status !== 'ready') return null
  const flow = result.sections.flow
  const signoff = result.sections.signoff
  const qorSnapshotExtension = result.sections.qorSnapshotExtension
  return {
    metrics: result.sections.metrics.data,
    ...(flow.status === 'ready' ? { flow: flow.data } : {}),
    ...(signoff.status === 'ready' ? { signoffAssessment: signoff.data } : {}),
    // The result projection already marks the extension stale when any step fell
    // back to a predecessor revision; a ready section is safe to score from.
    ...(qorSnapshotExtension.status === 'ready'
      ? { qorSnapshotExtension: qorSnapshotExtension.data }
      : {}),
  }
}

function artifactSection(
  snapshot: ProjectEngineeringSnapshotReadResult | null,
  staleArtifactIds: ReadonlySet<string> = new Set(),
  staleRevision?: number,
): ReadSection<{ items: WorkspaceArtifactDescriptor[] }> {
  if (snapshot?.ok && snapshot.sections.artifacts.status === 'ready') {
    return {
      status: 'ready',
      data: {
        items: snapshot.sections.artifacts.data.map((artifact) =>
          artifactDescriptor(
            artifact,
            staleArtifactIds.has(artifact.artifactId) ? staleRevision : undefined,
          ),
        ),
      },
      issues: [],
    }
  }
  return {
    status: 'unavailable',
    issues:
      snapshot?.ok && snapshot.sections.artifacts.status !== 'ready'
        ? snapshot.sections.artifacts.issues
        : snapshot && !snapshot.ok
          ? [snapshot.issue]
          : [{ code: 'ENGINEERING_ARTIFACT_INVALID' }],
  }
}

function eventLoopDelayMs(): Promise<number> {
  const startedAt = performance.now()
  return new Promise((resolveDelay) => {
    setImmediate(() => resolveDelay(performance.now() - startedAt))
  })
}

function roundMs(value: number): number {
  return Number(value.toFixed(2))
}
