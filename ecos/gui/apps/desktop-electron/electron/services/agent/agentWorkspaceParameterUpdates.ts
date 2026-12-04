import {
  buildWorkspaceKnobIndex,
  type DesktopAgentWorkspaceRerunParameterPatch,
  type WorkspaceParameterCatalogEntry,
} from '@ecos-studio/shared'
import { workspaceParameterCatalogSnapshot } from '../workspaceParameterCatalogCache'

type ParameterValue = DesktopAgentWorkspaceRerunParameterPatch['value']
type ValueKind =
  | 'boolean'
  | 'integer'
  | 'number'
  | 'positive'
  | 'string'
  | 'int-list'
  | 'str-list'

type Knob = {
  kind: ValueKind
  parameter: string
  step?: string
  applicableSteps?: string[]
  range?: readonly [number, number]
  transform?: (value: ParameterValue) => ParameterValue
}

const workspace = (
  id: string,
  kind: ValueKind,
  range?: readonly [number, number],
): Knob => ({
  kind,
  parameter: id,
  ...(id.startsWith('place.') ? { step: 'placement' } : {}),
  range,
})
const numericString = (
  id: string,
  kind: 'integer' | 'number',
  range?: readonly [number, number],
): Knob => ({
  ...workspace(id, kind, range),
  transform: (value) => String(value),
})

const LEGACY_KNOB_ALIASES: Record<string, string> = {
  'floorplan.utilitization': 'floorplan.utilization',
}

// Built-in fallback table, used when the ECC parameter catalog carries no
// knob_id fields (old ECC). Keys are Agent knob ids; `parameter` is the ECC
// spec key the value is written to. 'floorplan.utilitization' is the legacy
// misspelled knob id kept as a read alias for at least one release cycle.
const builtinKnobs: Record<string, Knob> = {
  'design.frequency_max': workspace('design.frequency_mhz', 'positive'),
  'floorplan.utilization': workspace('floorplan.core_util', 'number', [0.01, 1]),
  'floorplan.utilitization': workspace('floorplan.core_util', 'number', [0.01, 1]),
  'floorplan.aspect_ratio': workspace('floorplan.aspect_ratio', 'positive'),
  'floorplan.die_width': workspace(
    'floorplan.die_builder.die_size.width_micron',
    'positive',
  ),
  'floorplan.die_height': workspace(
    'floorplan.die_builder.die_size.height_micron',
    'positive',
  ),
  'place.target_density': workspace('place.target_density', 'number', [0.1, 0.95]),
  'place.target_overflow': workspace('place.stop_overflow', 'number', [0, 1]),
  'place.cell_padding_x': workspace('place.cell_padding_x', 'integer', [0, Infinity]),
  'place.routability_opt': {
    ...workspace('place.routability_opt_flag', 'boolean'),
    transform: (value) => (value ? 1 : 0),
  },
  'cts.max_fanout': workspace('cts.max_fanout', 'integer', [1, 200]),
  'route.bottom_layer': workspace('route.bottom_layer', 'string'),
  'route.top_layer': workspace('route.top_layer', 'string'),
  'place.density_weight': workspace('place.density_weight', 'number'),
  'place.gp_noise_ratio': workspace('place.gp_noise_ratio', 'number', [0, 1]),
  'place.num_threads': workspace('place.num_threads', 'integer'),
  'cts.skew_bound': numericString('cts.skew_bound', 'number', [0, 1]),
  'cts.max_buf_tran': numericString('cts.max_buf_tran', 'number'),
  'cts.root_input_slew': numericString('cts.root_input_slew', 'number'),
  'cts.max_sink_tran': numericString('cts.max_sink_tran', 'number'),
  'cts.max_cap': numericString('cts.max_cap', 'number'),
  'cts.routing_layer': workspace('cts.routing_layer', 'int-list'),
  'cts.buffer_type': workspace('cts.buffer_type', 'str-list'),
  'route.thread_number': numericString('route.RT.-thread_number', 'integer'),
  'route.enable_timing': {
    ...workspace('route.RT.-enable_timing', 'boolean'),
    transform: (value) => (value ? '1' : '0'),
  },
}

// Older ECC catalogs can advertise these numeric-string parameters as str.
// Preserve their integer shaping when the runtime explicitly lists their knob ids.
const legacyCatalogKnobShaping: Record<string, Knob> = {
  'cts.wirelength_iterations': numericString('cts.wirelength_iterations', 'integer'),
  'cts.slew_steps': numericString('cts.slew_steps', 'integer'),
  'cts.cap_steps': numericString('cts.cap_steps', 'integer'),
}

