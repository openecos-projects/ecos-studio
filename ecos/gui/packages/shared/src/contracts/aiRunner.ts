export type {
  DesignSpecTargets as RunnerDesignSpecTargets,
  WorkspaceMetricsSummary,
  StaPathAttribution,
  PpaPreference,
  PpaSearchMode,
  PpaSymptomKind,
  PpaKnobTier,
  PpaKnobTierSummary,
  PpaInflationEstimate,
  PpaPruneEvidence,
  PpaSymptomDiagnosis,
  PpaParetoSolution,
  PpaRtlAttributionRecommendation,
  PpaObjectiveContract,
} from '@ecos/ai-core/ppa'
export type {
  AutopilotRtlPolicy,
  AutopilotGoalMode,
  AutopilotStartMode,
  AutopilotStage,
  AutopilotStatus,
  AutopilotStopReason,
  AutopilotRepairCategory,
  AutopilotBudget,
  AutopilotTimelineEntry,
  AutopilotRtlPatchProposal,
  AutopilotRtlBackupRecord,
  AutopilotDecisionOption,
  AutopilotPendingDecision,
  AutopilotScoutResult,
  AutopilotRepairAttempt,
  AutopilotDeliveryGate,
  AutopilotDeliverySummary,
  AutopilotConfigSnapshot,
  AutopilotSessionRecord,
} from '@ecos/ai-core/autopilot'
export type {
  TuningObjective,
  TuningPlannerMode,
  TuningPlannerUsed,
  TuningSessionStatus,
  TuningStopReason,
  TuningCandidateStatus,
  TuningTargetSpec,
  TuningBudget,
  TuningConstraintCheck,
  TuningGoalEvaluation,
  TuningCandidateProposal,
  TuningCandidateRecord,
  TuningRoundRecord,
  TuningSessionRecord,
} from '@ecos/ai-core/tuning'
import type {
  DesignSpecTargets as RunnerDesignSpecTargets,
  PpaSearchMode,
} from '@ecos/ai-core/ppa'
import type {
  AutopilotBudget,
  AutopilotConfigSnapshot,
  AutopilotGoalMode,
  AutopilotRtlPolicy,
  AutopilotSessionRecord,
  AutopilotStage,
  AutopilotStartMode,
  AutopilotStatus,
} from '@ecos/ai-core/autopilot'
import type {
  TuningBudget,
  TuningCandidateProposal,
  TuningPlannerMode,
  TuningSessionRecord,
  TuningSessionStatus,
  TuningTargetSpec,
} from '@ecos/ai-core/tuning'

export interface RunnerPersistenceInfo {
  persistenceMode: 'systemd_user' | 'detached_daemon' | 'window_bound'
  lingerEnabled: boolean | null
  isNetworkFs: boolean
  stateDir: string
  receiptDir?: string
  socketPath: string
  pid?: number
  instanceId?: string
  guidance?: string
}
export interface RunnerProject {
  projectRoot: string
}
export interface RunnerSessionRef extends RunnerProject {
  sessionId: string
}
interface RunnerSnapshot extends RunnerSessionRef {
  persistenceMode: RunnerPersistenceInfo['persistenceMode']
  priorsVersion: string
  eccRunId: string | null
}
export interface AutopilotStartRequest extends RunnerProject {
  ppaPreflight?: boolean
  workspaceId: string
  goalMode: AutopilotGoalMode
  searchMode?: PpaSearchMode
  startMode?: AutopilotStartMode
  attachRunId?: string
  rtlPolicy: AutopilotRtlPolicy
  targetFrequencyMhz?: number
  hardTargets?: RunnerDesignSpecTargets
  budget?: Partial<AutopilotBudget>
  useMpc66?: boolean
  config?: Partial<
    Pick<
      AutopilotConfigSnapshot,
      'topModule' | 'rtlFiles' | 'clockPort' | 'noClock' | 'frequencyMhz'
    >
  >
  idempotencyKey?: string
}
export interface AutopilotSessionSnapshot extends AutopilotSessionRecord, RunnerSnapshot {
  plannerModel?: string | null
  workspaceId: string
  searchMode: PpaSearchMode
}
export interface AutopilotDecisionRequest extends RunnerSessionRef {
  optionId: string
  credentialsAction?: 'provide_credentials' | 'fallback_offline'
}
export interface TuningStartRequest extends RunnerProject {
  sourceWorkspaceId: string
  label?: string
  plannerMode?: TuningPlannerMode
  targets: TuningTargetSpec
  budget?: Partial<TuningBudget>
  idempotencyKey?: string
}
export interface TuningSessionSnapshot extends TuningSessionRecord, RunnerSnapshot {
  orchestratorBackend: 'ecc_cli' | 'ecc_agent_tuning'
}
export interface TuningApprovalRequest extends RunnerSessionRef {
  proposals?: TuningCandidateProposal[]
}
export interface TuningHardenRequest extends RunnerSessionRef {
  candidateWorkspaceId?: string
}
export type RunnerJobSnapshot = AutopilotSessionSnapshot | TuningSessionSnapshot
export interface RunnerActiveOperationSummary extends RunnerSessionRef {
  kind: 'autopilot' | 'tuning'
  workspaceId: string
  status: AutopilotStatus | TuningSessionStatus
  stage: AutopilotStage | null
  round: number
  seq: number
  updatedAt: string
  persistenceMode: RunnerPersistenceInfo['persistenceMode']
  blocksWindowClose: false
}
export interface AiRunnerEvent extends RunnerSessionRef {
  seq: number
  at: number
  status:
    | 'queued'
    | 'running'
    | 'awaiting_decision'
    | 'awaiting_approval'
    | 'awaiting_credentials'
    | 'recovering'
    | 'cancelling'
    | 'cancelled'
    | 'completed'
    | 'failed'
  message?: string
}
export interface AiRunnerApi {
  getStatus(): Promise<RunnerPersistenceInfo>
  startAutopilot(input: AutopilotStartRequest): Promise<AutopilotSessionSnapshot>
  getAutopilot(input: RunnerSessionRef): Promise<AutopilotSessionSnapshot>
  submitDecision(input: AutopilotDecisionRequest): Promise<AutopilotSessionSnapshot>
  resumeWithCredentials(
    input: RunnerSessionRef & { ephemeralKey?: string },
  ): Promise<AutopilotSessionSnapshot>
  startTuning(input: TuningStartRequest): Promise<TuningSessionSnapshot>
  getTuning(input: RunnerSessionRef): Promise<TuningSessionSnapshot>
  approveTuningRound(input: TuningApprovalRequest): Promise<TuningSessionSnapshot>
  hardenTuningCandidate(input: TuningHardenRequest): Promise<TuningSessionSnapshot>
  cancelSession(input: RunnerSessionRef): Promise<RunnerJobSnapshot>
  listSessions(input: RunnerProject): Promise<RunnerJobSnapshot[]>
  reconcileSessions(input: RunnerProject): Promise<void>
  openLayout(input: RunnerSessionRef & { workspaceId: string }): Promise<void>
  getActiveOperationSummaries(
    input?: RunnerProject,
  ): Promise<RunnerActiveOperationSummary[]>
  subscribe(input: RunnerSessionRef & { afterSeq: number }): Promise<number>
  unsubscribe(input: RunnerSessionRef): Promise<void>
  onEvent(listener: (event: AiRunnerEvent) => void): () => void
}
