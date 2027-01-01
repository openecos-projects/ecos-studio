import {
  eccFlowStepKey,
  engineeringSnapshotMetricStep,
  flowStepDefinition,
  parseProjectManifestFlowStep,
  type EccEngineeringMetric,
  type ReadSection,
  type WorkspaceCongestionStatistic,
  type WorkspaceDrcHotspot,
  type WorkspaceFlowInsightsSummary,
  type WorkspaceFlowSummary,
  type WorkspaceQorSummary,
  type WorkspaceStaTimingIssue,
} from '@ecos-studio/shared'
import {
  readIndexedStepJson,
  type WorkspaceArtifactReader,
} from './backendWorkspaceArtifact'
import { staInsights } from './engineering-analysis/staInsights'
import { violationTotal } from './engineering-analysis/violationTotals'
import type { ProjectEngineeringSnapshotReadResult } from './projectManagementReadService'

const TREND_METRIC_IDS = new Set([
  'instance_count',
  'instance_area',
  'net_count',
  'io_pin_count',
  'die_area',
  'core_area',
  'core_utilization',
  'die_utilization',
  'effective_std_cell_utilization',
  'core_physical_occupancy',
  'die_physical_occupancy',
  'macro_count',
  'macro_area',
  'std_cell_count',
  'std_cell_area',
  'clock_count',
  'clock_area',
  'io_pad_count',
  'io_pad_area',
  'route_wirelength',
  'route_via_count',
])

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringValue(value: Record<string, unknown> | null, key: string): string {
  const candidate = value?.[key]
  return typeof candidate === 'string' ? candidate : ''
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function canonicalStepId(value: string): string {
  const trimmed = value.trim()
  return parseProjectManifestFlowStep(trimmed) ?? trimmed
}

function metricValue(
  qor: WorkspaceQorSummary,
  stepId: string,
  metricId: string,
  corner?: string,
): number | null {
  return (
    qor.metrics.find(
      (metric) =>
        metric.id === metricId &&
        metric.stepId.toLowerCase() === canonicalStepId(stepId).toLowerCase() &&
        (corner === undefined || metric.corner === corner),
    )?.value ?? null
  )
}

// QoR aggregates Floor and Place. Database points need the emitting ECC substep.
function databaseStepKey(name: string): string {
  const id = parseProjectManifestFlowStep(name)
  const key = eccFlowStepKey(name)
  if (!id) return key
  const { eccNames } = flowStepDefinition(id)
  if (id !== 'Place' && eccNames.length === 1) return eccFlowStepKey(eccNames[0])
  // ECC publishes post_floorplan under the scope "floorplan".
  if (key === 'floorplan' || key === 'floor') return 'postfloorplan'
  if (key === 'macro' || key === 'macroplace') return 'macroplacement'
  return key === 'diffopt' ? 'diffsizing' : key
}

function databaseValues(metrics: ReadSection<EccEngineeringMetric[]>) {
  const values = new Map<string, Map<string, number>>()
  if (metrics.status === 'ready' || metrics.status === 'partial') {
    for (const metric of metrics.data) {
      if (!TREND_METRIC_IDS.has(metric.id)) continue
      const id = engineeringSnapshotMetricStep(metric)
      if (!id) continue
      const group = metric.analysis_group.replace(/_metrics$/, '')
      const source = [metric.scope, group].find(
        (name) => parseProjectManifestFlowStep(name) === id,
      )
      if (!source && flowStepDefinition(id).eccNames.length > 1) continue
      const key = databaseStepKey(source ?? id)
      const row = values.get(key) ?? new Map<string, number>()
      if (!row.has(metric.id)) row.set(metric.id, metric.value)
      values.set(key, row)
    }
  }
  return (name: string, metricId: string) =>
    values.get(databaseStepKey(name))?.get(metricId) ?? null
}

function trendVerdict(
  delta: number | null,
  polarity: WorkspaceQorSummary['metrics'][number]['polarity'],
): 'improvement' | 'regression' | 'unchanged' | 'not-comparable' {
  if (delta === null || polarity === 'trend_only' || polarity === 'target_range') {
    return 'not-comparable'
  }
  if (delta === 0) return 'unchanged'
  return (polarity === 'lower_is_better' ? delta < 0 : delta > 0)
    ? 'improvement'
    : 'regression'
}

function remainder(total: number | null, values: Array<number | null>): number | null {
  if (total === null || values.some((value) => value === null)) return null
  return Math.max(0, total - values.reduce<number>((sum, value) => sum + (value ?? 0), 0))
}

function drcBreakdown(
  snapshot: Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>,
): { hotspots: WorkspaceDrcHotspot[]; reportedCount: number; truncated: boolean } {
  // The hotspot preview is the bounded top-N projection across all steps; DRC
  // rule/layer entries carry scalar fields only. When the global preview is
  // truncated, the DRC subset shown here may be incomplete — the count of the
  // full per-rule breakdown stays behind the qor_hotspots artifact.
  const empty = { hotspots: [], reportedCount: 0, truncated: false }
  const preview = snapshot.sections.hotspotPreview
  if (preview.status !== 'ready' && preview.status !== 'partial') return empty
  const hotspots = preview.data.hotspots.flatMap((value) => {
    if (value.kind !== 'drc_rule_layer') return []
    const metricId = stringValue(value, 'metric_id')
    const parts = metricId.split(':')
    const rule = parts[1] ?? ''
    const layer = parts[2] ?? ''
    const amount = finiteNumber(value.value)
    if (!metricId || !rule || !layer || amount === null || amount < 0) return []
    return [
      {
        metricId,
        rule,
        layer,
        displayName: stringValue(value, 'display_name') || `${rule} · ${layer}`,
        value: amount,
        unit: stringValue(value, 'unit') || 'count',
      },
    ]
  })
  return {
    hotspots,
    reportedCount: hotspots.length,
    truncated: preview.data.hotspotsTruncated,
  }
}

function timingIssues(
  snapshot: Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>,
): {
  issues: WorkspaceStaTimingIssue[]
  issueCount: number | null
  truncated: boolean
} | null {
  // The timing preview is the bounded top-N projection: scalar fields only,
  // no stage lists (those load on demand from the timing artifact).
  const preview = snapshot.sections.timingPreview
  if (preview.status !== 'ready' && preview.status !== 'partial') return null
  const issues: WorkspaceStaTimingIssue[] = preview.data.issues.flatMap((issue) => {
    const issueId = stringValue(issue, 'issue_id')
    const corner = stringValue(issue, 'corner')
    const analysisType = stringValue(issue, 'analysis_type')
    const slackNs = finiteNumber(issue.slack_ns)
    if (
      !issueId ||
      !corner ||
      (analysisType !== 'setup' && analysisType !== 'hold') ||
      slackNs === null
    ) {
      return []
    }
    return [
      {
        issueId,
        corner,
        analysisType,
        slackNs,
        startPoint: stringValue(issue, 'start_point'),
        endPoint: stringValue(issue, 'end_point'),
        pathGroup: stringValue(issue, 'path_group'),
        stages: [],
      },
    ]
  })
  const raw = preview.data.issues.length
  const total = violationTotal({
    reported: [preview.data.issueCount],
    previewLength: raw,
    truncated: preview.data.issuesTruncated,
  })
  return {
    issues,
    issueCount: total,
    truncated:
      preview.data.issuesTruncated || raw > issues.length || (total ?? 0) > issues.length,
  }
}

interface TimingCorners {
  missing: string[]
  available: string[]
}

/** The timing preview omits coverage, including corners with no timing paths. */
export async function readTimingCorners(
  snapshot: ProjectEngineeringSnapshotReadResult | null,
  workspaceRoot: string,
  reader: WorkspaceArtifactReader | undefined,
): Promise<TimingCorners> {
  const empty: TimingCorners = { missing: [], available: [] }
  if (!snapshot?.ok) return empty
  const flow = snapshot.sections.flow
  const steps =
    flow.status === 'ready' || flow.status === 'partial' ? record(flow.data)?.steps : null
  if (
    !Array.isArray(steps) ||
    !steps.some((value) => {
      const step = record(value)
      return (
        stringValue(step, 'name').toLowerCase() === 'sta' &&
        stringValue(step, 'state').toLowerCase() === 'success'
      )
    })
  )
    return empty
  const timing = await readIndexedStepJson(
    snapshot,
    workspaceRoot,
    'STA',
    'sta_timing_issues',
    reader,
  )
  if (timing?.schema_version !== 1) return empty
  // Snapshot scalar metrics carry only their individual worst-corner labels.
  // Reuse the verified artifact index for all other names, never its paths.
  const missing = Array.isArray(timing.missing_corners)
    ? timing.missing_corners.filter(
        (corner): corner is string => typeof corner === 'string' && !!corner.trim(),
      )
    : []
  const available = Array.isArray(timing.artifact_paths)
    ? timing.artifact_paths
        .map((item) => stringValue(record(item), 'corner'))
        .filter((corner) => !!corner.trim())
    : []
  return { missing, available }
}

function congestionStatistics(qor: WorkspaceQorSummary): WorkspaceCongestionStatistic[] {
  const rows: WorkspaceCongestionStatistic[] = []
  for (const [mapKind, maxId, totalId] of [
    ['egr', 'place_congestion_egr_overflow_max', 'place_congestion_egr_overflow_total'],
    ['rudy', 'place_rudy_utilization_max', ''],
    ['lut_rudy', 'place_lutrudy_utilization_max', ''],
  ] as const) {
    const max = metricValue(qor, 'Place', maxId)
    const total = totalId ? metricValue(qor, 'Place', totalId) : null
    if (max !== null || total !== null)
      rows.push({
        stepId: 'Place',
        mapKind,
        direction: 'union',
        max,
        total,
        hotspotCount: null,
      })
  }
  return rows
}

export function flowInsightsSection(
  snapshot: ProjectEngineeringSnapshotReadResult | null,
  flow: ReadSection<WorkspaceFlowSummary>,
  qor: ReadSection<WorkspaceQorSummary>,
  corners: TimingCorners,
): ReadSection<WorkspaceFlowInsightsSummary> {
  if (
    !snapshot?.ok ||
    (flow.status !== 'ready' && flow.status !== 'partial') ||
    (qor.status !== 'ready' && qor.status !== 'partial')
  ) {
    return {
      status: 'unavailable',
      issues: [{ code: 'WORKSPACE_FLOW_INSIGHTS_UNAVAILABLE' }],
    }
  }
  const definitions = new Map<string, WorkspaceQorSummary['metrics'][number]>()
  for (const metric of qor.data.metrics) {
    if (TREND_METRIC_IDS.has(metric.id) && !definitions.has(metric.id)) {
      definitions.set(metric.id, metric)
    }
  }
  const databaseValue = databaseValues(snapshot.sections.metrics)
  const trends = [...definitions.values()].map((definition) => {
    let previous: number | null = null
    return {
      id: definition.id,
      name: definition.name,
      unit: definition.unit ?? '',
      polarity: definition.polarity,
      points: flow.data.steps.map((step) => {
        const value = databaseValue(step.name, definition.id)
        const delta = value === null || previous === null ? null : value - previous
        if (value !== null) previous = value
        return {
          stepId: step.stepId,
          value,
          delta,
          verdict: trendVerdict(delta, definition.polarity),
        }
      }),
    }
  })
  const timing = timingIssues(snapshot)
  const drc = drcBreakdown(snapshot)
  return {
    status: 'ready',
    data: {
      trends,
      composition: flow.data.steps.map((step) => {
        const totalCount = databaseValue(step.name, 'instance_count')
        const totalArea = databaseValue(step.name, 'instance_area')
        const stdCellCount = databaseValue(step.name, 'std_cell_count')
        const stdCellArea = databaseValue(step.name, 'std_cell_area')
        const clockCount = databaseValue(step.name, 'clock_count')
        const clockArea = databaseValue(step.name, 'clock_area')
        const macroCount = databaseValue(step.name, 'macro_count')
        const macroArea = databaseValue(step.name, 'macro_area')
        const ioPadCount = databaseValue(step.name, 'io_pad_count')
        const ioPadArea = databaseValue(step.name, 'io_pad_area')
        return {
          stepId: step.stepId,
          stdCellCount,
          stdCellArea,
          clockCount,
          clockArea,
          macroCount,
          macroArea,
          ioPadCount,
          ioPadArea,
          fillerCount: remainder(totalCount, [
            stdCellCount,
            clockCount,
            macroCount,
            ioPadCount,
          ]),
          fillerArea: remainder(totalArea, [
            stdCellArea,
            clockArea,
            macroArea,
            ioPadArea,
          ]),
        }
      }),
      congestion: congestionStatistics(qor.data),
      drc: {
        totalCount: metricValue(qor.data, 'DRC', 'drc_count'),
        ...drc,
      },
      sta: staInsights(qor.data.metrics, timing, corners.missing, corners.available),
    },
    issues: [],
  }
}
