import { enrichMacroGds } from './backendWorkspaceMacroGds'
import { enrichDrcPreview } from './backendWorkspaceDrc'
import {
  readEngineeringAnalysis,
  enrichLecResources,
} from './engineering-analysis/engineeringAnalysisService'
import { latestStages } from './eccCli/runTelemetry'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  isObsoleteFlowStepName,
  normalizeFlowState,
  parsePersistedStepFailure,
  type BackendWorkspaceOverviewResult,
  type BackendWorkspaceArtifactRequest,
  type BackendWorkspaceArtifactResult,
  type BackendWorkspaceChecklistEvidenceRequest,
  type BackendWorkspaceChecklistEvidenceResult,
  type BackendWorkspaceStepDetailRequest,
  type BackendWorkspaceStepDetailResult,
  type EngineeringSnapshotValidationResult,
  type FlowStepState,
  type PersistedStepFailure,
  type ProjectManifest,
  type QualityAnalysisResult,
  type ReadIssue,
  type ReadSection,
  type WorkspaceDashboardMetric,
  type WorkspaceFlowInsightsSummary,
  type WorkspaceOverviewCore,
  type WorkspaceArtifactDescriptor,
  type WorkspaceBaselineComparison,
  type WorkspaceQorSummary,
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
  checklistSection,
  configurationSection,
  flowSection,
  identityFromManifest,
  pathsEqual,
} from './backendWorkspaceOverviewProjection'
import { readTimingCorners, flowInsightsSection } from './backendWorkspaceFlowInsights'
import { isPathWithinRoot } from './pathScope'
import { projectWorkspaceResults } from './backendWorkspaceResultProjection'
import { processNotFound } from './eccCli/cliProcess'
import { readWorkspaceFlowFile } from './eccCli/persistedState'
import type { WorkspaceQualityService } from './engineering-analysis/workspaceQualityService'

// ECC can unregister the active run between reading the manifest and inspecting
// the process. Re-read once after that race, keeping revision checks intact.
async function readOverviewSource<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (processNotFound(error)) return read().catch(() => null)
    return null
  }
}

interface BackendWorkspaceServiceOptions {
  qualityService?: Pick<WorkspaceQualityService, 'read'>
  onOverviewPublished?: (workspaceRoot: string, overview: WorkspaceOverviewCore) => void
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
  watchKey?: string
  watchedRoots?: string[]
  watcher?: ProjectComparisonFileWatcher
  flowInsights?: ReadSection<WorkspaceFlowInsightsSummary>
  windowId: number
}

interface BuiltWorkspaceOverview {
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
const TRANSIENT_READ_RETRY_DELAY_MS = 75
const TRANSIENT_SNAPSHOT_ISSUE_CODES = new Set([
  'ENGINEERING_SNAPSHOT_MISSING',
  'ENGINEERING_SNAPSHOT_READ_FAILED',
  'ENGINEERING_SNAPSHOT_INVALID_JSON',
])
type ValidEngineeringSnapshot = Extract<EngineeringSnapshotValidationResult, { ok: true }>

function isTransientSnapshotFailure(
  snapshot: ProjectEngineeringSnapshotReadResult | null,
): boolean {
  return (
    !snapshot || (!snapshot.ok && TRANSIENT_SNAPSHOT_ISSUE_CODES.has(snapshot.issue.code))
  )
}

function delayMs(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds)
  })
}

function isCompletedFlowState(state: FlowStepState): boolean {
  return state === 'succeeded' || state === 'warning'
}

function isFinishedFlowState(state: FlowStepState): boolean {
  return (
    state === 'succeeded' ||
    state === 'warning' ||
    state === 'failed' ||
    state === 'cancelled'
  )
}

function stepStatesFromSnapshot(
  snapshot: ValidEngineeringSnapshot,
): Map<string, FlowStepState> {
  const states = new Map<string, FlowStepState>()
  const value = snapshot.sections.flow
  if (value.status !== 'ready' && value.status !== 'partial') return states
  const steps = value.data.steps
  if (!Array.isArray(steps)) return states
  for (const raw of steps) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const entry = raw as Record<string, unknown>
    if (typeof entry.name !== 'string') continue
    states.set(
      entry.name.trim().toLowerCase(),
      normalizeFlowState(
        String(entry.state ?? ''),
        parsePersistedStepFailure(entry.failure),
      ),
    )
  }
  return states
}

