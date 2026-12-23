/** The arbitration record carries evidence and a possible preview only. No
 * command strings, paths, logs or raw engine objects belong in the client. */
import {
  choice,
  count,
  digest,
  invalid,
  list,
  nullable,
  parameterKey,
  project,
  scalar,
  text,
  workspaceId,
  type Decoder,
} from './fields.ts'
import type { QualityAnalysisReport } from '../qualityAnalysis.ts'
import type { QualityAnalysisRequest } from './request.ts'

const reasonCode = /^[a-z][a-z0-9_]{0,95}$/

const reason: Decoder<string> = (value, field) => {
  const id = text(value, field)
  return reasonCode.test(id) ? id : invalid(field)
}

const origin: Decoder<string> = (value, field) => {
  const id = text(value, field)
  return /^[a-zA-Z0-9][a-zA-Z0-9_.:+@-]{0,127}$/.test(id) && !id.includes('..')
    ? id
    : invalid(field)
}

const sampleCount: Decoder<number> = (value, field) => {
  const n = count(value, field)
  return n > 0 ? n : invalid(field)
}

const knob: typeof scalar = (value, field) => {
  const result = scalar(value, field)
  if (
    typeof result === 'string' &&
    (!/^[A-Za-z0-9_+-][A-Za-z0-9_+ .-]{0,95}$/.test(result) || result.includes('..'))
  )
    return invalid(field)
  return result
}

const decisionDigest: Decoder<string> = (value, field) => {
  const result = digest(value, field)
  return result.toLowerCase() === result ? result : invalid(field)
}

const selection = project({
  source: choice('project', 'benchmark'),
  key: parameterKey,
  from: knob,
  to: knob,
  workspaceId: nullable(workspaceId),
})

const reference = project({
  source: choice('project', 'benchmark', 'qor', 'default'),
  key: parameterKey,
  value: knob,
  workspaceId: nullable(workspaceId),
  disposition: choice('supports', 'deferred', 'conflict', 'reference'),
  reason,
  origin: nullable(origin),
  samples: nullable(sampleCount),
})

export const tuning = project({
  ruleVersion: choice('ecc.tuning/1'),
  decisionDigest,
  action: choice(
    'resolve_blockers',
    'review_evidence',
    'select_objectives',
    'review_constraints',
    'verify_project',
    'replay_project',
    'inspect_benchmark',
    'inspect_reference',
    'run_control',
    'review_tradeoffs',
    'no_improvement',
  ),
  reasons: list(reason, 24),
  selection: nullable(selection),
  references: list(reference, 48),
  omitted: count,
})

const projectActions = { verify_project: 'verify', replay_project: 'replay' } as const

type Parameter = QualityAnalysisReport['parameters']['records'][number]
type Knob = ReturnType<typeof knob>
type Selected = ReturnType<typeof selection>

// String controls may be displayed only when witnessed in the parameter
// catalog. A prefilled argument is always a value, never an executable.
function knownValue(record: Parameter, value: Knob): boolean {
  if (record.outputOnly || record.support?.recommendable === false) return false
  if (typeof value !== 'string') return true
  return (
    record.choices?.includes(value) === true ||
    [record.default, record.current, record.config].includes(value)
  )
}

function validChange(record: Parameter, selected: Selected): boolean {
  const { from, to } = selected
  if (
    !record.firstAffected ||
    record.drift?.length ||
    (record.status !== 'resolved' && record.status !== 'overridden') ||
    from === to ||
    from !== record.current ||
    from !== record.resolved ||
    (record.config !== undefined && record.config !== from) ||
    typeof from !== typeof to ||
    !knownValue(record, from) ||
    !knownValue(record, to)
  )
    return false

  if (record.type === 'bool') return typeof to === 'boolean'
  if (record.type === 'str')
    return (
      typeof to === 'string' && (!record.choices?.length || record.choices.includes(to))
    )
  if (typeof to !== 'number') return false
  if (record.type === 'int' && !Number.isSafeInteger(to)) return false
  if (record.range) {
    const [min, max] = record.range
    if (to < min || (max !== null && to > max)) return false
  }
  return record.type === 'float' || record.type === 'int'
}

function complete(states: QualityAnalysisReport['states']): boolean {
  return (
    states.execution === 'completed' &&
    states.evidence === 'complete' &&
    (states.gate === 'passed' || states.gate === 'warning') &&
    states.delivery !== 'blocked'
  )
}

function validTrial(
  report: QualityAnalysisReport,
  selected: Selected,
  expected: 'verify' | 'replay',
): boolean {
  const trial = report.comparison.experiments[0]
  const point = report.comparison.points.find(
    (row) => row.workspaceId === selected.workspaceId,
  )
  const sample = report.history.workspaces.find(
    (row) => row.workspaceId === selected.workspaceId,
  )
  if (
    !point ||
    !sample ||
    point.match !== sample.match ||
    !complete(sample.states) ||
    point.parameterChanges !== 1 ||
    sample.states.eligibility === 'excluded' ||
    point.margins.some((n) => n === null || n < 0) ||
    report.comparison.objectives.some((id) => !Object.hasOwn(point.metrics, id)) ||
    trial.conflicts ||
    !trial.repeats
  )
    return false
  if (point.match !== 'verified' && point.match !== 'observational') return false
  if (
    expected === 'verify' &&
    (point.match !== 'verified' ||
      (point.status !== 'candidate' && point.status !== 'screen'))
  )
    return false
  if (expected === 'replay' && point.status !== 'observation') return false

  return (
    trial.type === expected &&
    trial.workspaceId === selected.workspaceId &&
    trial.key === selected.key &&
    trial.from === selected.from &&
    trial.to === selected.to &&
    trial.checks.every((id) => reasonCode.test(id))
  )
}

