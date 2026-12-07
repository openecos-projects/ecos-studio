import type { CopilotSweepParamDiff } from '@ecos-studio/shared'

const number = new Intl.NumberFormat('en-US', {
  useGrouping: false,
  maximumFractionDigits: 4,
})

export function formatSweepMetric(value: number | boolean | null | undefined): string {
  if (value == null) return '—'
  if (typeof value === 'boolean') return value ? 'Clean' : 'Fail'
  if (value !== 0 && Math.abs(value) < 0.0001) return value.toExponential(2)
  return number.format(value)
}

export function formatSweepDelta(value: number | null | undefined): string {
  return `${value != null && value > 0 ? '+' : ''}${formatSweepMetric(value)}`
}

export function formatSweepParamDiff({
  param,
  baseline,
  candidate,
}: CopilotSweepParamDiff): string {
  return `${param}: ${baseline ?? '—'} → ${candidate ?? '—'}`
}
