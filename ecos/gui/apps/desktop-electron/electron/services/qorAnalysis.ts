import type {
  QorStatus,
  QorGateStatus,
  ProjectQorWorkspaceInput,
  ProjectQorMetricRecord,
  ProjectQorSignoffReadiness,
  ProjectQorAnalysisIntegrityIssue,
  ProjectQorMissingMetricCoverage,
  ProjectQorDataQuality,
  ProjectQorTrendWorkspaceSummary,
  ProjectQorTrendSummary,
  ProjectQorTrendOptions,
} from './qorAnalysisTypes'
import { QOR_FLOW_STEPS, normalizeQorMetrics } from './qorMetricRecords'
import {
  resolveWorkspaceGateStatus,
  isCompletedStepStatus,
  combineGateStatus,
  resolveWorkspaceSignoffReadiness,
  resolveWorkspaceSignoffComparisonContext,
  resolveWorkspaceTimingConstraints,
} from './qorSignoffReadiness'
import {
  compareProjectQorRisk,
  buildProjectQorRisks,
  buildTimingConstraintRisks,
  buildSignoffComparisonRisks,
} from './qorRisks'
import { buildProjectQorTimingSummary } from './qorTimingTriage'
import { buildWorkspaceDeltas, annotateMetricComparisons } from './qorMetricComparisons'
import {
  hasCurrentQorMetricsText,
  normalizeQorSummaryBlockingIssues,
  normalizeQorSummaryMissingMetrics,
  normalizeQorAnalysisIntegrity,
  normalizeQorHotspots,
} from './qorArtifactFacts'
import { uniqueStrings } from './qorArtifactValues'
import type {
  ProjectManifestFlowStep as FlowStep,
  ProjectManifestWorkspaceStatus as ProjectWorkspaceStatus,
  QorScalarStatus,
} from '@ecos-studio/shared'

export function buildProjectQorTrendSummary(
  workspaces: ProjectQorWorkspaceInput[],
  options: ProjectQorTrendOptions = {},
): ProjectQorTrendSummary {
  const sortedInputs = [...workspaces].sort(compareWorkspaceInput)
  const rawWorkspaceSummaries = sortedInputs.map(buildWorkspaceSummary)
  const rawBaselineWorkspace = resolveExplicitBaselineWorkspace(
    rawWorkspaceSummaries,
    options.baselineWorkspaceId,
  )
  const workspaceSummaries = annotateMetricComparisons(
    rawWorkspaceSummaries,
    rawBaselineWorkspace,
  )
  const baselineWorkspace = rawBaselineWorkspace
    ? (workspaceSummaries.find(
        (workspace) => workspace.workspaceId === rawBaselineWorkspace.workspaceId,
      ) ?? null)
    : null
  const { regressions, improvements } = buildWorkspaceDeltas(
    workspaceSummaries,
    baselineWorkspace?.workspaceId ?? null,
  )
  const risks = [
    ...buildProjectQorRisks(workspaceSummaries),
    ...buildTimingConstraintRisks(workspaceSummaries, baselineWorkspace),
    ...buildSignoffComparisonRisks(workspaceSummaries, baselineWorkspace),
  ].sort(compareProjectQorRisk)
  const timingClosure = buildProjectQorTimingSummary(
    sortedInputs,
    workspaceSummaries,
    baselineWorkspace?.workspaceId ?? null,
  )

  return {
    workspaces: workspaceSummaries,
    trendPoints: workspaceSummaries.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      label: workspace.workspaceName || workspace.workspaceId,
      score: workspace.overallScore,
      scalarStatus: workspace.scalarStatus,
      status: workspace.status,
    })),
    baselineWorkspaceId: baselineWorkspace?.workspaceId ?? null,
    baselineLabel: baselineWorkspace
      ? baselineWorkspace.workspaceName || baselineWorkspace.workspaceId
      : 'Sequential workspace baseline',
    regressions,
    improvements,
    risks,
    timingClosure,
  }
}

function resolveExplicitBaselineWorkspace(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  baselineWorkspaceId: string | null | undefined,
): ProjectQorTrendWorkspaceSummary | null {
  if (!baselineWorkspaceId) return null
  return (
    workspaces.find((workspace) => workspace.workspaceId === baselineWorkspaceId) ?? null
  )
}

