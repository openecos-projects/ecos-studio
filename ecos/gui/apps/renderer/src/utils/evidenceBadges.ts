import type { AutopilotSessionSnapshot } from '@ecos-studio/shared'

export function scoutBadge(
  scout: Pick<
    NonNullable<AutopilotSessionSnapshot['scout']>,
    'status' | 'mode' | 'setupWnsNs' | 'estimatedFmaxMhz'
  >,
  noClock?: boolean,
) {
  if (scout.status === 'failed') return '摸底失败'
  if (scout.status === 'pending') return '摸底排队中'
  if (scout.status === 'running') return '摸底进行中'
  if (noClock) return '组合逻辑摸底'
  if (scout.mode !== 'full_sta') return '快速摸底'
  if (Number.isFinite(scout.setupWnsNs)) return '时序已校准'
  return Number.isFinite(scout.estimatedFmaxMhz) ? '已有主频估算' : '时序数据不足'
}

export function unplacedMacros(metrics: readonly { id: string; value: number }[]) {
  const counts = metrics
    .filter(
      (m) =>
        /(?:^|_)unplaced_macros$/.test(m.id) && Number.isFinite(m.value) && m.value >= 0,
    )
    .map((m) => m.value)
  return counts.length ? Math.max(...counts) : undefined
}