function workspaceResetOrRerun(
  previous: ValidEngineeringSnapshot,
  current: ValidEngineeringSnapshot,
  liveFlow?: {
    steps: ReadonlyArray<{ name: string; state: string; failure?: PersistedStepFailure }>
  },
): boolean {
  if (current.snapshot.workspaceRevision <= previous.snapshot.workspaceRevision) {
    return false
  }
  if (current.snapshot.stalePredecessor) return true
  const previousStates = stepStatesFromSnapshot(previous)
  const currentStates = stepStatesFromSnapshot(current)
  if (liveFlow) {
    for (const step of liveFlow.steps) {
      currentStates.set(
        step.name.trim().toLowerCase(),
        normalizeFlowState(step.state, step.failure),
      )
    }
  }
  let previousCompleted = 0
  let currentCompleted = 0
  for (const state of previousStates.values()) {
    if (isCompletedFlowState(state)) previousCompleted += 1
  }
  for (const state of currentStates.values()) {
    if (isCompletedFlowState(state)) currentCompleted += 1
  }
  if (currentCompleted < previousCompleted) return true
  for (const [stepName, previousState] of previousStates) {
    if (!isFinishedFlowState(previousState)) continue
    const nextState = currentStates.get(stepName)
    if (nextState === 'not-started' || nextState === 'running') return true
  }
  return false
}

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
  liveFlow?: {
    steps: ReadonlyArray<{ name: string; state: string; failure?: PersistedStepFailure }>
  },
): boolean {
  const allowDerivedSectionReset = workspaceResetOrRerun(previous, current, liveFlow)
  return SNAPSHOT_SECTIONS.some((section) => {
    const previousStatus = previous.sections[section].status
    const currentStatus = current.sections[section].status
    const previousAvailable = previousStatus === 'ready' || previousStatus === 'partial'
    const currentAvailable =
      currentStatus === 'ready' ||
      currentStatus === 'partial' ||
      current.staleSnapshot?.sections[section].status === 'ready' ||
      current.staleSnapshot?.sections[section].status === 'partial'
    if (!previousAvailable) return false
    if (!currentAvailable) return section === 'flow' || !allowDerivedSectionReset
    const currentHasData = snapshotSectionItemCount(current, section) > 0
    const previousHasData = snapshotSectionItemCount(previous, section) > 0
    const staleHasData = current.staleSnapshot
      ? snapshotSectionItemCount(current.staleSnapshot, section) > 0
      : false
    if (!previousHasData || currentHasData || staleHasData) return false
    if (section === 'flow') return true
    return !allowDerivedSectionReset
  })
}

export class BackendWorkspaceService {
  private readonly contexts = new Map<number, WorkspaceContext>()
  private readonly invalidationListeners = new Set<
    (event: BackendWorkspaceInvalidation) => void
  >()

  constructor(private readonly options: BackendWorkspaceServiceOptions) {}

  async readEngineeringAnalysis(request: unknown) {
    const snapshot = await readEngineeringAnalysis(
      request,
      await this.options.workspaceRootProvider.getProjectRoot(),
    )
    await enrichDrcPreview(snapshot)
    return snapshot
  }

