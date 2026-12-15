// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useI18n } from '@/i18n'
import { fixture, trendsFixture } from './analysis/analysisFixtures'
import type { AnalysisTab } from './workbenchNavigation'
import { exportCsv } from './workbenchExport'
import EngineeringAnalysisHub from './EngineeringAnalysisHub.vue'

vi.mock('@/composables/useFlowInsights', () => ({
  useFlowInsights: () => {
    const trends = trendsFixture()
    return {
      dbTrends: ref(trends.dbTrends),
      stepResources: ref(trends.stepResources),
      instanceComposition: ref(trends.instanceComposition),
    }
  },
}))
vi.mock('./workbenchExport', async (original) => ({
  ...(await original<typeof import('./workbenchExport')>()),
  exportCsv: vi.fn(),
}))
enableAutoUnmount(afterEach)
const { setLocale } = useI18n()
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  setLocale('en')
})
function render(tab: AnalysisTab, snapshot: ReturnType<typeof fixture> | null = null) {
  return mount(EngineeringAnalysisHub, {
    props: {
      tab,
      snapshot,
      error: null,
      specMetrics: null,
      comparison: null,
      findings: [],
      steps: [],
    },
    global: { stubs: { FlowTrendChart: true } },
  })
}

it('marks only measured statuses in both languages', async () => {
  const snapshot = fixture()
  snapshot.power.emir.available = false
  snapshot.power.power.groups[0].percent = 20
  const wrapper = render('overview', snapshot)
  const tabs = wrapper.findAll('nav button')
  expect(tabs.map((t) => t.text())).toEqual([
    'Overview',
    'Timing & Clock',
    'Physical & Routing',
    'Verification',
    'Power & Integrity',
    'Convergence & Compute',
  ])
  for (const [index, tone] of ['bad', 'bad', 'warn', 'bad', 'good'].entries()) {
    expect(tabs[index].get('.status-dot').classes()).toContain('wb-' + tone)
  }
  expect(tabs[5].find('.status-dot').exists()).toBe(false)
  await tabs[3].trigger('click')
  await wrapper.get('.ea-kpi').trigger('click')
  expect(wrapper.emitted('tab')).toEqual([['verification'], ['timing']])
  setLocale('zh-CN')
  await nextTick()
  expect(tabs.map((t) => t.text())).toEqual([
    '收敛总览',
    '时序与时钟',
    '物理与布线',
    '物理验证',
    '功耗与完整性',
    '收敛与算力',
  ])
})

it('requests a retry after errors and forwards step actions', async () => {
  const wrapper = render('timing')
  await wrapper.setProps({ error: 'Report unavailable' })
  expect(wrapper.get('[role=alert]').text()).toContain('Report unavailable')
  await wrapper.get('[role=alert] button').trigger('click')
  expect(wrapper.emitted('refresh')).toEqual([[]])
  await wrapper.setProps({ snapshot: fixture(), error: null })
  expect(wrapper.find('[role=alert]').exists()).toBe(false)
  for (const text of ['Apply timing recipe', 'Open STA', 'Tune parameters']) {
    await wrapper
      .findAll('button')
      .find((b) => b.text().includes(text))!
      .trigger('click')
  }
  expect(wrapper.emitted('recipe')).toEqual([[]])
  expect(wrapper.emitted('open-layout')).toEqual([['sta']])
  expect(wrapper.emitted('open-params-step')).toEqual([['timingOptimization']])
  await wrapper.setProps({ tab: 'physical', snapshot: null })
  await wrapper
    .findAll('button')
    .find((b) => b.text().includes('Go to Flow'))!
    .trigger('click')
  expect(wrapper.emitted('go-flow')).toEqual([[]])
})

it('exports database and resource data without engineering reports', async () => {
  const wrapper = render('convergence')
  await wrapper
    .findAll('button')
    .find((b) => b.text() === 'Export CSV')!
    .trigger('click')
  expect(vi.mocked(exportCsv).mock.calls.map(([name]) => name)).toEqual([
    'database-trends.csv',
    'step-resources.csv',
  ])
})