function buildWorkspaceSummary(
  workspace: ProjectQorWorkspaceInput,
): ProjectQorTrendWorkspaceSummary {
  const records =
    workspace.normalizedMetrics ??
    QOR_FLOW_STEPS.flatMap((step) =>
      normalizeQorMetrics({
        workspaceId: workspace.workspaceId,
        workspaceKey: workspace.workspaceKey,
        step,
        text: workspace.stepMetricTexts[step],
      }),
    )
  const timingConstraints = resolveWorkspaceTimingConstraints(workspace)
  const snapshotAssessment = workspace.authoritativeAssessment
  const projectRecords = records
  // Snapshot v6 inputs carry a flat normalized projection instead of per-step
  // analysis texts; a step is analyzed when the projection attributes at
  // least one metric record to it.
  const projectionMetrics = workspace.normalizedMetrics !== undefined
  const stepHasMetrics = (step: FlowStep) =>
    projectionMetrics
      ? records.some((record) => record.step === step)
      : Boolean(workspace.stepMetricTexts[step])
  const missingAnalysisSteps = QOR_FLOW_STEPS.filter((step) => {
    if (step === 'LVS' && workspace.stepStatuses.LVS === undefined) return false
    return !stepHasMetrics(step)
  })
  const blockingIssues = QOR_FLOW_STEPS.flatMap((step) =>
    normalizeQorSummaryBlockingIssues(step, workspace.stepSummaryTexts?.[step]),
  )
  const summaryMissingMetrics = QOR_FLOW_STEPS.flatMap((step) =>
    normalizeQorSummaryMissingMetrics(step, workspace.stepSummaryTexts?.[step]),
  )
  const hotspots = QOR_FLOW_STEPS.flatMap((step) =>
    normalizeQorHotspots(step, workspace.stepHotspotTexts?.[step]),
  )
  const analysisIntegrityIssues = QOR_FLOW_STEPS.flatMap((step) =>
    normalizeQorAnalysisIntegrity(step, workspace.stepMetricTexts[step]),
  )
  const missingMetrics = uniqueStrings([
    ...buildMissingMetrics(records, workspace.stepStatuses),
    ...summaryMissingMetrics.map((metric) => metric.metricName),
  ])
  const missingMetricCoverage = buildMissingMetricCoverage(
    records,
    summaryMissingMetrics,
    workspace.stepStatuses,
  )
  const dataQuality = buildWorkspaceDataQuality(
    workspace,
    records,
    missingMetrics,
    missingMetricCoverage,
    analysisIntegrityIssues,
  )
  const gateStatus = resolveWorkspaceGateStatus(
    workspace.stepStatuses,
    workspace.stepSummaryTexts,
    blockingIssues,
  )
  const hasSnapshotAssessment = 'authoritativeAssessment' in workspace
  const signoffReadiness = hasSnapshotAssessment
    ? snapshotSignoffReadiness(snapshotAssessment)
    : resolveWorkspaceSignoffReadiness(workspace)
  const signoffComparison = resolveWorkspaceSignoffComparisonContext(workspace)
  const effectiveGateStatus = combineGateStatus(gateStatus, signoffReadiness.status)
  const overallScore = snapshotAssessment?.score ?? null
  const scalarStatus = snapshotAssessment?.scalarStatus ?? 'NOT_RATED'

  return {
    workspaceId: workspace.workspaceId,
    workspaceName: workspace.workspaceName,
    workspaceKey: workspace.workspaceKey,
    status: workspaceStatus(workspace.status, scalarStatus, effectiveGateStatus),
    overallScore,
    scalarStatus,
    signoffReadiness,
    signoffComparison,
    records: projectRecords,
    comparisonRecords: records,
    blockingIssues,
    hotspots,
    timingConstraints,
    analysisIntegrityIssues,
    dataQuality,
    missingAnalysisSteps,
    missingMetrics,
    ...(workspace.qorSnapshotExtension
      ? { qorSnapshotExtension: workspace.qorSnapshotExtension }
      : {}),
  }
}

function snapshotSignoffReadiness(
  assessment: ProjectQorWorkspaceInput['authoritativeAssessment'],
): ProjectQorSignoffReadiness {
  if (!assessment) {
    return {
      status: 'unavailable',
      scoreEligible: false,
      reasonCodes: ['engineering_snapshot_unavailable'],
      groups: [],
    }
  }
  return {
    status:
      assessment.signoffStatus === 'ready'
        ? 'pass'
        : assessment.signoffStatus === 'blocked'
          ? 'blocked'
          : 'incomplete',
    scoreEligible: assessment.score !== null,
    reasonCodes:
      assessment.signoffStatus === 'ready'
        ? []
        : [`signoff_assessment_${assessment.signoffStatus}`],
    groups: [],
  }
}

function buildWorkspaceDataQuality(
  workspace: ProjectQorWorkspaceInput,
  records: ProjectQorMetricRecord[],
  missingMetrics: string[],
  missingMetricCoverage: ProjectQorMissingMetricCoverage[],
  analysisIntegrityIssues: ProjectQorAnalysisIntegrityIssue[],
): ProjectQorDataQuality {
  const completedSteps = QOR_FLOW_STEPS.filter((step) =>
    isCompletedStepStatus(workspace.stepStatuses[step]),
  )
  const analyzedSteps = completedSteps.filter((step) =>
    workspace.normalizedMetrics !== undefined
      ? records.some((record) => record.step === step)
      : hasCurrentQorMetricsText(workspace.stepMetricTexts[step]),
  )
  const missingCompletedAnalysisSteps = completedSteps.filter(
    (step) => !analyzedSteps.includes(step),
  )
  const invalidSourceCount = analysisIntegrityIssues.reduce(
    (count, issue) =>
      count + issue.invalidMetricSourceIds.length + issue.invalidDetailIds.length,
    0,
  )
  const status =
    completedSteps.length === 0
      ? 'unavailable'
      : missingCompletedAnalysisSteps.length > 0 || invalidSourceCount > 0
        ? 'incomplete'
        : missingMetrics.length > 0
          ? 'limited'
          : 'complete'
  return {
    status,
    completedStepCount: completedSteps.length,
    analyzedStepCount: analyzedSteps.length,
    missingCompletedAnalysisSteps,
    availableMetricCount: records.length,
    missingMetricCount: missingMetrics.length,
    missingMetricCoverage,
    invalidSourceCount,
  }
}

