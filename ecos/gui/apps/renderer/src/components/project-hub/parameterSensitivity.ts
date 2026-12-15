import { finiteMetric } from './specContract'
import type { ParetoWorkspace } from './ppaPareto'

export const sensitivityMetrics = {
  setupWnsNs: { label: 'setup', better: 1 },
  fmaxMhz: { label: 'fmax', better: 1 },
  dieAreaUm2: { label: 'area', better: -1 },
  drcCount: { label: 'drc', better: -1 },
  qorScore: { label: 'qorScore', better: 1 },
} as const

export type SensitivityMetric = keyof typeof sensitivityMetrics

export interface SensitivityWorkspace extends ParetoWorkspace {
  workspaceParameters: Record<string, unknown>
  setupWnsNs?: number | null
}

interface ParameterImpact {
  key: string
  min: number
  max: number
  spread: number
  impactScore: number
  direction: 'higher-better' | 'lower-better' | null
  sampleCount: number
}

export function analyzeParameterSensitivity(
  workspaces: readonly SensitivityWorkspace[],
  target: SensitivityMetric = 'setupWnsNs',
): ParameterImpact[] {
  const byParameter = new Map<string, { value: number; metric: number }[]>()
  for (const workspace of workspaces) {
    const metric = workspace[target]
    if (!finiteMetric(metric)) continue
    for (const [key, value] of Object.entries(workspace.workspaceParameters)) {
      if (!finiteMetric(value)) continue
      const samples = byParameter.get(key) ?? []
      samples.push({ value, metric })
      byParameter.set(key, samples)
    }
  }
  return [...byParameter]
    .flatMap(([key, samples]): ParameterImpact[] => {
      const sampleCount = samples.length
      const values = samples.map(({ value }) => value)
      const min = Math.min(...values)
      const max = Math.max(...values)
      if (sampleCount < 2 || min === max) return []
      const metrics = samples.map(({ metric }) => metric)
      // Scale first to keep covariance stable for parameters with very different units.
      const normalize = (data: number[]) => {
        const scale = Math.max(...data.map(Math.abs)) || 1
        const scaled = data.map((value) => value / scale)
        const mean = scaled.reduce((sum, value) => sum + value, 0) / sampleCount
        return scaled.map((value) => value - mean)
      }
      const x = normalize(values)
      const y = normalize(metrics)
      const sumSquares = (data: number[]) =>
        data.reduce((sum, value) => sum + value ** 2, 0)
      const divisor = Math.sqrt(sumSquares(x)) * Math.sqrt(sumSquares(y))
      const correlation = divisor
        ? x.reduce((sum, value, index) => sum + value * y[index], 0) / divisor
        : 0
      const impactScore = Math.min(1, Math.abs(correlation))
      return [
        {
          key,
          min,
          max,
          spread: max - min,
          impactScore,
          sampleCount,
          direction:
            impactScore < 1e-12
              ? null
              : correlation * sensitivityMetrics[target].better > 0
                ? 'higher-better'
                : 'lower-better',
        },
      ]
    })
    .sort(
      (a, b) =>
        b.impactScore - a.impactScore ||
        b.sampleCount - a.sampleCount ||
        a.key.localeCompare(b.key),
    )
}
