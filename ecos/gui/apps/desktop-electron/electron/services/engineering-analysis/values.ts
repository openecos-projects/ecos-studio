export type Fields = Record<string, unknown>

export function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function fields(value: unknown): Fields {
  return isRecord(value) ? value : {}
}

export function rows(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && !!v.trim())
    : []
}

export function label(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function decimal(value: string | undefined): number | null {
  return value && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
    ? finite(Number(value))
    : null
}

export function ratio(value: number | null, total: number | null): number | null {
  return value !== null && total !== null && total > 0 ? finite(value / total) : null
}

export function percent(value: number | null, total: number | null = 1): number | null {
  const fraction = ratio(value, total)
  return fraction === null ? null : finite(fraction * 100)
}
