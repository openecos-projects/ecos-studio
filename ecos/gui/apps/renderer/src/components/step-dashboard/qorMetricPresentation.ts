import { formatLocale } from '@/i18n/messages'
import type {
  EccEngineeringMetric,
  WorkspacePhaseTable,
  WorkspaceStepDetail,
} from '@ecos-studio/shared'

export function staleStepEvidence(detail: WorkspaceStepDetail) {
  return detail.step.state === 'not-started' || detail.step.state === 'running'
    ? detail.staleEvidence
    : undefined
}

export function isPhaseResult(group: unknown) {
  return typeof group === 'string' && group.endsWith('_phase_results')
}

export function metricPriority(
  rating: { gate: boolean; score: boolean; trend: boolean },
  phaseResult = false,
) {
  if (rating?.gate) return 0
  if (phaseResult) return 1
  if (rating?.score) return 2
  return rating?.trend ? 3 : 4
}

export function metricEvidence(pointer: Record<string, unknown> | null, chinese = false) {
  if (
    !pointer ||
    typeof pointer.path !== 'string' ||
    typeof pointer.selector !== 'string'
  )
    return ''
  const source = pointer.path + '#' + pointer.selector
  if (pointer.selection !== 'legacy_max_iteration') return source
  return (
    source + (chinese ? '（根据迭代编号推断）' : ' (inferred from iteration numbers)')
  )
}

export function formatDashboardValue(
  value: number,
  unit: string,
  chinese = false,
): string {
  if (!Number.isFinite(value)) return '--'
  if (unit === 'bool' || unit === 'boolean') {
    if (value === 1) return chinese ? '是' : 'Yes'
    if (value === 0) return chinese ? '否' : 'No'
    return '--'
  }
  if (unit === 'count') return Math.round(value).toLocaleString(formatLocale())
  // Preserve nonzero measurements below the fixed precision of the display unit.
  function fixed(n: number, places: number) {
    const text = n.toFixed(places)
    return n !== 0 && Number(text) === 0 ? String(Number(n.toPrecision(6))) : text
  }
  if (unit === 'ratio') return fixed(value * 100, 2) + '%'
  if (unit === 'um2') unit = 'um^2'
  if (unit === 'um' && Math.abs(value) < 1000) return fixed(value, 2) + ' µm'
  if (unit === 'um') unit = 'µm'
  if (unit === 'percent') unit = '%'
  if (unit === 'ns') return fixed(value, 3) + ' ns'
  if (unit === 'MHz') return fixed(value, Number.isInteger(value) ? 0 : 3) + ' MHz'
  if (!unit)
    return Number.isInteger(value)
      ? value.toLocaleString(formatLocale())
      : fixed(value, 3)
  const symbol =
    unit === 'uW' ? 'µW' : unit === 'ohm' ? 'Ω' : unit === 'um^2' ? 'µm²' : unit
  const digits =
    unit === 'um^2' && Math.abs(value) >= 0.0001
      ? { maximumFractionDigits: 4 }
      : { maximumSignificantDigits: 6 }
  return value.toLocaleString(formatLocale(), digits) + ' ' + symbol
}

export interface StepMeasurements {
  status: 'loading' | 'ready' | 'partial' | 'error' | 'unavailable'
  metrics: EccEngineeringMetric[]
  tables: WorkspacePhaseTable[]
}

function priority(metric: EccEngineeringMetric) {
  return metricPriority(metric.rating, isPhaseResult(metric.analysis_group))
}

// Known legacy projections can point to exactly the same ECC field. Never
// merge independent counts, distinct corners, or conflicting observations.
const aliases = new Map([
  ['cts_target_unmet_count', 'cts_skew_target_unmet_count'],
  ['rcx_missing_corner_count', 'rcx_coverage_missing_count'],
  ['sta_corner_count', 'sta_coverage_available_count'],
  ['sta_expected_corner_count', 'sta_coverage_expected_count'],
  ['sta_missing_corner_count', 'sta_coverage_missing_count'],
])
function isAlias(metric: EccEngineeringMetric, metrics: EccEngineeringMetric[]) {
  const canonical = aliases.get(metric.id)
  if (!canonical || !metric.source?.path || !metric.source.selector) return false
  const corner = (name: string | null) =>
    name === 'all_configured_corners' ? null : name
  return metrics.some(
    (other) =>
      other.id === canonical &&
      other.value === metric.value &&
      other.unit === metric.unit &&
      corner(other.corner) === corner(metric.corner) &&
      other.source?.path === metric.source.path &&
      other.source.selector === metric.source.selector,
  )
}

export function stepMeasurements(
  {
    metrics,
    phaseTables,
  }: Pick<WorkspaceStepDetail['analysis'], 'metrics' | 'phaseTables'>,
  status: 'ready' | 'partial' = 'ready',
): StepMeasurements {
  const visible = metrics.filter(
    (m) => m.step_role !== 'hidden' && Number.isFinite(m.value),
  )
  return {
    status,
    metrics: visible
      .filter((metric) => !isAlias(metric, visible))
      .sort((a, b) => priority(a) - priority(b)),
    tables: phaseTables ?? [],
  }
}

export function measurementCount(data: StepMeasurements, chinese = false) {
  const count = data.metrics.length
  if (count || !data.tables.length) return String(count)
  const tables = data.tables.length
  if (chinese) return tables + ' 张表'
  return tables === 1 ? '1 table' : tables + ' tables'
}
