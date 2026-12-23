import type {
  ProjectManifestFlowStep as FlowStep,
  ProjectManifestWorkspaceStatus as ProjectWorkspaceStatus,
  EccQorSnapshotExtension,
  EccTimingPreview,
  ProjectAnalysisReportItem,
  ProjectStepStatus,
  QorReportFailureDomain,
  QorReportFeasibilityVerdict,
  QorScalarStatus,
  ProjectQorMetricRecord as SharedMetricRecord,
  ProjectQorTrendSummary as SharedTrendSummary,
  ProjectQorTimingSummary as SharedTimingSummary,
  ProjectQorTrendWorkspaceSummary as SharedWorkspaceSummary,
  ProjectQorSignoffReadiness,
  ProjectQorDataQuality,
  ProjectQorTimingTriage,
} from '@ecos-studio/shared'
import type { ProjectAnalysisArtifactStatuses } from './projectAnalysisArtifacts'

export type {
  QorMetricCategory,
  QorPolarity,
  QorStatus,
  QorGateStatus,
  ProjectQorMetricBaselineComparison,
  ProjectQorCornerContext,
  ProjectQorSignoffReadiness,
  ProjectQorBlockingIssue,
  ProjectQorMissingMetric,
  ProjectQorHardGateFailure,
  ProjectQorFindingEvidence,
  ProjectQorHotspot,
  ProjectQorTimingConstraints,
  ProjectQorAnalysisIntegrityIssue,
  ProjectQorDetailDescriptor,
  ProjectQorDataQuality,
  ProjectQorTrendPoint,
  ProjectQorDelta,
  ProjectQorRegression,
  ProjectQorRisk,
  ProjectQorTimingIssue,
  ProjectQorTimingCoverage,
  ProjectQorTimingTriage,
} from '@ecos-studio/shared'

export interface ProjectQorWorkspaceInput {
  workspaceId: string
  workspaceName: string
  workspaceKey: string
  createdAt: string
  status: ProjectWorkspaceStatus
  branchFrom: {
    source_workspace_id: string
    source_step: FlowStep | string
  } | null
  stepMetricTexts: Partial<Record<FlowStep, string | null>>
  stepSummaryTexts?: Partial<Record<FlowStep, string | null>>
  stepHotspotTexts?: Partial<Record<FlowStep, string | null>>
  stepReportItems?: Partial<Record<FlowStep, ProjectAnalysisReportItem[]>>
  /** Availability read from the Snapshot artifact index instead of lazy content. */
  stepArtifactStatuses?: Partial<Record<FlowStep, ProjectAnalysisArtifactStatuses>>
  /** True when per-step QoR summaries were read for the overview status. */
  analysisSummaryLoaded?: boolean
  staTimingIssuesText?: string | null
  staTimingPreview?: EccTimingPreview
  stepStatuses: Record<string, ProjectStepStatus>
  normalizedMetrics?: ProjectQorMetricRecord[]
  /** Present on production inputs, including null when ECC has no valid Snapshot. */
  authoritativeAssessment?: {
    /** qor-v3/qor-v4 scalar score from the Snapshot extension; null when NOT_RATED. */
    score: number | null
    scalarStatus: QorScalarStatus
    signoffStatus: 'ready' | 'attention' | 'blocked'
    feasibilityVerdict?: QorReportFeasibilityVerdict
    failureDomain?: QorReportFailureDomain
    closureGap?: string | null
    qualityPotentialScore?: number | null
  } | null
  qorSnapshotExtension?: EccQorSnapshotExtension | null
}

export interface QorStepMetricInput {
  workspaceId: string
  workspaceKey: string
  step: FlowStep
  text: string | null | undefined
}

export interface ProjectQorMetricRecord extends SharedMetricRecord {
  workspaceKey: string
}

export type ProjectQorMetricRating = SharedMetricRecord['rating']
export type ProjectQorSignoffGroup = ProjectQorSignoffReadiness['groups'][number]
export type ProjectQorSignoffComparisonContext =
  SharedWorkspaceSummary['signoffComparison']
export type ProjectQorMissingMetricCoverage =
  ProjectQorDataQuality['missingMetricCoverage'][number]

export interface ProjectQorTrendWorkspaceSummary extends SharedWorkspaceSummary {
  workspaceKey: string
  records: ProjectQorMetricRecord[]
  comparisonRecords?: ProjectQorMetricRecord[]
}

export interface ProjectQorTrendSummary extends Omit<
  SharedTrendSummary,
  'scoreThreshold'
> {
  workspaces: ProjectQorTrendWorkspaceSummary[]
  timingClosure: ProjectQorTimingSummary
}

export interface ProjectQorTrendOptions {
  baselineWorkspaceId?: string | null
}

export interface ProjectQorTimingArtifactPath {
  workspaceId: string
  workspaceName: string
  corner: string
  reportDir: string
  featureDir: string
  qorSummaryFile: string
  timingPathsFile: string
}

export type ProjectQorTimingTriageState = ProjectQorTimingTriage['state']
export type ProjectQorTimingPhysicalSignal =
  ProjectQorTimingTriage['physicalContext'][number]
export type ProjectQorTimingReviewHint = ProjectQorTimingTriage['reviewHints'][number]

export interface ProjectQorTimingSummary extends SharedTimingSummary {
  artifactPaths: ProjectQorTimingArtifactPath[]
}
