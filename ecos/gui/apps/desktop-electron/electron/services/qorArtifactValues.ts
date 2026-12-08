export function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values))
}

export function parseJsonObject(
  text: string | null | undefined,
): Record<string, unknown> | null {
  if (!text) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => stringValue(item) !== null)
}

export function flexibleNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!trimmed || /^n\/?a$/i.test(trimmed)) return null
  const isPercent = trimmed.endsWith('%')
  const normalized = trimmed.replace(/,/g, '').replace(/%$/, '')
  const parsed = Number(normalized)
  if (!Number.isFinite(parsed)) return null
  return isPercent ? parsed / 100 : parsed
}

export function stringValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export function relativeFeatureSourcePath(source: unknown): string | null {
  if (!isRecord(source) || stringValue(source.kind) !== 'feature') return null
  const path = stringValue(source.path)
  const selector = source.selector
  if (
    !path ||
    !path.startsWith('feature/') ||
    path.split('/').includes('..') ||
    typeof selector !== 'string' ||
    (selector !== '' && !selector.startsWith('/'))
  ) {
    return null
  }
  return path
}

export function relativeQorEvidenceSource(
  source: Record<string, unknown> | null,
): { path: string; selector: string | null } | null {
  if (!source) return null
  const kind = stringValue(source.kind)
  const path = stringValue(source.path)
  const selector = source.selector
  const isFeature = kind === 'feature' && path?.startsWith('feature/')
  const isAnalysis =
    kind === 'analysis' &&
    path !== null &&
    (path.startsWith('analysis/') || path.includes('_ecc/analysis/'))
  if (
    !path ||
    (!isFeature && !isAnalysis) ||
    path.startsWith('/') ||
    path.split('/').includes('..') ||
    typeof selector !== 'string' ||
    (selector !== '' && !selector.startsWith('/'))
  ) {
    return null
  }
  return { path, selector: selector || null }
}

export function roundMetric(value: number): number {
  return Number(value.toFixed(6))
}
