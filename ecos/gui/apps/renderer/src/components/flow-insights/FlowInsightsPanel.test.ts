// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FlowInsightsPanel from './FlowInsightsPanel.vue'
import type { FlowInsightStep } from './flowInsightsData'

describe('FlowInsightsPanel', () => {
  it('renders typed module availability and opens timing in dialog-only mode', async () => {
    const step: FlowInsightStep = {
      directory: '',
      key: 'Place',
      name: 'Place',
      tool: 'ecc',
      state: 'succeeded',
      runtimeSeconds: 2,
      peakMemoryMb: 64,
      successful: true,
    }
    const wrapper = mount(FlowInsightsPanel, {
      props: {
        steps: [step],
        stepResources: {
          steps: [step],
          rows: [],
          totalRuntimeSeconds: 2,
          peakMemoryMb: 64,
          runtimeBottleneckIndex: 0,
          memoryBottleneckIndex: 0,
        },
        dbTrends: null,
        drc: null,
        sta: null,
        powerSummary: null,
        emirSummary: null,
        lvsSummary: null,
        antennaSummary: null,
      },
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StepResourcesPanel: true,
          DbTrendsPanel: true,
          DrcPanel: true,
          StaPanel: true,
          StepDetailsPanel: true,
        },
      },
    })

    expect(wrapper.findAll('.data-snapshot-tile')).toHaveLength(8)
    expect(wrapper.findAll('.data-snapshot-cell')).toHaveLength(9)
    expect(wrapper.findAll('.data-snapshot-cell.is-empty')).toHaveLength(1)
    expect(wrapper.text()).toContain('Step Trends')
    expect(wrapper.text()).toContain('LVS')
    expect(wrapper.text()).toContain('Antenna')
    expect(wrapper.text()).not.toContain('Congestion')
    for (const [module, title] of [
      ['resources', 'Step Trends'],
      ['db-trends', 'DB Trends'],
      ['drc', 'DRC'],
      ['power', 'Power'],
      ['lvs', 'LVS'],
      ['antenna', 'Antenna'],
      ['timing', 'Timing'],
    ] as const) {
      await wrapper.setProps({ dialogOnly: true, selectedModule: module })
      const dialog = wrapper.get('.data-snapshot-dialog.workspace-report-dialog')
      expect(dialog.attributes('visible')).toBe('true')
      expect(dialog.attributes('header')).toBe(title)
    }
    expect(wrapper.find('.data-snapshot-grid').exists()).toBe(false)
    expect(wrapper.find('.flow-insights-header').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'StaPanel' }).exists()).toBe(true)
  })

  it('opens LVS and antenna details in dialog-only mode', async () => {
    const wrapper = mount(FlowInsightsPanel, {
      props: {
        steps: [],
        stepResources: null,
        dbTrends: null,
        drc: null,
        sta: null,
        powerSummary: null,
        emirSummary: null,
        lvsSummary: null,
        antennaSummary: null,
        dialogOnly: true,
        selectedModule: 'lvs',
      },
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StepDetailsPanel: {
            name: 'StepDetailsPanel',
            props: ['title', 'source'],
            template: '<div>{{ title }} · {{ source }}</div>',
          },
        },
      },
    })

    expect(wrapper.text()).toContain('LVS Results · Layout versus schematic')
    await wrapper.setProps({ selectedModule: 'antenna' })
    expect(wrapper.text()).toContain('Antenna Check · Antenna verification')
  })
})
