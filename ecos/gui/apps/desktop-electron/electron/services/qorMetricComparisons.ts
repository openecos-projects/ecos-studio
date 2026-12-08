import type {
  ProjectQorMetricRecord,
  ProjectQorMetricBaselineComparison,
  ProjectQorCornerContext,
  ProjectQorTrendWorkspaceSummary,
  ProjectQorDelta,
  ProjectQorRegression,
} from './qorAnalysisTypes'
import { roundMetric } from './qorArtifactValues'

export function buildWorkspaceDeltas(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  baselineWorkspaceId: string | null,
): {
  regressions: ProjectQorRegression[]
  improvements: ProjectQorDelta[]
} {
  const baselineWorkspace = baselineWorkspaceId
    ? (workspaces.find((workspace) => workspace.workspaceId === baselineWorkspaceId) ??
      null)
    : null
  if (baselineWorkspace) {
    return buildExplicitBaselineDeltas(workspaces, baselineWorkspace)
  }

  const regressions: ProjectQorRegression[] = []
  const improvements: ProjectQorDelta[] = []
  const previousRecordsByMetric = new Map<string, ProjectQorMetricRecord>()
  const workspaceById = new Map(
    workspaces.map((workspace) => [workspace.workspaceId, workspace]),
  )
  const workspaceNamesById = new Map(
    workspaces.map((workspace) => [
      workspace.workspaceId,
      workspace.workspaceName || workspace.workspaceId,
    ]),
  )

  for (const workspace of workspaces) {
    const currentRecordsByMetric = new Map<string, ProjectQorMetricRecord>()
    for (const record of workspace.records) {
      if (record.value === null) continue
      currentRecordsByMetric.set(projectRecordKey(record), record)
    }

    for (const record of currentRecordsByMetric.values()) {
      const baseline = previousRecordsByMetric.get(projectRecordKey(record))
      const baselineWorkspace = baseline
        ? (workspaceById.get(baseline.workspaceId) ?? null)
        : null
      if (
        baseline?.value !== null &&
        baseline?.value !== undefined &&
        baselineWorkspace &&
        recordsAreComparable(workspace, baselineWorkspace, record)
      ) {
        const delta = buildDelta(
          record,
          baseline,
          workspace.workspaceName || workspace.workspaceId,
          workspaceNamesById.get(baseline.workspaceId) ?? baseline.workspaceId,
        )
        if (delta.state === 'improvement') {
          improvements.push(delta)
        } else if (delta.state === 'regression') {
          regressions.push({
            ...delta,
            message: regressionMessage(delta),
          })
        }
      }
    }

    for (const record of currentRecordsByMetric.values()) {
      previousRecordsByMetric.set(projectRecordKey(record), record)
    }
  }

  return {
    regressions: regressions.sort(compareDeltaMagnitude),
    improvements: improvements.sort(compareDeltaMagnitude),
  }
}

function buildExplicitBaselineDeltas(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  baselineWorkspace: ProjectQorTrendWorkspaceSummary,
): {
  regressions: ProjectQorRegression[]
  improvements: ProjectQorDelta[]
} {
  const regressions: ProjectQorRegression[] = []
  const improvements: ProjectQorDelta[] = []
  const baselineRecordsByMetric = recordsByMetric(baselineWorkspace.records)

  for (const workspace of workspaces) {
    if (workspace.workspaceId === baselineWorkspace.workspaceId) continue

    for (const record of recordsByMetric(workspace.records).values()) {
      const baseline = baselineRecordsByMetric.get(projectRecordKey(record))
      if (baseline?.value === null || baseline?.value === undefined) continue
      if (!recordsAreComparable(workspace, baselineWorkspace, record)) continue

      const delta = buildDelta(
        record,
        baseline,
        workspace.workspaceName || workspace.workspaceId,
        baselineWorkspace.workspaceName || baselineWorkspace.workspaceId,
      )
      if (delta.state === 'improvement') {
        improvements.push(delta)
      } else if (delta.state === 'regression') {
        regressions.push({
          ...delta,
          message: regressionMessage(delta),
        })
      }
    }
  }

  return {
    regressions: regressions.sort(compareDeltaMagnitude),
    improvements: improvements.sort(compareDeltaMagnitude),
  }
}

