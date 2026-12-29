import type { PersistedStepFailure, PersistedStepNotice } from './diagnostics.ts'
import type {
  QorReportBottleneckClass,
  QorReportEarlyWarningSeverity,
  QorReportFailureDomain,
  QorReportFeasibilityVerdict,
  QorReportParamPatch,
  QorReportPowerAdvisoryBand,
  QorReportPowerReferenceKind,
  QorReportPriorsMatchLevel,
  QorScoringEngine,
} from './qorReport.ts'
import type {
  EccWorkspaceHandleRequest,
  EccWorkspaceStepOutputsResult,
  EccWorkspaceMutationRequest,
  EccWorkspaceInspectSignoffResult,
} from './eccWorkspace.ts'

export type * from './eccWorkspace.ts'

type Point = [number, number]
type Box = [number, number, number, number]
type RouteStatus = 'fixed' | 'routed' | 'cover'
type NetUse = 'power' | 'ground' | 'signal' | 'clock'
interface LayoutTarget {
  shape_id?: number
  net?: string
  layer?: string
  bbox?: Box
}
type Translation = { dx: number; dy: number }
type LayoutOperation = { domain: 'pdn' | 'net' } & (
  | {
      op: 'add_wire'
      net: string
      layer: string
      points: Point[]
      net_use?: NetUse
      width?: number
      shape?:
        | 'stripe'
        | 'ring'
        | 'followpin'
        | 'blockwire'
        | 'corewire'
        | 'iowire'
        | 'padring'
        | 'blockring'
        | 'fillwire'
      status?: RouteStatus
    }
  | ({ op: 'move_wire'; target: LayoutTarget } & (
      | Translation
      | { new_points: [Point, Point] }
    ))
  | {
      op: 'resize_wire'
      target: LayoutTarget
      new_bbox?: Box
      new_points?: [Point, Point]
      new_width?: number
    }
  | { op: 'remove_wire' | 'remove_via'; target: LayoutTarget }
  | ({
      op: 'add_via'
      net: string
      at: Point
      net_use?: NetUse
      rows?: number
      cols?: number
      status?: RouteStatus
    } & ({ via_master: string } | { from_layer: string; to_layer: string }))
  | ({ op: 'move_via'; target: LayoutTarget } & (Translation | { at: Point }))
  | { op: 'set_status'; target: LayoutTarget; status: RouteStatus }
)

export interface EccLayoutEditPatch {
  schema_version: 1
  step?: string
  units: 'dbu' | 'um'
  dbu_per_micron?: number
  ops: LayoutOperation[]
}
export interface EccLayoutEditDiagnostic {
  severity: 'warning' | 'error'
  code: string
  message: string
  layer?: string
  net?: string
  other_net?: string
  bbox?: Box
}
export type EccLayoutEditSummary = Partial<
  Record<
    | 'wires_added'
    | 'wires_moved'
    | 'wires_resized'
    | 'wires_removed'
    | 'vias_added'
    | 'vias_moved'
    | 'vias_removed'
    | 'status_changed',
    number
  >
>
export interface EccLayoutEditVerifyRequest extends EccWorkspaceHandleRequest {
  step: string
  patch: EccLayoutEditPatch
}
export interface EccLayoutEditResetRequest extends EccWorkspaceMutationRequest {
  commandId: string
  step: string
}
export interface EccLayoutEditApplyRequest extends EccLayoutEditResetRequest {
  patch: EccLayoutEditPatch
}
export interface EccLayoutEditVerifyResult {
  ok: boolean
  diagnostics: EccLayoutEditDiagnostic[]
  summary: EccLayoutEditSummary
}
export interface EccLayoutEditResetResult {
  workspace_revision: number
  geometry_manifest_path: string
}
export type EccLayoutEditApplyResult = EccLayoutEditVerifyResult &
  (({ ok: true; applied_count: number } & EccLayoutEditResetResult) | { ok: false })

export interface EccLayoutEditBeginRequest extends EccWorkspaceHandleRequest {
  expectedSourceFingerprint?: string
  step: string
}

