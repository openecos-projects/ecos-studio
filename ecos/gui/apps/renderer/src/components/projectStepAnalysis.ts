import { checklistDisplayState, isChecklistItemBlocked } from '@ecos-studio/shared'
import type {
  ProjectAnalysisStepSnapshot,
  ProjectQorFindingEvidence,
  ProjectQorTimingIssue,
} from '@ecos-studio/shared'
import type { ProjectWorkspaceSummary } from '@/utils/projectManagement'

type StepIssueSeverity = 'critical' | 'warning' | 'info'

/** Which artifact list a finding was read from. A fact, unlike a severity ranking. */
type StepIssueChannel =
  | 'report'
  | 'blocking'
  | 'hard-gate'
  | 'signoff'
  | 'timing-path'
  | 'timing-coverage'
  | 'missing-metric'
  | 'artifact'
  | 'provenance'
  | 'hotspot'
  | 'summary-status'

/** One diagnosable problem, pre-formatted so the view never computes display text. */
interface StepIssue {
  id: string
  workspaceId: string
  workspaceName: string
  channel: StepIssueChannel
  /**
   * Only the severity the artifact itself reported. Null for channels that carry no
   * severity field, because ranking those would be this panel's opinion, not data.
   */
  severity: StepIssueSeverity | null
  /**
   * True when the artifact listed this finding somewhere it treats as blocking:
   * blocking_issues, a failed hard gate, or a signoff group reported as blocked.
   */
  blocking: boolean
  kind: string
  title: string
  metric: string
  actual: string
  /**
   * Only ever the threshold the artifact itself reported. Never a convention this
   * panel assumes, so a reader can trust that a shown threshold is checkable.
   */
  expected: string | null
  /** Same rule as `expected`: derived from the artifact's operator, never assumed. */
  condition: string | null
  location: string | null
  source: string
  /** Null when the artifact reported no description, so the panel writes none in its place. */
  diagnosis: string | null
}

interface StepIssueCounts {
  total: number
  /** Findings the artifacts themselves list as blocking. */
  blocking: number
}

/**
 * A queue has to be in some order, so channels are listed from the ones the artifacts
 * tie most directly to a failed gate down to bookkeeping. This is a reading order, not
 * a claim that one channel outranks another.
 */
const CHANNEL_ORDER: readonly StepIssueChannel[] = [
  'report',
  'blocking',
  'hard-gate',
  'signoff',
  'timing-path',
  'hotspot',
  'timing-coverage',
  'missing-metric',
  'artifact',
  'provenance',
  'summary-status',
]

const REPORTED_SEVERITY_RANK: Record<StepIssueSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
}

const ARTIFACTS = [
  {
    key: 'artifactStatus',
    label: 'QoR metrics artifact',
    source: 'analysis/qor_metrics.json',
  },
  {
    key: 'summaryArtifactStatus',
    label: 'QoR summary artifact',
    source: 'analysis/qor_summary.json',
  },
  {
    key: 'hotspotArtifactStatus',
    label: 'QoR hotspots artifact',
    source: 'analysis/qor_hotspots.json',
  },
] as const

function stepSnapshot(
  summary: ProjectWorkspaceSummary | null | undefined,
  step: string,
): ProjectAnalysisStepSnapshot | null {
  const steps = summary?.analysis.steps as
    | Partial<Record<string, ProjectAnalysisStepSnapshot>>
    | undefined
  return steps?.[step] ?? null
}

/**
 * Flattens every V3 finding channel for one workspace and step into a single
 * severity-sorted list. Values are formatted here so the view stays declarative.
 */
