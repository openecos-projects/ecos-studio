import { ui } from '@/i18n/messages'
import type { PpaSummary } from '@ecos-studio/shared'
import { shallowReactive } from 'vue'

interface Run {
  estimate: PpaSummary
  workspace: string
  revision?: number
  targetProfile: string
}
// Window session only. Retain the last comparison, never design source or netlists.
export const recentPpa = shallowReactive(new Map<string, Run[]>())
export function recordPpa(key: string, run: Run) {
  const previous = recentPpa.get(key)?.[0]
  recentPpa.set(key, previous ? [run, previous] : [run])
}

export function comparePpa(after: PpaSummary, before: PpaSummary) {
  function delta(label: string, a?: number | null, b?: number | null, unit = '%') {
    const relative = unit === '%'
    const n =
      a == null || b == null || (relative && !b)
        ? null
        : relative
          ? (100 * (a - b)) / b
          : a - b
    return {
      label,
      value:
        n == null
          ? '—'
          : (n > 0 ? '+' : '') + n.toFixed(unit === 'ns' ? 3 : 2) + ' ' + unit,
      better: !n ? undefined : relative ? n < 0 : n > 0,
    }
  }
  return [
    delta('ΔWNS', after.wns, before.wns, 'ns'),
    delta('ΔPost-Synth Fmax', after.fmax, before.fmax, 'MHz'),
    delta('ΔMapped Area', after.mapped, before.mapped),
    delta('ΔRecommended Die', after.die, before.die),
  ]
}

export function optimizationPrompt(estimate: PpaSummary) {
  return (
    ui(
      '请根据以下历史评估核对当前 RTL，分析最差关键路径，预览保持功能一致的流水线优化和仿真验证方案。零线负载估算，仅供参考，非物理签核。',
    ) + JSON.stringify(estimate)
  )
}
