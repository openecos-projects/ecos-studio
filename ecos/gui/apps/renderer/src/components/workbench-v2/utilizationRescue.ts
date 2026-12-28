import { utilizationOverflow, utilizationRescue } from '@ecos/ai-core/diagnosis'
import type { PersistedStepFailure } from '@ecos-studio/shared'

export function physicalOverflow(
  step: string | undefined,
  failure: PersistedStepFailure | null | undefined,
  text: string,
) {
  const evidence = [
    step,
    /^(place|placement|cts|route|routing)$/i.test(step ?? '') ? 'PlaceOpt' : '',
    failure?.kind,
    failure?.code,
    /timing[_ ]?optimization|preplace/i.test(step ?? '') ? 'Sizer' : '',
    failure?.cause_step,
    failure?.substage,
    failure?.summary,
    failure?.hint,
    failure?.log,
    text,
    ...(failure?.evidence?.map((item) => item.text) ?? []),
  ].join('\n')
  const measured = Number(failure?.facts?.utilization_pct ?? Number.NaN)
  if (Number.isFinite(measured)) return measured > 99 ? measured : undefined
  return utilizationOverflow(evidence) ?? undefined
}

export function rescuePlan(current: unknown, overflow?: number) {
  if (!overflow) return
  const before = Number(current)
  const plan = utilizationRescue(before)
  if (!plan) return
  return {
    before: plan.expansion === null ? '—' : before,
    after: plan.target,
    growth: plan.expansion,
  }
}