/** Tie all evidence to this report before any UI can offer a parameter value.
 * This checks consistency only. ECC owns the decision and the quality gates. */
export function consistentTuning(report: QualityAnalysisReport): boolean {
  const { tuning: decision, comparison, history, parameters, states } = report
  const records = new Map(parameters.records.map((row) => [row.key, row]))
  // Catalogued controls remain visible for audits. A rejected override may
  // produce a diagnostic, but never a patch, a trial or a suggested value.
  const preview = parameters.preview
  if (
    records.size !== parameters.records.length ||
    preview.changes.some(
      (change) => records.get(change.key)?.support?.native === 'unsupported',
    ) ||
    (preview.valid &&
      preview.errors.some((error) => error.code === 'unsupported_native_parameter')) ||
    comparison.experiments.some(
      (trial) => records.get(trial.key)?.support?.recommendable === false,
    )
  )
    return false
  if (!decision) return true
  const { references, selection: selected, action } = decision
  const points = new Map(comparison.points.map((row) => [row.workspaceId, row]))
  const sampled = new Set(history.workspaces.map((row) => row.workspaceId))
  if (
    preview.valid !== (preview.errors.length === 0) ||
    (!preview.valid && preview.changes.length > 0) ||
    preview.changes.some((row) => !records.has(row.key)) ||
    points.size !== comparison.points.length ||
    sampled.size !== history.workspaces.length
  )
    return false
  const peer = (id: string | null) =>
    id !== null &&
    id !== report.workspaceId &&
    sampled.has(id) &&
    points.has(id) &&
    points.get(id)?.match !== 'current'
  for (const row of references) {
    const record = records.get(row.key)
    if (!record || !knownValue(record, row.value)) return false
    if (row.source === 'project' ? !peer(row.workspaceId) : row.workspaceId !== null)
      return false
    if (row.origin !== null && row.source !== 'qor' && row.source !== 'benchmark')
      return false
  }

  const projectAction = action === 'verify_project' || action === 'replay_project'
  if (comparison.experiments.length !== (projectAction ? 1 : 0)) return false
  if (selected === null) return !projectAction && action !== 'inspect_benchmark'

  const record = records.get(selected.key)
  const current = points.get(report.workspaceId)
  if (
    !record ||
    !validChange(record, selected) ||
    !complete(states) ||
    !parameters.complete ||
    parameters.records.some(
      (row) => row.status === 'drift' || row.status === 'conflict',
    ) ||
    report.findings.some(
      (row) => row.severity === 'blocker' || row.code === 'parameter_drift',
    ) ||
    !current ||
    current.match !== 'current' ||
    !comparison.objectives.length ||
    comparison.objectives.some((id) => !Object.hasOwn(current.metrics, id)) ||
    current.margins.some((n) => n === null)
  )
    return false

  // A candidate can close a bound violated by the active workspace.
  if (
    states.eligibility === 'excluded' &&
    !current.margins.some((n) => n !== null && n < 0)
  )
    return false
  if (selected.source === 'benchmark') {
    return (
      action === 'inspect_benchmark' &&
      selected.workspaceId === null &&
      comparison.objectives.length === 1 &&
      !comparison.constraints.length &&
      references.some(
        (row) =>
          row.source === 'benchmark' &&
          row.disposition === 'reference' &&
          row.key === selected.key &&
          row.value === selected.to &&
          row.origin !== null &&
          row.samples !== null,
      )
    )
  }
  return (
    projectAction &&
    peer(selected.workspaceId) &&
    validTrial(report, selected, projectActions[action])
  )
}

/** A response for a different set of objectives or guards must not be used to
 * prefill the user's next preview. Older CLI reports have no arbitration. */
export function matchesTuningQuery(
  report: QualityAnalysisReport,
  query: QualityAnalysisRequest,
): boolean {
  if (!report.tuning) return true
  // ECC previews the batch atomically and includes unchanged values. Check
  // keys only, since values may be normalized, redacted or computed by ECC.
  const { valid, changes, errors } = report.parameters.preview
  const submitted = new Set(
    (query.overrides ?? []).map((entry) => entry.slice(0, entry.indexOf('='))),
  )
  if (valid) {
    if (
      changes.length !== submitted.size ||
      changes.some((row) => !submitted.delete(row.key))
    )
      return false
  } else if (
    !submitted.size ||
    errors.some((row) => row.key && !submitted.has(row.key))
  ) {
    return false
  }
  const { objectives, constraints } = report.comparison
  return (
    objectives.length === (query.objectives?.length ?? 0) &&
    constraints.length === (query.constraints?.length ?? 0) &&
    objectives.every((id, i) => id === query.objectives?.[i]) &&
    constraints.every((row, i) => {
      const request = query.constraints?.[i]
      return (
        row.metric === request?.metric &&
        row.operator === request.operator &&
        row.value === request.value &&
        row.unit === request.unit
      )
    })
  )
}
