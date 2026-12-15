// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import { buildFlowKpis } from './flowKpiData'
import FlowKpiRibbon from './FlowKpiRibbon.vue'

it('keeps the ribbon selectors, renders each KPI and issues one-click navigation', async () => {
  const items = buildFlowKpis({
    qor: null,
    checklist: { passed: 1, total: 2, warning: 1, blocked: 0 },
    sta: null,
    drc: null,
    lvs: null,
    trends: null,
  })
  const wrapper = mount(FlowKpiRibbon, { props: { items } })
  const { setLocale } = useI18n()
  try {
    expect(wrapper.get('.flow-overview .qor-card').text()).toContain('NR')
    expect(wrapper.get('.flow-status-card').text()).toContain('Warning')
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('open')).toEqual([
      ['qor'],
      ['checklist'],
      ['timing'],
      ['timing'],
      ['drc'],
      ['db-trends'],
    ])
    setLocale('zh-CN')
    await nextTick()
    expect(wrapper.get('.qor-card').text()).toContain('QoR 评分')
    expect(wrapper.get('.qor-card').text()).toContain('未评级')
  } finally {
    setLocale('en')
    wrapper.unmount()
  }
})