  async readQualityAnalysis(request: unknown): Promise<QualityAnalysisResult> {
    if (!this.options.qualityService) return { ok: false, error: 'unsupported' }
    return this.options.qualityService.read(request)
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
    query = this.buildOverview(context, generation)
      .then(({ flowInsights, result, snapshot, workspaceRoot, watchedRoots }) => {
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
          if (snapshot?.ok || !current.snapshot) current.snapshot = snapshot ?? undefined
          current.workspaceRoot = workspaceRoot
          this.observeWorkspace(current, workspaceRoot, watchedRoots)
          current.coalescedRequests = 0
          this.options.onOverviewPublished?.(workspaceRoot, publishedResult.overview)
        }
        return canPublish && current.generation !== result.generation
          ? { ...result, generation: current.generation }
          : result
      })
      .finally(() => {
        if (context.inFlight === query) context.inFlight = undefined
      })
    context.inFlight = query
    return await query
  }

  async refreshOverview(): Promise<BackendWorkspaceOverviewResult> {
    const windowId = requireWindowScopeId()
    this.invalidateWindow(windowId, false)
    return await this.getOverview()
  }

  async checkForUpdates(windowId: number): Promise<void> {
    const context = this.contexts.get(windowId)
    if (!context?.workspaceRoot || !context.snapshot?.ok) return
    const [latest, liveFlow] = await Promise.all([
      this.readEngineeringSnapshot(context.workspaceRoot),
      this.readWorkspaceFlow(context.workspaceRoot),
    ])
    if (!latest?.ok) return
    const current = context.snapshot.snapshot
    if (
      latest.snapshot.workspaceId === current.workspaceId &&
      latest.snapshot.workspaceRevision === current.workspaceRevision &&
      liveFlowMatchesCachedOverview(context.cache?.overview.flow, liveFlow ?? undefined)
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
    if (context.workspaceRoot && request.stepId.toLowerCase() === 'filler')
      await enrichMacroGds(
        context.workspaceRoot,
        flow,
        checklist,
        snapshot.snapshot.parameters,
      )
    const insights = context.flowInsights
    const stages = context.workspaceRoot
      ? await latestStages(context.workspaceRoot, request.stepId).catch(() => [])
      : []
    const detail = workspaceStepDetail(
      snapshot,
      request.stepId,
      flow,
      checklist,
      insights?.status === 'ready' || insights?.status === 'partial'
        ? insights.data
        : null,
      snapshot.staleSnapshot,
      stages,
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
      if (detail.data.subflow.status === 'missing')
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
        if (facts.phaseTables) analysis.phaseTables = facts.phaseTables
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
          if (staleFacts.phaseTables?.length)
            stale.analysis.phaseTables = staleFacts.phaseTables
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
  ): Promise<BuiltWorkspaceOverview> {
    const startedAt = performance.now()
    const eventLoopDelay = eventLoopDelayMs()
    const readStartedAt = performance.now()
    const previousSnapshot = context.snapshot
    const previousWorkspaceRoot = context.workspaceRoot
    const workspaceRoot = await this.options.workspaceRootProvider.getProjectRoot()
    let [manifest, snapshot, liveFlow] = await Promise.all([
      this.readManifest(workspaceRoot),
      this.readEngineeringSnapshot(workspaceRoot),
      this.readWorkspaceFlow(workspaceRoot),
    ])
    const retryManifest =
      !manifest && Boolean(previousSnapshot?.ok && previousWorkspaceRoot)
    const retrySnapshot =
      !snapshot?.ok &&
      Boolean(previousSnapshot?.ok) &&
      isTransientSnapshotFailure(snapshot)
    if (retryManifest || retrySnapshot) {
      await delayMs(TRANSIENT_READ_RETRY_DELAY_MS)
      const [retriedManifest, retriedSnapshot] = await Promise.all([
        retryManifest ? this.readManifest(workspaceRoot) : Promise.resolve(manifest),
        retrySnapshot
          ? this.readEngineeringSnapshot(workspaceRoot)
          : Promise.resolve(snapshot),
      ])
      manifest = retriedManifest
      snapshot = retriedSnapshot
    }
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
      if (snapshotSectionRegressed(previousSnapshot, snapshot, liveFlow ?? undefined)) {
        throw new Error('ENGINEERING_SNAPSHOT_SECTION_INVALID')
      }
    }
    const resultProjection = snapshot?.ok ? projectWorkspaceResults(snapshot) : null
    const displaySnapshot = resultProjection?.snapshot ?? snapshot
    const flow = flowSection(snapshot, liveFlow ?? undefined)
    await enrichLecResources(workspaceRoot, flow)
    const checklist = checklistSection(displaySnapshot, flow)
    if (displaySnapshot?.ok)
      await enrichMacroGds(
        workspaceRoot,
        flow,
        checklist,
        displaySnapshot.snapshot.parameters,
      )
    const qor = await this.readQor(workspaceRoot, manifest, displaySnapshot)
    const readService = this.options.projectManagementReadService
    const corners = await readTimingCorners(
      snapshot,
      workspaceRoot,
      readService.readVerifiedArtifact?.bind(readService),
    )
    const flowInsights = flowInsightsSection(snapshot, flow, qor.qor, corners)
    const displayFlowInsights = flowInsightsSection(
      displaySnapshot,
      flow,
      qor.qor,
      corners,
    )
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
    const normalizeStartedAt = performance.now()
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
      eventLoopDelayMs: roundMs(await eventLoopDelay),
      snapshotFileCount: snapshot ? 1 : 0,
      snapshotBytes: snapshot?.readBytes ?? 0,
      ipcPayloadBytes: Buffer.byteLength(JSON.stringify(result)),
      normalizeMs: roundMs(performance.now() - normalizeStartedAt),
      readMs: roundMs(readMs),
      totalMs: roundMs(performance.now() - startedAt),
    })
    return { flowInsights, result, snapshot, workspaceRoot, watchedRoots }
  }

  private async readManifest(workspaceRoot: string): Promise<ProjectManifest | null> {
    return readOverviewSource(() =>
      this.options.projectManagementReadService.readManifest(dirname(workspaceRoot)),
    )
  }

  private async readEngineeringSnapshot(
    workspaceRoot: string,
  ): Promise<ProjectEngineeringSnapshotReadResult | null> {
    return readOverviewSource(() =>
      this.options.projectManagementReadService.readEngineeringSnapshot({
        projectRoot: dirname(workspaceRoot),
        workspacePath: workspaceRoot,
      }),
    )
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
      watcher.startProject(dirname(workspaceRoot)),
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

function liveFlowMatchesCachedOverview(
  cachedFlow: WorkspaceOverviewCore['flow'] | undefined,
  liveFlow?: {
    steps: ReadonlyArray<{ name: string; state: string; failure?: PersistedStepFailure }>
  },
): boolean {
  if (!liveFlow) return true
  if (cachedFlow?.status !== 'ready' && cachedFlow?.status !== 'partial') return false
  const cachedByStep = new Map(
    cachedFlow.data.steps.map((step) => [step.stepId.trim().toLowerCase(), step.state]),
  )
  for (const step of liveFlow.steps) {
    if (isObsoleteFlowStepName(step.name)) continue
    const key = step.name.trim().toLowerCase()
    const nextState = normalizeFlowState(step.state, step.failure)
    if (cachedByStep.get(key) !== nextState) return false
  }
  return true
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
