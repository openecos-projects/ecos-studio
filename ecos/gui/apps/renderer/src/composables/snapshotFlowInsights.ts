import type {
  WorkspaceArtifactDescriptor,
  WorkspaceDrcInsights,
  WorkspaceFlowInsightsSummary,
  WorkspaceFlowSummary,
  WorkspaceOverviewCore,
  WorkspaceStaInsights,
} from '@ecos-studio/shared'
import {
  buildDrcRelatedMetrics,
  buildStepResourcesModel,
  canonicalStepKey,
  isStructuralJump,
  type DbTrendMetricRow,
  type DbTrendModel,
  type DrcLayerTypeMatrix,
  type DrcRelatedMetrics,
  type FlowInsightStep,
  type InstanceCompositionModel,
  type StaCriticalPathsModel,
  type StaCornerRowModel,
  type StaOverviewModel,
  type StepResourcesModel,
} from '@/components/flow-insights/flowInsightsData'

export interface FlowInsightsData {
  signature: string
  stepResources: StepResourcesModel | null
  dbTrends: DbTrendModel | null
  instanceComposition: {
    num: InstanceCompositionModel
    area: InstanceCompositionModel
  } | null
  drc: DrcLayerTypeMatrix | null
  drcRelated: DrcRelatedMetrics
  sta: StaOverviewModel | null
  staCriticalPaths: StaCriticalPathsModel | null
  timingArtifacts: WorkspaceArtifactDescriptor[]
  /**
   * Indexed sta_timing_issues artifact for lazy-loading the full timing issue
   * list (with stage detail) when the preview is only the bounded head.
   */
  timingIssuesArtifact: WorkspaceArtifactDescriptor | null
}

function trendRows(
  steps: WorkspaceFlowSummary['steps'],
  insights: WorkspaceFlowInsightsSummary,
): DbTrendMetricRow[] {
  return insights.trends.map((trend) => {
    const pointByStep = new Map(trend.points.map((point) => [point.stepId, point]))
    const points = steps.map((step) => pointByStep.get(step.stepId))
    return {
      id: trend.id,
      label: trend.name,
      unit: trend.unit,
      group: trend.id.includes('utilization') ? 'Utilization' : 'Area / Scale',
      polarity: trend.polarity,
      values: points.map((point) => point?.value ?? null),
      deltas: points.map((point) => point?.delta ?? null),
      deltaStates: points.map((point, index) => {
        if (point?.value == null) return 'missing'
        const previous = points[index - 1]?.value
        if (
          previous != null &&
          point.delta != null &&
          isStructuralJump(canonicalStepKey(steps[index].name), previous, point.delta)
        ) {
          return 'structural'
        }
        return point.verdict === 'not-comparable' || point.verdict === 'unchanged'
          ? 'neutral'
          : point.verdict
      }),
    }
  })
}

function composition(
  steps: WorkspaceFlowSummary['steps'],
  insights: WorkspaceFlowInsightsSummary,
  field: 'num' | 'area',
): InstanceCompositionModel {
  const definitions = [
    {
      id: 'logic',
      label: 'Logic',
      metricId: field === 'num' ? 'stdCellCount' : 'stdCellArea',
    },
    {
      id: 'clock',
      label: 'Clock',
      metricId: field === 'num' ? 'clockCount' : 'clockArea',
    },
    {
      id: 'macros',
      label: 'Macros',
      metricId: field === 'num' ? 'macroCount' : 'macroArea',
    },
    {
      id: 'iopads',
      label: 'I/O pads',
      metricId: field === 'num' ? 'ioPadCount' : 'ioPadArea',
    },
    {
      id: 'filler',
      label: 'Filler',
      metricId: field === 'num' ? 'fillerCount' : 'fillerArea',
    },
  ]
  return {
    field,
    classes: definitions.map((definition) => ({
      id: definition.id,
      label: definition.label,
      values: steps.map((step) => {
        const point = insights.composition.find(
          (candidate) => candidate.stepId === step.stepId,
        )
        return point?.[definition.metricId as keyof typeof point] as number | null
      }),
    })),
  }
}

export function drcSummaryFromSnapshot(
  drc: WorkspaceDrcInsights,
): DrcLayerTypeMatrix | null {
  if (drc.totalCount === null && !drc.hotspots.length) return null
  const layers = [...new Set(drc.hotspots.map((hotspot) => hotspot.layer))]
  const rules = [...new Set(drc.hotspots.map((hotspot) => hotspot.rule))]
  const value = (rule: string, layer: string): number =>
    drc.hotspots.find((hotspot) => hotspot.rule === rule && hotspot.layer === layer)
      ?.value ?? 0
  return {
    headers: ['Type', ...layers, 'total'],
    layerColumns: layers,
    totalColumn: 'total',
    types: rules.map((rule) => {
      const values = layers.map((layer) => value(rule, layer))
      const max = Math.max(...values, 0)
      return {
        name: rule,
        values,
        total: values.reduce((sum, amount) => sum + amount, 0),
        maxLayer: max > 0 ? (layers[values.indexOf(max)] ?? null) : null,
      }
    }),
    totalByLayer: layers.map((layer) =>
      rules.reduce((sum, rule) => sum + value(rule, layer), 0),
    ),
    totalCount: drc.totalCount,
    reportedCount: drc.reportedCount,
    truncated: drc.truncated,
  }
}

