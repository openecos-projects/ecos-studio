// Both renderer products consume the same v1 projections. Keep decoders close to
// their inferred types so adding a field never silently bypasses validation.
export const QUALITY_ANALYSIS_LIMITS = Object.freeze({
  requestBytes: 64 * 1024,
  reportBytes: 4 * 1024 * 1024,
  historyLimit: 64,
  overrides: 16,
  overrideBytes: 256,
  parameterKeyLength: 128,
  objectives: 3,
  constraints: 16,
  metricLength: 96,
  unitLength: 20,
  workspaceIdLength: 128,
})

export class QualityAnalysisError extends Error {
  readonly field: string

  constructor(field: string) {
    super('Invalid field in quality analysis (' + field + ')')
    this.name = 'QualityAnalysisError'
    this.field = field
  }
}

export function invalid(field = 'report'): never {
  throw new QualityAnalysisError(field)
}

export type Decoder<T> = (value: unknown, field?: string) => T

export function plain(value: unknown, field?: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid(field)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
    return invalid(field)
  return value as Record<string, unknown>
}

export function exact(value: unknown, keys: readonly string[], field: string) {
  const source = plain(value, field)
  if (Object.keys(source).some((name) => !keys.includes(name))) return invalid(field)
  // Ignore inherited query options even when given a plain object from another realm.
  return Object.fromEntries(Object.entries(source))
}

type Shape = Record<string, Decoder<unknown>>
type Projected<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> }

// A new optional property in a future ECC release can be ignored, never forwarded
// verbatim to a web client. Only required and explicitly optional fields survive.
export function project<S extends Shape, O extends Shape = Record<never, never>>(
  required: S,
  optional?: O,
): Decoder<Projected<S> & Partial<Projected<O>>> {
  return (value, field) => {
    const source = plain(value, field)
    const result: Record<string, unknown> = {}
    for (const [name, read] of Object.entries(required)) {
      if (!Object.hasOwn(source, name)) return invalid(name)
      result[name] = read(source[name], name)
    }
    if (optional) {
      for (const [name, read] of Object.entries(optional)) {
        if (Object.hasOwn(source, name)) result[name] = read(source[name], name)
      }
    }
    return result as Projected<S> & Partial<Projected<O>>
  }
}

export function nullable<T>(read: Decoder<T>): Decoder<T | null> {
  return (value, field) => (value === null ? null : read(value, field))
}

export function list<T>(read: Decoder<T>, max = 4096): Decoder<T[]> {
  return (value, field) => {
    if (!Array.isArray(value) || value.length > max) return invalid(field)
    // Array.from visits sparse slots too.
    return Array.from(value, (item) => read(item, field))
  }
}

export function choice<const T extends readonly string[]>(
  ...options: T
): Decoder<T[number]> {
  return (value, field) => {
    if (typeof value !== 'string' || !options.includes(value)) return invalid(field)
    return value
  }
}

export const flag: Decoder<boolean> = (value, field) =>
  typeof value === 'boolean' ? value : invalid(field)

export const finite: Decoder<number> = (value, field) =>
  typeof value === 'number' && Number.isFinite(value) ? value : invalid(field)

export const count: Decoder<number> = (value, field) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid(field)

export const nonnegative: Decoder<number> = (value, field) => {
  const number = finite(value, field)
  return number >= 0 ? number : invalid(field)
}

export function withinBytes(value: string, limit: number, field?: string) {
  if (value.length > limit || new TextEncoder().encode(value).length > limit)
    return invalid(field)
}

// Allow hierarchical logic names and relative artifact references, while keeping
// local filesystem names and escape sequences out of both UI transports.
const pathLike =
  /(?:^|[\s"'(<[{=:,])(?:\/|[a-zA-Z]:[\\/]|\\\\|~[\\/]|file:)|(?:^|[\s"'(<[{=:,\\/])\.\.(?:$|[\\/])/i
// Keep plain spaces, matching Python str.isprintable() for user labels.
// This also rejects invisible direction overrides and lone surrogates.
const control = /(?! )[\p{C}\p{Z}]/u
export const text: Decoder<string> = (value, field) => {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    control.test(value) ||
    pathLike.test(value)
  ) {
    return invalid(field)
  }
  return value
}

export const version: Decoder<string> = (value, field) => {
  const id = text(value, field)
  return id.trim() ? id : invalid(field)
}

export const digest: Decoder<string> = (value, field) => {
  const hash = text(value, field)
  return /^[0-9a-f]{64}$/i.test(hash) ? hash : invalid(field)
}

export const strings = list(text)
export const maybeText = nullable(text)
export const maybeNumber = nullable(finite)
export const maybeCount = nullable(count)
export const maybeNonnegative = nullable(nonnegative)

export const scalar: Decoder<string | number | boolean> = (value, field) => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return finite(value, field)
  return text(value, field)
}

export const workspaceId: Decoder<string> = (value, field) => {
  const id = text(value, field)
  return id.length <= QUALITY_ANALYSIS_LIMITS.workspaceIdLength &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) &&
    !id.includes('..')
    ? id
    : invalid(field)
}

export const parameterKey: Decoder<string> = (value, field) => {
  const key = text(value, field)
  return key.length <= QUALITY_ANALYSIS_LIMITS.parameterKeyLength &&
    /^[a-zA-Z][a-zA-Z0-9_.:@-]*$/.test(key) &&
    !key.includes('..')
    ? key
    : invalid(field)
}

export const metric: Decoder<string> = (value, field) => {
  const id = text(value, field)
  return id.length <= QUALITY_ANALYSIS_LIMITS.metricLength &&
    /^[a-zA-Z][a-zA-Z0-9_]*$/.test(id) &&
    !Object.hasOwn(Object.prototype, id) &&
    id !== 'prototype'
    ? id
    : invalid(field)
}

export const unit: Decoder<string> = (value, field) => {
  const symbol = text(value, field)
  return symbol.length <= QUALITY_ANALYSIS_LIMITS.unitLength ? symbol : invalid(field)
}

export function byMetric<T>(read: Decoder<T>): Decoder<Record<string, T>> {
  return (value, field) => {
    const source = plain(value, field)
    const keys = Object.keys(source)
    if (keys.length > 4096) return invalid(field)
    return Object.fromEntries(
      keys.map((key) => [metric(key, field), read(source[key], field)]),
    )
  }
}

export const constraint = project({
  metric,
  operator: choice('>=', '<='),
  value: finite,
  unit,
})
