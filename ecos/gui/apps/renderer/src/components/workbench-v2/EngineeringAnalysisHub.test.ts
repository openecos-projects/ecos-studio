// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useI18n } from '@/i18n'
import type { QualityAnalysisResult } from '@ecos-studio/shared'
import {
  qualityReportFixture,
  qualityTuningFixture,
} from '../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import { comparisonFixture, fixture, trendsFixture } from './analysis/analysisFixtures'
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
  const initial = wrapper.text()
  expect(initial).not.toMatch(/\p{Script=Han}/u)
  const tabs = wrapper.findAll('nav button')
  expect(tabs.map((t) => t.text())).toEqual([
    'Overview',
    'Timing & Clock',
    'Physical & Routing',
    'Verification',
    'Power & Integrity',
    'Convergence & Compute',
    'Tuning Advisor',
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
    '总览',
    '时序与时钟',
    '物理与布线',
    '验证',
    '功耗与完整性',
    '收敛与算力',
    '调参建议',
  ])
  setLocale('en')
  await nextTick()
  expect(wrapper.text()).toBe(initial)
})

it('routes the existing QoR card to the tuning advisor without changing the score or fetching a report eagerly', async () => {
  const read = vi.fn()
  vi.stubGlobal('ecosDesktop', { backendWorkspace: { readQualityAnalysis: read } })
  const view = render('overview')
  await view.setProps({
    workspacePath: '/project/active',
    comparison: comparisonFixture(),
  })
  expect(view.text()).toContain('QoR Score · 72')
  await view.get('.ea-view header button').trigger('click')
  expect(view.emitted('tab')).toEqual([['quality']])
  expect(view.emitted('open-params-step')).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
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
  expect(wrapper.emitted('open-params-step')).toEqual([['cts']])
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

it('requests the tuning advisor only on demand and discards inactive workspace results', async () => {
  const first = Promise.withResolvers<QualityAnalysisResult>()
  const q = qualityReportFixture('active', 8)
  q.evidence.physical.drc = {
    ...q.evidence.physical.drc,
    total: 1,
    detail: 'summary',
    groups: [{ rule: 'spacing', layer: 'M6', count: 1, relatedCount: null }],
  }
  const read = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ ok: true, report: q })
  const focusTarget = vi.fn()
  vi.stubGlobal('ecosDesktop', {
    backendWorkspace: { readQualityAnalysis: read },
    chipViewer: { focusTarget },
  })
  const view = render('overview')
  await view.setProps({ workspacePath: '/project/other', revision: 3 })
  expect(read).not.toHaveBeenCalled()
  await view.setProps({ tab: 'quality' })
  await vi.waitFor(
    () =>
      expect(read).toHaveBeenCalledExactlyOnceWith({
        workspacePath: '/project/other',
        query: { expectedRevision: 3 },
      }),
    { timeout: 5000 },
  )
  await view.setProps({ workspacePath: '/project/active', revision: 8 })
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith({
    workspacePath: '/project/active',
    query: { expectedRevision: 8 },
  })
  first.resolve({ ok: true, report: qualityReportFixture('inactive', 3) })
  await flushPromises()
  expect(view.text()).not.toContain('inactive')
  await view.get('[data-action=compare]').trigger('click')
  expect(view.emitted('open-project-compare')).toEqual([[]])
  expect(focusTarget).not.toHaveBeenCalled()
})

it('keeps the engineering overview accessible with an older desktop bridge', async () => {
  vi.stubGlobal('ecosDesktop', { backendWorkspace: {} })
  const view = render('quality')
  await vi.waitFor(
    () => expect(view.get('[role=alert]').text()).toContain('does not support'),
    { timeout: 5000 },
  )
  await view.get('[role=alert] button').trigger('click')
  expect(view.emitted('tab')).toEqual([['overview']])
})

it('forwards advisor navigation, edits and explicit trial actions to the workspace', async () => {
  const report = qualityTuningFixture('ws_current', 1, 'ws_trial', 'placeopt')
  const read = vi.fn().mockResolvedValue({ ok: true, report })
  vi.stubGlobal('ecosDesktop', { backendWorkspace: { readQualityAnalysis: read } })
  const view = render('overview')
  await view.setProps({
    tab: 'quality',
    workspacePath: '/project/ws_current',
    canFork: () => true,
  })
  await vi.waitFor(() => expect(view.find('.qt-suggestion').exists()).toBe(true))
  const [, edit, fork] = view.findAll('.qt-suggestion button')
  await edit.trigger('click')
  await fork.trigger('click')
  expect(view.emitted('open-params-step')).toEqual([['cts']])
  expect(view.emitted('fork-suggestion')).toEqual([
    [{ key: 'cts.skew_bound', value: 0.05, fromStep: 'cts' }],
  ])
  expect(read).toHaveBeenCalledTimes(1)
  await view.setProps({ canFork: () => false })
  expect(view.findAll('.qt-suggestion button')).toHaveLength(2)
})
