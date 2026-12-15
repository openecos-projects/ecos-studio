import { finiteMetric } from './specContract'

export const paretoAxes = {
  'fmax-area': {
    x: 'fmaxMhz',
    y: 'dieAreaUm2',
    xLabel: 'fmax',
    yLabel: 'area',
    xUnit: 'MHz',
    yUnit: 'µm²',
  },
  'fmax-power': {
    x: 'fmaxMhz',
    y: 'totalPowerMw',
    xLabel: 'fmax',
    yLabel: 'power',
    xUnit: 'MHz',
    yUnit: 'mW',
  },
  'qor-area': {
    x: 'qorScore',
    y: 'dieAreaUm2',
    xLabel: 'qorScore',
    yLabel: 'area',
    xUnit: '',
    yUnit: 'µm²',
  },
} as const

export type ParetoAxes = keyof typeof paretoAxes

export interface ParetoWorkspace {
  id: string
  fmaxMhz?: number | null
  dieAreaUm2?: number | null
  totalPowerMw?: number | null
  drcCount?: number | null
  qorScore?: number | null
  isBaseline?: boolean
}

export interface ParetoPoint {
  workspace: ParetoWorkspace
  x: number
  y: number
  optimal: boolean
}

export function buildParetoScatterPoints(
  workspaces: readonly ParetoWorkspace[],
  axes: ParetoAxes = 'fmax-area',
) {
  const { x, y } = paretoAxes[axes]
  const sorted = workspaces
    .flatMap((workspace) => {
      const xValue = workspace[x]
      const yValue = workspace[y]
      return finiteMetric(xValue) && finiteMetric(yValue)
        ? [{ workspace, x: xValue, y: yValue }]
        : []
    })
    .sort((a, b) => b.x - a.x || a.y - b.y)

  // Higher X and lower Y are preferable on every supported axis pair.
  const frontier: [number, number][] = []
  let bestY = Infinity
  let bestX = Infinity
  const points: ParetoPoint[] = sorted.map((point) => {
    if (point.y < bestY) {
      bestY = point.y
      bestX = point.x
      frontier.push([bestX, bestY])
    }
    return { ...point, optimal: point.y === bestY && point.x === bestX }
  })
  return { points, frontier: frontier.reverse() }
}
