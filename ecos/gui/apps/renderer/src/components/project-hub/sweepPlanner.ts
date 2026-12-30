import {
  activeFlowStepRegistry,
  normalizeProjectManifestFlowStep,
  type SweepBatchRecord,
} from '@ecos-studio/shared'
import { isHistoricalStep } from '@/api/type'
import { finiteMetric } from './specContract'
import { parameterKeyPattern } from './workspaceCompare'

export type SweepStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export interface SweepVariant {
  id: string
  sets: string[]
}
export interface SweepPlan {
  sourceWorkspaceId: string
  prefix: string
  fromStep: string
  kind: SweepBatchRecord['kind']
  variants: SweepVariant[]
  summary: string
}

const frequencyKey = 'design.frequency_mhz'
const densityKey = 'place.target_density'
const startByPrefix: Record<string, string> = {
  design: 'Synth',
  synthesis: 'Synth',
  synth: 'Synth',
  floorplan: 'Floor',
  core: 'Floor',
  die: 'Floor',
  place: 'Place',
  placement: 'Place',
  cts: 'CTS',
  timing_opt: 'CTS',
  route: 'Route',
  routing: 'Route',
  sta: 'STA',
  power: 'Power Analysis',
  emir: 'EMIR',
}

function normalizedKey(key: string): string {
  return key === 'config.placement.density' ? densityKey : key.trim()
}

function historicalParameter(key: string): boolean {
  const trimmed = key.trim()
  if (/^(?:(?:cts|routing):)?timing_opt\.hold_margin$/.test(trimmed)) return false
  return trimmed.split(':').some((part) => {
    const group = part.replace(/^config\./, '').split('.')[0]
    return isHistoricalStep(group) || /^(timing_opt|dreamplace|sizer)$/i.test(group ?? '')
  })
}

function affectedStep(key: string): string {
  const parts = normalizedKey(key).split('.')
  return startByPrefix[parts[0] === 'config' ? parts[1]! : parts[0]!] ?? 'Synth'
}

export function earliestAffectedStep(
  keys: readonly string[],
  requested?: string,
): string {
  const earliest = keys.map(affectedStep)
  if (requested) earliest.push(normalizeProjectManifestFlowStep(requested))
  return activeFlowStepRegistry.find(({ id }) => earliest.includes(id))?.id ?? 'Synth'
}

export function uniqueWorkspaceId(preferred: string, occupied: Set<string>): string {
  let candidate = preferred
  let suffix = 2
  while (occupied.has(candidate.toLowerCase())) candidate = `${preferred}_${suffix++}`
  occupied.add(candidate.toLowerCase())
  return candidate
}

type PlanError = 'source' | 'prefix' | 'key' | 'values' | 'frequency' | 'density'
type PlanResult = { plan: SweepPlan; error?: never } | { plan?: never; error: PlanError }

export function planRecipeSweep(input: {
  sourceWorkspaceId: string
  prefix: string
  changes: readonly { key: string; current: number; proposed: number }[]
  requestedStep?: string
  occupiedIds: readonly string[]
}): PlanResult {
  const prefix = input.prefix.trim()
  if (!input.sourceWorkspaceId) return { error: 'source' }
  if (!/^[a-z][a-z0-9_-]{0,39}$/i.test(prefix)) return { error: 'prefix' }
  if (input.changes.some(({ key }) => historicalParameter(key))) return { error: 'key' }
  if (!input.changes.length) return { error: 'values' }
  const occupied = new Set(input.occupiedIds.map((id) => id.toLowerCase()))
  const variants = (['current', 'proposed'] as const).map((version, index) => ({
    id: uniqueWorkspaceId(`${prefix}_${index === 0 ? 'a' : 'b'}`, occupied),
    sets: input.changes.map(
      (change) => `${change.key}=${JSON.stringify(change[version])}`,
    ),
  }))
  return {
    plan: {
      sourceWorkspaceId: input.sourceWorkspaceId,
      prefix,
      fromStep: earliestAffectedStep(
        input.changes.map(({ key }) => key.slice(key.indexOf(':') + 1)),
        input.requestedStep,
      ),
      kind: 'parameter',
      variants,
      summary: input.changes
        .map(({ key, current, proposed }) => `${key} ${current} → ${proposed}`)
        .join(', '),
    },
  }
}
export function planParameterSweep(input: {
  sourceWorkspaceId: string
  prefix: string
  kind: SweepBatchRecord['kind']
  key: string
  values: string
  requestedStep?: string
  occupiedIds?: readonly string[]
}): PlanResult {
  const prefix = input.prefix.trim()
  const key = input.kind === 'frequency' ? frequencyKey : normalizedKey(input.key.trim())
  if (!input.sourceWorkspaceId) return { error: 'source' }
  if (!/^[a-z][a-z0-9_-]{0,39}$/i.test(prefix)) return { error: 'prefix' }
  if (!parameterKeyPattern.test(key) || historicalParameter(key)) return { error: 'key' }
  const values = input.values.split(',').map((value) => value.trim())
  if (
    values.length < 2 ||
    values.length > 20 ||
    values.some((value) => !value || [...value].some((character) => character < ' '))
  )
    return { error: 'values' }
  const parsed = values.map((value) => {
    try {
      return JSON.parse(value) as unknown
    } catch {
      return value
    }
  })
  if (new Set(parsed.map((value) => JSON.stringify(value))).size !== parsed.length)
    return { error: 'values' }
  if (key === frequencyKey && parsed.some((value) => !finiteMetric(value) || value <= 0))
    return { error: 'frequency' }
  if (
    key === densityKey &&
    parsed.some((value) => !finiteMetric(value) || value <= 0 || value > 1)
  )
    return { error: 'density' }

  const occupied = new Set(input.occupiedIds?.map((id) => id.toLowerCase()))
  const variants = parsed.map((value, index) => {
    const slug = String(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 35)
    return {
      id: uniqueWorkspaceId(`${prefix}_${slug || index + 1}`, occupied),
      sets: [`${key}=${JSON.stringify(value)}`],
    }
  })
  return {
    plan: {
      sourceWorkspaceId: input.sourceWorkspaceId,
      prefix,
      kind: input.kind,
      fromStep: earliestAffectedStep([key], input.requestedStep),
      summary: `${key} = ${values.join(', ')}`,
      variants,
    },
  }
}
