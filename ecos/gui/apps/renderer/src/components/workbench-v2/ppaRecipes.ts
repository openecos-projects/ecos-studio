export const intensities = ['conservative', 'balanced', 'aggressive'] as const
export type RecipeIntensity = (typeof intensities)[number]
export type RecipeId = 'timing' | 'congestion' | 'area'
export interface RecipeParameter {
  key: string
  current: number
  step: string
  range?: readonly [number | null, number | null]
  integer?: boolean
}
export interface RecipeChange {
  key: string
  current: number
  proposed: number
  tradeoff: string
  earliestAffectedStep: string
  step: string
}
export interface PpaRecipe {
  id: RecipeId
  recommended: boolean
  tradeoff: string
  changes: RecipeChange[]
  earliestAffectedStep?: string
}
export interface RecipeMetrics {
  setupWns?: number | null
  drcCount?: number | null
  overflow?: number | null
  utilization?: number | null
  dieArea?: number | null
  maxDieArea?: number | null
  dieMode?: string
}

const scale = { conservative: 0.6, balanced: 1, aggressive: 1.5 }
const knobs = {
  util: ['floorplan.core_util', 'preFloorplan'],
  density: ['place.target_density', 'place'],
  overflow: ['place.stop_overflow', 'place'],
  cellPadding: ['place.cell_padding_sites', 'place'],
  holdMargin: ['timing_opt.hold_margin', 'timingOptimization'],
  fanout: ['cts.max_fanout', 'CTS'],
} as const

export function buildPpaRecipes(
  parameters: readonly RecipeParameter[],
  metrics: RecipeMetrics = {},
  intensity: RecipeIntensity = 'balanced',
  label: (en: string, zh: string) => string = (en) => en,
): PpaRecipe[] {
  const timing = label(
    'Tighter placement and CTS constraints may increase buffering, runtime, area and power. Recheck hold.',
    '更严格的布局和 CTS 约束可能增加缓冲器、耗时、面积和功耗。请复查保持时间。',
  )
  const congestion = label(
    'Lower density gives routing more space, with potential area and wire-length cost.',
    '降低密度可增加布线空间，但可能增加面积和线长。',
  )
  const area = label(
    'A more compact floorplan may increase congestion and reduce timing margin.',
    '更紧凑的布局可能增加拥塞并减少时序裕量。',
  )
  function change(
    knob: keyof typeof knobs,
    tradeoff: string,
    target: (value: number) => number,
    lower: number,
    upper: number,
  ): RecipeChange[] {
    const [key, step] = knobs[knob]
    const parameter = parameters.find((param) => param.key === key)
    if (!parameter || !Number.isFinite(parameter.current)) return []
    const { current, range } = parameter
    const desired = target(current)
    if (desired === current) return []
    const precision =
      parameter.integer || knob === 'fanout' || knob === 'cellPadding' ? 1 : 1000
    const min = Math.ceil(Math.max(lower, range?.[0] ?? lower) * precision)
    const max = Math.floor(Math.min(upper, range?.[1] ?? upper) * precision)
    if (min > max) return []
    const proposed =
      Math.max(
        min,
        Math.min(
          max,
          Math.round((current + (desired - current) * scale[intensity]) * precision),
        ),
      ) / precision
    if ((proposed - current) * (desired - current) <= 0) return []
    return [
      {
        key,
        current,
        proposed,
        tradeoff,
        earliestAffectedStep: step,
        step: parameter.step,
      },
    ]
  }
  const definitions: PpaRecipe[] = [
    {
      id: 'timing',
      recommended: (metrics.setupWns ?? 0) < 0,
      tradeoff: timing,
      changes: [
        ...change('overflow', timing, (value) => Math.min(value, 0.08), 0.04, 1),
        ...change(
          'density',
          timing,
          (value) => (value > 0.48 ? value - 0.08 : value),
          0.35,
          1,
        ),
        ...change('fanout', timing, (value) => Math.min(value, 16), 8, 200),
        ...change('holdMargin', timing, (value) => Math.min(value, 0.05), 0.04, 0.25),
      ],
    },
    {
      id: 'congestion',
      recommended: (metrics.drcCount ?? 0) > 0 || (metrics.overflow ?? 0) > 0,
      tradeoff: congestion,
      changes: [
        ...change(
          'util',
          congestion,
          (value) => (value > 0.15 ? value - 0.08 : value),
          0.15,
          1,
        ),
        ...change(
          'density',
          congestion,
          (value) => (value > 0.25 ? value - 0.1 : value),
          0.25,
          1,
        ),
        ...change('cellPadding', congestion, (value) => (value < 1 ? 1 : value), 1, 4),
        ...change(
          'fanout',
          congestion,
          (value) => (value > 16 || value < 12 ? 16 : value),
          12,
          200,
        ),
      ],
    },
    {
      id: 'area',
      recommended:
        (metrics.utilization ?? 1) < 0.45 ||
        (metrics.dieArea != null &&
          metrics.maxDieArea != null &&
          metrics.dieArea > metrics.maxDieArea),
      tradeoff: area,
      changes: [
        ...(!metrics.dieMode || metrics.dieMode === 'die_util'
          ? change(
              'util',
              area,
              (value) => (value < 0.65 ? value + 0.08 : value),
              0.01,
              0.65,
            )
          : []),
        ...change(
          'density',
          area,
          (value) => (value < 0.68 ? value + 0.08 : value),
          0.1,
          0.68,
        ),
      ],
    },
  ]
  return definitions.map((recipe) => ({
    ...recipe,
    earliestAffectedStep: recipe.changes[0]?.earliestAffectedStep,
  }))
}
