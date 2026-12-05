import type { ProjectManifest } from '@ecos-studio/shared'
import { workspaceParameterKey } from '@/components/step-config/stepConfigSession'
import { workspaceParameters } from './projectHubWorkspaces'

export const physicalConstraintFields = [
  { key: 'floorplan.core_util', label: 'coreUtilization', min: 0.05, max: 0.95 },
  { key: 'floorplan.aspect_ratio', label: 'aspectRatio', min: 0.2, max: 5 },
  { key: 'place.target_density', label: 'placementTargetDensity', min: 0.1, max: 1 },
  { key: 'cts.skew_bound', label: 'ctsSkewBound', min: 0 },
  { key: 'cts.max_buf_tran', label: 'ctsMaxBufferTransition', min: 0 },
  { key: 'design.frequency_mhz', label: 'targetFrequency' },
] as const

type ConstraintField = (typeof physicalConstraintFields)[number]
type ConstraintKey = ConstraintField['key']
export type PhysicalConstraintDraft = Partial<Record<ConstraintKey, string>>
export type PhysicalConstraintPatch = Partial<Record<ConstraintKey, number>>

function numericValue(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const text = value.trim()
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return undefined
    value = Number(text)
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function readPhysicalConstraints(
  manifest: ProjectManifest | undefined,
  workspaceId: string,
) {
  const parameters = workspaceParameters(manifest, workspaceId)
  const values: PhysicalConstraintPatch = {}
  for (const { key } of physicalConstraintFields) {
    const scoped = workspaceParameterKey('placement', key)
    const value = numericValue(parameters[scoped] ?? parameters[key])
    if (value !== undefined) values[key] = value
  }
  return { values, hasSdc: Boolean(manifest?.base_design.sdc?.trim()) }
}

type ConstraintError =
  | { key: 'constraintNumber' | 'constraintPositive' | 'constraintNonnegative' }
  | { key: 'constraintRange'; min: number; max: number }

export function validatePhysicalConstraints(
  current: ReturnType<typeof readPhysicalConstraints>,
  draft: PhysicalConstraintDraft,
) {
  const patch: PhysicalConstraintPatch = {}
  const errors: Partial<Record<ConstraintKey, ConstraintError>> = {}
  for (const field of physicalConstraintFields) {
    const { key } = field
    const text = draft[key]
    if (text === undefined || (current.hasSdc && key === 'design.frequency_mhz')) continue
    const original = current.values[key]
    if (!text.trim() && original === undefined) continue
    const value = numericValue(text)
    if (value !== undefined && value === original) continue

    if (value === undefined) errors[key] = { key: 'constraintNumber' }
    else if ('max' in field && (value < field.min || value > field.max)) {
      errors[key] = { key: 'constraintRange', min: field.min, max: field.max }
    } else if ('min' in field && value < field.min) {
      errors[key] = { key: 'constraintNonnegative' }
    } else if (key === 'design.frequency_mhz' && value <= 0) {
      errors[key] = { key: 'constraintPositive' }
    } else {
      patch[key] = value
    }
  }
  const valid = Object.keys(errors).length === 0
  return { valid, errors, patch: valid ? patch : {} }
}
