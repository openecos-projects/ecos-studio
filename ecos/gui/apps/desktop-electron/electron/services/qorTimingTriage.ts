import type {
  ProjectQorWorkspaceInput,
  ProjectQorTrendWorkspaceSummary,
  ProjectQorTimingTriageState,
  ProjectQorTimingPhysicalSignal,
  ProjectQorTimingReviewHint,
  ProjectQorTimingTriage,
  ProjectQorTimingSummary,
} from './qorAnalysisTypes'
import { projectRecordKey } from './qorMetricComparisons'
import {
  type ProjectQorStaTimingAnalysis,
  normalizeStaTimingIssues,
  compareProjectQorTimingIssue,
  compareProjectQorTimingArtifactPath,
  compareProjectQorTimingCoverage,
} from './qorTimingIssues'
import { roundMetric } from './qorArtifactValues'

export function buildProjectQorTimingSummary(
  workspaces: ProjectQorWorkspaceInput[],
  workspaceSummaries: ProjectQorTrendWorkspaceSummary[],
  explicitBaselineWorkspaceId: string | null,
): ProjectQorTimingSummary {
  const workspaceSummaryById = new Map(
    workspaceSummaries.map((workspace) => [workspace.workspaceId, workspace]),
  )
  const summary: ProjectQorTimingSummary = {
    issues: [],
    artifactPaths: [],
    coverage: [],
    triage: [],
    criticalCount: 0,
    warningCount: 0,
    cleanWorkspaceCount: 0,
    atRiskWorkspaceCount: 0,
    incompleteWorkspaceCount: 0,
    unavailableWorkspaceCount: 0,
  }
  const timingAnalyses: TimingWorkspaceAnalysis[] = []

  for (const workspace of workspaces) {
    const timingAnalysis = normalizeStaTimingIssues(workspace)
    timingAnalyses.push({
      workspace,
      workspaceSummary: workspaceSummaryById.get(workspace.workspaceId) ?? null,
      timingAnalysis,
    })
    summary.issues.push(...timingAnalysis.issues)
    summary.artifactPaths.push(...timingAnalysis.artifactPaths)
    if (timingAnalysis.coverage) summary.coverage.push(timingAnalysis.coverage)

    if (timingAnalysis.status === 'clean') {
      summary.cleanWorkspaceCount += 1
    } else if (timingAnalysis.status === 'at_risk') {
      summary.atRiskWorkspaceCount += 1
    } else if (timingAnalysis.status === 'incomplete') {
      summary.incompleteWorkspaceCount += 1
    } else {
      summary.unavailableWorkspaceCount += 1
    }
  }

  summary.triage = buildProjectQorTimingTriage(
    timingAnalyses,
    explicitBaselineWorkspaceId,
  )
  const triageByCurrentIssue = new Map(
    summary.triage
      .filter((triage) => triage.state !== 'cleared')
      .map((triage) => [`${triage.workspaceId}\u0000${triage.issueId}`, triage]),
  )
  summary.issues = summary.issues.map((issue) => {
    const triage = triageByCurrentIssue.get(`${issue.workspaceId}\u0000${issue.issueId}`)
    return triage ? { ...issue, triage } : issue
  })
  summary.issues.sort(compareProjectQorTimingIssue)
  summary.artifactPaths.sort(compareProjectQorTimingArtifactPath)
  summary.coverage.sort(compareProjectQorTimingCoverage)
  summary.criticalCount = summary.issues.filter(
    (issue) => issue.severity === 'critical',
  ).length
  summary.warningCount = summary.issues.length - summary.criticalCount
  return summary
}

const TIMING_TRIAGE_LIMIT = 20
const TIMING_SLACK_DELTA_EPSILON_NS = 0.001
const TIMING_PHYSICAL_CONTEXT_LIMIT = 3
const TIMING_REVIEW_HINT_LIMIT = 2
const TIMING_PHYSICAL_CONTEXT_PRIORITY: Record<string, number> = {
  route_la_total_overflow: 0,
  route_dr_total_violation_count: 1,
  place_congestion_egr_overflow_total: 2,
  place_congestion_egr_overflow_max: 3,
  place_rudy_utilization_max: 4,
  place_lutrudy_utilization_max: 5,
  route_wirelength: 6,
  route_via_count: 7,
  cts_worst_optimized_skew_ns: 8,
  cts_skew_target_unmet_count: 9,
  cts_worst_max_insertion_latency_ns: 10,
  cts_clock_wirelength_max: 11,
  rcx_worst_total_capacitance_ff: 12,
  rcx_worst_coupling_capacitance_ff: 13,
  rcx_worst_total_resistance_ohm: 14,
}