export interface EccLayoutEditBeginResult {
  dirty: boolean
  editSessionId: string
  geometryManifestPath: string
  geometryRevision: number
  revision: number
  sourceFingerprint: string
}

export interface EccMacroLayoutEditApplyRequest extends EccWorkspaceHandleRequest {
  baseRevision: number
  commandId: string
  editSessionId: string
  operation: Record<string, unknown>
}

export interface EccMacroLayoutEditApplyResult {
  dirty: boolean
  editSessionId: string
  geometryDelta: Record<string, unknown>
  geometryManifestPath: string
  geometryRevision: number
  revision: number
}

export interface EccLayoutEditSaveRequest extends EccWorkspaceMutationRequest {
  editSessionId: string
  expectedRevision: number
  writeMacroLocation?: boolean
}

export interface EccLayoutEditSaveResult {
  artifacts: {
    dbPath: string
    defPath: string
    gdsPath: string
    geometryManifestPath: string
  }
  dirty: boolean
  editSessionId: string
  geometryRevision: number
  macroLocationPath?: string
  revision: number
  saved: boolean
  workspaceRevision?: number
}

export interface EccLayoutEditDiscardRequest extends EccWorkspaceHandleRequest {
  editSessionId: string
}

export interface EccLayoutEditDiscardResult {
  discarded: boolean
  dirty: boolean
  editSessionId: string
}

export interface EccFlowRunRequest extends EccWorkspaceHandleRequest {
  rerun?: boolean
}

export interface EccFlowRunStepRequest extends EccFlowRunRequest {
  step: string
}

export interface EccFlowRunResult {
  rerun: boolean
}

export interface EccFlowRunStepResult {
  state: string
  step: string
}

export type EccRuntimeOperationKind = 'flow' | 'step'
export type EccRuntimeOperationState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
export type EccRuntimeInterruptibility = 'safe' | 'deferred' | 'forbidden'

export interface EccRuntimeOperation {
  cancelRequested?: boolean
  createdAt: number
  currentStep: string
  currentTool: string
  ongoingSteps?: string[]
  liveProgress?: { step: string; message: string; metrics: Record<string, number> }
  subflows?: Record<string, EccEngineeringSubflowStep[]>
  error:
    | (Partial<PersistedStepFailure> & { code: string; message: string; step?: string })
    | null
  flow?: { steps: EccRuntimeStepSnapshot[] }
  /**
   * Set when the flow did not succeed because a step's checklist gate blocked
   * it (for example a required step failed its gate, or the flow stopped with
   * a blocked gate such as pending manual macro placement). Absent for
   * cancelled runs and runs without a blocked gate step.
   */
  flowBlock?: {
    failedItems: string[]
    step: string
  }
  interruptibility?: EccRuntimeInterruptibility
  kind: EccRuntimeOperationKind
  operationId: string
  origin: 'gui' | 'cli'
  rerun: boolean
  runSessionId?: string
  runtimeInstanceId?: string
  result: Record<string, unknown> | null
  state: EccRuntimeOperationState
  step: string
  safeToStop?: boolean
  workspaceRevision?: number
  shutdownBarrier?: boolean
  updatedAt: number
  workspaceId: string
  deduplicated?: boolean
}

export interface EccBackgroundOperation extends EccRuntimeOperation {
  projectRoot?: string
  workspaceDirectory: string
  workspaceHandle: string
}

export interface EccBackgroundOperationOutcome extends EccRuntimeOperation {
  projectRoot?: string
  workspaceDirectory: string
  workspaceHandle: string
}

export interface EccBackgroundOperationRecovery {
  operationId?: string
  state: 'pending' | 'failed'
  workspaceDirectory: string
  workspaceHandle: string
}

export interface EccBackgroundFinalization {
  issue?: string
  projectRoot?: string
  state: 'finalizing' | 'snapshot-failed'
  workspaceDirectory: string
  workspaceHandle: string
  workspaceId: string
}

export type EccWorkspaceCreationStage =
  | 'intent-recorded'
  | 'workspace-created'
  | 'manifest-registered'
  | 'application-registered'
  | 'completed'

