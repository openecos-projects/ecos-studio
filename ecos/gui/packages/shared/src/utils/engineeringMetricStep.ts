import {
  flowStepRegistry,
  parseProjectManifestFlowStep,
  type ProjectManifestFlowStep,
} from './flowStepRegistry.ts'

/**
 * Producer `scope` values assigned by ECC `_metric_scope_and_roles`
 * (chipcompiler/tools/ecc/metrics.py), mirrored in the flow step registry:
 * the six pinned signoff/final scopes plus each step's lowercased name,
 * plus PlaceOpt step-qualified scopes.
 */
const METRIC_SCOPE_STEPS: ReadonlyMap<string, ProjectManifestFlowStep> = new Map([
  ...flowStepRegistry.flatMap((step) =>
    step.metricScopes.map((scope) => [scope, step.id] as const),
  ),
  ['placement_placeopt', 'Place'],
  ['cts_placeopt', 'CTS'],
  ['routing_placeopt', 'Route'],
  ['routing_placeopt_pre_dr', 'Route'],
  ['placeopt_pre_dr', 'Route'],
])

/** Canonical metric ids are namespaced by their emitting step. */
const METRIC_ID_PREFIX_STEPS: ReadonlyMap<string, ProjectManifestFlowStep> = new Map(
  flowStepRegistry.flatMap((step) =>
    step.metricIdPrefixes.map((prefix) => [prefix, step.id] as const),
  ),
)

const PLACEOPT_OWNER_STEPS: ReadonlySet<ProjectManifestFlowStep> = new Set([
  'Place',
  'CTS',
  'Route',
])

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function placeoptSourceStep(
  metric: Record<string, unknown>,
): ProjectManifestFlowStep | null {
  const source = metric.source
  if (
    source === null ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(source))
  ) {
    return null
  }
  const src = source as Record<string, unknown>
  if (text(src.kind) !== 'feature') return null
  const path = text(src.path).replace(/\\/g, '/')
  const featureMatch = /^feature\/([a-zA-Z0-9_-]+)\.step\.json$/i.exec(path)
  if (!featureMatch) return null
  const step = parseProjectManifestFlowStep(featureMatch[1]!)
  return step && PLACEOPT_OWNER_STEPS.has(step) ? step : null
}

/**
 * Step attribution for one flat Snapshot v6 metric record.
 *
 * ECC validates metric records per step and flattens them into the single
 * Snapshot `metrics` projection without a dedicated step field
 * (chipcompiler/engine/analysis.py `collect_workspace_projections`). The
 * owning step is still recoverable from fields the producer assigns per step,
 * checked here in order of authority:
 *
 * 1. `scope` — `_metric_scope_and_roles` pins six signoff/final scopes and
 *    PlaceOpt scopes (the map above) and otherwise uses the step name lowercased.
 * 2. `scope` with an `_execution` suffix — runtime records
 *    (`runtime_seconds`, `peak_memory_mb`) carry `{step}_execution`.
 * 3. PlaceOpt optimization attribution — `placeopt_optimization` /
 *    `placeopt_pre_dr` / `placeopt_*` metrics resolve their emitting step from
 *    `source.path` (`feature/<step>.step.json` or step directory) before falling
 *    back to `Route` (for `placeopt_pre_dr*`) or `Place`.
 * 4. generic `scope` parse — the producer-assigned scope is authoritative for
 *    records without a step-prefixed id (`die_area`, `instance_count`, ...),
 *    and db metrics such as `clock_count` are re-emitted at every step under
 *    that step's scope, so the scope outranks the id prefix.
 * 5. `id` prefix — canonical signoff ids are step-namespaced (`sta_*`,
 *    `route_*`, ...), which covers records with a non-step scope such as
 *    `workspace`.
 * 6. `analysis_group` with a `_metrics` suffix — the default group is
 *    `{step}_metrics`; named groups never reach this rule because their ids
 *    are step-prefixed.
 *
 * A record that matches none of these stays unattributed (`null`) rather than
 * guessing: it remains visible in flat metric lists but is excluded from
 * per-step comparison.
 */
export function engineeringSnapshotMetricStep(
  metric: Record<string, unknown>,
): ProjectManifestFlowStep | null {
  const scope = text(metric.scope)
  const id = text(metric.id)
  const group = text(metric.analysis_group)
  if (scope) {
    const mapped = METRIC_SCOPE_STEPS.get(scope)
    if (mapped) return mapped
    if (scope.endsWith('_execution')) {
      const step = parseProjectManifestFlowStep(scope.slice(0, -'_execution'.length))
      if (step) return step
    }
    if (scope === 'placeopt_optimization') {
      const fromSource = placeoptSourceStep(metric)
      if (fromSource) return fromSource
      return id.startsWith('placeopt_pre_dr_') ? 'Route' : 'Place'
    }
    const step = parseProjectManifestFlowStep(scope)
    if (step) return step
  }
  if (id.startsWith('placeopt_') || group === 'placeopt_optimization') {
    const fromSource = placeoptSourceStep(metric)
    if (fromSource) return fromSource
    return id.startsWith('placeopt_pre_dr_') ? 'Route' : 'Place'
  }
  const prefixed = METRIC_ID_PREFIX_STEPS.get(id.split('_', 1)[0] ?? '')
  if (prefixed) return prefixed
  if (group.endsWith('_metrics')) {
    return parseProjectManifestFlowStep(group.slice(0, -'_metrics'.length))
  }
  return null
}
