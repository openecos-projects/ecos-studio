import { ui, formatLocale } from '@/i18n/messages'
import type { CopilotSweepParamDiff } from '@ecos-studio/shared'

const number = () =>
  new Intl.NumberFormat(formatLocale(), {
    useGrouping: false,
    maximumFractionDigits: 4,
  })

export function formatSweepMetric(value: number | boolean | null | undefined): string {
  if (value == null) return '—'
  if (typeof value === 'boolean') return value ? ui('Clean') : ui('Fail')
  if (value !== 0 && Math.abs(value) < 0.0001) return value.toExponential(2)
  return number().format(value)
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