export interface EccBackgroundWorkspaceCreation {
  commandId?: string
  creationId: string
  issue?: string
  ownerWindowId?: number
  projectId?: string
  projectRoot?: string
  stage?: EccWorkspaceCreationStage
  status: 'active' | 'unfinished' | 'invalid' | 'recovered'
  targetDirectory?: string
  targetExistedBefore?: boolean
  updatedAt: number
}

export interface EccBackgroundOperationProjection {
  creations: EccBackgroundWorkspaceCreation[]
  finalizations: EccBackgroundFinalization[]
  generation: number
  operations: EccBackgroundOperation[]
  outcomes: EccBackgroundOperationOutcome[]
  recoveries?: EccBackgroundOperationRecovery[]
}

export interface EccBackgroundOperationInvalidatedEvent {
  generation: number
}

export interface EccBackgroundOperationLogResult {
  content: string
  truncated: boolean
}

export interface EccRuntimeStartFlowRequest extends EccWorkspaceMutationRequest {
  idempotencyKey: string
  rerun?: boolean
  /** Continue from the first non-succeeded step (`ecc run --resume`). */
  resume?: boolean
  /** Inclusive start step (`ecc run --from <step>`). */
  fromStep?: string
  /** Inclusive end step (`ecc run --to <step>`). */
  toStep?: string
  /** Bypasses the pre-run stale-resource guard after explicit user confirmation. */
  allowStaleResources?: boolean
}

export interface EccRuntimeStartStepRequest extends EccRuntimeStartFlowRequest {
  /** GUI-only reruns invalidate the selected step and its downstream closure. */
  resetDependents?: boolean
  step: string
}

export interface EccCandidatePatchItem {
  knob_id: string
  value: unknown
}

export interface EccCandidateCapabilitiesRequest extends EccWorkspaceHandleRequest {}

export interface EccCandidateCapabilitiesResult {
  registrySha256?: string
  schema: string
  schemaVersion: number
  targets: Record<string, unknown>[]
}

export interface EccCandidateRerunRequest extends EccWorkspaceMutationRequest {
  candidateId: string
  contextSha256: string
  executionScope: string
  endStep: string
  floorplanMode?: string
  idempotencyKey: string
  parameterCardSha256: string
  parentCandidateRootRef?: string
  patch: EccCandidatePatchItem[]
  seed: number
  targetStep: string
}

export interface EccWorkspaceDeriveRequest {
  /** Defaults to "workspace.derived". */
  cause?: string
  /** Defaults to "". */
  commandId?: string
  /** Source workspace directory owned by the caller. */
  directory: string
  /** Empty resets the whole flow; otherwise this step and its successors reset. */
  resetFromStep: string
  /** New target directory; must not exist yet and must differ from the source. */
  targetDirectory: string
}

export interface EccWorkspaceDeriveResult {
  directory: string
  workspaceHandle: string
  workspaceId?: string
  workspaceRevision: number
}

export interface EccCandidateResumeRequest extends EccWorkspaceMutationRequest {
  candidateId: string
  contextSha256: string
  idempotencyKey: string
  parameterCardSha256: string
  seed: number
}

export interface EccRuntimeOperationRequest extends EccWorkspaceHandleRequest {
  operationId: string
}

export interface EccRuntimeStepSnapshot {
  failure?: PersistedStepFailure
  notices?: PersistedStepNotice[]
  name: string
  peakMemory: number
  runtime: string
  state: string
  tool: string
  checklist?:
    | Array<Record<string, unknown>>
    | {
        status: 'passed' | 'blocked' | 'attention' | 'unknown'
        blocked: boolean
        failed_items?: string[]
        source?: string
        updated_at?: string
      }
  checklist_status?: {
    status: 'passed' | 'blocked' | 'attention' | 'unknown'
    blocked: boolean
    failed_items?: string[]
    source?: string
    updated_at?: string
  }
}

