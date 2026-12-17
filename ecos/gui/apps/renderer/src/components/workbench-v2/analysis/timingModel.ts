import type {
  EngineeringTimingEnrichment as Timing,
  EngineeringTimingSlack as Slack,
} from '@ecos-studio/shared'
import type { AnalysisTone } from './analysisTypes'
import { num } from './analysisFormat'

export const modes = ['setup', 'hold'] as const
export function cornersBySlack(timing: Timing, mode: (typeof modes)[number]) {
  const hasPaths = (name: string) =>
    Number(timing.pathsByCorner[name]?.some((p) => p.analysisType === mode) ?? false)
  return [...timing.corners].sort(
    (a, b) =>
      (a[mode].wnsNs ?? Infinity) - (b[mode].wnsNs ?? Infinity) ||
      hasPaths(b.corner) - hasPaths(a.corner),
  )
}
export function worst(timing: Timing, mode: (typeof modes)[number]) {
  return cornersBySlack(timing, mode)[0]
}
export function slackTone(s?: Slack | null): AnalysisTone {
  if ((s?.wnsNs ?? 0) < 0 || (s?.tnsNs ?? 0) < 0 || (s?.nvp ?? 0) > 0) return 'bad'
  return s?.wnsNs == null ? 'neutral' : 'good'
}
export function drvCounts(drv: Timing['drv']) {
  return [
    drv.maxTransitionViolations,
    drv.maxCapacitanceViolations,
    drv.maxFanoutViolations,
  ]
}
export function drvTone(drv: Timing['drv']): AnalysisTone {
  if (drv.status === 'blocked' || drvCounts(drv).some((v) => v != null && v > 0))
    return 'bad'
  if (drv.status === 'warning') return 'warn'
  return drv.status === 'pass' ? 'good' : 'neutral'
}
export function slackText(s: Slack | null) {
  return [num(s?.wnsNs, 4), num(s?.tnsNs, 4), num(s?.nvp)].join(' / ')
}
