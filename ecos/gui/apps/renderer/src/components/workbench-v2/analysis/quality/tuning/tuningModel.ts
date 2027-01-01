import { isUnsupportedTuningKey } from '@ecos/ai-core'
import { isHistoricalStep } from '@/api/type'
import {
  QUALITY_ANALYSIS_LIMITS,
  parseQualityAnalysisRequest,
  type QualityAnalysisReport,
  type QualityAnalysisRequest,
} from '@ecos-studio/shared'

export const limits = QUALITY_ANALYSIS_LIMITS
export type Query = QualityAnalysisRequest
export type TuningReport = QualityAnalysisReport
export type Decision = NonNullable<TuningReport['tuning']>
export type ForkSuggestion = {
  key: string
  value: NonNullable<Decision['selection']>['to']
  fromStep: string
}
export type CanFork = (suggestion: ForkSuggestion) => boolean
export type EvidencePage = 'timing' | 'physical' | 'power' | 'stages' | 'diagnostics'
export type ParameterDraft = { key: string; value: string }

export interface TuningProps {
  focusKey?: string
  stale?: boolean
  report: TuningReport
  request: Query
  pending: boolean
  locale: 'en' | 'zh'
}

export type ResourceStep = TuningReport['history']['steps'][number]
export type Distribution = NonNullable<ResourceStep['elapsedSeconds']>
export type Comparison = TuningReport['comparison']
export type Experiment = Comparison['experiments'][number]
export type Constraint = Comparison['constraints'][number]

/** Keep nonfunctional settings visible for provenance and manual ECC checks. */
export function catalogPreviewAvailable(
  record: TuningReport['parameters']['records'][number],
) {
  return (
    !isUnsupportedTuningKey(record.key) &&
    !isHistoricalStep(record.firstAffected ?? record.step ?? '') &&
    record.support?.native !== 'unsupported' &&
    record.support?.consumption !== 'not_consumed'
  )
}

/** Preserve unrelated inputs across previews. Empty fields clear the corresponding option. */
export function buildQuery(current: Query, changes: Query): Query {
  const options = { ...current, ...changes }
  delete options.expectedRevision
  return parseQualityAnalysisRequest(
    Object.fromEntries(
      Object.entries(options).filter(([, value]) =>
        Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '',
      ),
    ),
  )
}

export function splitOverride(entry: string) {
  const separator = entry.indexOf('=')
  return separator < 0
    ? { key: entry, value: '' }
    : { key: entry.slice(0, separator), value: entry.slice(separator + 1) }
}

export function nonBlankNumber(input: string): number | null {
  const text = input.trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null
  const value = Number(text)
  if (value === 0 && /[1-9]/.test(text.split(/e/i)[0])) return null
  return Number.isFinite(value) ? value : null
}
