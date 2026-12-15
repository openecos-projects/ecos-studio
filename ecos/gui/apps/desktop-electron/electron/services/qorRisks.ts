import type { ProjectQorTrendWorkspaceSummary, ProjectQorRisk } from './qorAnalysisTypes'

export function buildProjectQorRisks(
  workspaces: ProjectQorTrendWorkspaceSummary[],
): ProjectQorRisk[] {
  return workspaces
    .flatMap((workspace) => [
      ...workspace.blockingIssues.map((issue) => ({
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step: issue.step,
        kind: 'blocking_issue' as const,
        severity: 'critical' as const,
        metric: issue.metric,
        displayName: issue.displayName,
        value: issue.value,
        message: issue.reason,
      })),
      ...workspace.hotspots.map((hotspot) => ({
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step: hotspot.step,
        kind: 'hotspot' as const,
        severity: hotspot.severity,
        metric: hotspot.metric,
        displayName: hotspot.displayName,
        value: hotspot.value,
        message: hotspot.description,
      })),
      ...workspace.analysisIntegrityIssues.map((issue) => {
        const invalidCount =
          issue.invalidMetricSourceIds.length + issue.invalidDetailIds.length
        const metricCount = issue.invalidMetricSourceIds.length
        const detailCount = issue.invalidDetailIds.length
        const skippedKinds = [
          metricCount > 0 ? `${metricCount} metric${metricCount === 1 ? '' : 's'}` : '',
          detailCount > 0
            ? `${detailCount} detail descriptor${detailCount === 1 ? '' : 's'}`
            : '',
        ].filter(Boolean)
        return {
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
          step: issue.step,
          kind: 'analysis_integrity' as const,
          severity: 'warning' as const,
          metric: 'analysis_feature_provenance',
          displayName: 'Analysis Feature Provenance',
          value: invalidCount,
          message: `QoR analysis ignored ${skippedKinds.join(' and ')} with invalid feature provenance.`,
        }
      }),
      ...buildSignoffReadinessRisks(workspace),
      ...buildWorkspaceDataQualityRisks(workspace),
    ])
    .sort(compareProjectQorRisk)
}

function buildSignoffReadinessRisks(
  workspace: ProjectQorTrendWorkspaceSummary,
): ProjectQorRisk[] {
  const readiness = workspace.signoffReadiness
  if (readiness.status === 'pass') return []
  const step = readiness.reasonCodes.some((code) => code.startsWith('sta_'))
    ? 'STA'
    : 'RCX'
  const severity =
    readiness.status === 'blocked'
      ? 'critical'
      : readiness.status === 'incomplete'
        ? 'warning'
        : 'info'
  const message = readiness.reasonCodes.length
    ? readiness.reasonCodes.join(', ')
    : readiness.status === 'unavailable'
      ? 'RCX and STA signoff readiness is unavailable.'
      : `RCX and STA signoff readiness is ${readiness.status}.`
  return [
    {
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.workspaceName,
      step,
      kind: 'signoff_readiness',
      severity,
      metric: 'signoff_readiness',
      displayName: 'Signoff Readiness',
      value: readiness.status,
      message,
    },
  ]
}

function buildWorkspaceDataQualityRisks(
  workspace: ProjectQorTrendWorkspaceSummary,
): ProjectQorRisk[] {
  const quality = workspace.dataQuality
  const referenceStep =
    quality.missingCompletedAnalysisSteps[0] ??
    workspace.analysisIntegrityIssues[0]?.step ??
    'Route'
  if (quality.status === 'incomplete' && quality.missingCompletedAnalysisSteps.length) {
    return [
      {
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step: referenceStep,
        kind: 'analysis_coverage',
        severity: 'warning',
        metric: 'analysis_v3_coverage',
        displayName: 'V3 Analysis Coverage',
        value: quality.missingCompletedAnalysisSteps.length,
        message:
          `${quality.missingCompletedAnalysisSteps.length} completed step` +
          `${quality.missingCompletedAnalysisSteps.length === 1 ? '' : 's'} ` +
          'do not have metrics in the committed Engineering Snapshot projection.',
      },
    ]
  }
  if (quality.status === 'limited') {
    const coverageRisks = quality.missingMetricCoverage.map((coverage) => ({
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.workspaceName,
      step: coverage.step,
      kind: 'analysis_metric_coverage' as const,
      severity: 'info' as const,
      metric: 'analysis_metric_coverage',
      displayName: `${coverage.step} Analysis Metric Coverage`,
      value: coverage.missingMetricCount,
      message:
        `${coverage.step} analysis does not provide ${coverage.missingMetricCount} expected QoR metric` +
        `${coverage.missingMetricCount === 1 ? '.' : 's.'}`,
    }))
    if (coverageRisks.length) return coverageRisks
    return [
      {
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step: referenceStep,
        kind: 'analysis_metric_coverage',
        severity: 'info',
        metric: 'analysis_metric_coverage',
        displayName: 'Analysis Metric Coverage',
        value: quality.missingMetricCount,
        message:
          `${quality.missingMetricCount} expected QoR metric` +
          `${quality.missingMetricCount === 1 ? ' is' : 's are'} unavailable.`,
      },
    ]
  }
  return []
}

