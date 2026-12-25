import {
  isAbsoluteLocalPath,
  normalizeLocalPath,
  resolveContainedLocalPath,
  type PdkInstallationSnapshot,
} from '@ecos-studio/shared'

export const dimensions = ['cell', 'corner', 'voltage', 'temperature'] as const
export type Dimension = (typeof dimensions)[number]
export type Library = Record<Dimension, string> & { path: string; file: string }

// Limit automatic choices to the standard-cell conventions shipped with ICS55.
// In particular, IO libraries may contain two voltages in the same name.
const basic =
  /^ICsprout55_9T(SVT|HVT|LVT)_(tt|ss|ff)_v(\d+p\d+)_(-?\d+)c_basic_nldm\.lib$/i
const legacy =
  /^ics55_LLSC_(H7C[RHL])_(typ_tt|(?:ff|ss)_r?c(?:best|worst))_(\d+p\d+)_(m?\d+)_nldm\.lib$/i

export function parseLibrary(file: string) {
  const match = basic.exec(file) ?? legacy.exec(file)
  if (!match) return
  const [, cell, corner, voltage, temperature] = match
  return {
    cell: cell.toUpperCase(),
    corner: corner.toUpperCase().replace('TYP_TT', 'TT').replace('_', ' · '),
    voltage: voltage.replace(/p/i, '.') + ' V',
    temperature: temperature.replace(/^m/i, '-') + ' °C',
  }
}

export function libraryChoices(root: string, files: string[]): Library[] {
  const rows: Library[] = []
  for (const relative of new Set(files)) {
    const parts = relative.split(/[\\/]/)
    if (
      isAbsoluteLocalPath(relative) ||
      parts.includes('..') ||
      parts.some((p) => /^io$/i.test(p))
    )
      continue
    const file = parts[parts.length - 1]
    const spec = parseLibrary(file)
    if (spec)
      rows.push({ ...spec, file, path: resolveContainedLocalPath(root, relative) })
  }
  return rows
}

export function recommendedLibrary(rows: Library[]) {
  const typical = rows.filter(
    (r) =>
      (r.cell === 'SVT' || r.cell === 'H7CR') &&
      r.corner === 'TT' &&
      r.voltage === '1.2 V' &&
      r.temperature === '25 °C',
  )
  return typical.length === 1 ? typical[0] : undefined
}

export function filterChoices(rows: Library[], current: Library, field: Dimension) {
  const prefix = dimensions.slice(0, dimensions.indexOf(field))
  return rows.filter((row) => prefix.every((key) => row[key] === current[key]))
}

export function orderedInstallations(items: PdkInstallationSnapshot[], saved: string) {
  const path = normalizeLocalPath(saved).replace(/\\/g, '/')
  const priority = (item: PdkInstallationSnapshot) => {
    const root = normalizeLocalPath(item.root).replace(/\\/g, '/').replace(/\/$/, '')
    if (path.startsWith(root + '/')) return 0
    if (item.readiness !== 'ready') return 3
    if (item.familyId === 'ics55' && item.ownership === 'managed') return 1
    return 2
  }
  return items
    .filter((item) => item.readiness !== 'missing' && isAbsoluteLocalPath(item.root))
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (b.version ?? '').localeCompare(a.version ?? '', 'en', { numeric: true }) ||
        a.root.localeCompare(b.root),
    )
}

export function describeLibrary(spec: Record<Dimension, string>) {
  return dimensions.map((key) => spec[key]).join(' · ')
}
