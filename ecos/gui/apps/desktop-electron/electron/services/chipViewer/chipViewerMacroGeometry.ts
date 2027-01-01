import type { MacroRect } from '@ecos-studio/shared'
import type { MacroGeometry } from '../copilot/copilotProposals'
import { DEF_TO_R_ORIENT } from '../chipViewerMacroStaging'

export const R_ORIENTATIONS: ReadonlySet<string> = new Set(Object.values(DEF_TO_R_ORIENT))

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseArea(value: unknown): MacroRect {
  if (!isRecord(value)) throw new Error('Invalid native macro geometry bounds')
  const { lx, ly, hx, hy } = value
  if (
    !isFiniteNumber(lx) ||
    !isFiniteNumber(ly) ||
    !isFiniteNumber(hx) ||
    !isFiniteNumber(hy) ||
    lx >= hx ||
    ly >= hy
  )
    throw new Error('Invalid native macro geometry bounds')
  return { lx, ly, hx, hy }
}

export function parseMacroGeometry(stdout: string): MacroGeometry {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    throw new Error('Chip Viewer returned invalid macro geometry JSON')
  }
  if (!isRecord(data)) throw new Error('Invalid native macro geometry')
  const { inventory, dbuPerMicron, dieArea, coreArea } = data
  if (
    typeof dbuPerMicron !== 'number' ||
    !Number.isSafeInteger(dbuPerMicron) ||
    dbuPerMicron <= 0 ||
    dbuPerMicron > 0xffff_ffff ||
    !Array.isArray(inventory)
  )
    throw new Error('Invalid native macro geometry')

  const names = new Set<string>()
  const macros = inventory.map((item: unknown) => {
    if (!isRecord(item)) throw new Error('Invalid native macro geometry inventory')
    const { instance, orientation, placed, x, y, width, height } = item
    if (
      typeof instance !== 'string' ||
      !instance.trim() ||
      names.has(instance) ||
      typeof orientation !== 'string' ||
      !R_ORIENTATIONS.has(orientation) ||
      typeof placed !== 'boolean' ||
      !isFiniteNumber(x) ||
      !isFiniteNumber(y) ||
      !isFiniteNumber(width) ||
      width <= 0 ||
      !isFiniteNumber(height) ||
      height <= 0
    )
      throw new Error('Invalid native macro geometry inventory')
    names.add(instance)
    return { instance, orientation, placed, x, y, width, height }
  })
  return {
    inventory: macros,
    dbuPerMicron,
    dieArea: parseArea(dieArea),
    coreArea: coreArea === null ? null : parseArea(coreArea),
  }
}
