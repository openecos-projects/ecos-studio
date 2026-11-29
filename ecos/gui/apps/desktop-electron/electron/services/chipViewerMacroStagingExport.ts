import {
  DEF_TO_R_ORIENT,
  type DefComponents,
  type MacroStagingManifest,
} from './chipViewerMacroStaging'

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Macro staging export must contain objects')
  }
  return Object.fromEntries(Object.entries(value))
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error('Macro staging export contains an invalid integer')
  }
  return value
}

function coordinate(value: unknown): number {
  return integer(value, -2_147_483_648, 2_147_483_647)
}

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Macro staging export contains an invalid name')
  }
  return value
}

/** A schema-1 output/macro-staging.json can supply macro data for unsupported EccDB codecs. */
export function parseExportedMacroStaging(raw: string): {
  defComponents: DefComponents
  manifest: MacroStagingManifest
} {
  const source = object(JSON.parse(raw))
  if (source.schema !== 1 || !Array.isArray(source.macros)) {
    throw new Error('Macro staging export has an unsupported schema')
  }
  const dbuPerMicron = integer(source.dbuPerMicron, 1)
  const bounds = object(source.dieArea)
  const dieArea = {
    lx: coordinate(bounds.lx),
    ly: coordinate(bounds.ly),
    hx: coordinate(bounds.hx),
    hy: coordinate(bounds.hy),
  }
  if (dieArea.lx >= dieArea.hx || dieArea.ly >= dieArea.hy) {
    throw new Error('Macro staging export has invalid die bounds')
  }
  const defComponents: DefComponents = { dbuPerMicron, dieArea, components: [] }
  const names = new Set<string>()
  const macros = source.macros.map((record: unknown) => {
    const macro = object(record)
    const instance = name(macro.name)
    const master = name(macro.master)
    const orientation = Object.entries(DEF_TO_R_ORIENT).find(
      ([, orient]) => orient === macro.orient,
    )
    if (names.has(instance) || !orientation || typeof macro.placed !== 'boolean') {
      throw new Error(`Macro staging export has an invalid instance: ${instance}`)
    }
    names.add(instance)
    const x = coordinate(macro.xDbu ?? (macro.placed ? undefined : 0))
    const y = coordinate(macro.yDbu ?? (macro.placed ? undefined : 0))
    defComponents.components.push({
      name: instance,
      master,
      placed: macro.placed,
      orient: orientation[0],
      x,
      y,
    })
    const saved =
      macro.savedPlacement === undefined ? undefined : object(macro.savedPlacement)
    return {
      name: instance,
      master,
      orient: orientation[1],
      placed: macro.placed,
      xDbu: x,
      yDbu: y,
      widthDbu: integer(macro.widthDbu, 1),
      heightDbu: integer(macro.heightDbu, 1),
      savedPlacement: saved
        ? { xDbu: coordinate(saved.xDbu), yDbu: coordinate(saved.yDbu) }
        : undefined,
    }
  })
  const stdcells =
    source.stdcellStaging === undefined ? undefined : object(source.stdcellStaging)
  const stdcellStaging = stdcells
    ? { count: integer(stdcells.count, 1), areaDbu: integer(stdcells.areaDbu, 0) }
    : undefined
  return {
    defComponents,
    manifest: { schema: 1, dbuPerMicron, dieArea, macros, stdcellStaging },
  }
}