export function buildStepIssues(
  summary: ProjectWorkspaceSummary | null | undefined,
  step: string,
): StepIssue[] {
  const snapshot = stepSnapshot(summary, step)
  if (!summary || !snapshot) return []

  const issues: StepIssue[] = []
  const byMetric = new Map<string, StepIssue>()
  const unitFor = (metric: string) =>
    snapshot.metrics.find((item) => item.metricName === metric)?.unit

  const base = { workspaceId: summary.workspaceId, workspaceName: summary.workspaceName }

  if (snapshot.reportOnly) {
    for (const item of snapshot.reportItems ?? []) {
      const blocking = isChecklistItemBlocked(item)
      const displayState = checklistDisplayState(item.state, item.blocked)
      if (displayState === 'pass' || displayState === 'skipped') continue
      issues.push({
        ...base,
        id: `report-${summary.workspaceId}-${item.id}`,
        channel: 'report',
        severity: blocking ? 'critical' : displayState === 'warning' ? 'warning' : null,
        blocking,
        kind: 'Step report',
        title: item.title,
        metric: item.id,
        actual: displayState,
        expected: null,
        condition: null,
        location: item.source,
        source: item.source ?? 'checklist.json',
        diagnosis: item.summary,
      })
    }
  }

  if (
    snapshot.flowStatus === 'success' &&
    !snapshot.reportOnly &&
    snapshot.artifactStatusProbed !== false
  ) {
    for (const artifact of ARTIFACTS) {
      if (artifact.key === 'hotspotArtifactStatus' && snapshot.hotspotRequired !== true) {
        continue
      }
      const status = snapshot[artifact.key]
      if (status === 'available') continue
      issues.push({
        ...base,
        id: `artifact-${summary.workspaceId}-${artifact.source}`,
        channel: 'artifact',
        severity: null,
        blocking: false,
        kind: 'Analysis artifact',
        title: artifact.label,
        metric: artifact.source,
        actual: status,
        expected: null,
        condition: null,
        location: null,
        source: artifact.source,
        diagnosis:
          status === 'invalid'
            ? `${artifact.source} exists but does not satisfy the current V3 analysis schema.`
            : `The successful ${step} step did not create required file ${artifact.source}.`,
      })
    }
  }

  for (const issue of snapshot.blockingIssues) {
    const unit = unitFor(issue.metric)
    const entry: StepIssue = {
      ...base,
      id: `blocking-${summary.workspaceId}-${issue.metric}`,
      channel: 'blocking',
      severity: null,
      blocking: true,
      kind: 'Blocking issue',
      title: issue.displayName,
      metric: issue.metric,
      actual: formatScalar(issue.value, unit),
      expected: formatOptionalScalar(issue.evidence.expectedValue, unit),
      condition: findingCondition(issue.metric, issue.evidence, unit),
      location: evidenceLocation(issue.evidence),
      source: 'analysis/qor_summary.json',
      diagnosis: issue.evidence.diagnosis ?? issue.reason,
    }
    issues.push(entry)
    byMetric.set(issue.metric, entry)
  }

  for (const gate of snapshot.hardGateFailures) {
    const unit = unitFor(gate.metric)
    const existing = byMetric.get(gate.metric)
    if (existing) {
      existing.kind = `${existing.kind} / failed hard gate`
      existing.expected = formatOptionalScalar(
        gate.evidence.expectedValue ?? gate.threshold,
        unit,
      )
      existing.condition = findingCondition(gate.metric, gate.evidence, unit)
      existing.location = evidenceLocation(gate.evidence) ?? existing.location
      existing.diagnosis =
        gate.evidence.diagnosis ?? `${existing.diagnosis} Hard gate ${gate.id} failed.`
      continue
    }
    const entry: StepIssue = {
      ...base,
      id: `hard-gate-${summary.workspaceId}-${gate.id}`,
      channel: 'hard-gate',
      severity: null,
      blocking: true,
      kind: gate.kind ? `Failed hard gate: ${gate.kind}` : 'Failed hard gate',
      title: titleFromIdentifier(gate.id),
      metric: gate.metric,
      actual: formatScalar(gate.actual, unit),
      expected: formatOptionalScalar(gate.evidence.expectedValue ?? gate.threshold, unit),
      condition: findingCondition(gate.metric, gate.evidence, unit),
      location: evidenceLocation(gate.evidence),
      source: 'analysis/qor_summary.json',
      diagnosis:
        gate.evidence.diagnosis ??
        `qor_summary.json lists hard gate ${gate.id} as failed without a diagnosis.`,
    }
    issues.push(entry)
    byMetric.set(gate.metric, entry)
  }

  for (const hotspot of snapshot.hotspots) {
    if (byMetric.has(hotspot.metric)) continue
    const entry: StepIssue = {
      ...base,
      id: `hotspot-${summary.workspaceId}-${hotspot.metric}`,
      channel: 'hotspot',
      severity: hotspot.severity,
      blocking: false,
      kind: hotspot.kind ? `Hotspot: ${hotspot.kind}` : 'Hotspot',
      title: hotspot.displayName,
      metric: hotspot.metric,
      actual: formatScalar(hotspot.value, unitFor(hotspot.metric)),
      expected: null,
      condition: null,
      location: null,
      source: hotspot.sourceFile,
      diagnosis: hotspot.description,
    }
    issues.push(entry)
    byMetric.set(hotspot.metric, entry)
  }

  for (const missing of snapshot.missingMetrics) {
    issues.push({
      ...base,
      id: `missing-metric-${summary.workspaceId}-${missing.metricName}`,
      channel: 'missing-metric',
      severity: null,
      blocking: false,
      kind: 'Required metric unavailable',
      title: missing.metricName,
      metric: missing.metricName,
      actual: 'Not reported',
      expected: null,
      condition: null,
      location: evidenceLocation(missing.evidence),
      source: 'analysis/qor_summary.json',
      diagnosis: missing.evidence.diagnosis ?? missing.reason,
    })
  }

  for (const integrity of snapshot.integrityIssues) {
    for (const id of integrity.invalidMetricSourceIds) {
      issues.push({
        ...base,
        id: `integrity-metric-${summary.workspaceId}-${id}`,
        channel: 'provenance',
        severity: null,
        blocking: false,
        kind: 'Metric provenance',
        title: `Metric ${id} has no valid source`,
        metric: id,
        actual: 'No feature/ source reference',
        expected: null,
        condition: null,
        location: null,
        source: 'analysis/qor_metrics.json',
        diagnosis: `Metric ${id} has no valid feature/ source reference in qor_metrics.json.`,
      })
    }
    for (const id of integrity.invalidDetailIds) {
      issues.push({
        ...base,
        id: `integrity-detail-${summary.workspaceId}-${id}`,
        channel: 'provenance',
        severity: null,
        blocking: false,
        kind: 'Detail provenance',
        title: `Detail ${id} has no valid source`,
        metric: id,
        actual: 'No feature/ source reference',
        expected: null,
        condition: null,
        location: null,
        source: 'analysis/qor_metrics.json',
        diagnosis: `Detail ${id} has no valid feature/ source reference in qor_metrics.json.`,
      })
    }
  }

  const signoff = summary.analysis.signoffReadiness
  for (const group of signoff.groups) {
    if (group.step !== step || group.status === 'pass') continue
    issues.push({
      ...base,
      id: `signoff-${summary.workspaceId}-${group.id}`,
      channel: 'signoff',
      severity: null,
      blocking: group.status === 'blocked',
      kind: group.gate ? 'Required signoff gate' : 'Signoff readiness',
      title: titleFromIdentifier(group.id),
      metric: group.id,
      actual: group.status,
      expected: null,
      condition: null,
      location: null,
      source: 'analysis/qor_summary.json',
      diagnosis:
        signoff.reasonCodes.length > 0
          ? `${titleFromIdentifier(group.id)} is ${group.status}; reported reasons: ${signoff.reasonCodes.join(', ')}.`
          : `${titleFromIdentifier(group.id)} is ${group.status}; no specific reason code was emitted.`,
    })
  }

  for (const timing of snapshot.timingIssues) {
    issues.push({
      ...base,
      id: `timing-${summary.workspaceId}-${timing.issueId}`,
      channel: 'timing-path',
      severity: timing.severity,
      blocking: false,
      kind: `Timing path: ${timing.analysisType}`,
      title: `${timing.analysisType.toUpperCase()} ${timing.checkType}`,
      metric: timing.issueId,
      actual: formatScalar(timing.slackNs, 'ns'),
      expected: null,
      condition: null,
      location: `analysis/sta_timing_issues.json#issue_id=${timing.issueId}`,
      source: 'analysis/sta_timing_issues.json',
      diagnosis: timingDiagnosis(timing),
    })
  }

  const coverage = snapshot.timingCoverage
  if (coverage) {
    issues.push({
      ...base,
      id: `timing-coverage-${summary.workspaceId}`,
      channel: 'timing-coverage',
      severity: null,
      blocking: false,
      kind: 'STA timing coverage',
      title: 'STA timing corners missing',
      metric: 'sta_missing_corner_count',
      actual: formatScalar(coverage.missingCornerCount, 'count'),
      expected: null,
      condition: null,
      location: null,
      source: 'analysis/sta_timing_issues.json',
      diagnosis: `Missing timing corner artifacts: ${coverage.missingCorners.join(', ')}. ${coverage.availableArtifactCount} corner artifacts are available.`,
    })
  }

  const hasSummaryEvidence = issues.some(
    (issue) => issue.source === 'analysis/qor_summary.json',
  )
  if (
    snapshot.summaryStatus &&
    snapshot.summaryStatus !== 'pass' &&
    !hasSummaryEvidence
  ) {
    issues.push({
      ...base,
      id: `summary-status-${summary.workspaceId}-${step}`,
      channel: 'summary-status',
      severity: null,
      blocking: snapshot.summaryStatus === 'blocked',
      kind: 'Step analysis status',
      title: `${step} analysis ${snapshot.summaryStatus}`,
      metric: 'qor_summary.status',
      actual: snapshot.summaryStatus,
      expected: null,
      condition: null,
      location: null,
      source: 'analysis/qor_summary.json',
      diagnosis: `${step} qor_summary.json reports status ${snapshot.summaryStatus}; no more specific finding was emitted.`,
    })
  }

  return issues.sort((left, right) => {
    const byChannel =
      CHANNEL_ORDER.indexOf(left.channel) - CHANNEL_ORDER.indexOf(right.channel)
    if (byChannel !== 0) return byChannel
    return reportedSeverityRank(left) - reportedSeverityRank(right)
  })
}