interface TimingWorkspaceAnalysis {
  workspace: ProjectQorWorkspaceInput
  workspaceSummary: ProjectQorTrendWorkspaceSummary | null
  timingAnalysis: ProjectQorStaTimingAnalysis
}

function buildProjectQorTimingTriage(
  analyses: TimingWorkspaceAnalysis[],
  explicitBaselineWorkspaceId: string | null,
): ProjectQorTimingTriage[] {
  const explicitBaseline = explicitBaselineWorkspaceId
    ? (analyses.find(
        (analysis) => analysis.workspace.workspaceId === explicitBaselineWorkspaceId,
      ) ?? null)
    : null
  const triage: ProjectQorTimingTriage[] = []

  for (let index = 0; index < analyses.length; index += 1) {
    const current = analyses[index]!
    const baseline = explicitBaseline
      ? current.workspace.workspaceId === explicitBaseline.workspace.workspaceId
        ? null
        : explicitBaseline
      : index > 0
        ? analyses[index - 1]!
        : null
    if (!baseline || !isTimingComparisonEligible(current, baseline)) continue
    triage.push(...compareTimingIssues(current, baseline))
  }

  return triage.sort(compareProjectQorTimingTriage).slice(0, TIMING_TRIAGE_LIMIT)
}

function isTimingComparisonEligible(
  current: TimingWorkspaceAnalysis,
  baseline: TimingWorkspaceAnalysis,
): boolean {
  const currentConstraints = current.workspaceSummary?.timingConstraints
  const baselineConstraints = baseline.workspaceSummary?.timingConstraints
  return Boolean(
    !current.timingAnalysis.truncated &&
    !baseline.timingAnalysis.truncated &&
    current.timingAnalysis.artifactPaths.length > 0 &&
    baseline.timingAnalysis.artifactPaths.length > 0 &&
    !current.timingAnalysis.coverage &&
    !baseline.timingAnalysis.coverage &&
    currentConstraints?.status === 'consistent' &&
    baselineConstraints?.status === 'consistent' &&
    currentConstraints.fingerprint &&
    currentConstraints.fingerprint === baselineConstraints.fingerprint,
  )
}

function compareTimingIssues(
  current: TimingWorkspaceAnalysis,
  baseline: TimingWorkspaceAnalysis,
): ProjectQorTimingTriage[] {
  const currentById = new Map(
    current.timingAnalysis.issues.map((issue) => [issue.issueId, issue]),
  )
  const baselineById = new Map(
    baseline.timingAnalysis.issues.map((issue) => [issue.issueId, issue]),
  )
  const issueIds = Array.from(new Set([...currentById.keys(), ...baselineById.keys()]))
  const physicalContext = buildTimingPhysicalContext(
    current.workspaceSummary,
    baseline.workspaceSummary,
  )

  return issueIds.flatMap((issueId) => {
    const currentIssue = currentById.get(issueId) ?? null
    const baselineIssue = baselineById.get(issueId) ?? null
    const issue = currentIssue ?? baselineIssue
    if (!issue) return []

    const currentSlackNs = currentIssue?.slackNs ?? null
    const baselineSlackNs = baselineIssue?.slackNs ?? null
    const slackDeltaNs =
      currentSlackNs === null || baselineSlackNs === null
        ? null
        : roundMetric(currentSlackNs - baselineSlackNs)
    const state = timingTriageState(currentSlackNs, baselineSlackNs, slackDeltaNs)
    return [
      {
        issueId,
        workspaceId: current.workspace.workspaceId,
        workspaceName: current.workspace.workspaceName,
        baselineWorkspaceId: baseline.workspace.workspaceId,
        baselineWorkspaceName: baseline.workspace.workspaceName,
        state,
        severity: issue.severity,
        analysisType: issue.analysisType,
        corner: issue.corner,
        pathGroup: issue.pathGroup,
        checkType: issue.checkType,
        currentSlackNs,
        baselineSlackNs,
        slackDeltaNs,
        physicalContext: state === 'new' || state === 'regressed' ? physicalContext : [],
        reviewHints: buildTimingReviewHints(
          state,
          state === 'new' || state === 'regressed' ? physicalContext : [],
        ),
      },
    ]
  })
}

