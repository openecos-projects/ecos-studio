import {
  QUALITY_ANALYSIS_LIMITS as limits,
  byMetric,
  choice,
  constraint,
  count,
  digest,
  finite,
  flag,
  invalid,
  list,
  maybeCount,
  maybeNonnegative,
  maybeNumber,
  maybeText,
  metric,
  nonnegative,
  nullable,
  project,
  scalar,
  strings,
  text,
  unit,
  version,
  workspaceId,
  type Decoder,
} from './fields.ts'

export const states = project({
  execution: choice(
    'completed',
    'gate_blocked',
    'failed',
    'resource_stopped',
    'cancelled',
    'partial',
    'running',
    'not_started',
    'unknown',
  ),
  gate: choice('blocked', 'warning', 'passed', 'unknown'),
  evidence: choice('complete', 'partial', 'conflict', 'unknown'),
  delivery: choice('not_requested', 'pending', 'blocked', 'ready', 'exported', 'unknown'),
  eligibility: choice('candidate', 'review', 'excluded', 'unknown'),
})

const maybeScalar = nullable(scalar)
const valueList = list(maybeScalar, 16)
function parameterValue(value: unknown, field?: string) {
  return Array.isArray(value) ? valueList(value, field) : maybeScalar(value, field)
}

const range: Decoder<[number, number | null]> = (value, field) => {
  if (!Array.isArray(value) || value.length !== 2) return invalid(field)
  return [finite(value[0], field), maybeNumber(value[1], field)]
}

// A saved configuration is not proof that the native implementation consumed it.
// The catalog, source pin, run observation and measured effect are independent.
const parameterSupport = project({
  schemaVersion: (value: unknown): 1 => (value === 1 ? value : invalid('schemaVersion')),
  catalogued: (value: unknown): true => (value === true ? value : invalid('catalogued')),
  native: choice('supported', 'unsupported', 'unknown'),
  basis: choice('source', 'unknown'),
  sourceVersion: maybeText,
  consumption: choice('observed', 'not_consumed', 'unknown'),
  improved: nullable(flag),
  recommendable: flag,
})

const readRecord = project(
  {
    key: text,
    step: maybeText,
    type: text,
    unit: text,
    firstAffected: maybeText,
    outputOnly: flag,
    source: choice('default', 'ecc.toml', 'project.json', 'cli', 'workspace', 'unknown'),
    status: choice(
      'resolved',
      'overridden',
      'adjusted',
      'drift',
      'conflict',
      'not_run',
      'unknown',
    ),
  },
  {
    default: parameterValue,
    project: parameterValue,
    creation: parameterValue,
    current: parameterValue,
    resolved: parameterValue,
    config: parameterValue,
    range,
    choices: strings,
    recordedAt: strings,
    drift: strings,
    support: parameterSupport,
  },
)

const record: typeof readRecord = (value, field) => {
  const row = readRecord(value, field)
  const support = row.support
  if (!support) return row
  if (support.basis === 'source') {
    if (
      support.native === 'unknown' ||
      !support.sourceVersion ||
      !/^[0-9a-f]{40}$/.test(support.sourceVersion)
    )
      return invalid('sourceVersion')
  } else if (support.native !== 'unknown' || support.sourceVersion !== null) {
    return invalid('basis')
  }
  if (support.improved !== null && support.consumption !== 'observed')
    return invalid('improved')
  if (
    support.recommendable &&
    (row.outputOnly ||
      support.native === 'unsupported' ||
      support.consumption === 'not_consumed')
  ) {
    return invalid('recommendable')
  }
  return row
}

const change = project(
  {
    key: text,
    after: parameterValue,
    firstAffected: maybeText,
    changed: flag,
  },
  { before: parameterValue },
)

// Active workspace, bounded siblings, plus an explicitly selected baseline.
const sampleLimit = limits.historyLimit + 2

const stepEstimate = project({
  step: text,
  matched: flag,
  elapsedSeconds: maybeNonnegative,
  peakRssMiB: maybeNonnegative,
  sourceIds: list(workspaceId, sampleLimit),
})

