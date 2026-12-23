import type {
  MetricValue,
  WorkspaceStaInsights,
  WorkspaceStaTimingIssue,
} from '@ecos-studio/shared'
import { fields, finite, label } from './values'
import { validatedCount } from './violationTotals'

/** The ECC aggregate is a scope marker, not another physical corner. */
const allCorners = 'all_configured_corners'

function staCoverage(metrics: MetricValue[], missing: Set<string>) {
  let incomplete = missing.size > 0
  function count(...ids: string[]) {
    const counts = metrics
      .filter((metric) => ids.includes(metric.id))
      .map((metric) => validatedCount(metric.value))
    if (counts.some((value) => value === null || value !== counts[0])) incomplete = true
    return counts[0] ?? null
  }
  const expected = count('sta_expected_corner_count', 'sta_coverage_expected_count')
  const available = count('sta_corner_count', 'sta_coverage_available_count')
  const absent = count('sta_missing_corner_count', 'sta_coverage_missing_count')
  const invalid = count('sta_coverage_unparseable_count')
  return {
    expected,
    observed: available,
    verified:
      expected !== null &&
      expected === available &&
      expected > 0 &&
      absent === 0 &&
      invalid === 0,
    incomplete:
      incomplete ||
      expected === 0 ||
      available === 0 ||
      (absent ?? 0) > 0 ||
      (invalid ?? 0) > 0 ||
      (expected !== null && available !== null && expected !== available),
  }
}

export function staInsights(
  metrics: MetricValue[],
  timing: {
    issues: WorkspaceStaTimingIssue[]
    issueCount: number | null
    truncated: boolean
  } | null,
  missingCorners: string[],
  availableCorners: string[] = [],
): WorkspaceStaInsights | null {
  const issues = timing?.issues ?? []
  const sta = metrics.filter((metric) => metric.stepId === 'STA')
  const missing = new Set(missingCorners)
  const available = new Set(availableCorners)
  const labels = new Set([
    ...available,
    ...sta.flatMap((m) => m.corner ?? []),
    ...missing,
  ])
  labels.delete(allCorners)
  if (
    !labels.size &&
    !issues.length &&
    !timing?.issueCount &&
    !timing?.truncated &&
    !sta.some((m) => m.corner === allCorners)
  )
    return null
  const byCorner = new Map<string, Map<string, MetricValue>>()
  const duplicates = new Set<string>()
  for (const metric of sta) {
    if (!metric.corner) continue
    const values = byCorner.get(metric.corner) ?? new Map<string, MetricValue>()
    if (values.has(metric.id)) duplicates.add(metric.id)
    values.set(metric.id, metric)
    byCorner.set(metric.corner, values)
  }
  const corners = [...labels].map((corner) => {
    const values = byCorner.get(corner)
    const context = fields(values?.values().next().value?.cornerContext)
    const value = (id: string) => finite(values?.get(id)?.value)
    return {
      corner,
      role: label(context.configured_role) ?? '',
      process: label(context.process_corner) ?? '',
      voltageV: finite(context.voltage_v),
      temperatureC: finite(context.temperature_c),
      rcCorner: label(context.rc_corner) ?? '',
      availability: missing.has(corner) ? 'missing' : 'available',
      setupWns: value('sta_setup_wns'),
      setupTns: value('sta_setup_tns'),
      setupViolationCount: validatedCount(value('sta_setup_violation_count')),
      frequencyMhz: value('sta_frequency_mhz'),
      holdWns: value('sta_hold_wns'),
      holdTns: value('sta_hold_tns'),
      holdViolationCount: validatedCount(value('sta_hold_violation_count')),
    }
  })
  const worst = (key: 'setupWns' | 'holdWns') =>
    corners
      .flatMap(({ corner, [key]: wns }) => (wns === null ? [] : [{ corner, wns }]))
      .sort((a, b) => a.wns - b.wns)[0] ?? null
  const worstSetup = worst('setupWns')
  const worstHold = worst('holdWns')
  const coverage = staCoverage(sta, missing)
  const declared = coverage.expected ?? coverage.observed
  const inconsistent =
    coverage.incomplete ||
    available.size !== availableCorners.length ||
    (declared !== null && corners.length > declared) ||
    (available.size > 0 && declared !== null && available.size !== declared)
  const completeRows =
    corners.length > 0 && (declared === null || declared === corners.length)
  const aggregate = (id: string) =>
    validatedCount(byCorner.get(allCorners)?.get(id)?.value)
  const setup = aggregate('sta_setup_violation_count')
  const hold = aggregate('sta_hold_violation_count')
  const total = (
    key: 'setupViolationCount' | 'holdViolationCount',
    reported: number | null,
    metricId: string,
  ) => {
    if (inconsistent || duplicates.has(metricId)) return null
    if (
      sta.some(
        (metric) => metric.id === metricId && validatedCount(metric.value) === null,
      )
    )
      return null
    const partial = corners.reduce((n, corner) => n + (corner[key] ?? 0), 0)
    if (reported !== null && reported < partial) return null
    const sum =
      completeRows && corners.every((corner) => corner[key] !== null) ? partial : null
    if (sum !== null && reported !== null && sum !== reported) return null
    return reported ?? sum
  }
  const setupViolationCount = total(
    'setupViolationCount',
    setup,
    'sta_setup_violation_count',
  )
  const holdViolationCount = total('holdViolationCount', hold, 'sta_hold_violation_count')
  // A violation can survive as an unrounded path or NVP even when WNS rounds to 0.
  const violated =
    issues.some((path) => path.slackNs < 0) ||
    sta.some(({ id, value }) => {
      if (id === 'sta_setup_violation_count' || id === 'sta_hold_violation_count')
        return (validatedCount(value) ?? 0) > 0
      return /^(?:sta_setup|sta_hold)_(?:wns|tns)$/.test(id) && (finite(value) ?? 0) < 0
    })
  // Committed metrics may identify a different worst corner for each value.
  const perCorner =
    completeRows &&
    corners.every(
      (c) =>
        c.setupWns !== null &&
        c.holdWns !== null &&
        c.setupTns !== null &&
        c.holdTns !== null,
    )
  const aggregateComplete =
    coverage.verified &&
    setup !== null &&
    hold !== null &&
    worstSetup &&
    worstHold &&
    corners.some((c) => c.setupTns !== null) &&
    corners.some((c) => c.holdTns !== null)
  const complete =
    !inconsistent &&
    coverage.expected !== null &&
    duplicates.size === 0 &&
    (perCorner || aggregateComplete) &&
    setupViolationCount === 0 &&
    holdViolationCount === 0
  return {
    corners,
    criticalPaths: issues,
    criticalPathIssueCount: timing?.issueCount ?? null,
    criticalPathsTruncated: timing?.truncated ?? false,
    worstSetup,
    worstHold,
    frequencyMhz: corners.find((c) => c.frequencyMhz !== null)?.frequencyMhz ?? null,
    setupViolationCount,
    holdViolationCount,
    allCornersMet: violated ? false : complete ? true : null,
  }
}
