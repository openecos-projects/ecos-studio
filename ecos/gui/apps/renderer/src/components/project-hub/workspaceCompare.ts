import type {
  BackendProjectComparison,
  ProjectQorTrendWorkspaceSummary,
} from '@ecos-studio/shared'

export interface ParameterDiffRow {
  key: string
  valueA: unknown
  valueB: unknown
  changed: boolean
  selectable: boolean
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
