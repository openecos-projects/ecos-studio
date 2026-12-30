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

function comparableParameters(values: Record<string, unknown>) {
  const parameters = new Map<string, unknown>()
  for (const [key, value] of Object.entries(values)) {
    if (/(^|\.)_/.test(key) || /^core\.(?:area|size|bounding_box)(?:\.|$)/.test(key))
      continue
    // Prefer explicit workspace overrides to their on-disk aliases. ECC's
    // writable floorplan.core_util maps to core.utilitization in params.toml.
    const canonical = key
      .replace(/^(?:step_params\.placement\.|placement:)(?=place\.)/, '')
      .replace(/^core\.(?:utilization|utilitization)$/, 'floorplan.core_util')
    if (key === canonical || !parameters.has(canonical)) parameters.set(canonical, value)
  }
  return parameters
}

export function buildParameterDiff(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): ParameterDiffRow[] {
  const left = comparableParameters(a)
  const right = comparableParameters(b)
  return [...new Set([...left.keys(), ...right.keys()])].sort().map((key) => {
    const valueA = left.get(key)
    const valueB = right.get(key)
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