function catalogValueKind(type: unknown): ValueKind | null {
  if (typeof type !== 'string') return null
  switch (type.trim().toLowerCase()) {
    case 'boolean':
    case 'bool':
      return 'boolean'
    case 'integer':
    case 'int':
      return 'integer'
    case 'positive':
      return 'positive'
    case 'number':
    case 'float':
      return 'number'
    case 'string':
    case 'str':
    case 'enum':
      return 'string'
    case 'int-list':
    case 'list[int]':
      return 'int-list'
    case 'str-list':
    case 'list[str]':
      return 'str-list'
    default:
      return null
  }
}

function catalogRange(
  entry: WorkspaceParameterCatalogEntry,
): [number, number] | undefined {
  if (!Array.isArray(entry.range) || entry.range.length < 2) return undefined
  const [min, max] = entry.range
  if (typeof min !== 'number' || !Number.isFinite(min)) return undefined
  if (typeof max !== 'number' || !Number.isFinite(max)) return undefined
  return [min, max]
}

function intersectKnownRange(known: Knob, entryRange: Knob['range']): Knob['range'] {
  if (!entryRange) return known.range
  const baseRange =
    known.range ??
    (known.kind === 'integer'
      ? [1, Infinity]
      : known.kind === 'number' || known.kind === 'positive'
        ? [0, Infinity]
        : undefined)
  if (!baseRange) return entryRange
  return [Math.max(baseRange[0], entryRange[0]), Math.min(baseRange[1], entryRange[1])]
}

function knobFromCatalogEntry(
  knobId: string,
  entry: WorkspaceParameterCatalogEntry,
): Knob | null {
  const specKey = typeof entry.id === 'string' ? entry.id : ''
  if (!specKey) return null
  const known = builtinKnobs[knobId] ?? legacyCatalogKnobShaping[knobId]
  const applies = entry.appliesTo ?? entry.applies
  const applicableSteps =
    typeof applies === 'string'
      ? applies
          .split(',')
          .map((step) => step.trim())
          .filter(
            (step) => /^[a-z][a-z0-9_]*$/.test(step) && step !== 'all' && step !== 'pdk',
          )
      : []
  const scoped = specKey.startsWith('place.')
  const step = scoped && applicableSteps.length === 1 ? applicableSteps[0] : undefined
  if (known)
    return {
      ...known,
      parameter: specKey,
      step,
      applicableSteps,
      range: intersectKnownRange(known, catalogRange(entry)),
    }
  const kind = catalogValueKind(entry.type)
  if (!kind) return null
  const knob = workspace(specKey, kind, catalogRange(entry))
  knob.step = step
  knob.applicableSteps = applicableSteps
  if (kind === 'boolean') {
    return { ...knob, transform: (value) => (value ? 1 : 0) }
  }
  return knob
}

/**
 * Resolve the Agent knob table. When the cached ECC parameter catalog
 * carries knob_id fields, the catalog is authoritative for the whitelist and
 * the knob -> spec-key mapping. Known knobs keep their built-in kinds and
 * transforms and intersect their bounds with any catalog range. Other knobs use the
 * catalog type and range.
 * When the catalog has no knob_id fields (old ECC) or the cache is cold,
 * fall back to the built-in table.
 */
