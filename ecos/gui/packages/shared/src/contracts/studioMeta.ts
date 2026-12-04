export const STUDIO_META_SCHEMA_VERSION = 1

export interface DesignSpecTargets {
  targetFrequencyMhz?: number | null
  minSetupWnsNs?: number | null
  minHoldWnsNs?: number | null
  maxDieAreaUm2?: number | null
  maxDrcCount?: number | null
  maxPowerMw?: number | null
  maxIrDropMv?: number | null
  notes?: string | null
}

export interface WorkspaceAnnotation {
  tags: string[]
  note: string
  pinned: boolean
  updatedAt?: string
}

export interface SweepBatchRecord {
  id: string
  prefix: string
  sourceWorkspaceId: string
  fromStep: string
  createdAt: string
  workspaceIds: string[]
  kind: 'parameter' | 'frequency'
  summary?: string
}

export interface WorkspaceIterationSnapshot {
  id: string
  workspaceId: string
  createdAt: string
  label: string
  sets: string[]
  source?: 'manual' | 'recipe' | 'restore'
}

export interface ProjectStudioMeta {
  schemaVersion: 1
  updatedAt: string
  specTargets: DesignSpecTargets | null
  workspaceAnnotations: Record<string, WorkspaceAnnotation>
  sweepBatches: SweepBatchRecord[]
  iterations: WorkspaceIterationSnapshot[]
}

/** Spec fields and annotation IDs are merged. Sweep batches and iterations upsert by ID. */
export type StudioMetaPatch = Partial<
  Omit<ProjectStudioMeta, 'schemaVersion' | 'updatedAt'>
>

export interface StudioMetaApi {
  read(projectRoot: string): Promise<ProjectStudioMeta>
  update(projectRoot: string, patch: StudioMetaPatch): Promise<ProjectStudioMeta>
}

export const designSpecTargetKeys = [
  'targetFrequencyMhz',
  'minSetupWnsNs',
  'minHoldWnsNs',
  'maxDieAreaUm2',
  'maxDrcCount',
  'maxPowerMw',
  'maxIrDropMv',
] as const

export function createEmptyStudioMeta(): ProjectStudioMeta {
  return {
    schemaVersion: STUDIO_META_SCHEMA_VERSION,
    updatedAt: '',
    specTargets: null,
    workspaceAnnotations: {},
    sweepBatches: [],
    iterations: [],
  }
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

function string(raw: unknown): string {
  return typeof raw === 'string' ? raw : ''
}

function strings(raw: unknown): string[] {
  return Array.isArray(raw)
    ? [
        ...new Set(
          raw
            .map(string)
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ]
    : []
}

function optionalString<K extends string>(
  key: K,
  raw: unknown,
): Partial<Record<K, string>> {
  return typeof raw === 'string' ? ({ [key]: raw } as Record<K, string>) : {}
}

function normalizeTargets(raw: unknown): DesignSpecTargets | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = record(raw)
  const targets: DesignSpecTargets = {}
  for (const key of designSpecTargetKeys) {
    const value = input[key]
    if (value === null || (typeof value === 'number' && Number.isFinite(value))) {
      targets[key] = value
    }
  }
  if (input.notes === null || typeof input.notes === 'string') targets.notes = input.notes
  return targets
}

function normalizeBatch(raw: unknown): SweepBatchRecord[] {
  const item = record(raw)
  const id = string(item.id)
  const prefix = string(item.prefix)
  const sourceWorkspaceId = string(item.sourceWorkspaceId)
  const fromStep = string(item.fromStep)
  const kind = item.kind
  if (
    !id ||
    !prefix ||
    !sourceWorkspaceId ||
    !fromStep ||
    (kind !== 'parameter' && kind !== 'frequency')
  )
    return []
  return [
    {
      id,
      prefix,
      sourceWorkspaceId,
      fromStep,
      kind,
      createdAt: string(item.createdAt),
      workspaceIds: strings(item.workspaceIds),
      ...optionalString('summary', item.summary),
    },
  ]
}

function normalizeIteration(raw: unknown): WorkspaceIterationSnapshot[] {
  const item = record(raw)
  const id = string(item.id)
  const workspaceId = string(item.workspaceId)
  const source = item.source
  if (!id || !workspaceId) return []
  return [
    {
      id,
      workspaceId,
      createdAt: string(item.createdAt),
      label: string(item.label),
      sets: strings(item.sets),
      ...(source === 'manual' || source === 'recipe' || source === 'restore'
        ? { source }
        : {}),
    },
  ]
}

export function normalizeProjectStudioMeta(raw: unknown): ProjectStudioMeta {
  const input = record(raw)
  const workspaceAnnotations = Object.fromEntries(
    Object.entries(record(input.workspaceAnnotations)).flatMap(([id, rawAnnotation]) => {
      if (
        !id.trim() ||
        !rawAnnotation ||
        typeof rawAnnotation !== 'object' ||
        Array.isArray(rawAnnotation)
      )
        return []
      const annotation = record(rawAnnotation)
      return [
        [
          id,
          {
            tags: strings(annotation.tags),
            note: string(annotation.note),
            pinned: annotation.pinned === true,
            ...optionalString('updatedAt', annotation.updatedAt),
          },
        ],
      ]
    }),
  )
  return {
    ...createEmptyStudioMeta(),
    updatedAt: string(input.updatedAt),
    specTargets: normalizeTargets(input.specTargets),
    workspaceAnnotations,
    sweepBatches: Array.isArray(input.sweepBatches)
      ? input.sweepBatches.flatMap(normalizeBatch)
      : [],
    iterations: Array.isArray(input.iterations)
      ? input.iterations.flatMap(normalizeIteration)
      : [],
  }
}

function upsertRecords<T extends { id: string }>(current: T[], updates: T[]): T[] {
  const byId = new Map(current.map((entry) => [entry.id, entry]))
  for (const entry of updates) {
    byId.set(entry.id, { ...byId.get(entry.id), ...entry })
  }
  return [...byId.values()]
}

export function mergeStudioMeta(
  current: ProjectStudioMeta,
  patch: StudioMetaPatch,
): ProjectStudioMeta {
  const updates = normalizeProjectStudioMeta(patch)
  return normalizeProjectStudioMeta({
    ...current,
    specTargets:
      patch.specTargets === null
        ? null
        : patch.specTargets
          ? { ...current.specTargets, ...updates.specTargets }
          : current.specTargets,
    workspaceAnnotations: {
      ...current.workspaceAnnotations,
      ...updates.workspaceAnnotations,
    },
    sweepBatches: upsertRecords(current.sweepBatches, updates.sweepBatches),
    iterations: upsertRecords(current.iterations, updates.iterations),
    updatedAt: new Date().toISOString(),
  })
}