function reportedSeverityRank(issue: StepIssue): number {
  return issue.severity === null ? 3 : REPORTED_SEVERITY_RANK[issue.severity]
}

export function countStepIssues(issues: readonly StepIssue[]): StepIssueCounts {
  return {
    total: issues.length,
    blocking: issues.filter((issue) => issue.blocking).length,
  }
}

function findingCondition(
  metric: string,
  evidence: ProjectQorFindingEvidence,
  unit: string | undefined,
): string | null {
  if (!evidence.expectedOperator || evidence.expectedValue === null) return null
  return `${metric} ${evidence.expectedOperator} ${formatScalar(evidence.expectedValue, unit)}`
}

function evidenceLocation(evidence: ProjectQorFindingEvidence): string | null {
  if (!evidence.sourceFile) return null
  return evidence.sourceSelector
    ? `${evidence.sourceFile}#${evidence.sourceSelector}`
    : evidence.sourceFile
}

function timingDiagnosis(issue: ProjectQorTimingIssue): string {
  const delays = [
    issue.launchClockNetworkDelayNs === null
      ? null
      : `launch delay ${issue.launchClockNetworkDelayNs} ns`,
    issue.captureClockNetworkDelayNs === null
      ? null
      : `capture delay ${issue.captureClockNetworkDelayNs} ns`,
    issue.clockNetworkDelayDeltaNs === null
      ? null
      : `clock-delay delta ${issue.clockNetworkDelayDeltaNs} ns`,
  ]
    .filter((item): item is string => item !== null)
    .join(', ')
  // sta_timing_issues.json carries no threshold, so the slack is reported, not judged.
  return `${issue.corner} / ${issue.pathGroup} / ${issue.checkType}: slack ${issue.slackNs} ns.${delays ? ` ${delays}.` : ''}`
}

function formatScalar(value: number | string | null | undefined, unit?: string): string {
  if (value === null || value === undefined) return 'Not reported'
  if (typeof value === 'string') return value
  const label = formatNumber(value)
  return unit ? `${label} ${unit}` : label
}

function formatOptionalScalar(
  value: number | string | null | undefined,
  unit?: string,
): string | null {
  if (value === null || value === undefined) return null
  return formatScalar(value, unit)
}

function formatNumber(value: number): string {
  const absolute = Math.abs(value)
  const digits = absolute > 0 && absolute < 0.01 ? 6 : absolute < 1 ? 4 : 3
  return String(Number(value.toFixed(digits)))
}

function titleFromIdentifier(value: string): string {
  return value.replace(/[_-]+/g, ' ')
}
