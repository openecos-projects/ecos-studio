import { validateMpc66Manifest } from './mpcSpec.ts'

/** Coordinates and unrotated master dimensions are in micrometers. */
export interface MacroRect {
  lx: number
  ly: number
  hx: number
  hy: number
}
export interface MacroPlacement {
  instance: string
  orientation: string
  x: number
  y: number
  width: number
  height: number
}
export interface MacroIssue {
  code: 'name' | 'geometry' | 'orientation' | 'collision' | 'bounds' | 'halo' | 'mpc66_v1'
  severity: 'error' | 'warning'
  instances: string[]
  message: string
}
export interface MacroProposalGeometry {
  placements: MacroPlacement[]
  beforePlacements: MacroPlacement[]
  dieArea: MacroRect
  coreArea: MacroRect | null
  haloUm?: number
  mpcManifest?: unknown
}
export function rectsOverlap(a: MacroRect, b: MacroRect) {
  return a.lx < b.hx && b.lx < a.hx && a.ly < b.hy && b.ly < a.hy
}
export function rectFitsInside(r: MacroRect, b: MacroRect) {
  return r.lx >= b.lx && r.ly >= b.ly && r.hx <= b.hx && r.hy <= b.hy
}
export function placementRect(p: MacroPlacement, halo = 0): MacroRect {
  const rotated = ['R90', 'R270', 'MX90', 'MY90'].includes(p.orientation)
  return {
    lx: p.x - halo,
    ly: p.y - halo,
    hx: p.x + (rotated ? p.height : p.width) + halo,
    hy: p.y + (rotated ? p.width : p.height) + halo,
  }
}
export function validateMacroPlacementsProposal(input: MacroProposalGeometry) {
  const issues: MacroIssue[] = []
  const issue = (code: MacroIssue['code'], message: string, ...instances: string[]) =>
    issues.push({
      code,
      message,
      instances,
      severity: code === 'halo' ? 'warning' : 'error',
    })
  const names = new Set<string>()
  const bounds = input.coreArea ?? input.dieArea
  if (
    !Object.values(bounds).every(Number.isFinite) ||
    bounds.hx <= bounds.lx ||
    bounds.hy <= bounds.ly
  )
    issue('bounds', 'Invalid placement bounds')
  if (input.haloUm !== undefined && (!Number.isFinite(input.haloUm) || input.haloUm < 0))
    issue('geometry', 'Invalid halo')
  for (const [index, p] of input.placements.entries()) {
    if (
      typeof p.instance !== 'string' ||
      !/^[\w./$-]+(?:\[\d+\][\w./$-]*)*$/.test(p.instance) ||
      names.has(p.instance)
    )
      issue('name', 'Invalid or duplicate macro instance', p.instance)
    names.add(p.instance)
    if (
      ![p.x, p.y, p.width, p.height].every(Number.isFinite) ||
      p.width <= 0 ||
      p.height <= 0
    )
      issue('geometry', 'Missing or invalid macro geometry', p.instance)
    if (
      !['R0', 'R90', 'R180', 'R270', 'MX', 'MY', 'MX90', 'MY90'].includes(p.orientation)
    )
      issue('orientation', 'Invalid orientation', p.instance)
    if (!rectFitsInside(placementRect(p), bounds))
      issue('bounds', input.coreArea ? 'Outside core' : 'Outside die', p.instance)
    for (let j = 0; j < index; j++) {
      const q = input.placements[j]!
      if (rectsOverlap(placementRect(p), placementRect(q)))
        issue('collision', 'Macro interiors overlap', p.instance, q.instance)
      else if (
        input.haloUm &&
        rectsOverlap(placementRect(p, input.haloUm), placementRect(q, input.haloUm))
      )
        issue('halo', 'Macro halos overlap', p.instance, q.instance)
    }
  }
  if (input.mpcManifest !== undefined) {
    try {
      validateMpc66Manifest(input.mpcManifest)
    } catch (error) {
      issue('mpc66_v1', String(error))
    }
  }
  const blockingCount = issues.filter((i) => i.severity === 'error').length
  return {
    passed: !blockingCount,
    blockingCount,
    warningCount: issues.length - blockingCount,
    issues,
  }
}