function recordsAreComparable(
  current: ProjectQorTrendWorkspaceSummary,
  baseline: ProjectQorTrendWorkspaceSummary,
  record: ProjectQorMetricRecord,
): boolean {
  if (record.step === 'RCX') {
    return (
      current.signoffReadiness.groups.some(
        (group) => group.step === 'RCX' && group.status === 'pass',
      ) &&
      baseline.signoffReadiness.groups.some(
        (group) => group.step === 'RCX' && group.status === 'pass',
      ) &&
      current.signoffComparison.rcxCornerFingerprint !== null &&
      current.signoffComparison.rcxCornerFingerprint ===
        baseline.signoffComparison.rcxCornerFingerprint
    )
  }
  if (record.step === 'STA') {
    return (
      current.timingConstraints.status === 'consistent' &&
      baseline.timingConstraints.status === 'consistent' &&
      current.timingConstraints.fingerprint !== null &&
      current.timingConstraints.fingerprint === baseline.timingConstraints.fingerprint &&
      current.signoffComparison.staPvtRcFingerprint !== null &&
      current.signoffComparison.staPvtRcFingerprint ===
        baseline.signoffComparison.staPvtRcFingerprint
    )
  }
  return true
}

function recordsByMetric(
  records: ProjectQorMetricRecord[],
): Map<string, ProjectQorMetricRecord> {
  const recordsByMetric = new Map<string, ProjectQorMetricRecord>()
  for (const record of records) {
    if (record.value === null) continue
    recordsByMetric.set(projectRecordKey(record), record)
  }
  return recordsByMetric
}

function recordsByComparisonKey(
  records: ProjectQorMetricRecord[],
): Map<string, ProjectQorMetricRecord> {
  const recordsByKey = new Map<string, ProjectQorMetricRecord>()
  for (const record of records) {
    if (record.value === null) continue
    recordsByKey.set(comparisonRecordKey(record), record)
  }
  return recordsByKey
}

function comparisonRecordKey(record: ProjectQorMetricRecord): string {
  return [record.step, projectRecordKey(record)].join('\u0000')
}

export function projectRecordKey(record: ProjectQorMetricRecord): string {
  return [
    record.metricName,
    record.scope,
    record.unit ?? '',
    record.corner ?? '',
    cornerContextIdentity(record.cornerContext),
  ].join('\u0000')
}

export function cornerContextIdentity(context: ProjectQorCornerContext | null): string {
  if (!context) return ''
  return [
    context.configuredRole ?? '',
    context.processCorner ?? '',
    context.voltageV ?? '',
    context.temperatureC ?? '',
    context.rcCorner ?? '',
  ].join('|')
}

