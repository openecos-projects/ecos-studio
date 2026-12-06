import type { ChipViewerBoundingBox } from '@ecos-studio/shared'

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

export function extractFloorplanGeometry(
  rawDbJson: unknown,
  macroTclText?: string | null,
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
    macros: parseMacroPlacements(macroTclText),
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
