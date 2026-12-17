// @vitest-environment happy-dom

import { ics55V2Corners } from '../../../../fixtures/ics55V2Corners'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type {
  StaCornerRowModel,
  StaOverviewModel,
} from '../flow-insights/flowInsightsData'
import TimingAnalysisPanel from './TimingAnalysisPanel.vue'

function corner(name: string, setupWns: number): StaCornerRowModel {
  const setup = { wns: setupWns, tns: setupWns < 0 ? -1 : 0, nvp: 0, frequencyMhz: 100 }
  const hold = { wns: 0.1, tns: 0, nvp: 0 }
  return {
    corner: name,
    firstPath: null,
    groups: {},
    hold,
    missing: false,
    setup,
    summary: { hold, setup },
  }
}

const overview: StaOverviewModel = {
  corners: [corner('MAX_125/RCworst', -0.1), corner('TYP_25/TYPICAL', 0.2)],
  pathGroups: [],
  selectedPathGroup: 'summary',
  worstSetup: { corner: 'MAX_125/RCworst', wns: -0.1 },
  worstHold: { corner: 'MAX_125/RCworst', wns: 0.1 },
  frequencyMhz: 90,
  setupViolationCount: 1,
  holdViolationCount: 0,
  allCornersMet: false,
}

describe('TimingAnalysisPanel', () => {
  it('keeps all 13 ics55-v2 rows, tabs and chart points aligned when sorting and switching groups', async () => {
    const corners = ics55V2Corners.map((name, i) => {
      const row = corner(name, -i)
      return { ...row, groups: { clk: corner(name, i).summary } }
    })
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview: { ...overview, corners, pathGroups: ['clk'] },
        pathsByCorner: [],
      },
      global: { stubs: { FlowTrendChart: true } },
    })
    const rows = () =>
      wrapper.findAll('tbody tr:not(.timing-total-row) th').map((cell) => cell.text())
    expect(rows()).toEqual(ics55V2Corners)
    expect(wrapper.findAll('.timing-missing-cell')).toHaveLength(0)
    expect(wrapper.findAll('[role=tab]').map((tab) => tab.text())).toEqual([
      'Summary',
      ...ics55V2Corners,
    ])
    await wrapper.get('input[type=checkbox]').setValue(true)
    expect(rows()).toEqual([...ics55V2Corners].reverse())
    const chart = wrapper.getComponent({ name: 'FlowTrendChart' })
    expect(chart.props('categories')).toEqual(rows())
    expect(chart.props('series')[0].values).toEqual(
      corners.map((row) => row.setup?.wns).reverse(),
    )
    await wrapper.get('.timing-toolbar select').setValue('clk')
    expect(rows()).toEqual(ics55V2Corners)
    expect(chart.props('categories')).toEqual(rows())
    await wrapper.setProps({ cornerSelector: 'select' })
    const select = wrapper.get('.timing-corner-selector select')
    expect(
      select
        .findAll('option')
        .slice(1)
        .map((option) => option.text()),
    ).toEqual(ics55V2Corners)
    await select.setValue('ML_125/RCbest')
    expect(wrapper.emitted('select-corner')).toEqual([['ML_125/RCbest']])
  })

  it('requests one corner from summary tabs and keeps loading local to details', async () => {
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview,
        pathsByCorner: [],
        selectedCorner: null,
      },
      global: {
        stubs: {
          TimingCornerTable: true,
          TimingCriticalPaths: true,
          TimingKpis: true,
          TimingRunInfo: true,
          TimingWnsChart: true,
        },
      },
    })

    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual([
      'Summary',
      'MAX_125/RCworst',
      'TYP_25/TYPICAL',
    ])
    await tabs[1]!.trigger('click')
    expect(wrapper.emitted('select-corner')).toEqual([['MAX_125/RCworst']])

    await wrapper.setProps({
      selectedCorner: 'MAX_125/RCworst',
      detailLoading: true,
    })
    expect(wrapper.text()).toContain('Loading timing paths')
    expect(wrapper.text()).toContain('MAX_125/RCworst')
  })

  it('keeps the shared overview panel free of lazy-detail tabs', () => {
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview,
        criticalPaths: {
          setup: [],
          hold: [],
        },
      },
      global: {
        stubs: {
          TimingCornerTable: true,
          TimingCriticalPaths: true,
          TimingKpis: true,
          TimingRunInfo: true,
          TimingWnsChart: true,
        },
      },
    })

    expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
    expect(wrapper.find('timing-critical-paths-stub').exists()).toBe(true)
  })

  it('maps timing artifact errors to readable copy while retaining the code', () => {
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview,
        pathsByCorner: [],
        selectedCorner: 'MAX_125/RCworst',
        detailError: 'ARTIFACT_TOO_LARGE',
      },
      global: {
        stubs: {
          TimingCornerTable: true,
          TimingCriticalPaths: true,
          TimingKpis: true,
          TimingRunInfo: true,
          TimingWnsChart: true,
        },
      },
    })

    const error = wrapper.find('.timing-detail-state.is-error span')
    expect(error.text()).toBe('Timing path data is too large to display.')
    expect(error.attributes('data-error-code')).toBe('ARTIFACT_TOO_LARGE')
    expect(error.attributes('title')).toBe('Timing detail error: ARTIFACT_TOO_LARGE')
  })

  it('shows an accessible corner selector and every exported setup/hold path', async () => {
    const paths = Array.from({ length: 40 }, (_, index) => ({
      id: `path-${index}`,
      corner: 'MAX_125/RCworst',
      analysisType: index < 20 ? ('setup' as const) : ('hold' as const),
      slackNs: index + 0.1,
      stageCount: 0,
      stages: [],
    }))
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview,
        pathsByCorner: [{ corner: 'MAX_125/RCworst', paths }],
        selectedCorner: 'MAX_125/RCworst',
        cornerSelector: 'select',
        criticalPathLimit: Number.POSITIVE_INFINITY,
      },
      global: {
        stubs: {
          TimingCornerTable: true,
          TimingCriticalPaths: true,
          TimingKpis: true,
          TimingRunInfo: true,
          TimingWnsChart: true,
        },
      },
    })
    expect(wrapper.find('.timing-corner-selector').text()).toContain(
      'Timing paths · corner',
    )
    const model = wrapper
      .findComponent({ name: 'TimingCriticalPaths' })
      .props('criticalPaths')
    expect(model.setup).toHaveLength(20)
    expect(model.hold).toHaveLength(20)
    await wrapper.find('.timing-corner-selector select').setValue('TYP_25/TYPICAL')
    expect(wrapper.emitted('select-corner')).toEqual([['TYP_25/TYPICAL']])
  })

  it('distinguishes an empty path export from zero timing issues', () => {
    const wrapper = mount(TimingAnalysisPanel, {
      props: {
        overview,
        pathsByCorner: [{ corner: 'MAX_125/RCworst', paths: [] }],
        selectedCorner: 'MAX_125/RCworst',
      },
      global: {
        stubs: {
          TimingCornerTable: true,
          TimingCriticalPaths: true,
          TimingKpis: true,
          TimingRunInfo: true,
          TimingWnsChart: true,
        },
      },
    })
    expect(wrapper.text()).toContain('No timing paths were exported for MAX_125/RCworst')
  })
})
