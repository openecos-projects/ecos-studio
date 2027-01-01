import type { EccWorkspaceParameterRecord } from '@ecos-studio/shared'
import { supportsTuningProposal } from '@ecos/ai-core'
import type { MessageKey, useI18n } from '@/i18n'
import type { ExternalParameterConflict } from './stepConfigSession'
import {
  resolveParameterKnowledge,
  type ParameterKnowledgeCard,
} from './parameterKnowledge'

export interface StepParameterMeta {
  param: string
  type?: string
  description?: string
  defaultValue: unknown
  hasDefault: boolean
  choices?: unknown[]
  range?: unknown[]
  unit?: string
  source?: string
  committedValue?: unknown
  applies?: string
  firstAffected?: string | null
  tuningRestriction?: 'unsupported' | 'not_consumed' | 'manual'
}

export type StepConfigFilterMode = 'all' | 'essential' | 'modified'

const acronyms = new Set(
  'IO PDN DRC LVS STA CTS SDC EMIR RCX HPWL DBU LEF DEF GDS URL ID RTL PDK'.split(' '),
)

type Translate = ReturnType<typeof useI18n>['t']

const parameterTitles: Readonly<Record<string, MessageKey>> = {
  'floorplan.aspect_ratio': 'stepConfigTitleAspectRatio',
  'floorplan.die_builder.die_util.aspect_ratio': 'stepConfigTitleAspectRatio',
  'floorplan.core_util': 'stepConfigTitleCoreUtil',
  'floorplan.die_builder.die_util.utilization': 'stepConfigTitleCoreUtil',
  'floorplan.core_margin': 'stepConfigTitleCoreMargin',
  'place.cell_padding_sites': 'stepConfigTitleCellPadding',
  'place.cell_padding_x': 'stepConfigTitleCellPadding',
  'place.density_weight': 'stepConfigTitleDensityWeight',
  'place.routability_opt': 'stepConfigTitleRoutability',
  'place.routability_opt_flag': 'stepConfigTitleRoutability',
  'place.target_density': 'stepConfigTitleTargetDensity',
  'place.target_overflow': 'stepConfigTitleTargetOverflow',
  'place.stop_overflow': 'stepConfigTitleTargetOverflow',
  'route.top_layer': 'stepConfigTitleTopLayer',
  'route.bottom_layer': 'stepConfigTitleBottomLayer',
  'cts.max_fanout': 'stepConfigTitleFanout',
  'flow.run_analysis': 'stepConfigTitleRunAnalysis',
}

export function formatParameterTitle(paramKey: string, t?: Translate): string {
  const knobId = parameterTitles[paramKey]
    ? undefined
    : resolveParameterKnowledge(paramKey)?.knobId
  const messageKey = parameterTitles[paramKey] ?? (knobId && parameterTitles[knobId])
  if (t && messageKey) return t(messageKey)
  const segments = paramKey.split('.').filter(Boolean)
  return segments
    .slice(segments.length > 2 ? -2 : -1)
    .map((segment) =>
      segment
        .split(/[_\s-]+/)
        .filter(Boolean)
        .map((word) =>
          acronyms.has(word.toUpperCase())
            ? word.toUpperCase()
            : word[0]!.toUpperCase() + word.slice(1).toLowerCase(),
        )
        .join(' '),
    )
    .join(' · ')
}

export function formatExternalConflicts(
  conflicts: readonly ExternalParameterConflict[],
  t: Translate,
): string {
  if (!conflicts.length) return ''
  return t('stepConfigExternalConflict', {
    conflicts: conflicts
      .map(({ param, after, liveValue }) =>
        t('stepConfigExternalConflictParameter', {
          param,
          staged: JSON.stringify(after) ?? '—',
          current: JSON.stringify(liveValue) ?? '—',
        }),
      )
      .join(' · '),
  })
}

export function parameterValueSignature(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(
      Object.keys(item)
        .sort()
        .map((key) => [key, (item as Record<string, unknown>)[key]]),
    )
  })
}

export function cloneParameterValue<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

