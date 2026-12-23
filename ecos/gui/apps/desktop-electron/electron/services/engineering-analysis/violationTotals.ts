import { rows, type Fields } from './values'

export function validatedCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : null
}

/** Only count gates from the same analysis step. Other gates may measure coverage. */
export function gateTotals(summary: Fields, step: string, metricId: string): unknown[] {
  if (summary.step !== step || summary.analysis_status !== 'valid') return []
  return rows(summary.gates).flatMap((gate) =>
    rows(gate.metrics)
      .filter((metric) => metric.id === metricId)
      .map((metric) => metric.actual),
  )
}

/** Modern violation arrays are bounded examples, including an empty preview. */
export function violationTotal(input: {
  reported: unknown[]
  previewLength: number
  truncated?: boolean
  hasPositiveEvidence?: boolean
}): number | null {
  const { reported, previewLength, truncated, hasPositiveEvidence } = input
  const totals = reported.filter((value) => value != null).map(validatedCount)
  const total = totals[0]
  if (
    total == null ||
    totals.some((value) => value !== total) ||
    total < previewLength ||
    (total === 0 && hasPositiveEvidence) ||
    (truncated && total === previewLength)
  )
    return null
  return total
}
