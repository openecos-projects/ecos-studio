// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { afterEach, expect, it, beforeEach } from 'vitest'
import {
  analyzePostSynthTiming,
  estimatePhysicalImplementation,
  type EccTimingMeasurementV1,
} from '@ecos/ai-core'
import { summarizePpa, type TimingEstimateResult } from '@ecos-studio/shared'
import fixture from '../../../../../packages/ai-core/src/__tests__/timing.json'
import CopilotPpaEstimateCard from '@/components/copilot/CopilotPpaEstimateCard.vue'
import { comparePpa } from './quickPpa'

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)

function result(): TimingEstimateResult {
  const measurement = structuredClone(fixture) as EccTimingMeasurementV1
  return {
    measurement,
    mode: 'combined',
    snapshotId: 'snapshot',
    fit: null,
    timingAnalysis: analyzePostSynthTiming({ measurement }),
    physicalEstimate: estimatePhysicalImplementation({
      measurement: measurement.areaMeasurement!,
      targetProfile: 'free',
    }),
  }
}
it('does not invent percentages or absolute metrics for missing data', () => {
  const summary = summarizePpa(result())
  expect(
    comparePpa(summary, {
      ...summary,
      wns: undefined,
      fmax: null,
      mapped: 0,
      die: 0,
    }).every((d) => d.value === '—'),
  ).toBe(true)
})
it('renders a non-signoff Copilot card with actionable follow-ups', async () => {
  const estimate = summarizePpa(result(), 500)
  const card = mount(CopilotPpaEstimateCard, { props: { estimate } })
  for (const label of [
    'zero-wireload',
    '非物理签核',
    'a/Q',
    '低于目标',
    'set_input_delay',
    '组合逻辑较深',
  ])
    expect(card.text()).toContain(label)
  await card.findAll('button')[0].trigger('click')
  await card.findAll('button')[1].trigger('click')
  expect(card.emitted('prompt')?.[0][0]).toContain('b/D')
  expect(card.emitted('prompt')?.[1][0]).toContain('snapshot 在高拥塞')
})
