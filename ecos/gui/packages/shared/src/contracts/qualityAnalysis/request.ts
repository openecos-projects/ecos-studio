import {
  QUALITY_ANALYSIS_LIMITS as limits,
  constraint,
  count,
  exact,
  invalid,
  list,
  metric,
  text,
  withinBytes,
  workspaceId,
  type Decoder,
} from './fields.ts'

export type QualityAnalysisConstraint = ReturnType<typeof constraint>

/** Only analysis controls cross the IPC/HTTP boundary. The backend supplies
 * trusted project and workspace identities independently. */
export interface QualityAnalysisRequest {
  compare?: string
  overrides?: string[]
  objectives?: string[]
  constraints?: QualityAnalysisConstraint[]
  expectedRevision?: number
  historyLimit?: number
}

const readOverride: Decoder<string> = (value, field) => {
  const item = text(value, field)
  withinBytes(item, limits.overrideBytes, field)
  const separator = item.indexOf('=')
  const key = item.slice(0, separator)
  const parameter = item.slice(separator + 1)
  if (
    separator < 1 ||
    key.length > limits.parameterKeyLength ||
    !/^[a-zA-Z][a-zA-Z0-9_.:@-]*$/.test(key) ||
    key.includes('..') ||
    !text(parameter, field).trim()
  ) {
    return invalid(field)
  }
  return item
}

const readConstraint: Decoder<QualityAnalysisConstraint> = (
  value,
  field = 'constraints',
) => {
  const row = exact(value, ['metric', 'operator', 'value', 'unit'], field)
  return constraint(row, field)
}

const requestKeys = [
  'compare',
  'overrides',
  'objectives',
  'constraints',
  'expectedRevision',
  'historyLimit',
]

export function parseQualityAnalysisRequest(value: unknown): QualityAnalysisRequest {
  const raw = exact(value, requestKeys, 'request')
  const query: QualityAnalysisRequest = {}
  if (raw.compare !== undefined) query.compare = workspaceId(raw.compare, 'compare')
  if (raw.overrides !== undefined) {
    query.overrides = list(readOverride, limits.overrides)(raw.overrides, 'overrides')
    const keys = query.overrides.map((item) => item.slice(0, item.indexOf('=')))
    if (new Set(keys).size !== keys.length) return invalid('overrides')
  }
  if (raw.objectives !== undefined) {
    query.objectives = list(metric, limits.objectives)(raw.objectives, 'objectives')
    if (new Set(query.objectives).size !== query.objectives.length)
      return invalid('objectives')
  }
  if (raw.constraints !== undefined) {
    query.constraints = list(readConstraint, limits.constraints)(
      raw.constraints,
      'constraints',
    )
    const keys = query.constraints.map((row) => row.metric + row.operator)
    if (new Set(keys).size !== keys.length) return invalid('constraints')
  }
  if (raw.expectedRevision !== undefined) {
    query.expectedRevision = count(raw.expectedRevision, 'expectedRevision')
  }
  if (raw.historyLimit !== undefined) {
    const limit = count(raw.historyLimit, 'historyLimit')
    if (limit < 1 || limit > limits.historyLimit) return invalid('historyLimit')
    query.historyLimit = limit
  }
  withinBytes(JSON.stringify(query), limits.requestBytes, 'request')
  return query
}

/** A vector for direct subprocess invocation. Never concatenate into a shell command. */
export function qualityAnalysisArgs(value: QualityAnalysisRequest): string[] {
  const query = parseQualityAnalysisRequest(value)
  const args: string[] = []
  if (query.compare !== undefined) args.push('--compare', query.compare)
  for (const override of query.overrides ?? []) args.push('--set', override)
  for (const objective of query.objectives ?? []) args.push('--objective', objective)
  for (const row of query.constraints ?? [])
    args.push('--constraint', JSON.stringify(row))
  if (query.expectedRevision !== undefined)
    args.push('--expected-revision', String(query.expectedRevision))
  if (query.historyLimit !== undefined)
    args.push('--history-limit', String(query.historyLimit))
  return args
}