export interface EccWorkspaceRuntimeSnapshot extends EccWorkspaceHandleRequest {
  configuration?: {
    workspaceBindings: Record<string, unknown>
    workspaceSpec: Record<string, unknown>
  } | null
  directory: string
  engineeringSnapshot?: EccPersistedEngineeringSnapshot
  flow: { steps: EccRuntimeStepSnapshot[] }
  lastEventId: string
  operations: EccRuntimeOperation[]
  parameters: Record<string, unknown>
  runtimeInstanceId?: string
}

/**
 * Snapshot v6 artifact index entry: identity, kind, workspace-relative path,
 * and existence only — never content fingerprints (ADR-0010). `stepId` names
 * the owning flow step; workspace-level artifacts (for example the home
 * checklist) carry an empty `stepId`.
 */
export interface EccEngineeringAnalysisArtifactRef {
  artifactId: string
  availability: 'available' | 'missing'
  kind: string
  name: string
  reference: string
  stepId: string
  /** Producer verified a headless layout for on-demand materialization. */
  materializable?: boolean
  /** Producer declaration for the step's analysis contract. */
  required?: boolean
  sha256?: string
  sizeBytes?: number
}

export interface EccEngineeringAnalysisStep {
  flowState: string
  order: number
  stepId: string
  toolId: string
  [key: string]: unknown
}

export interface EccEngineeringAnalysis {
  steps: EccEngineeringAnalysisStep[]
}

export interface EccEngineeringMetric extends Record<string, unknown> {
  id: string
  display_name: string
  value: number
  unit?: string | null
  category:
    | 'timing'
    | 'power_integrity'
    | 'routability_physical'
    | 'area_cost'
    | 'clock_robustness_dfm'
    | 'runtime'
  direction: 'higher_is_better' | 'lower_is_better' | 'target_range' | 'trend_only'
  scope: string
  corner: string | null
  corner_context?: Record<string, unknown> | null
  analysis_group: string
  rating: { gate: boolean; score: boolean; trend: boolean }
  project_role: 'final' | 'trend' | 'gate' | 'none'
  step_role: 'primary' | 'secondary' | 'detail' | 'hidden'
  confidence: 'high' | 'medium' | 'low'
  source: Record<string, unknown>
}

export interface EccEngineeringSubflowStep {
  name: string
  state: string
  runtime?: string
  peakMemoryMb?: number
}

export interface EccEngineeringSubflowSummary {
  status: 'available' | 'missing' | 'invalid' | 'unsafe' | 'oversized'
  steps: EccEngineeringSubflowStep[]
}

export type EccQorSnapshotDimensionState =
  | 'PASS'
  | 'FAIL'
  | 'WATCH'
  | 'OVER_PROVISIONED'
  | 'OPPORTUNITY'
  | 'UNKNOWN'

export interface EccQorSnapshotDimension {
  value: number | null
  state: EccQorSnapshotDimensionState
  featureIds: string[]
}

export interface EccQorSnapshotFeasibilityGate {
  id: string
  stage: string
  state: 'passed' | 'failed' | 'unavailable'
  blocksTapeout: boolean
  metrics: string[]
  availability: string | null
}

export interface EccQorSnapshotDiagnosisIntervention {
  hypothesis: string
  tier: 'TIER_1_FEASIBILITY' | 'TIER_2_BOTTLENECK' | 'TIER_3_OPPORTUNITY'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  parameterKnob: string | null
  validationProcedure: string | null
  rerunFromStep?: string | null
  paramPatch?: QorReportParamPatch | null
}

export interface EccQorSnapshotDiagnosis {
  diagnosisId: string
  state: string
  severity: number
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  triggerFeatures: string[]
  affectedDimensions: string[]
  interventions: EccQorSnapshotDiagnosisIntervention[]
  interventionConfidence: 'HIGH' | 'MEDIUM' | 'LOW'
  validationRequired: string | null
  priorityTier?: number | null
  rootCauseCode?: string | null
}

export interface EccQorSnapshotPriorsSource {
  releaseId: string | null
  matchLevel: QorReportPriorsMatchLevel
  active: boolean
}

