import {
  createTuningParameterFilter,
  isConfirmedCongestion,
  nextCoreUtilForCongestion,
} from '@ecos/ai-core'
import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'

export const intensities = ['conservative', 'balanced', 'aggressive'] as const
export type RecipeIntensity = (typeof intensities)[number]
export type RecipeId = 'timing' | 'congestion' | 'area'
export interface RecipeParameter {
  key: string
  current: number
  step: string
  support?: unknown
  firstAffected?: string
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
  holdWns?: number | null
  setupWns?: number | null
  drcCount?: number | null
  overflow?: number | null
  routeLaTotalOverflow?: number | null
  fixedOutline?: boolean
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
  holdMargin: ['timing_opt.hold_margin', 'Timing optimization'],
  fanout: ['cts.max_fanout', 'CTS'],
} as const

export function buildPpaRecipes(
  parameters: readonly RecipeParameter[],
  metrics: RecipeMetrics = {},
  intensity: RecipeIntensity = 'balanced',
  label: (en: string, zh: string) => string = (en) => en,
): PpaRecipe[] {
  const allowed = createTuningParameterFilter(
    parameters.map(({ key, support }) => ({ param: key, support })),
  )
  const order = ECC_FLOW_STEPS.map(persistedStepName)
  const rank = (name: string) => order.indexOf(persistedStepName(name))
  function available(key: string) {
    const parameter = parameters.find((item) => item.key === key)
    if (!parameter || !allowed(key)) return
    if (parameter.support !== undefined && !parameter.firstAffected) return
    if (parameter.firstAffected && rank(parameter.firstAffected) < 0) return
    return parameter
  }
  function firstStep(parameter: RecipeParameter, fallback: string) {
    const name = parameter.firstAffected
    return name ? ECC_FLOW_STEPS[rank(name)] : fallback
  }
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
  function congestionChange(): RecipeChange[] {
    const [key, earliestAffectedStep] = knobs.util
    const parameter = available(key)
    if (!parameter || parameter.integer) return []
    const proposed = nextCoreUtilForCongestion(
      parameter.current,
      metrics,
      metrics.dieMode === 'die_size' || metrics.dieMode === 'mpc-frame',
    )
    if (
      proposed == null ||
      proposed < (parameter.range?.[0] ?? 0) ||
      proposed > (parameter.range?.[1] ?? 1)
    )
      return []
    // A density increment has a physical meaning independent of the UI intensity.
    return [
      {
        key,
        current: parameter.current,
        proposed,
        tradeoff: congestion,
        earliestAffectedStep: firstStep(parameter, earliestAffectedStep),
        step: parameter.step,
      },
    ]
  }
  function change(
    knob: keyof typeof knobs,
    tradeoff: string,
    target: (value: number) => number,
    lower: number,
    upper: number,
  ): RecipeChange[] {
    const [key, step] = knobs[knob]
    const parameter = available(key)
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
        earliestAffectedStep: firstStep(parameter, step),
        step: parameter.step,
      },
    ]
  }
  if (
    (metrics.holdWns ?? 0) < 0 &&
    (metrics.setupWns ?? 0) >= 0 &&
    !(metrics.drcCount ?? 0)
  ) {
    const guard = label(
      'Increase hold margin. Keep floorplan.core_util and placement density unchanged.',
      '提高 Hold 裕量，禁止降低 floorplan.core_util 或布局密度修 Hold。',
    )
    const changes = change(
      'holdMargin',
      guard,
      (value) => Math.max(0.14, value + 0.08),
      0.04,
      0.25,
    )
    return [
      {
        id: 'timing',
        recommended: changes.length > 0,
        tradeoff: guard,
        changes,
        earliestAffectedStep: changes[0]?.earliestAffectedStep,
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
        ...((metrics.holdWns ?? 0) < 0
          ? []
          : change('holdMargin', timing, (value) => Math.min(value, 0.05), 0.04, 0.25)),
      ],
    },
    {
      id: 'congestion',
      recommended: isConfirmedCongestion(metrics),
      tradeoff: congestion,
      changes: [
        ...congestionChange(),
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
        metrics.dieArea != null &&
        metrics.maxDieArea != null &&
        metrics.dieArea > metrics.maxDieArea,
      tradeoff: area,
      changes: [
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
  return definitions.map((recipe) => {
    const changes = recipe.changes.sort(
      (a, b) => rank(a.earliestAffectedStep) - rank(b.earliestAffectedStep),
    )
    return {
      ...recipe,
      changes,
      recommended: recipe.recommended && changes.length > 0,
      earliestAffectedStep: changes[0]?.earliestAffectedStep,
    }
  })
}
