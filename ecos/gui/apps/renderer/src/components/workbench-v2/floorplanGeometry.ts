import type { ChipViewerBoundingBox } from '@ecos-studio/shared'

export const MACRO_ORIENTATIONS = [
  'R0',
  'R90',
  'R180',
  'R270',
  'MX',
  'MY',
  'MX90',
  'MY90',
] as const
export type MacroOrientation = (typeof MACRO_ORIENTATIONS)[number]
export type MacroPlacementRecord = {
  instance: string
  x: number
  y: number
  orientation: MacroOrientation
}

type MacroPlacementDraft = Record<keyof MacroPlacementRecord, unknown>
type DieBounds = { width: number | null; height: number | null }

export interface MacroLocation {
  name: string
  x: number
  y: number
  width: number | null
  height: number | null
  orient: string | null
}

export interface MacroFocusTarget {
  name: string
  bbox?: ChipViewerBoundingBox
}

type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : {}
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function numeric(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

function isMacroOrientation(value: unknown): value is MacroOrientation {
  return MACRO_ORIENTATIONS.some((orientation) => orientation === value)
}

export function validateMacroPlacementDrafts(
  drafts: readonly MacroPlacementDraft[],
  dieBounds?: DieBounds,
  label: (en: string, zh: string) => string = (en) => en,
) {
  const errors: string[] = []
  const warnings: string[] = []
  const entries: MacroPlacementRecord[] = []
  const seen = new Set<string>()
  for (const [index, draft] of drafts.entries()) {
    const n = index + 1
    const instance = typeof draft.instance === 'string' ? draft.instance.trim() : ''
    const duplicate = seen.has(instance)
    const x = numeric(draft.x)
    const y = numeric(draft.y)
    const { orientation } = draft
    if (!instance)
      errors.push(
        label(`Row ${n} requires an instance name.`, `第 ${n} 行需要填写实例名称。`),
      )
    else if (duplicate)
      errors.push(
        label(
          `Row ${n} repeats instance "${instance}".`,
          `第 ${n} 行重复了实例 "${instance}"。`,
        ),
      )
    else seen.add(instance)
    if (x === null || y === null)
      errors.push(
        label(
          `Row ${n} requires finite X and Y coordinates.`,
          `第 ${n} 行需要填写有效的 X 和 Y 坐标。`,
        ),
      )
    const validOrientation = isMacroOrientation(orientation)
    if (!validOrientation)
      errors.push(
        label(`Row ${n} requires a valid orientation.`, `第 ${n} 行需要选择有效的朝向。`),
      )
    if (x === null || y === null) continue
    if (
      dieBounds?.width != null &&
      dieBounds.height != null &&
      (x < 0 || y < 0 || x > dieBounds.width || y > dieBounds.height)
    ) {
      warnings.push(
        label(
          `Row ${n} (${instance || 'unnamed'}) is outside the die bounds.`,
          `第 ${n} 行（${instance || '未命名'}）超出芯片边界。`,
        ),
      )
    }
    if (instance && !duplicate && validOrientation) {
      entries.push({ instance, x, y, orientation })
    }
  }
  return { valid: errors.length === 0, errors, warnings, entries }
}

export function formatMacroLocationTcl(entries: MacroPlacementRecord[]): string {
  return entries
    .map(({ instance, x, y, orientation }) => {
      // Escape Tcl word separators and substitutions in the preview.
      const word = instance.replace(/[\s[\]{}$;"\\]/g, (char) => {
        if (char === '\n') return '\\n'
        if (char === '\r') return '\\r'
        return `\\${char}`
      })
      return `placeInstance ${word} ${x} ${y} ${orientation}`
    })
    .join('\n')
}

function nonnegative(value: unknown): number | null {
  const number = numeric(value)
  return number !== null && number >= 0 ? number : null
}

function positive(value: unknown): number | null {
  const number = numeric(value)
  return number !== null && number > 0 ? number : null
}

function percentage(value: unknown): number | null {
  const ratio = nonnegative(value)
  return ratio === null || !Number.isFinite(ratio * 100) ? null : ratio * 100
}

function parseMacro(value: unknown): MacroLocation | undefined {
  const entry = record(value)
  const name = entry.name ?? entry.instance
  const orient = entry.orient ?? entry.orientation
  const x = numeric(entry.x)
  const y = numeric(entry.y)
  if (typeof name !== 'string' || !name.trim() || x === null || y === null) return
  return {
    name: name.trim(),
    x,
    y,
    width: positive(entry.width),
    height: positive(entry.height),
    orient: typeof orient === 'string' ? orient.trim() || null : null,
  }
}

function tclMacro(line: string): MacroLocation | undefined {
  const [command, ...args] =
    line
      .match(/\{[^}]*\}|"[^"]*"|[^\s]+/g)
      ?.map((token) => token.replace(/^(?:\{(.*)\}|"(.*)")$/, '$1$2')) ?? []
  if (
    command !== 'placeInstance' &&
    command !== 'place_macro' &&
    command !== 'set_macro_location'
  )
    return
  if (!args[0]?.startsWith('-')) {
    const [name, x, y, orient] = args
    return parseMacro({ name, x, y, orient })
  }

  const options = new Map<string, string>()
  for (let i = 0; i + 1 < args.length; i += 2) options.set(args[i], args[i + 1])
  const location = options.get('-location') ?? options.get('-lower_left')
  const [x, y] = location?.trim().split(/\s+/) ?? []
  return parseMacro({
    name: options.get('-name') ?? options.get('-macro_name') ?? options.get('-instance'),
    x: options.get('-x') ?? x,
    y: options.get('-y') ?? y,
    width: options.get('-width'),
    height: options.get('-height'),
    orient: options.get('-orient') ?? options.get('-orientation'),
  })
}

