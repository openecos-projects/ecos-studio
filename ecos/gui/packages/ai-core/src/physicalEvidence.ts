import { normalizeAutopilotStepToken } from './flowSteps.js'
/** Planning policy for new ICS55 v2 designs. Existing and fixed outlines take precedence. */
export const ICS55_DEFAULT_CORE_UTIL = 0.45
export const ICS55_AUTO_CORE_UTIL_FLOOR = 0.4
export const ICS55_CORE_UTIL_STEP = 0.05

export interface RoutingEvidence {
  drcCount?: number | null
  routeLaTotalOverflow?: number | null
  routeDrTotalViolationCount?: number | null
  fixedOutline?: boolean
}

export function isConfirmedCongestion(metrics?: RoutingEvidence | null): boolean {
  const drc = metrics?.drcCount
  if (drc == null || !Number.isSafeInteger(drc) || drc <= 1) return false
  // DR can count the same short or spacing violation as final DRC. Only routing
  // layer-assignment overflow is independent of the rule tally.
  const la = metrics?.routeLaTotalOverflow
  return la != null && Number.isFinite(la) && la > 0
}

export function nextCoreUtilForCongestion(
  current: number | null | undefined,
  metrics?: RoutingEvidence | null,
  fixedOutline = false,
): number | null {
  if (fixedOutline || metrics?.fixedOutline || !isConfirmedCongestion(metrics))
    return null
  return boundedCoreUtilStep(current)
}

/** Also used for manual recovery of a measured placement capacity failure. */
export function boundedCoreUtilStep(current?: number | null): number | null {
  if (current == null || !Number.isFinite(current) || current > 1) return null
  // Never jump multiple steps, even for high-severity events or later trial rounds.
  const next = Number((current - ICS55_CORE_UTIL_STEP).toFixed(12))
  return next >= ICS55_AUTO_CORE_UTIL_FLOOR ? next : null
}

export {
  isUnsupportedTuningKey,
  supportsTuningProposal,
  createTuningParameterFilter,
  resolveTuningParameter,
} from './tuningSupport.js'

interface Reading {
  scope?: string
  id: string
  value: unknown
  unit?: unknown
}

const routeScopes = ['final_route', 'routing']
const floorplanScopes = ['post_floorplan', 'floorplan']
const utilizationScopes = [
  routeScopes,
  ['timing_optimization'],
  ['legalization'],
  ['cts'],
  ['diff_sizing', 'diff_opt'],
  ['placement'],
  ['preplace'],
  floorplanScopes,
  ['macro_placement'],
  ['pre_floorplan'],
]

const legacyUtilizationIds = [
  'std_cell_utilization',
  'final_std_util',
  'final_utilization',
  'F_AREA_STD_UTIL',
]

function readingValue(row: Reading, ratio: boolean): number | null {
  const { value, unit } = row
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const unspecified = unit == null || unit === ''
  if (!ratio)
    return (unspecified || unit === 'count') && Number.isSafeInteger(value) ? value : null
  if (unit === '%' || unit === 'percent') return value / 100
  if (unit === 'ratio') return value
  if (!unspecified) return null
  if (value <= 1) return value
  // Only legacy fields were exported as percentages without a unit.
  return legacyUtilizationIds.includes(row.id) && value <= 100 ? value / 100 : null
}

/**
 * Prefer the latest measured implementation stage. Once present, conflicting or
 * invalid records at this stage preclude fallback to an older or derived estimate.
 * Exclude filler and signoff repetitions of the same physical design.
 */
export function readPpaPhysicalMetrics(readings: readonly Reading[]) {
  const normalized = readings.map((row) => ({
    ...row,
    scope: normalizeAutopilotStepToken(row.scope),
  }))
  function at(ids: string[], checkpoints: string[][], ratio = false) {
    const candidates = normalized.filter((row) => ids.includes(row.id))
    for (const aliases of checkpoints) {
      const group = candidates.filter((row) => aliases.includes(row.scope ?? ''))
      if (!group.length) continue
      const values = new Set(group.map((row) => readingValue(row, ratio)))
      const [value] = values
      if (values.size !== 1 || value == null) return null
      const scope = aliases.find((alias) => group.some((row) => row.scope === alias))
      return { value, scope: scope || null }
    }
    return undefined
  }
  const measured = at(['effective_std_cell_utilization'], utilizationScopes, true)
  const std =
    measured === undefined
      ? at(legacyUtilizationIds, [...utilizationScopes, ['']], true)
      : measured
  const core = at(
    ['core_utilization'],
    [['pre_floorplan'], floorplanScopes, [''], routeScopes, ['cts'], ['placement']],
    true,
  )
  return {
    coreUtilization: core?.value ?? null,
    stdCellUtilization: std?.value ?? null,
    stdCellUtilizationStage: std?.scope ?? null,
    routeLaTotalOverflow: at(['route_la_total_overflow'], [routeScopes])?.value ?? null,
    routeDrTotalViolationCount:
      at(['route_dr_total_violation_count'], [routeScopes])?.value ?? null,
  }
}