export const parameters = project({
  records: list(record, 1024),
  complete: flag,
  reasons: strings,
  preview: project({
    valid: flag,
    changes: list(change, limits.overrides),
    errors: list(project({ key: text, code: text })),
    firstAffected: maybeText,
    affected: strings,
    invalidated: strings,
    retained: strings,
    cost: project(
      {
        elapsedSeconds: maybeNonnegative,
        peakRssMiB: maybeNonnegative,
        coveredSteps: strings,
        missingSteps: strings,
      },
      { estimates: list(stepEstimate) },
    ),
  }),
})

const matches = ['verified', 'observational', 'incompatible', 'insufficient'] as const
const sampleMatch = choice('current', ...matches)

const point = project({
  workspaceId,
  match: sampleMatch,
  reasons: strings,
  metrics: byMetric(finite),
  margins: list(maybeNumber, limits.constraints),
  status: choice('candidate', 'screen', 'observation', 'excluded'),
  pareto: flag,
  parameterChanges: maybeCount,
})

const readComparison = project({
  ruleVersion: version,
  dataDigest: digest,
  policyDigest: digest,
  baselineId: nullable(workspaceId),
  match: choice('none', ...matches),
  reasons: strings,
  catalog: list(
    project({ metric, unit, direction: choice('minimize', 'maximize', 'observe') }),
  ),
  objectives: list(metric, limits.objectives),
  constraints: list(constraint, limits.constraints),
  deltas: list(
    project({
      metric,
      unit,
      baseline: maybeNumber,
      current: maybeNumber,
      delta: maybeNumber,
      trend: choice('improved', 'regressed', 'unchanged', 'unknown'),
      baselineCorner: maybeText,
      currentCorner: maybeText,
    }),
  ),
  parameterChanges: list(
    project({ key: text, baseline: maybeScalar, current: maybeScalar }),
  ),
  parameterChangeCount: count,
  points: list(point, sampleLimit),
  experiments: list(
    project({
      workspaceId,
      key: text,
      from: scalar,
      to: scalar,
      type: choice('verify', 'replay'),
      improved: list(metric),
      regressed: list(metric),
      repeats: count,
      conflicts: count,
      checks: strings,
    }),
  ),
  nextAction: text,
})

export const comparison: typeof readComparison = (value, field) => {
  const data = readComparison(value, field)
  if (data.parameterChangeCount < data.parameterChanges.length)
    return invalid('parameterChangeCount')
  // A margin is positional. Mismatched arrays would pair values with the wrong units.
  if (data.points.some((row) => row.margins.length !== data.constraints.length)) {
    return invalid('margins')
  }
  return data
}

const readDistribution = project({
  count,
  min: nonnegative,
  median: nonnegative,
  max: nonnegative,
  p90: nonnegative,
})

const distribution: typeof readDistribution = (value, field) => {
  const data = readDistribution(value, field)
  const { count, min, median, max, p90 } = data
  if (count === 0 || min > median || median > p90 || p90 > max) return invalid(field)
  return data
}

export const history = project(
  {
    total: count,
    sampled: count,
    truncated: flag,
    skipped: count,
    steps: list(
      project({
        step: text,
        tool: text,
        currentSeconds: maybeNonnegative,
        currentPeakRssMiB: maybeNonnegative,
        elapsedSeconds: nullable(distribution),
        peakRssMiB: nullable(distribution),
        failed: count,
        excluded: count,
        reference: choice('same_settings', 'project', 'observational', 'none'),
        sourceIds: list(workspaceId, sampleLimit),
        conditions: strings,
      }),
    ),
    workspaces: list(
      project({
        workspaceId,
        workspaceRevision: count,
        match: sampleMatch,
        states,
        elapsedSeconds: maybeNonnegative,
        peakRssMiB: maybeNonnegative,
        sourceWorkspaceId: nullable(workspaceId),
      }),
      sampleLimit,
    ),
  },
  {
    index: project({
      status: choice('absent', 'current', 'partial', 'stale', 'invalid'),
      bytes: count,
      matched: count,
      stored: count,
    }),
  },
)
