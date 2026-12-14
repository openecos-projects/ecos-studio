import type { InjectionKey, ComputedRef } from 'vue'
import { eccFlowStepKey, type ChipViewerSelectionEvent } from '@ecos-studio/shared'
import type { StaCriticalPath } from './flow-insights/flowInsightsData'
export const layoutSelectionKey: InjectionKey<
  ComputedRef<ChipViewerSelectionEvent | undefined>
> = Symbol('layoutSelection')
export function stageInstance(pin: string) {
  const separator = Math.max(pin.lastIndexOf('/'), pin.lastIndexOf(':'))
  return separator > 0 ? pin.slice(0, separator) : undefined
}
export function timingTargetId(path: StaCriticalPath) {
  const prefix = `sta_timing:${path.corner}:${path.analysisType}:`
  return path.id.startsWith(prefix)
    ? `${path.corner}:${path.id.slice(prefix.length)}`
    : path.id
}
export function checklistProbe(step: string) {
  switch (eccFlowStepKey(step)) {
    case 'drc':
      return { kind: 'drc', id: '0' } as const
    case 'cts':
      return { kind: 'clock_tree' } as const
    case 'sta':
      return { kind: 'timing_path', id: '0' } as const
    case 'antennacheck':
      return { kind: 'antenna', id: '0' } as const
    case 'lvs':
      return { kind: 'lvs', id: '0' } as const
    case 'emir':
      return { kind: 'bbox', overlay: 'ir' } as const
  }
}