export function toStepParameterMeta(
  record: EccWorkspaceParameterRecord & { support?: unknown; firstAffected?: unknown },
): StepParameterMeta {
  const { support, firstAffected } = record
  const status =
    support && typeof support === 'object'
      ? (support as Record<string, unknown>)
      : undefined
  const restriction = supportsTuningProposal({ param: record.param, support })
    ? undefined
    : status?.native === 'unsupported'
      ? 'unsupported'
      : status?.consumption === 'not_consumed'
        ? 'not_consumed'
        : 'manual'
  return {
    ...(restriction ? { tuningRestriction: restriction } : {}),
    ...(support !== undefined || firstAffected !== undefined
      ? {
          firstAffected:
            typeof firstAffected === 'string' && firstAffected.trim()
              ? firstAffected
              : null,
        }
      : {}),
    param: record.param,
    type: typeof record.type === 'string' ? record.type : undefined,
    description: typeof record.description === 'string' ? record.description : undefined,
    defaultValue: record.default,
    hasDefault: Object.prototype.hasOwnProperty.call(record, 'default'),
    choices: Array.isArray(record.choices) ? record.choices : undefined,
    range: Array.isArray(record.range) ? record.range : undefined,
    unit: typeof record.unit === 'string' ? record.unit : undefined,
    committedValue: record.value,
    source: typeof record.source === 'string' ? record.source : undefined,
    applies: typeof record.applies === 'string' ? record.applies : undefined,
  }
}

export function isModifiedFromDefault(
  currentValue: unknown,
  meta?: StepParameterMeta,
): boolean {
  return (
    meta?.hasDefault === true &&
    parameterValueSignature(currentValue) !== parameterValueSignature(meta.defaultValue)
  )
}

const essentialSuffix =
  /^(?:utilization|core_util|aspect_ratio|die_size|width_micron|height_micron|core_margin|macro_halo|target_density|target_overflow|stop_overflow|density_weight|cell_padding(?:_[xy])?|routability_opt(?:_flag)?|(?:clock_)?skew(?:_bound)?|(?:max_)?fanout|(?:routing|clock|top|bottom)_layer|(?:num_|max_)?threads|thread_number|frequency_mhz)$/

export function isEssentialParameter(
  paramKey: string,
  meta?: StepParameterMeta,
  hasKnowledgeCard = false,
  currentValue: unknown = meta?.defaultValue,
): boolean {
  return (
    hasKnowledgeCard ||
    isModifiedFromDefault(currentValue, meta) ||
    essentialSuffix.test(paramKey.toLowerCase().split('.').pop()?.replace(/^-/, '') ?? '')
  )
}

export function matchesParameterQuery(
  key: string,
  query: string,
  description?: string,
  knowledge?: ParameterKnowledgeCard,
  localizedMechanism?: string,
): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/)
  const searchable = [
    key,
    formatParameterTitle(key),
    description,
    knowledge?.knobId,
    knowledge?.mechanism,
    localizedMechanism,
  ]
    .join(' ')
    .toLowerCase()
  return terms.every((term) => searchable.includes(term))
}

interface FilterOptions {
  mode?: StepConfigFilterMode
  query?: string
  values?: Readonly<Record<string, unknown>>
  metadata?: Readonly<Record<string, StepParameterMeta>>
  descriptions?: Readonly<Record<string, string>>
  knowledge?: (key: string) => ParameterKnowledgeCard | undefined
  localizedMechanism?: (card: ParameterKnowledgeCard) => string
}

export function filterStepParameters(
  keys: readonly string[],
  options: FilterOptions = {},
): string[] {
  const {
    mode = 'all',
    query = '',
    values,
    metadata,
    descriptions,
    knowledge,
    localizedMechanism,
  } = options
  return keys.filter((key) => {
    const meta = metadata?.[key]
    const card = knowledge?.(key)
    if (mode === 'essential' && !isEssentialParameter(key, meta, !!card, values?.[key]))
      return false
    if (mode === 'modified' && !isModifiedFromDefault(values?.[key], meta)) return false
    return matchesParameterQuery(
      key,
      query,
      meta?.description ?? descriptions?.[key],
      card,
      card && localizedMechanism?.(card),
    )
  })
}