export function buildTimingConstraintRisks(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  explicitBaseline: ProjectQorTrendWorkspaceSummary | null,
): ProjectQorRisk[] {
  const risks: ProjectQorRisk[] = []
  let sequentialBaseline: ProjectQorTrendWorkspaceSummary | null = null

  for (const workspace of workspaces) {
    const constraints = workspace.timingConstraints
    const baseline = explicitBaseline ?? sequentialBaseline
    const step = constraints.step ?? 'STA'

    if (constraints.status === 'changed_during_run') {
      risks.push({
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step,
        kind: 'constraint_change',
        severity: 'warning',
        metric: 'timing_constraint_fingerprint',
        displayName: 'Timing Constraints',
        value: 'multiple',
        message:
          'Timing constraints changed during this workspace run; QoR values are not directly comparable.',
      })
    } else if (
      baseline &&
      workspace.workspaceId !== baseline.workspaceId &&
      constraints.status === 'consistent' &&
      baseline.timingConstraints.status === 'consistent' &&
      constraints.fingerprint !== baseline.timingConstraints.fingerprint
    ) {
      risks.push({
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
        step,
        kind: 'constraint_change',
        severity: 'warning',
        metric: 'timing_constraint_fingerprint',
        displayName: 'Timing Constraints',
        value: constraints.fingerprint?.slice(0, 12) ?? null,
        message:
          `Timing constraints differ from ${baseline.workspaceName || baseline.workspaceId}; ` +
          'QoR deltas may not be directly comparable.',
      })
    }

    if (!explicitBaseline && constraints.status === 'consistent') {
      sequentialBaseline = workspace
    }
  }
  return risks
}

export function buildSignoffComparisonRisks(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  explicitBaseline: ProjectQorTrendWorkspaceSummary | null,
): ProjectQorRisk[] {
  const risks: ProjectQorRisk[] = []
  let sequentialBaseline: ProjectQorTrendWorkspaceSummary | null = null

  for (const workspace of workspaces) {
    const baseline = explicitBaseline ?? sequentialBaseline
    if (baseline && workspace.workspaceId !== baseline.workspaceId) {
      const rcxChanged =
        workspace.signoffComparison.rcxCornerFingerprint !== null &&
        baseline.signoffComparison.rcxCornerFingerprint !== null &&
        workspace.signoffComparison.rcxCornerFingerprint !==
          baseline.signoffComparison.rcxCornerFingerprint
      const staChanged =
        workspace.signoffComparison.staPvtRcFingerprint !== null &&
        baseline.signoffComparison.staPvtRcFingerprint !== null &&
        workspace.signoffComparison.staPvtRcFingerprint !==
          baseline.signoffComparison.staPvtRcFingerprint
      const scope = [
        rcxChanged ? 'RCX corners' : null,
        staChanged ? 'STA PVT+RC set' : null,
      ]
        .filter(Boolean)
        .join(' and ')
      if (rcxChanged || staChanged)
        risks.push({
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
          step: staChanged ? 'STA' : 'RCX',
          kind: 'signoff_context_change',
          severity: 'warning',
          metric: 'signoff_comparison_context',
          displayName: 'Signoff Comparison Context',
          value: scope,
          message:
            `${scope || 'Signoff context'} differs from ` +
            `${baseline.workspaceName || baseline.workspaceId}; affected QoR deltas are suppressed.`,
        })
    }

    if (!explicitBaseline) sequentialBaseline = workspace
  }
  return risks
}

export function compareProjectQorRisk(
  left: ProjectQorRisk,
  right: ProjectQorRisk,
): number {
  // Unrated risks sort last rather than being folded into 'info', which no artifact claimed.
  const severityOrder = { critical: 0, warning: 1, info: 2 }
  const severityRank = (risk: ProjectQorRisk) =>
    risk.severity === null ? 3 : severityOrder[risk.severity]
  const severityDelta = severityRank(left) - severityRank(right)
  if (severityDelta !== 0) return severityDelta

  const workspaceDelta = left.workspaceName.localeCompare(right.workspaceName)
  if (workspaceDelta !== 0) return workspaceDelta

  return left.step.localeCompare(right.step) || left.metric.localeCompare(right.metric)
}
