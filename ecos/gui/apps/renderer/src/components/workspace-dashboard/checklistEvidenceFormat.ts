export interface EvidenceField {
  key: string
  value: string
}

export interface FormattedEvidenceEntry {
  kind?: string
  title: string
  path?: string
  navigable?: boolean
  value?: string
  fields: EvidenceField[]
}

export interface FormattedChecklistEvidence {
  sourcePath?: string
  sourceNavigable?: boolean
  meta: EvidenceField[]
  entries: FormattedEvidenceEntry[]
  extras: EvidenceField[]
}

const INTERNAL_WORKSPACE_PATHS = new Set(['home/flow.json', 'home/checklist.json'])

function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
}

export function isHiddenInternalEvidencePath(path: string): boolean {
  const normalized = normalizePath(path)
  return (
    INTERNAL_WORKSPACE_PATHS.has(normalized) ||
    normalized.endsWith('/home/flow.json') ||
    normalized.endsWith('/home/checklist.json')
  )
}

export function isNavigableEvidencePath(path: string): boolean {
  const normalized = normalizePath(path)
  if (!normalized || normalized.startsWith('home/') || normalized.includes('/home/')) {
    return false
  }
  return (
    normalized.endsWith('.log') ||
    normalized.endsWith('.rpt') ||
    normalized.endsWith('.txt') ||
    normalized.endsWith('.csv')
  )
}

const HEADER_FIELDS = new Set([
  'id',
  'title',
  'state',
  'status',
  'blocked',
  'summary',
  'step',
  'owner',
  'policy',
  'category',
  'source',
  'evidence',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return '--'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function formatEntry(raw: unknown, index: number): FormattedEvidenceEntry {
  if (!isRecord(raw)) {
    return {
      title: `Evidence #${index + 1}`,
      value: formatScalar(raw),
      fields: [],
    }
  }
  const kind =
    typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim() : undefined
  const titleCandidate =
    raw.label ?? raw.name ?? raw.id ?? raw.metric ?? raw.rule ?? raw.path
  const title =
    typeof titleCandidate === 'string' && titleCandidate.trim()
      ? titleCandidate.trim()
      : kind
        ? `${kind} #${index + 1}`
        : `Item #${index + 1}`
  const valueCandidate = raw.value ?? raw.actual ?? raw.count ?? raw.message
  const value =
    valueCandidate !== undefined && valueCandidate !== null
      ? formatScalar(valueCandidate)
      : undefined
  const pathCandidate = raw.path ?? raw.file ?? raw.reference
  const rawPath =
    typeof pathCandidate === 'string' && pathCandidate.trim()
      ? pathCandidate.trim()
      : undefined
  const path = rawPath && !isHiddenInternalEvidencePath(rawPath) ? rawPath : undefined
  const navigable = path ? isNavigableEvidencePath(path) : false
  const consumed = new Set([
    'kind',
    'label',
    'name',
    'id',
    'metric',
    'rule',
    'path',
    'file',
    'reference',
    'value',
    'actual',
    'count',
    'message',
  ])
  const fields: EvidenceField[] = []
  for (const [key, fieldValue] of Object.entries(raw)) {
    if (consumed.has(key) || fieldValue === undefined || fieldValue === null) continue
    fields.push({ key, value: formatScalar(fieldValue) })
  }
  return { kind, title, path, navigable, value, fields }
}

export function formatChecklistEvidence(
  item: unknown,
): FormattedChecklistEvidence | null {
  if (!isRecord(item)) return null

  const meta: EvidenceField[] = []
  for (const [key, label] of [
    ['id', 'Rule'],
    ['policy', 'Policy'],
    ['category', 'Category'],
    ['owner', 'Owner'],
    ['step', 'Step'],
  ] as const) {
    const val = item[key]
    if (typeof val === 'string' && val.trim()) {
      meta.push({ key: label, value: val.trim() })
    }
  }

  let sourcePath: string | undefined
  if (typeof item.source === 'string' && item.source.trim()) {
    sourcePath = item.source.trim()
  } else if (isRecord(item.source)) {
    const pathVal = item.source.path ?? item.source.file ?? item.source.reference
    if (typeof pathVal === 'string' && pathVal.trim()) {
      sourcePath = pathVal.trim()
    }
    if (typeof item.source.kind === 'string' && item.source.kind.trim()) {
      meta.push({ key: 'Source', value: item.source.kind.trim() })
    }
    if (typeof item.source.gate_id === 'string' && item.source.gate_id.trim()) {
      meta.push({ key: 'Gate', value: item.source.gate_id.trim() })
    }
  }
  if (sourcePath && isHiddenInternalEvidencePath(sourcePath)) {
    sourcePath = undefined
  }
  const sourceNavigable = sourcePath ? isNavigableEvidencePath(sourcePath) : false

  const entries: FormattedEvidenceEntry[] = []
  if (Array.isArray(item.evidence)) {
    item.evidence.forEach((entry, index) => {
      entries.push(formatEntry(entry, index))
    })
  } else if (isRecord(item.evidence)) {
    entries.push(formatEntry(item.evidence, 0))
  } else if (item.evidence !== undefined && item.evidence !== null) {
    entries.push({ title: 'Evidence', value: formatScalar(item.evidence), fields: [] })
  }

  const extras: EvidenceField[] = []
  for (const [key, value] of Object.entries(item)) {
    if (HEADER_FIELDS.has(key) || value === undefined || value === null) continue
    extras.push({ key, value: formatScalar(value) })
  }

  return { sourcePath, sourceNavigable, meta, entries, extras }
}