export function resolveAgentWorkspaceKnobs(): Record<string, Knob> {
  const entries = workspaceParameterCatalogSnapshot()
  const index = buildWorkspaceKnobIndex(entries)
  if (Object.keys(index).length === 0) return builtinKnobs
  const knobs: Record<string, Knob> = {}
  for (const entry of entries) {
    if (typeof entry.knob_id !== 'string' || !entry.knob_id) continue
    const knob = knobFromCatalogEntry(entry.knob_id, entry)
    if (knob) knobs[entry.knob_id] = knob
  }
  for (const [legacyId, canonicalId] of Object.entries(LEGACY_KNOB_ALIASES)) {
    const canonical = knobs[canonicalId]
    const legacy = knobs[legacyId]
    if (canonical && !legacy) knobs[legacyId] = canonical
    if (legacy && !canonical) knobs[canonicalId] = legacy
  }
  return knobs
}

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    ![...value].some((character) => character.charCodeAt(0) < 32) &&
    !/[`]|\.\.|[;&|]|\$\(/.test(value)
  )
}

function validValue(value: ParameterValue, knob: Knob): boolean {
  if (knob.kind === 'boolean') return typeof value === 'boolean'
  if (knob.kind === 'string') return validString(value)
  if (knob.kind === 'int-list' || knob.kind === 'str-list') {
    if (!Array.isArray(value) || value.length === 0 || value.length > 64) return false
    if (new Set<unknown>(value).size !== value.length) return false
    return knob.kind === 'int-list'
      ? value.every((item) => Number.isInteger(item) && Number(item) >= 1)
      : value.every(validString)
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (
    knob.kind === 'integer' &&
    (!Number.isInteger(value) || value < (knob.range?.[0] ?? 1))
  )
    return false
  if (knob.kind === 'positive' && value <= 0) return false
  if (knob.kind === 'number' && !knob.range && value < 0) return false
  return !knob.range || (value >= knob.range[0] && value <= knob.range[1])
}

function knobStep(id: string, knob: Knob): string {
  if (knob.step) return knob.step
  if (id.startsWith('design.')) return 'synthesis'
  if (id.startsWith('route.')) return 'routing'
  if (id.startsWith('cts.')) return 'cts'
  return 'pre_floorplan'
}

export function agentStepOptionSteps(): string[] {
  return [
    ...new Set(
      Object.entries(resolveAgentWorkspaceKnobs()).map(([id, knob]) =>
        knobStep(id, knob),
      ),
    ),
  ]
}

export function readAgentWorkspaceParameterValues(
  projectedParameters: Record<string, unknown>,
  stepConfigurations: Record<string, Record<string, unknown>>,
): Record<string, ParameterValue> {
  const result: Record<string, ParameterValue> = {}
  const knobs = resolveAgentWorkspaceKnobs()
  for (const [knobId, knob] of Object.entries(knobs)) {
    const canonicalId = LEGACY_KNOB_ALIASES[knobId]
    if (canonicalId && knobs[canonicalId]) continue
    const key = knob.step ? `${knob.step}:${knob.parameter}` : knob.parameter
    const value =
      stepConfigurations[knobStep(knobId, knob)]?.[knob.parameter] ??
      projectedParameters[key]
    let normalized = value
    if (
      knob.kind === 'boolean' &&
      (value === 0 || value === 1 || value === '0' || value === '1')
    ) {
      normalized = value === 1 || value === '1'
    } else if (
      (knob.kind === 'integer' || knob.kind === 'number' || knob.kind === 'positive') &&
      typeof value === 'string' &&
      Number.isFinite(Number(value))
    ) {
      normalized = Number(value)
    }
    if (
      typeof normalized === 'boolean' ||
      typeof normalized === 'string' ||
      (typeof normalized === 'number' && Number.isFinite(normalized)) ||
      (Array.isArray(normalized) &&
        normalized.length > 0 &&
        normalized.every(
          (item) =>
            typeof item === 'string' ||
            (typeof item === 'number' && Number.isFinite(item)),
        ))
    ) {
      result[knobId] = normalized
    }
  }
  return result
}

export function deriveAgentWorkspaceParameterUpdates(
  patch: DesktopAgentWorkspaceRerunParameterPatch[],
): {
  workspace_parameters: Record<string, unknown>
  step_configurations: []
} | null {
  const workspaceParameters: Record<string, unknown> = {}
  const valuesByParameter = new Map<string, ParameterValue>()
  const knobs = resolveAgentWorkspaceKnobs()
  for (const item of patch) {
    const knob = knobs[item.knob_id]
    if (!knob || !validValue(item.value, knob)) return null
    const value = knob.transform?.(item.value) ?? item.value
    const scoped = knob.parameter.startsWith('place.')
    if (
      item.step &&
      (!scoped || !(knob.applicableSteps ?? [knob.step]).includes(item.step))
    )
      return null
    const step = item.step ?? knob.step
    if (scoped && !step) return null
    const key = step ? `${step}:${knob.parameter}` : knob.parameter
    const previous = valuesByParameter.get(key)
    const conflicting =
      previous !== undefined &&
      (Array.isArray(previous) || Array.isArray(value)
        ? !Array.isArray(previous) ||
          !Array.isArray(value) ||
          previous.length !== value.length ||
          previous.some((item, index) => !Object.is(item, value[index]))
        : !Object.is(previous, value))
    if (conflicting) return null
    valuesByParameter.set(key, value)
    workspaceParameters[key] = Array.isArray(value) ? [...value] : value
  }
  return {
    workspace_parameters: workspaceParameters,
    step_configurations: [],
  }
}