export function annotateMetricComparisons(
  workspaces: ProjectQorTrendWorkspaceSummary[],
  baseline: ProjectQorTrendWorkspaceSummary | null,
): ProjectQorTrendWorkspaceSummary[] {
  const baselineRecords = baseline
    ? recordsByComparisonKey(baseline.comparisonRecords ?? baseline.records)
    : new Map<string, ProjectQorMetricRecord>()
  const leadingByKey = new Map<string, number>()
  const recordsByKey = new Map<string, ProjectQorMetricRecord[]>()
  for (const workspace of workspaces) {
    for (const record of workspace.comparisonRecords ?? workspace.records) {
      if (record.value === null) continue
      const key = comparisonRecordKey(record)
      const records = recordsByKey.get(key) ?? []
      records.push(record)
      recordsByKey.set(key, records)
    }
  }
  for (const [key, records] of recordsByKey) {
    const polarity = records[0]?.polarity
    const values = records
      .map((record) => record.value)
      .filter((value): value is number => value !== null)
    if (
      values.length < 2 ||
      new Set(values).size < 2 ||
      (polarity !== 'lower_is_better' && polarity !== 'higher_is_better')
    ) {
      continue
    }
    leadingByKey.set(
      key,
      polarity === 'lower_is_better' ? Math.min(...values) : Math.max(...values),
    )
  }

  const annotate = (
    record: ProjectQorMetricRecord,
    workspace: ProjectQorTrendWorkspaceSummary,
  ): ProjectQorMetricRecord => {
    const key = comparisonRecordKey(record)
    const baselineRecord = baselineRecords.get(key)
    let comparison: ProjectQorMetricBaselineComparison
    if (baseline && workspace.workspaceId === baseline.workspaceId) {
      comparison = {
        baselineValue: record.value,
        absoluteDelta: 0,
        relativeDeltaPct: 0,
        verdict: 'baseline',
      }
    } else if (
      !baselineRecord ||
      record.value === null ||
      baselineRecord.value === null
    ) {
      comparison = {
        baselineValue: baselineRecord?.value ?? null,
        absoluteDelta: null,
        relativeDeltaPct: null,
        verdict: 'not-comparable',
      }
    } else {
      const delta = buildDelta(
        record,
        baselineRecord,
        workspace.workspaceName,
        baseline?.workspaceName ?? '',
      )
      comparison = {
        baselineValue: delta.baselineValue,
        absoluteDelta: delta.absoluteDelta,
        relativeDeltaPct: delta.relativeDeltaPct,
        verdict:
          record.polarity === 'lower_is_better' || record.polarity === 'higher_is_better'
            ? delta.state === 'neutral'
              ? 'unchanged'
              : delta.state
            : 'not-comparable',
      }
    }
    return {
      ...record,
      baselineComparison: comparison,
      leads: leadingByKey.get(key) === record.value,
    }
  }

  return workspaces.map((workspace) => ({
    ...workspace,
    records: workspace.records.map((record) => annotate(record, workspace)),
    ...(workspace.comparisonRecords
      ? {
          comparisonRecords: workspace.comparisonRecords.map((record) =>
            annotate(record, workspace),
          ),
        }
      : {}),
  }))
}

function buildDelta(
  record: ProjectQorMetricRecord,
  baseline: ProjectQorMetricRecord,
  workspaceName: string,
  baselineWorkspaceName: string,
): ProjectQorDelta {
  const absoluteDelta = roundMetric((record.value ?? 0) - (baseline.value ?? 0))
  const baselineValue = baseline.value ?? 0
  const relativeDeltaPct =
    baselineValue === 0
      ? null
      : roundMetric((absoluteDelta / Math.abs(baselineValue)) * 100)

  return {
    workspaceId: record.workspaceId,
    workspaceName,
    baselineWorkspaceId: baseline.workspaceId,
    baselineWorkspaceName,
    metricName: record.metricName,
    displayName: record.displayName,
    currentValue: record.value ?? 0,
    baselineValue,
    absoluteDelta,
    relativeDeltaPct,
    state: deltaState(record, absoluteDelta),
  }
}

function deltaState(
  record: ProjectQorMetricRecord,
  absoluteDelta: number,
): ProjectQorDelta['state'] {
  if (record.polarity === 'trend_only' || absoluteDelta === 0) return 'neutral'
  if (record.polarity === 'lower_is_better') {
    return absoluteDelta < 0 ? 'improvement' : 'regression'
  }
  if (record.polarity === 'higher_is_better') {
    return absoluteDelta > 0 ? 'improvement' : 'regression'
  }
  return 'neutral'
}

function regressionMessage(delta: ProjectQorDelta): string {
  const unit = delta.relativeDeltaPct === null ? '' : ` (${delta.relativeDeltaPct}%)`
  return `${delta.displayName} regressed by ${delta.absoluteDelta}${unit}`
}

function compareDeltaMagnitude(left: ProjectQorDelta, right: ProjectQorDelta): number {
  return Math.abs(right.absoluteDelta) - Math.abs(left.absoluteDelta)
}
