// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import {
  analyzePostSynthTiming,
  estimatePhysicalImplementation,
  type EccTimingMeasurementV1,
} from '@ecos/ai-core'
import { summarizePpa, type TimingEstimateResult } from '@ecos-studio/shared'
import fixture from '../../../../../packages/ai-core/src/__tests__/timing.json'
import ProjectQuickPpaPanel from './ProjectQuickPpaPanel.vue'
import CopilotPpaEstimateCard from '@/components/copilot/CopilotPpaEstimateCard.vue'
import { comparePpa } from './quickPpa'

const run = vi.fn(),
  update = vi.fn(),
  askCopilot = vi.fn(),
  push = vi.fn()
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ timingEstimate: { run } }),
}))
vi.mock('@/composables/useAskCopilot', () => ({ useAskCopilot: () => ({ askCopilot }) }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    workspaceSession: { value: { workspaceId: 'handle' } },
    invalidateWorkspaceResources: vi.fn(),
  }),
}))
vi.mock('@/api/workspace', () => ({
  updateWorkspaceConfigurationApi: (input: unknown) => update(input),
}))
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
it('compares a project across remounts, guards revision, seeds Copilot and opens full view', async () => {
  const props = {
    workspacePath: '/chip/main',
    projectRoot: '/chip',
    revision: 42,
    floorplan: true,
  }
  const render = () =>
    mount(ProjectQuickPpaPanel, { props, global: { mocks: { $router: { push } } } })
  let panel = render()
  const click = async (label: string) => {
    await panel
      .findAll('button')
      .find((b) => b.text().includes(label))!
      .trigger('click')
    await flushPromises()
  }
  const after = result()
  after.timingAnalysis.measuredPostSynth!.setupWnsNs += 1
  after.measurement.areaMeasurement!.mappedStdCellAreaUm2 *= 0.9
  run.mockResolvedValueOnce(result()).mockResolvedValueOnce(after)
  await click('快速面积')
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'combined',
      profile: 'fast-timing-v1',
      workspacePath: '/chip/main',
    }),
  )
  expect(panel.text()).not.toContain('ΔWNS')
  panel.unmount()
  panel = render()
  await panel.get('select').setValue('timing-opt-v1')
  await click('快速面积')
  expect(run.mock.calls[1][0].profile).toBe('timing-opt-v1')
  for (const label of [
    'ΔWNS +1.000 ns',
    'ΔPost-Synth Fmax',
    'ΔMapped Area -10.00 %',
    'ΔRecommended Die',
  ])
    expect(panel.text()).toContain(label)
  update.mockResolvedValue({ workspaceRevision: 43 })
  await click('应用推荐')
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedWorkspaceRevision: 42,
      workspaceHandle: 'handle',
      configuration: {
        design: {},
        pdk: {},
        parameters: { 'floorplan.core_util': expect.any(Number) },
      },
    }),
  )
  await click('让 AI')
  expect(askCopilot.mock.calls[0][0].prompt).toContain('a/Q')
  await click('进入完整')
  expect(push).toHaveBeenCalledWith('/area-estimate')
  await panel.setProps({ projectRoot: '/other' })
  expect(panel.text()).not.toContain('ΔWNS')
})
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

it('retains results if project discovery finishes during synthesis', async () => {
  const panel = mount(ProjectQuickPpaPanel, {
    props: { workspacePath: '/opening/main', revision: 1, floorplan: true },
  })
  const pending = Promise.withResolvers<TimingEstimateResult>()
  run.mockReturnValueOnce(pending.promise)
  await panel.get('button').trigger('click')
  await panel.setProps({ projectRoot: '/opening' })
  pending.resolve(result())
  await flushPromises()
  expect(panel.text()).toContain('Post-Synth Fmax')
})
