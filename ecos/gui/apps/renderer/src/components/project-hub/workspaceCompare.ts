import type {
  BackendProjectComparison,
  ProjectQorTrendWorkspaceSummary,
} from '@ecos-studio/shared'
import {
  extractSpecMetricsFromComparison,
  finiteMetric,
  specCriteria,
  type SpecActualMetrics,
} from './specContract'

export type ComparisonVerdict =
  | 'improvement'
  | 'regression'
  | 'unchanged'
  | 'not-comparable'

export interface ParameterDiffRow {
  key: string
  valueA: unknown
  valueB: unknown
  changed: boolean
  selectable: boolean
}

export function buildPpaDeltas(a: SpecActualMetrics, b: SpecActualMetrics) {
  return specCriteria.map(({ id, label, unit, metric, direction }) => {
    const valueA = finiteMetric(a[metric]) ? a[metric] : null
    const valueB = finiteMetric(b[metric]) ? b[metric] : null
    const delta = valueA == null || valueB == null ? null : valueB - valueA
    const verdict: ComparisonVerdict =
      delta === null
        ? 'not-comparable'
        : Math.abs(delta) < 1e-9
          ? 'unchanged'
          : delta * direction > 0
            ? 'improvement'
            : 'regression'
    return {
      id,
      label,
      unit,
      valueA,
      valueB,
      delta,
      verdict,
      relativePct: delta !== null && valueA ? (delta / Math.abs(valueA)) * 100 : null,
    }
  })
}

export const parameterKeyPattern = /^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)+$/

function stableValue(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  )
}

export function buildParameterDiff(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): ParameterDiffRow[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((key) => {
    const valueA = Object.prototype.hasOwnProperty.call(a, key) ? a[key] : undefined
    const valueB = Object.prototype.hasOwnProperty.call(b, key) ? b[key] : undefined
    const changed = stableValue(valueA) !== stableValue(valueB)
    return {
      key,
      valueA,
      valueB,
      changed,
      selectable: changed && valueB !== undefined && parameterKeyPattern.test(key),
    }
  })
}

export function selectedParameterSets(
  rows: readonly ParameterDiffRow[],
  selected: readonly string[],
): string[] {
  return rows
    .filter(({ key, selectable }) => selectable && selected.includes(key))
    .map(({ key, valueB }) => `${key}=${JSON.stringify(valueB)}`)
}

export function comparisonWorkspaces(
  comparison?: BackendProjectComparison | null,
): ProjectQorTrendWorkspaceSummary[] {
  return comparison?.trend && 'data' in comparison.trend
    ? (comparison.trend.data?.workspaces ?? [])
    : []
}

type RadarWorkspace = Pick<
  ProjectQorTrendWorkspaceSummary,
  'workspaceId' | 'records' | 'comparisonRecords'
> & {
  qorSnapshotExtension?: { qphys: Record<string, { value: number | null }> }
}

export function buildQorRadar(workspaces: readonly RadarWorkspace[]) {
  const axes = ['timing', 'area', 'power', 'drc', 'robustness'] as const
  const series = workspaces.map((workspace) => {
    const drc = extractSpecMetricsFromComparison(workspace).drcCount
    const qphys = workspace.qorSnapshotExtension?.qphys
    return {
      name: workspace.workspaceId,
      value: axes.map((axis) => {
        const score =
          axis === 'drc'
            ? finiteMetric(drc) && drc >= 0
              ? drc === 0
                ? 100
                : 100 / (1 + drc)
              : null
            : qphys?.[axis]?.value
        return finiteMetric(score) ? Math.max(0, Math.min(100, score)) : null
      }),
    }
  })
  // Use identical observed axes for every polygon. Missing data must not look like a zero score.
  const available = axes
    .map((axis, index) => ({ axis, index }))
    .filter(({ index }) => series.every(({ value }) => value[index] != null))
  return {
    indicators: available.map(({ axis }) => ({ name: axis, max: 100 })),
    series: series.map(({ name, value }) => ({
      name,
      value: available.map(({ index }) => value[index]!),
    })),
  }
}

export function paretoWorkspaceIds(
  rows: readonly { id: string; metrics: SpecActualMetrics }[],
): Set<string> {
  return new Set(
    rows
      .filter(
        (candidate) =>
          !rows.some((other) => {
            if (other === candidate) return false
            const deltas = buildPpaDeltas(candidate.metrics, other.metrics)
            const comparable = deltas.filter(
              ({ verdict }) => verdict !== 'not-comparable',
            )
            const sameCoverage = deltas.every(
              ({ valueA, valueB }) => (valueA === null) === (valueB === null),
            )
            return (
              sameCoverage &&
              comparable.some(({ verdict }) => verdict === 'improvement') &&
              !comparable.some(({ verdict }) => verdict === 'regression')
            )
          }),
      )
      .filter(({ metrics }) =>
        specCriteria.some(({ metric }) => finiteMetric(metrics[metric])),
      )
      .map(({ id }) => id),
  )
}
