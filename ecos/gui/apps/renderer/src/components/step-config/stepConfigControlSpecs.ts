import type { ParameterKnowledgeCard } from './parameterKnowledge'
import { cloneParameterValue, type StepParameterMeta } from './stepConfigMetadata'

export type Choice = string | number | boolean | null

export function enumChoices(meta?: StepParameterMeta): Choice[] | undefined {
  const choices = meta?.choices
  if (
    choices?.length &&
    choices.every(
      (value): value is Choice =>
        value === null || ['string', 'number', 'boolean'].includes(typeof value),
    )
  )
    return choices
}

const pairKey = /(?:^|[._])(?:margin|halo|shift_factor|die_size)$/i

export function pairControlSpec(key: string, value: unknown, meta?: StepParameterMeta) {
  const schemaTypes = (meta?.type ?? '').match(
    /(?:tuple\[\s*(int|float)\s*,\s*(int|float)\s*\]|(?:pair|list)\[\s*(int|float)\s*\])/i,
  )
  if (
    !Array.isArray(value) ||
    (!pairKey.test(key) && !schemaTypes?.[2] && !/pair\[/.test(meta?.type ?? ''))
  )
    return
  const types = [
    schemaTypes?.[1] ?? schemaTypes?.[3],
    schemaTypes?.[2] ?? schemaTypes?.[3],
  ]
  const defaults = Array.isArray(meta?.defaultValue) ? meta.defaultValue : []
  const repairedValue = types.map((type, index) => {
    const item = value[index]
    const numeric =
      typeof item === 'number' || (typeof item === 'string' && item.trim())
        ? Number(item)
        : NaN
    const candidate = Number.isFinite(numeric) ? numeric : defaults[index]
    const number =
      typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : 0
    return type?.toLowerCase() === 'int' ? Math.trunc(number) : number
  })
  return {
    kind: 'pair',
    labels: ['stepConfigHorizontal', 'stepConfigVertical'],
    unit: meta?.unit,
    malformed:
      value.length !== 2 ||
      !value.every((item) => typeof item === 'number' && Number.isFinite(item)),
    repairedValue,
  } as const
}

export function initialValueForNullableType(meta?: StepParameterMeta): unknown {
  if (meta?.hasDefault && meta.defaultValue != null)
    return cloneParameterValue(meta.defaultValue)
  const type = meta?.type
    ?.toLowerCase()
    .trim()
    .replace(/^optional\[(.*)\]$/, '$1')
    .split('|')
    .map((part) => part.trim())
    .find((part) => !['null', 'none'].includes(part))
  if (type === 'int' || type === 'float') return 0
  if (type === 'bool') return false
  if (type?.startsWith('list[') || type === 'list') return []
  if (type?.startsWith('tuple[') || type?.startsWith('pair[')) return [0, 0]
  return ''
}

export function nullableClearAction(value: unknown, meta?: StepParameterMeta) {
  if (value == null || !meta?.hasDefault || meta.defaultValue !== null) return
  if (meta.source === 'workspace') return 'stepConfigRemoveOverride'
  if (meta.committedValue === null) return 'stepConfigClearValue'
}

export function isNullable(meta?: StepParameterMeta): boolean {
  return (
    meta?.defaultValue === null || /\b(?:null|none|optional)\b/i.test(meta?.type ?? '')
  )
}

export function numericBounds(
  meta?: StepParameterMeta,
  knowledge?: ParameterKnowledgeCard,
) {
  const domain = knowledge?.domain
  if (
    meta?.range?.length === 2 &&
    meta.range.every((value) => typeof value === 'number')
  ) {
    const [min, max] = meta.range as [number, number]
    return {
      min,
      max,
      exclusiveMin: !!domain?.exclusiveMinimum && min === domain.minimum,
      exclusiveMax: !!domain?.exclusiveMaximum && max === domain.maximum,
    }
  }
  if (domain && domain.minimum !== null && domain.maximum !== null) {
    return {
      min: domain.minimum,
      max: domain.maximum,
      exclusiveMin: domain.exclusiveMinimum,
      exclusiveMax: domain.exclusiveMaximum,
    }
  }
}

export function formatNumericBounds(
  bounds: NonNullable<ReturnType<typeof numericBounds>>,
): string {
  return `${bounds.exclusiveMin ? '(' : '['}${bounds.min}, ${bounds.max}${bounds.exclusiveMax ? ')' : ']'}`
}

export function violatedNumericRange(
  value: unknown,
  bounds: ReturnType<typeof numericBounds>,
): string | undefined {
  if (!bounds) return
  const values = Array.isArray(value) ? value : [value]
  if (
    values.some(
      (item) =>
        typeof item === 'number' &&
        (item < bounds.min ||
          item > bounds.max ||
          (bounds.exclusiveMin && item === bounds.min) ||
          (bounds.exclusiveMax && item === bounds.max)),
    )
  )
    return formatNumericBounds(bounds)
}