function buildTimingPhysicalContext(
  current: ProjectQorTrendWorkspaceSummary | null,
  baseline: ProjectQorTrendWorkspaceSummary | null,
): ProjectQorTimingPhysicalSignal[] {
  if (!current || !baseline) return []
  const baselineRecordsByKey = new Map(
    baseline.records.map((record) => [projectRecordKey(record), record]),
  )
  const signals = current.records.flatMap((record) => {
    const priority = TIMING_PHYSICAL_CONTEXT_PRIORITY[record.metricName]
    const baselineRecord = baselineRecordsByKey.get(projectRecordKey(record))
    if (
      priority === undefined ||
      !baselineRecord ||
      record.value === null ||
      baselineRecord.value === null ||
      record.polarity !== 'lower_is_better' ||
      baselineRecord.polarity !== record.polarity ||
      record.unit !== baselineRecord.unit
    ) {
      return []
    }
    const absoluteDelta = roundMetric(record.value - baselineRecord.value)
    if (absoluteDelta <= 0) return []
    const relativeDeltaPct =
      baselineRecord.value === 0
        ? null
        : roundMetric((absoluteDelta / Math.abs(baselineRecord.value)) * 100)
    return [
      {
        metricName: record.metricName,
        displayName: record.displayName,
        unit: record.unit,
        currentValue: record.value,
        baselineValue: baselineRecord.value,
        absoluteDelta,
        relativeDeltaPct,
      },
    ]
  })

  return signals
    .sort((left, right) => {
      const priorityDelta =
        TIMING_PHYSICAL_CONTEXT_PRIORITY[left.metricName] -
        TIMING_PHYSICAL_CONTEXT_PRIORITY[right.metricName]
      if (priorityDelta !== 0) return priorityDelta
      return Math.abs(right.absoluteDelta) - Math.abs(left.absoluteDelta)
    })
    .slice(0, TIMING_PHYSICAL_CONTEXT_LIMIT)
}

function buildTimingReviewHints(
  state: ProjectQorTimingTriageState,
  physicalContext: ProjectQorTimingPhysicalSignal[],
): ProjectQorTimingReviewHint[] {
  if (state !== 'new' && state !== 'regressed') return []
  const hints: ProjectQorTimingReviewHint[] = [
    { id: 'sta_path_evidence', label: 'Review structured STA path evidence' },
  ]
  const physicalHint = physicalContext
    .map((signal) => timingReviewHintForMetric(signal.metricName))
    .find((hint): hint is ProjectQorTimingReviewHint => hint !== null)
  if (physicalHint) hints.push(physicalHint)
  return hints.slice(0, TIMING_REVIEW_HINT_LIMIT)
}

function timingReviewHintForMetric(
  metricName: string,
): ProjectQorTimingReviewHint | null {
  if (metricName.startsWith('route_')) {
    return { id: 'route', label: 'Review route overflow and detailed-routing changes' }
  }
  if (metricName.startsWith('place_')) {
    return { id: 'place', label: 'Review placement congestion changes' }
  }
  if (metricName.startsWith('cts_')) {
    return { id: 'cts', label: 'Review CTS timing estimates and clock-network changes' }
  }
  if (metricName.startsWith('rcx_')) {
    return { id: 'rcx', label: 'Review RCX parasitic changes' }
  }
  return null
}

function timingTriageState(
  currentSlackNs: number | null,
  baselineSlackNs: number | null,
  slackDeltaNs: number | null,
): ProjectQorTimingTriageState {
  if (currentSlackNs === null) return 'cleared'
  if (baselineSlackNs === null) return 'new'
  if (slackDeltaNs === null || Math.abs(slackDeltaNs) < TIMING_SLACK_DELTA_EPSILON_NS) {
    return 'persistent'
  }
  return slackDeltaNs < 0 ? 'regressed' : 'improved'
}

function compareProjectQorTimingTriage(
  left: ProjectQorTimingTriage,
  right: ProjectQorTimingTriage,
): number {
  const stateOrder: Record<ProjectQorTimingTriageState, number> = {
    new: 0,
    regressed: 1,
    persistent: 2,
    improved: 3,
    cleared: 4,
  }
  const stateDelta = stateOrder[left.state] - stateOrder[right.state]
  if (stateDelta !== 0) return stateDelta

  const severityOrder = { critical: 0, warning: 1 }
  const severityDelta = severityOrder[left.severity] - severityOrder[right.severity]
  if (severityDelta !== 0) return severityDelta

  const slackDelta = (left.slackDeltaNs ?? 0) - (right.slackDeltaNs ?? 0)
  if (slackDelta !== 0) return slackDelta
  return (
    left.workspaceName.localeCompare(right.workspaceName) ||
    left.corner.localeCompare(right.corner) ||
    left.issueId.localeCompare(right.issueId)
  )
}