function buildMissingMetrics(
  records: ProjectQorMetricRecord[],
  stepStatuses: ProjectQorWorkspaceInput['stepStatuses'] = {},
): string[] {
  const available = new Set(records.map((record) => record.metricName))
  const expected = [
    'route_wirelength',
    'route_via_count',
    'drc_count',
    ...(stepStatuses.LVS !== undefined ? (['lvs_count'] as const) : []),
    'cts_buffer_count',
    'cts_buffer_area',
    'die_area',
    'core_utilization',
  ]
  return expected.filter((metric) => !available.has(metric))
}

function buildMissingMetricCoverage(
  records: ProjectQorMetricRecord[],
  summaryMissingMetrics: Array<{ step: FlowStep; metricName: string }>,
  stepStatuses: ProjectQorWorkspaceInput['stepStatuses'] = {},
): ProjectQorMissingMetricCoverage[] {
  const metricIdsByStep = new Map<FlowStep, Set<string>>()
  const addMetric = (step: FlowStep, metricName: string) => {
    const metricIds = metricIdsByStep.get(step) ?? new Set<string>()
    metricIds.add(metricName)
    metricIdsByStep.set(step, metricIds)
  }

  for (const metricName of buildMissingMetrics(records, stepStatuses)) {
    const step = missingMetricProducerStep(metricName)
    if (step) addMetric(step, metricName)
  }
  for (const metric of summaryMissingMetrics) {
    addMetric(metric.step, metric.metricName)
  }

  return QOR_FLOW_STEPS.flatMap((step) => {
    const metricIds = metricIdsByStep.get(step)
    return metricIds?.size ? [{ step, missingMetricCount: metricIds.size }] : []
  })
}

function missingMetricProducerStep(metricName: string): FlowStep | null {
  switch (metricName) {
    case 'route_wirelength':
    case 'route_via_count':
      return 'Route'
    case 'drc_count':
      return 'DRC'
    case 'lvs_count':
      return 'LVS'
    case 'cts_buffer_count':
    case 'cts_buffer_area':
    case 'cts_worst_optimized_skew_ns':
    case 'cts_worst_max_insertion_latency_ns':
    case 'cts_skew_target_unmet_count':
      return 'CTS'
    case 'die_area':
    case 'core_utilization':
      return 'Floor'
    default:
      return null
  }
}

function workspaceStatus(
  workspaceStatus: ProjectWorkspaceStatus,
  scalarStatus: QorScalarStatus,
  gateStatus: QorGateStatus,
): QorStatus {
  if (
    workspaceStatus === 'failed' ||
    workspaceStatus === 'running' ||
    workspaceStatus === 'in_progress' ||
    workspaceStatus === 'not_started'
  ) {
    return workspaceStatus === 'failed' ? 'Red' : 'Blocked'
  }
  if (gateStatus === 'blocked') return 'Orange'
  switch (scalarStatus) {
    case 'GREEN':
      return 'Green'
    case 'YELLOW':
      return 'Yellow'
    case 'ORANGE':
      return 'Orange'
    case 'RED':
    case 'FAIL':
      return 'Red'
    default:
      return 'NotRated'
  }
}

function compareWorkspaceInput(
  left: ProjectQorWorkspaceInput,
  right: ProjectQorWorkspaceInput,
): number {
  const createdDelta = Date.parse(left.createdAt) - Date.parse(right.createdAt)
  if (createdDelta !== 0 && Number.isFinite(createdDelta)) return createdDelta
  return left.workspaceId.localeCompare(right.workspaceId)
}

export type * from './qorAnalysisTypes'

export {
  PROJECT_QOR_SCORED_STEPS,
  normalizeQorMetrics,
  normalizeQorMetricRecords,
} from './qorMetricRecords'

export {
  PROJECT_GATE_STEPS,
  resolveWorkspaceSignoffReadiness,
  resolveWorkspaceSignoffComparisonContext,
  resolveWorkspaceTimingConstraints,
} from './qorSignoffReadiness'

export {
  type ProjectQorStaTimingAnalysis,
  normalizeStaTimingIssues,
} from './qorTimingIssues'

export {
  hasCurrentQorMetricsText,
  hasCurrentQorSummaryText,
  qorSummaryStatus,
  qorSummaryAnalysisStatus,
  hasCurrentQorHotspotText,
  normalizeQorSummaryBlockingIssues,
  normalizeQorSummaryMissingMetrics,
  normalizeQorSummaryHardGateFailures,
  normalizeQorAnalysisIntegrity,
  normalizeQorHotspots,
  normalizeQorDetailDescriptors,
} from './qorArtifactFacts'

export { relativeFeatureSourcePath } from './qorArtifactValues'