export interface EccQorSnapshotCriticalPathAnatomy {
  analysisType: string
  worstCorner: string | null
  slackNs: number | null
  arrivalNs: number | null
  requiredNs: number | null
  startPoint: string
  endPoint: string
  logicLevels: number
  bufferCount: number
  cellDelayNs: number
  netDelayNs: number
  totalDataDelayNs: number
  cellDelayPct: number | null
  netDelayPct: number | null
  isIoPath: boolean
  bottleneckClass: QorReportBottleneckClass
}

export interface EccQorSnapshotStageTrajectoryPoint {
  step: string
  cellCount: number | null
  cellGrowthVsSynth: number | null
  stdUt: number | null
  setupWnsNs: number | null
  holdWnsNs: number | null
  congestionSeverity: number | null
}

export interface EccQorSnapshotStageTrajectory {
  points: EccQorSnapshotStageTrajectoryPoint[]
  finalCellGrowth: number | null
  sharpestGrowthStep: string | null
  sharpestGrowthDelta: number | null
}

export interface EccQorSnapshotPreRouteEarlyWarning {
  triggered: boolean
  severity: QorReportEarlyWarningSeverity
  reasons: string[]
  stdUtGuard: number
  congestionLimit: number
  setupWnsPeriodRatioGuard: number
  recommendedAction: string | null
  rerunFromStep: string | null
}

export interface EccQorSnapshotPrescription {
  priorityRank: number
  priorityTier: number
  rootCauseCode: string
  title: string
  summary: string
  rerunFromStep: string | null
  recommendedRecipe: string | null
  paramPatch: QorReportParamPatch
  expectedImpact: string | null
  guardrails: string[]
  escalation: string | null
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
}

export interface EccQorSnapshotExtension {
  schemaVersion: 1
  scoringEngine: QorScoringEngine
  status: 'available' | 'unavailable'
  reason?: string
  score: number | null
  scalarStatus: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'FAIL' | 'NOT_RATED'
  interimScore?: number | null
  interimStatus?: EccQorSnapshotExtension['scalarStatus']
  qualityPotentialScore?: number | null
  qualityPotentialStatus?: EccQorSnapshotExtension['scalarStatus']
  calibrationPreset?: string
  priorsSource?: EccQorSnapshotPriorsSource | null
  profile: 'balanced' | 'timing_critical' | 'low_power' | 'area_optimized'
  qphys: Record<string, EccQorSnapshotDimension>
  feasibility: {
    status: 'PASS' | 'PHYSICAL_FAIL' | 'NOT_VERIFIED' | 'UNKNOWN'
    verdict?: QorReportFeasibilityVerdict
    failureDomain?: QorReportFailureDomain
    closureGap?: string | null
    gates: EccQorSnapshotFeasibilityGate[]
  }
  evidence: {
    index: number | null
    state: 'HIGH' | 'MODERATE' | 'LIMITED' | 'INSUFFICIENT' | 'NOT_VERIFIED'
    integrity: number | null
    coverage: number | null
    consistency: number | null
  }
  diagnoses: EccQorSnapshotDiagnosis[]
  prescriptions?: EccQorSnapshotPrescription[]
  inflation: {
    iPlace: number | null
    iRoute: number | null
    iTotal: number | null
    congestionSeverity: number | null
    compatibilityStatus:
      | 'EXACT_COMPATIBLE'
      | 'MAPPED_COMPATIBLE'
      | 'INCOMPATIBLE'
      | 'UNAVAILABLE'
  }
  power: {
    totalUw: number | null
    budgetUw: number | null
    sourceKind: 'signoff' | 'synthesis' | null
    corner: string | null
    normalizedUwPerMhzKgate?: number | null
    advisoryBand?: QorReportPowerAdvisoryBand
    referenceKind?: QorReportPowerReferenceKind
  }
  criticalPathAnatomy?: EccQorSnapshotCriticalPathAnatomy | null
  stageTrajectory?: EccQorSnapshotStageTrajectory | null
  preRouteEarlyWarning?: EccQorSnapshotPreRouteEarlyWarning | null
  artifactIds: string[]
}

