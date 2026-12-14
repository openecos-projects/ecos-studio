import {
  evaluateDesignSpec,
  type SpecActionKind,
} from '@/components/project-hub/specContract'
import type { AnalysisTab } from './workbenchNavigation'

const labels = {
  frequency: 'specFrequency',
  setup: 'specSetup',
  hold: 'specHold',
  area: 'specArea',
  drc: 'specDrc',
  power: 'specPower',
  'ir-drop': 'specIrDrop',
} as const
export const specGapDestination = {
  clock_tune: { tab: 'params' },
  timing_tune: { tab: 'analysis', analysis: 'timing' },
  drc_inspect: { tab: 'analysis', analysis: 'verification' },
  area_tune: { tab: 'params' },
  power_inspect: { tab: 'analysis', analysis: 'power' },
} as const satisfies Record<
  SpecActionKind,
  { tab: 'params' } | { tab: 'analysis'; analysis: AnalysisTab }
>

export function workbenchSpecScorecard(...args: Parameters<typeof evaluateDesignSpec>) {
  const { overall, passed, total, items } = evaluateDesignSpec(...args)
  const gap = items.find(({ status }) => status === 'fail')
  const destination = gap && specGapDestination[gap.actionKind]
  return {
    overall,
    passed,
    total,
    topGap:
      gap && destination
        ? {
            action: gap.actionKind,
            label: labels[gap.id],
            delta: gap.deltaText,
            actionLabel:
              destination.tab === 'analysis' ? destination.analysis : ('params' as const),
          }
        : undefined,
  }
}

export type WorkbenchSpecScorecard = ReturnType<typeof workbenchSpecScorecard>
