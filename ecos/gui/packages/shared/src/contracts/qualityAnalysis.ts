/** Versioned, read-only output of "ecc report quality". Both clients consume
 * the same ECC findings and eligibility decisions, without scoring locally. */
import {
  QUALITY_ANALYSIS_LIMITS,
  byMetric,
  choice,
  count,
  finite,
  flag,
  invalid,
  list,
  maybeNumber,
  maybeText,
  plain,
  project,
  strings,
  text,
  withinBytes,
  workspaceId,
  version,
} from './qualityAnalysis/fields.ts'
import { comparison, history, parameters, states } from './qualityAnalysis/experiments.ts'
import type { QualityAnalysisRequest } from './qualityAnalysis/request.ts'
import { evidence, timing } from './qualityAnalysis/measurements.ts'
import { consistentTuning, matchesTuningQuery, tuning } from './qualityAnalysis/tuning.ts'

export {
  QUALITY_ANALYSIS_LIMITS,
  QualityAnalysisError,
} from './qualityAnalysis/fields.ts'
export {
  parseQualityAnalysisRequest,
  qualityAnalysisArgs,
  type QualityAnalysisConstraint,
  type QualityAnalysisRequest,
} from './qualityAnalysis/request.ts'

export function parseQualityWorkspaceId(value: unknown): string {
  return workspaceId(value, 'workspaceId')
}

const scope = project({
  startStep: maybeText,
  endStep: maybeText,
  requestedSteps: strings,
  skippedSteps: strings,
  completedSteps: strings,
  blockedSteps: strings,
  failedStep: maybeText,
  failureKind: maybeText,
  fullFlow: flag,
  source: text,
})

const finding = project({
  id: text,
  step: maybeText,
  code: text,
  severity: choice('blocker', 'warning', 'review'),
  gate: maybeText,
  metric: maybeText,
  value: maybeNumber,
  unit: text,
  operator: maybeText,
  threshold: maybeNumber,
  source: text,
  affectedSteps: strings,
  action: text,
  relatedKeys: strings,
})

const readReport = project(
  {
    schemaVersion: (value: unknown): 1 =>
      value === 1 ? value : invalid('schemaVersion'),
    workspaceId,
    workspaceRevision: count,
    analysisVersion: version,
    scope,
    states,
    findings: list(finding),
    metrics: byMetric(finite),
    timing,
    evidence,
    parameters,
    comparison,
    history,
    issues: list(project({ code: text, step: maybeText, source: text })),
  },
  { tuning },
)

export type QualityAnalysisReport = ReturnType<typeof readReport>

const failure = choice(
  'unsupported',
  'stale',
  'unavailable',
  'invalid',
  'timeout',
  'busy',
)
export type QualityAnalysisResult =
  | { ok: true; report: QualityAnalysisReport }
  | { ok: false; error: ReturnType<typeof failure> }

export function parseQualityAnalysisReport(value: unknown): QualityAnalysisReport {
  const report = readReport(value)
  if (!consistentTuning(report)) return invalid('tuning')
  withinBytes(JSON.stringify(report), QUALITY_ANALYSIS_LIMITS.reportBytes, 'report')
  return report
}

export function parseQualityAnalysisResult(value: unknown): QualityAnalysisResult {
  const result = plain(value)
  if (result.ok === true)
    return { ok: true, report: parseQualityAnalysisReport(result.report) }
  if (result.ok === false) return { ok: false, error: failure(result.error, 'error') }
  return invalid('ok')
}

/** Decode the single ECC result after bounding stdout and parsing JSON.
 * Do not expose diagnostic detail, CLI messages or paths to the renderer. */
export function parseQualityAnalysisCli(value: unknown): QualityAnalysisResult {
  if (!Array.isArray(value) || value.length !== 1) return invalid('cli')
  const entry = plain(value[0], 'cli')
  if ('error' in entry) {
    if ('quality' in entry) return invalid('cli')
    if (entry.error === 'QUALITY_STALE') return { ok: false, error: 'stale' }
    if (entry.error === 'QUALITY_INVALID') return { ok: false, error: 'invalid' }
    if (entry.error === 'QUALITY_UNAVAILABLE') return { ok: false, error: 'unavailable' }
    return invalid('error')
  }
  if (entry.report !== 'quality') return invalid('cli')
  return { ok: true, report: parseQualityAnalysisReport(entry.quality) }
}

/** Bind the returned evaluation to the authorized, active manifest entries.
 * Callers remain responsible for filesystem authorization and process lifetime. */
export function validateQualitySelection(
  report: QualityAnalysisReport,
  workspaceId: string,
  query: QualityAnalysisRequest,
  registered: ReadonlySet<string>,
): 'stale' | 'invalid' | null {
  if (
    !consistentTuning(report) ||
    !matchesTuningQuery(report, query) ||
    report.workspaceId !== workspaceId ||
    query.compare === workspaceId ||
    report.comparison.baselineId !== (query.compare ?? null)
  )
    return 'invalid'
  if (
    query.expectedRevision !== undefined &&
    report.workspaceRevision !== query.expectedRevision
  ) {
    return 'stale'
  }
  const sampled = new Set<string>()
  for (const row of report.history.workspaces) {
    if (
      !registered.has(row.workspaceId) ||
      sampled.has(row.workspaceId) ||
      (row.match === 'current') !== (row.workspaceId === workspaceId) ||
      (row.sourceWorkspaceId !== null && !registered.has(row.sourceWorkspaceId))
    )
      return 'invalid'
    if (
      row.workspaceId === workspaceId &&
      row.workspaceRevision !== report.workspaceRevision
    ) {
      return 'stale'
    }
    sampled.add(row.workspaceId)
  }
  const outsideWindow = (step: { sourceIds: string[] }) =>
    step.sourceIds.some((id) => !sampled.has(id))
  const limit = query.historyLimit ?? QUALITY_ANALYSIS_LIMITS.historyLimit
  if (
    sampled.size > limit + 1 + (query.compare ? 1 : 0) ||
    sampled.size !== report.history.sampled ||
    sampled.size + report.history.skipped > report.history.total ||
    !sampled.has(workspaceId) ||
    (query.compare && !sampled.has(query.compare)) ||
    report.history.steps.some(outsideWindow) ||
    report.parameters.preview.cost.estimates?.some(outsideWindow) ||
    report.comparison.points.some((row) => !sampled.has(row.workspaceId)) ||
    report.comparison.experiments.some((row) => !sampled.has(row.workspaceId))
  )
    return 'invalid'
  return null
}