/** Snapshot v6 checklist projection item; evidence stays in checklist.json. */
export interface EccSnapshotChecklistItem {
  id: string
  title: string
  state: string
  blocked: boolean
  step: string
  category: string
  summary: string
}

/** Snapshot v6 checklist projection (bounded to 512 items by the producer). */
export interface EccSnapshotChecklistProjection {
  status?: 'ready' | 'attention' | 'blocked'
  requirementsStatus?: 'none' | 'present'
  items: EccSnapshotChecklistItem[]
}

/** Scalar top-N STA timing issue preview entry (no stage lists). */
export type EccTimingPreviewIssue = Record<string, boolean | number | string | null>

export interface EccTimingPreview {
  issues: EccTimingPreviewIssue[]
  issueCount: number
  issuesTruncated: boolean
}

/** Scalar top-N hotspot preview entry; `stepId` identifies the owning step. */
export type EccHotspotPreviewEntry = Record<string, boolean | number | string | null>

export interface EccHotspotPreview {
  hotspots: EccHotspotPreviewEntry[]
  hotspotCount: number
  hotspotsTruncated: boolean
}

/**
 * Snapshot v6 artifact descriptor exposed over IPC: identity, kind, and
 * existence only. The workspace-relative `reference` stays behind the backend
 * boundary (`EccPersistedEngineeringSnapshot`).
 */
export interface EccSnapshotArtifactDescriptor {
  artifactId: string
  availability: 'available' | 'missing'
  kind: string
  name: string
  /** Producer declaration for the step's analysis contract. */
  required?: boolean
  stepId: string
}

/**
 * Engineering Snapshot: a bounded, regenerable commit projection. Overview
 * data lives in the projection sections; full content is always lazy-loaded
 * through the artifact index (ADR-0005, ADR-0007, ADR-0010).
 */
export interface EccEngineeringSnapshot {
  analysis?: EccEngineeringAnalysis
  artifacts: EccSnapshotArtifactDescriptor[]
  cause: string
  checklist: EccSnapshotChecklistProjection
  flow: Record<string, unknown>
  hotspotPreview: EccHotspotPreview
  metrics: EccEngineeringMetric[]
  parameters: Record<string, unknown>
  qorAssessment?: Record<string, unknown>
  qorSnapshotExtension?: EccQorSnapshotExtension
  schemaVersion: 4 | 6 | 7
  signoffAssessment: EccWorkspaceInspectSignoffResult
  timingPreview: EccTimingPreview
  workspaceId: string
  workspaceRevision: number
  workspaceSpec?: Record<string, unknown>
  workspaceBindings?: Record<string, unknown>
  stepOutputs?: EccWorkspaceStepOutputsResult
  stalePredecessor?: {
    invalidatedStepIds: string[]
    workspaceRevision: number
  }
}

export type EccPersistedEngineeringSnapshot = Omit<
  EccEngineeringSnapshot,
  'artifacts'
> & {
  artifacts: EccEngineeringAnalysisArtifactRef[]
}

/**
 * Envelope of a `runtime.protocol` event.
 *
 * `type` lists exactly the event kinds that occur on this envelope in ECOS
 * Studio. Both are synthesized inside Electron (`frontendRpcRuntime.ts` maps
 * the legacy ECC-FE progress stream onto them; `registerIpc.ts` republishes
 * layout-edit saves as `workspace.committed`) — the sidecar never pushes this
 * envelope.
 */
export interface EccRuntimeProtocolPayload {
  eventId: string
  kind?: EccRuntimeOperationKind
  operationId: string
  origin: 'gui' | 'cli'
  payload: Record<string, unknown>
  runSessionId?: string
  runtimeInstanceId?: string
  sequence: number
  timestamp: number
  type: 'execution.progress' | 'workspace.committed'
  workspaceRevision?: number
  workspaceId: string
  rerun?: boolean
}

