import type {
  ProjectQorWorkspaceInput,
  ProjectQorTimingIssue,
  ProjectQorTimingArtifactPath,
  ProjectQorTimingCoverage,
} from './qorAnalysisTypes'
import {
  uniqueStrings,
  parseJsonObject,
  isFiniteNumber,
  isStringArray,
  stringValue,
} from './qorArtifactValues'
import { validatedCount } from './engineering-analysis/violationTotals'

type StaTimingAnalysisStatus = 'clean' | 'at_risk' | 'incomplete' | 'unavailable'

export interface ProjectQorStaTimingAnalysis {
  status: StaTimingAnalysisStatus
  truncated: boolean
  issues: ProjectQorTimingIssue[]
  artifactPaths: ProjectQorTimingArtifactPath[]
  coverage: ProjectQorTimingCoverage | null
}

export function normalizeStaTimingIssues(
  workspace: ProjectQorWorkspaceInput,
): ProjectQorStaTimingAnalysis {
  const unavailable: ProjectQorStaTimingAnalysis = {
    status: 'unavailable',
    truncated: true,
    issues: [],
    artifactPaths: [],
    coverage: null,
  }
  const record = parseJsonObject(workspace.staTimingIssuesText)
  const preview = workspace.staTimingPreview
  const rows = record ? record.issues : preview?.issues
  if (
    !Array.isArray(rows) ||
    (record &&
      (record.schema_version !== 1 ||
        !isFiniteNumber(record.near_fail_slack_ns) ||
        !isStringArray(record.missing_corners)))
  ) {
    return unavailable
  }
  const rawTotal = record ? record.total_issue_count : preview?.issueCount
  const total = validatedCount(rawTotal)
  // Endpoint coverage and the bounded list of detailed paths are independent.
  const hasViolations =
    (validatedCount(record?.total_violating_endpoints) ?? 0) > 0 ||
    (validatedCount(record?.reported_violating_endpoints) ?? 0) > 0
  const truncated =
    record?.details_truncated === true ||
    record?.endpoints_truncated === true ||
    (record ? record.issues_truncated : preview?.issuesTruncated) === true ||
    (rawTotal !== undefined && total !== rows.length)
  // Snapshot previews prove risk, but empty samples do not prove corner coverage.
  if (!record && !rows.length && !total && !truncated) return unavailable

  const issueIds = new Set<string>()
  const issues: ProjectQorTimingIssue[] = []
  for (const item of rows) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return unavailable
    const issue = item as Record<string, unknown>
    const issueId = stringValue(issue.issue_id)
    const severity = issue.severity
    const analysisType = issue.analysis_type
    const corner = stringValue(issue.corner)
    const pathGroup = stringValue(issue.path_group)
    const checkType = stringValue(issue.check_type)
    const slackNs = isFiniteNumber(issue.slack_ns) ? issue.slack_ns : null
    const launchClockNetworkDelayNs = isFiniteNumber(issue.launch_clock_network_delay_ns)
      ? issue.launch_clock_network_delay_ns
      : null
    const captureClockNetworkDelayNs = isFiniteNumber(
      issue.capture_clock_network_delay_ns,
    )
      ? issue.capture_clock_network_delay_ns
      : null
    const clockNetworkDelayDeltaNs = isFiniteNumber(issue.clock_network_delay_delta_ns)
      ? issue.clock_network_delay_delta_ns
      : null
    if (
      !issueId ||
      issueIds.has(issueId) ||
      (severity !== 'critical' && severity !== 'warning') ||
      (analysisType !== 'setup' && analysisType !== 'hold') ||
      !corner ||
      !pathGroup ||
      !checkType ||
      slackNs === null
    ) {
      if (!record) continue
      return unavailable
    }
    issueIds.add(issueId)
    issues.push({
      issueId,
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.workspaceName,
      severity,
      analysisType,
      corner,
      pathGroup,
      checkType,
      slackNs,
      launchClockNetworkDelayNs,
      captureClockNetworkDelayNs,
      clockNetworkDelayDeltaNs,
    })
  }

  const artifactPaths = normalizeStaTimingArtifactPaths(workspace, record?.artifact_paths)
  const missingCorners =
    record && isStringArray(record.missing_corners)
      ? uniqueStrings(record.missing_corners)
      : []
  const missingCornerCount = missingCorners.length
  const hasMissingCorners = missingCornerCount > 0
  return {
    status: hasMissingCorners
      ? 'incomplete'
      : hasViolations || rows.length > 0 || (total ?? 0) > 0
        ? 'at_risk'
        : truncated
          ? 'incomplete'
          : 'clean',
    truncated: truncated || issues.length !== rows.length,
    issues,
    artifactPaths,
    coverage: hasMissingCorners
      ? {
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
          missingCornerCount,
          missingCorners,
          availableArtifactCount: artifactPaths.length,
        }
      : null,
  }
}

function normalizeStaTimingArtifactPaths(
  workspace: ProjectQorWorkspaceInput,
  value: unknown,
): ProjectQorTimingArtifactPath[] {
  if (!Array.isArray(value)) return []

  const corners = new Set<string>()
  const artifacts: ProjectQorTimingArtifactPath[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const artifact = item as Record<string, unknown>
    const corner = stringValue(artifact.corner)
    const reportDir = relativeStaArtifactPath(artifact.report_dir)
    const featureDir = relativeStaArtifactPath(artifact.feature_dir)
    const qorSummaryFile = relativeStaArtifactPath(artifact.qor_summary_file)
    const timingPathsFile = relativeStaArtifactPath(artifact.timing_paths_file)
    if (
      !corner ||
      corners.has(corner) ||
      !reportDir ||
      !featureDir ||
      !qorSummaryFile ||
      !timingPathsFile
    ) {
      continue
    }
    corners.add(corner)
    artifacts.push({
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.workspaceName,
      corner,
      reportDir,
      featureDir,
      qorSummaryFile,
      timingPathsFile,
    })
  }
  return artifacts
}

function relativeStaArtifactPath(value: unknown): string | null {
  const path = stringValue(value)
  if (!path || path.startsWith('/') || path.split('/').includes('..')) return null
  return path
}

export function compareProjectQorTimingIssue(
  left: ProjectQorTimingIssue,
  right: ProjectQorTimingIssue,
): number {
  const severityOrder = { critical: 0, warning: 1 }
  const severityDelta = severityOrder[left.severity] - severityOrder[right.severity]
  if (severityDelta !== 0) return severityDelta

  const slackDelta = left.slackNs - right.slackNs
  if (slackDelta !== 0) return slackDelta

  return (
    left.workspaceName.localeCompare(right.workspaceName) ||
    left.corner.localeCompare(right.corner) ||
    left.issueId.localeCompare(right.issueId)
  )
}

export function compareProjectQorTimingArtifactPath(
  left: ProjectQorTimingArtifactPath,
  right: ProjectQorTimingArtifactPath,
): number {
  return (
    left.workspaceName.localeCompare(right.workspaceName) ||
    left.corner.localeCompare(right.corner) ||
    left.workspaceId.localeCompare(right.workspaceId)
  )
}

export function compareProjectQorTimingCoverage(
  left: ProjectQorTimingCoverage,
  right: ProjectQorTimingCoverage,
): number {
  const missingDelta = right.missingCornerCount - left.missingCornerCount
  if (missingDelta !== 0) return missingDelta
  return left.workspaceName.localeCompare(right.workspaceName)
}
