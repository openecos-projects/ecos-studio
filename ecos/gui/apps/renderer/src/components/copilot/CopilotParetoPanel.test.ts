// @vitest-environment happy-dom
import { useI18n } from '@/i18n'

import { mount } from '@vue/test-utils'
import type { CopilotSweepCandidate, CopilotSweepComparison } from '@ecos-studio/shared'
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import CopilotParetoPanel from './CopilotParetoPanel.vue'

const metrics = {
  wnsNs: -0.3,
  tnsNs: -12,
  coreAreaUm2: 1200,
  utilization: 0.61,
  drcCount: 0,
  lvsClean: true,
  wirelengthUm: 7000,
}
function candidate(
  workspaceId: string,
  overrides: Partial<CopilotSweepCandidate> = {},
): CopilotSweepCandidate {
  return {
    workspaceId,
    status: 'succeeded',
    metrics,
    paretoOptimal: false,
    dominatedBy: [],
    ...overrides,
  }
}
const recommended = candidate('cand-fast', {
  metrics: { ...metrics, wnsNs: 0.02 },
  deltas: { wnsNs: 0.32 },
  paramDiffs: [
    { param: 'density', baseline: '0.6', candidate: '0.55' },
    { param: 'clock', baseline: '3', candidate: '2.9' },
  ],
  paretoOptimal: true,
})
const comparison: CopilotSweepComparison = {
  baselineWorkspaceId: 'demo',
  baseline: { workspaceId: 'demo', status: 'succeeded', metrics },
  objectives: ['wns', 'area', 'drc'],
  candidates: [
    recommended,
    candidate('cand-small', {
      metrics: { ...metrics, coreAreaUm2: 950 },
      paretoOptimal: true,
    }),
    candidate('cand-dominated', {
      metrics: { ...metrics, wnsNs: -0.4 },
      dominatedBy: ['cand-fast'],
    }),
    candidate('cand-dirty', { metrics: { ...metrics, drcCount: 3 } }),
    candidate('cand-failed', {
      status: 'failed',
      failedStep: 'route',
      metrics: { ...metrics, wnsNs: null },
    }),
  ],
  paretoFrontier: ['cand-fast', 'cand-small'],
  recommendedCandidateId: 'cand-fast',
  rationale: 'Timing closed and DRC clean.',
  adoptRequiresConfirmation: true,
}

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

describe('Copilot Pareto panel', () => {
  it('plots measured candidates and the clean frontier, exposes full metrics and selects by keyboard', async () => {
    const wrapper = mount(CopilotParetoPanel, {
      props: { comparison, policy: 'workspace-write' },
    })
    expect(wrapper.findAll('svg .point')).toHaveLength(5)
    expect(wrapper.find('svg .baseline path').exists()).toBe(true)
    expect(wrapper.find('svg .dominated circle.marker').exists()).toBe(true)
    expect(wrapper.find('svg .dirty path').exists()).toBe(true)
    expect(wrapper.get('polyline').attributes('points')?.split(' ')).toHaveLength(2)
    expect(wrapper.get('svg').text()).toContain('0 ns')
    expect(wrapper.get('.recommendation').text()).toContain('采纳前需人工确认')
    expect(wrapper.get('.recommendation').text()).toContain(comparison.rationale)
    const table = wrapper.get('table')
    expect(table.text()).toContain('★ Pareto')
    expect(table.text()).toContain('推荐')
    expect(table.text()).toContain('0 · Clean')
    expect(table.text()).toContain('+0.32')
    const inspect = wrapper.get('.inspector')
    expect(inspect.text()).toContain('clock: 3 → 2.9')
    expect(inspect.text()).toContain('Wirelength (µm)7000')
    const point = wrapper.get('[aria-label^="cand-dominated"]')
    await point.trigger('pointerenter')
    expect(inspect.text()).toContain('支配候选 cand-fast')
    await point.trigger('pointerleave')
    expect(inspect.text()).toContain('cand-fast')
    await point.trigger('keydown', { key: 'Enter' })
    expect(point.attributes('aria-pressed')).toBe('true')
    expect(inspect.text()).toContain('cand-dominated')
    await wrapper.findAll('tbody .select').slice(-1)[0]!.trigger('click')
    expect(inspect.text()).toContain('失败步骤 Routing')
  })

  it('uses a common fallback axis and keeps comparisons usable with missing measurements', async () => {
    const withoutArea = {
      ...comparison,
      baseline: { ...comparison.baseline, metrics: { ...metrics, coreAreaUm2: null } },
    }
    const wrapper = mount(CopilotParetoPanel, {
      props: { comparison: withoutArea, policy: 'read-only' },
    })
    expect(wrapper.get('svg').text()).toContain('利用率')
    await wrapper.setProps({
      comparison: {
        ...withoutArea,
        baseline: {
          ...withoutArea.baseline,
          metrics: { ...withoutArea.baseline.metrics, utilization: null },
        },
      },
    })
    expect(wrapper.get('svg').text()).toContain('Candidate Index')
    await wrapper.setProps({
      comparison: {
        ...withoutArea,
        baseline: { ...withoutArea.baseline, metrics: { ...metrics, wnsNs: null } },
        candidates: comparison.candidates.filter(({ status }) => status === 'failed'),
      },
    })
    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.get('.empty').text()).toContain('Setup WNS')
    expect(wrapper.get('table').text()).toContain('cand-failed')
  })

  it('emits a preview selection and disables read-only and failed candidates', async () => {
    const wrapper = mount(CopilotParetoPanel, {
      props: { comparison, policy: 'workspace-write' },
    })
    const [preview, ...others] =
      wrapper.findAll<HTMLButtonElement>('.preview-cell button')
    const failed = others[others.length - 1]!
    expect(failed.element.disabled).toBe(true)
    expect(failed.element.parentElement?.title).toContain('失败')
    await preview!.trigger('click')
    expect(wrapper.emitted('preview')).toEqual([[recommended]])
    expect(wrapper.emitted('adopt')).toBeUndefined()
    await wrapper.setProps({ policy: 'read-only' })
    expect(preview!.element.disabled).toBe(true)
    expect(preview!.element.parentElement?.title).toContain('workspace-write')
    await preview!.trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
  })
})

it('removes recommendations and Pareto flags without finite objective evidence', () => {
  const wrapper = mount(CopilotParetoPanel, {
    props: {
      comparison: {
        ...comparison,
        objectives: ['area'],
        candidates: [{ ...recommended, metrics: { ...metrics, coreAreaUm2: null } }],
      },
    },
  })
  expect(wrapper.find('.recommended').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('★ Pareto')
  expect(wrapper.text()).toContain('实测指标不足')
  wrapper.unmount()
})
