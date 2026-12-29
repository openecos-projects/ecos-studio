import { summarizePpa, type PpaSummary } from '@ecos-studio/shared'
import type { TimingEstimateService } from '../timingEstimateService'

export function ppaIntent(prompt: string) {
  if (/历史评估核对当前 RTL|不要(?:重新)?(?:综合|评估)/i.test(prompt)) return
  if (/what[ -]?if|推演|高拥塞|低拥塞/i.test(prompt)) return 'ecc_timing_what_if'
  if (
    /fmax|wns|critical paths?|area\b|pipelin|\bppa\b|关键路径|面积|流水线|最高频率|时序评估/i.test(
      prompt,
    )
  )
    return 'ecc_timing_estimate'
}

// Inputs are restricted to the authorized active workspace. The model never supplies a filesystem path.
export async function runPpaTool(
  service: Pick<TimingEstimateService, 'run' | 'projectSnapshot' | 'whatIf'>,
  windowId: number,
  scope: { workspacePath: string; projectRoot: string },
  prompt: string,
  signal: AbortSignal,
): Promise<PpaSummary> {
  signal.throwIfAborted()
  const { workspacePath, projectRoot } = scope
  const frequency = Number(prompt.match(/(\d+(?:\.\d+)?)\s*MHz/i)?.[1]) || undefined
  const project = ppaIntent(prompt) === 'ecc_timing_what_if'
  let snapshot = project ? service.projectSnapshot(windowId, workspacePath) : undefined
  const requested = prompt.match(/评估 ([a-f0-9-]{36})/i)?.[1]
  if (project && requested && requested !== snapshot?.snapshotId)
    throw Error('快照已失效，请重新评估。')
  if (!snapshot) {
    const result = await service.run(
      windowId,
      {
        workspacePath,
        mode: 'combined',
        profile: /timing-opt-v1|时序优化综合/i.test(prompt)
          ? 'timing-opt-v1'
          : 'fast-timing-v1',
        targetProfile: 'free',
        targetFrequencyMhz: project ? undefined : frequency,
      },
      async () => projectRoot,
      signal,
    )
    if (!project || result.measurement.status !== 'complete') return summarizePpa(result)
    snapshot = { snapshotId: result.snapshotId, targetProfile: 'free' }
  }
  return summarizePpa(
    service.whatIf(windowId, {
      ...snapshot,
      targetFrequencyMhz: frequency,
      congestionAssumption: /低拥塞|low congestion/i.test(prompt)
        ? 'low'
        : /高拥塞|high congestion/i.test(prompt)
          ? 'high'
          : 'typical',
    }),
  )
}
