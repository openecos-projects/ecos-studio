import { checklistDisplayState, type ChecklistDisplayState } from '@ecos-studio/shared'
import en from '@/i18n/en'
import type { MessageKey } from '@/i18n'

export type EvidenceValue =
  | { kind: 'text'; text: string }
  | { kind: 'object' | 'array'; rows: { label: string; value: EvidenceValue }[] }

type JsonValue =
  | null
  | string
  | number
  | boolean
  | JsonValue[]
  | { [key: string]: JsonValue }

export function parseChecklistEvidence(
  text: string,
  translate: (key: MessageKey) => string = (key) => en[key],
): EvidenceValue | null {
  let parsed: JsonValue
  try {
    parsed = JSON.parse(text) as JsonValue
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null

  // Keep the preview bounded. The raw disclosure always contains the full record.
  let remainingRows = 200
  function format(value: JsonValue, depth: number): EvidenceValue {
    if (typeof value === 'boolean') {
      return {
        kind: 'text',
        text: translate(value ? 'flowEvidenceYes' : 'flowEvidenceNo'),
      }
    }
    if (value === null || typeof value !== 'object') {
      return { kind: 'text', text: value === null ? '—' : String(value) || '""' }
    }

    const array = Array.isArray(value)
    const entries = Object.entries(value)
    const rows: { label: string; value: EvidenceValue }[] = []
    if (depth === 8 || entries.length === 0) {
      return {
        kind: 'text',
        text: translate(
          entries.length
            ? 'flowEvidenceSeeRaw'
            : array
              ? 'flowEvidenceNoItems'
              : 'flowEvidenceNoFields',
        ),
      }
    }
    for (const [key, entry] of entries) {
      if (remainingRows === 0) {
        rows.push({
          label: translate('flowEvidenceMore'),
          value: { kind: 'text', text: translate('flowEvidenceSeeRaw') },
        })
        break
      }
      remainingRows -= 1
      rows.push({ label: formatFieldName(key), value: format(entry, depth + 1) })
    }
    return { kind: array ? 'array' : 'object', rows }
  }

  return format(parsed, 0)
}

function formatFieldName(key: string): string {
  const words = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key || '""'
}

export function checklistBadgeLabel(
  state: string,
  blocked: boolean,
): ChecklistDisplayState {
  return checklistDisplayState(state, blocked)
}

export function checklistBadgeTone(state: string, blocked: boolean): string {
  const displayState = checklistBadgeLabel(state, blocked)
  if (displayState === 'failed') return 'danger'
  if (displayState === 'warning') return 'warn'
  return displayState === 'pass' ? 'success' : 'neutral'
}