export function parseMacroPlacements(text?: string | null): MacroLocation[] {
  if (!text?.trim()) return []
  const json = parseJson(text)
  const entries = Array.isArray(json)
    ? json
    : (record(json).macros ?? record(json).placements ?? [json])
  const locations =
    json === null
      ? text
          .replace(/\\\r?\n/g, ' ')
          .split(/\r?\n|;/)
          .map(tclMacro)
      : Array.isArray(entries)
        ? entries.map(parseMacro)
        : []
  const byName = new Map<string, MacroLocation>()
  for (const macro of locations) {
    if (macro) byName.set(macro.name, macro)
  }
  return [...byName.values()]
}

export function mergeMacroLocations(
  fileMacros: readonly MacroLocation[],
  paramPlacements?: unknown,
): MacroLocation[] {
  const byName = new Map(fileMacros.map((macro) => [macro.name, macro]))
  if (Array.isArray(paramPlacements)) {
    for (const entry of paramPlacements) {
      const macro = parseMacro(entry)
      if (!macro) continue
      const file = byName.get(macro.name)
      byName.set(macro.name, {
        ...macro,
        width: macro.width ?? file?.width ?? null,
        height: macro.height ?? file?.height ?? null,
        orient: macro.orient ?? file?.orient ?? null,
      })
    }
  }
  return [...byName.values()]
}

export function extractFloorplanGeometry(
  rawDbJson: unknown,
  macroTclText?: string | null,
  paramPlacements?: unknown,
) {
  const db = record(typeof rawDbJson === 'string' ? parseJson(rawDbJson) : rawDbJson)
  const layout = record(db['Design Layout'])
  const stats = record(db['Design Statis'])
  const instances = record(db.Instances)
  const die = {
    width: positive(layout.die_bounding_width),
    height: positive(layout.die_bounding_height),
    area: nonnegative(layout.die_area),
    utilization: percentage(layout.die_usage),
  }
  const core = {
    width: positive(layout.core_bounding_width),
    height: positive(layout.core_bounding_height),
    area: nonnegative(layout.core_area),
    utilization: percentage(layout.core_usage),
  }
  if (!(die.width && die.height) && !(core.width && core.height)) return null

  const breakdown = (entry: unknown) => ({
    count: nonnegative(record(entry).num),
    area: nonnegative(record(entry).area),
  })
  return {
    die,
    core,
    dbu: positive(layout.design_dbu),
    instanceCount: nonnegative(stats.num_instances),
    ioPins: nonnegative(stats.num_iopins),
    nets: nonnegative(stats.num_nets),
    layers: nonnegative(stats.num_layers),
    routingLayers: nonnegative(stats.num_layers_routing),
    cutLayers: nonnegative(stats.num_layers_cut),
    pdnNets: nonnegative(stats.num_pdn),
    instanceBreakdown: {
      macros: breakdown(instances.macros),
      stdcells: breakdown(instances.stdcells),
      clock: breakdown(instances.clock),
      iopads: breakdown(instances.iopads),
    },
    macros: mergeMacroLocations(parseMacroPlacements(macroTclText), paramPlacements),
  }
}

type FloorplanGeometry = ReturnType<typeof extractFloorplanGeometry>

export function floorplanMacroCount(geometry: FloorplanGeometry): number | null {
  return geometry?.instanceBreakdown.macros.count ?? (geometry?.macros.length || null)
}

export function computeFloorplanDelta(
  current: FloorplanGeometry,
  baseline: FloorplanGeometry,
) {
  const delta = (value?: number | null, previous?: number | null) =>
    value == null || previous == null ? null : value - previous
  const percentDelta = (difference: number | null, previous?: number | null) => {
    if (difference === null || !previous) return null
    const percent = (difference / previous) * 100
    return Number.isFinite(percent) ? percent : null
  }
  const dieAreaDelta = delta(current?.die.area, baseline?.die.area)
  const coreAreaDelta = delta(current?.core.area, baseline?.core.area)
  const dimensionsChanged = (['die', 'core'] as const).some((region) =>
    (['width', 'height'] as const).some((axis) => {
      const difference = delta(current?.[region][axis], baseline?.[region][axis])
      return difference !== null && Math.abs(difference) > 1e-3
    }),
  )
  return {
    dieAreaDelta,
    dieAreaPercentDelta: percentDelta(dieAreaDelta, baseline?.die.area),
    coreAreaDelta,
    coreAreaPercentDelta: percentDelta(coreAreaDelta, baseline?.core.area),
    coreUtilizationDeltaPp: delta(current?.core.utilization, baseline?.core.utilization),
    instanceCountDelta: delta(current?.instanceCount, baseline?.instanceCount),
    macroCountDelta: delta(floorplanMacroCount(current), floorplanMacroCount(baseline)),
    dimensionsChanged,
  }
}

export function macroFocusTarget(
  macro: MacroLocation,
  dbu: number | null,
): MacroFocusTarget {
  const { name, x, y, width, height } = macro
  if (dbu === null || width === null || height === null) return { name }
  const bbox: ChipViewerBoundingBox = [
    Math.floor(x * dbu),
    Math.floor(y * dbu),
    Math.ceil((x + width) * dbu),
    Math.ceil((y + height) * dbu),
  ]
  return bbox.every((value) => value >= -2147483648 && value <= 2147483647)
    ? { name, bbox }
    : { name }
}