export function staOverviewFromSnapshot(
  sta: WorkspaceStaInsights | null,
): StaOverviewModel | null {
  if (!sta) return null
  const rows: StaCornerRowModel[] = sta.corners.map((corner) => {
    const setup = {
      wns: corner.setupWns,
      tns: corner.setupTns,
      nvp: corner.setupViolationCount,
      frequencyMhz: corner.frequencyMhz,
    }
    const hold = {
      wns: corner.holdWns,
      tns: corner.holdTns,
      nvp: corner.holdViolationCount,
    }
    const firstPath = sta.criticalPaths.find((path) => path.corner === corner.corner)
    return {
      corner: corner.corner,
      setup,
      hold,
      summary: { setup, hold },
      groups: {},
      firstPath: firstPath
        ? {
            corner: firstPath.corner,
            pathId: firstPath.issueId,
            analysisType: firstPath.analysisType,
            slackNs: firstPath.slackNs,
            startPoint: firstPath.startPoint,
            endPoint: firstPath.endPoint,
            stageCount: firstPath.stages.length,
            pathGroup: firstPath.pathGroup,
          }
        : null,
      missing: corner.availability === 'missing',
    }
  })
  return {
    corners: rows,
    pathGroups: [],
    selectedPathGroup: 'summary',
    worstSetup: sta.worstSetup,
    worstHold: sta.worstHold,
    frequencyMhz: sta.frequencyMhz,
    setupViolationCount: sta.setupViolationCount,
    holdViolationCount: sta.holdViolationCount,
    allCornersMet: sta.allCornersMet,
  }
}

export function staCriticalPathsFromSnapshot(
  sta: WorkspaceStaInsights | null,
): StaCriticalPathsModel | null {
  if (!sta?.criticalPaths.length) return null
  // The preview decides the bound; the GUI never re-slices to a tool-side
  // limit (timing_path_limit etc.) — it renders the projection verbatim and
  // carries its truncation truth.
  const paths = sta.criticalPaths.map((path) => ({
    id: path.issueId,
    corner: path.corner,
    analysisType: path.analysisType,
    slackNs: path.slackNs,
    stageCount: path.stages.length,
    stages: path.stages,
    startPoint: path.startPoint,
    endPoint: path.endPoint,
    pathGroup: path.pathGroup,
  }))
  return {
    setup: paths.filter((path) => path.analysisType === 'setup'),
    hold: paths.filter((path) => path.analysisType === 'hold'),
    issueCount: sta.criticalPathIssueCount,
    issuesTruncated: sta.criticalPathsTruncated,
  }
}

export function buildSnapshotFlowInsights(
  overview: WorkspaceOverviewCore | null | undefined,
): FlowInsightsData | null {
  const revision = overview?.revision
  const flow = overview?.flow
  const insights = overview?.flowInsights
  if (
    !revision ||
    (revision.status !== 'ready' && revision.status !== 'partial') ||
    !flow ||
    (flow.status !== 'ready' && flow.status !== 'partial') ||
    !insights ||
    (insights.status !== 'ready' && insights.status !== 'partial')
  ) {
    return null
  }
  const steps: FlowInsightStep[] = flow.data.steps.map((step) => ({
    directory: '',
    key: canonicalStepKey(step.name),
    name: step.name,
    peakMemoryMb: step.peakMemoryMb ?? null,
    runtimeSeconds: step.runtimeSeconds ?? null,
    state: step.state,
    successful: step.state === 'succeeded' || step.state === 'skipped',
    tool: step.toolId ?? '',
  }))
  const rows = trendRows(flow.data.steps, insights.data)
  const artifacts = overview.artifacts
  const artifactItems =
    artifacts?.status === 'ready' || artifacts?.status === 'partial'
      ? artifacts.data.items
      : []
  const qor = overview.qor
  const routeMetric = (id: string) =>
    qor?.status === 'ready' || qor?.status === 'partial'
      ? (qor.data.metrics.find(
          (metric) => metric.id === id && canonicalStepKey(metric.stepId) === 'Route',
        )?.value ?? null)
      : null
  return {
    signature: `${revision.data.workspaceId}:${revision.data.workspaceRevision}`,
    stepResources: buildStepResourcesModel(steps),
    dbTrends: rows.length ? { rows, steps } : null,
    instanceComposition: rows.length
      ? {
          num: composition(flow.data.steps, insights.data, 'num'),
          area: composition(flow.data.steps, insights.data, 'area'),
        }
      : null,
    drc: drcSummaryFromSnapshot(insights.data.drc),
    drcRelated: buildDrcRelatedMetrics({
      drcCount: insights.data.drc.totalCount,
      routeDrViolations: routeMetric('route_dr_total_violation_count'),
      routeLaOverflow: routeMetric('route_la_total_overflow'),
      drcStepName: flow.data.steps.find((step) => canonicalStepKey(step.name) === 'DRC')
        ?.name,
      routeStepName: flow.data.steps.find(
        (step) => canonicalStepKey(step.name) === 'Route',
      )?.name,
    }),
    sta: staOverviewFromSnapshot(insights.data.sta),
    staCriticalPaths: staCriticalPathsFromSnapshot(insights.data.sta),
    timingArtifacts: artifactItems.filter(
      (artifact) =>
        artifact.stepId?.toLowerCase() === 'sta' &&
        (artifact.kind === 'timing_summary' || artifact.kind === 'timing_paths'),
    ),
    timingIssuesArtifact:
      artifactItems.find(
        (artifact) =>
          artifact.kind === 'sta_timing_issues' && artifact.availability === 'available',
      ) ?? null,
  }
}