/**
 * The envelope kinds listed on {@link EccRuntimeProtocolPayload}, as a tuple.
 *
 * Compile-time pin: both `Exclude` directions below must collapse to `never`,
 * so this tuple and the `type` union cannot drift apart. When the wire-side
 * vocabulary gains a kind, decide
 * here whether ECOS Studio synthesizes it on this envelope and update both.
 */
export const ECC_RUNTIME_PROTOCOL_EVENT_TYPES = [
  'execution.progress',
  'workspace.committed',
] as const satisfies readonly EccRuntimeProtocolPayload['type'][]

type AssertTrue<T extends true> = T

export type EccRuntimeProtocolEventTypesAreExhaustive = AssertTrue<
  [
    Exclude<
      EccRuntimeProtocolPayload['type'],
      (typeof ECC_RUNTIME_PROTOCOL_EVENT_TYPES)[number]
    >,
    Exclude<
      (typeof ECC_RUNTIME_PROTOCOL_EVENT_TYPES)[number],
      EccRuntimeProtocolPayload['type']
    >,
  ] extends [never, never]
    ? true
    : false
>

export interface EccRuntimeProtocolEvent {
  event: EccRuntimeProtocolPayload
  type: 'runtime.protocol'
  workspaceDirectory?: string
  workspaceHandle?: string
}

export interface EccRuntimeError {
  code: string
  details?: unknown
  logFile?: string
  message: string
  method?: string
  operationId?: string
  workspaceHandle?: string
}

export type EccRuntimeEvent =
  | {
      type: 'runtime.ready'
      workspaceDirectory?: string
    }
  | {
      type: 'runtime.idle'
      workspaceDirectory?: string
    }
  | {
      logFile?: string
      text: string
      type: 'runtime.stderr'
      workspaceDirectory?: string
    }
  | {
      code: number | null
      interruptedOperationId?: string
      logFile?: string
      message?: string
      reason: 'unexpected' | 'shutdown'
      signal: string | null
      type: 'runtime.exited'
      workspaceDirectory?: string
      workspaceHandle?: string
    }
  | EccRuntimeProtocolEvent
  | {
      executionScope?: 'single_step' | 'full_flow'
      logFile?: string
      method: string
      operationId: string
      rerun?: boolean
      step?: string
      type: 'operation.started'
      workspaceDirectory?: string
      workspaceHandle?: string
    }
  | {
      executionScope?: 'single_step' | 'full_flow'
      logFile?: string
      method: string
      operationId: string
      rerun?: boolean
      step?: string
      type: 'operation.completed'
      workspaceDirectory?: string
      workspaceHandle?: string
      workspaceRevision?: number
    }
  | {
      data?: Record<string, unknown>
      logFile?: string
      message?: string
      method: string
      operationId?: string
      phase: string
      step?: string
      type: 'operation.progress'
      workspaceDirectory?: string
      workspaceHandle?: string
    }
  | {
      code?: string
      executionScope?: 'single_step' | 'full_flow'
      details?: unknown
      logFile?: string
      message: string
      method: string
      operationId: string
      rerun?: boolean
      step?: string
      type: 'operation.failed'
      workspaceDirectory?: string
      workspaceHandle?: string
      workspaceRevision?: number
    }
  | {
      logFile?: string
      method: string
      operationId: string
      rerun?: boolean
      step?: string
      type: 'operation.cancelled'
      workspaceDirectory?: string
      workspaceHandle?: string
      workspaceRevision?: number
    }

export interface EccRuntimeApi {
  runtime?: {
    engineeringSnapshot(
      request: EccWorkspaceHandleRequest,
    ): Promise<EccEngineeringSnapshot>
    snapshot(request: EccWorkspaceHandleRequest): Promise<EccWorkspaceRuntimeSnapshot>
    waitForOperation(request: EccRuntimeOperationRequest): Promise<EccRuntimeOperation>
    operationProjection(): Promise<EccBackgroundOperationProjection>
    operationLog(
      request: EccRuntimeOperationRequest,
    ): Promise<EccBackgroundOperationLogResult>
    onOperationProjectionInvalidated(
      listener: (event: EccBackgroundOperationInvalidatedEvent) => void,
    ): () => void
  }
}
