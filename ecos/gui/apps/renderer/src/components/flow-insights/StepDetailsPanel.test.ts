// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import StepDetailsPanel from './StepDetailsPanel.vue'
import { parseStepDetails } from './stepDetails'

describe('StepDetailsPanel', () => {
  it('renders nested LVS tables and the empty violations state', () => {
    const summary = parseStepDetails({
      entity: [{ def: 54, difference: 0, entity: 'IO(without pg)', netlist: 54 }],
      connectivity: [
        {
          connected: { count: 345, percentage: 100 },
          connectivity: 'Routing',
          open: { count: 0, percentage: 0 },
          short: { count: 0, percentage: 0 },
          total: 345,
        },
      ],
      violations: [],
      run: { state: 'Success', runtime_seconds: 0.4 },
      constraints: { sdc: { availability: 'available' } },
    })

    const wrapper = mount(StepDetailsPanel, {
      props: {
        title: 'LVS Results',
        source: 'Layout versus schematic',
        summary,
      },
    })

    expect(wrapper.text()).toContain('LVS Results')
    expect(wrapper.text()).toContain('Layout versus schematic')
    expect(wrapper.text()).toContain('IO(without pg)')
    expect(wrapper.text()).toContain('Connected %')
    expect(wrapper.text()).toContain('No violations reported.')
    expect(wrapper.text()).not.toContain('runtime_seconds')
    expect(wrapper.text()).not.toContain('availability')
  })

  it('renders antenna counters and reports missing data explicitly', () => {
    const summary = parseStepDetails({
      antenna_check: {
        pins_missing_antenna_info: 0,
        violation_count: 0,
      },
      violations: [],
    })
    const wrapper = mount(StepDetailsPanel, {
      props: {
        title: 'Antenna Check',
        source: 'Antenna verification',
        summary,
      },
    })

    expect(wrapper.text()).toContain('Antenna Check')
    expect(wrapper.text()).toContain('Pins Missing Antenna Info')
    expect(wrapper.text()).toContain('Violation Count')
    expect(wrapper.text()).toContain('Violations · clean')

    const empty = mount(StepDetailsPanel, {
      props: {
        title: 'LVS Results',
        source: 'Layout versus schematic',
        summary: null,
        emptyMessage: 'LVS analysis has not produced a result for this workspace.',
      },
    })
    expect(empty.text()).toContain('LVS analysis has not produced a result')
  })

  it('uses the nested antenna total before falling back to the preview length', () => {
    const violations = Array.from({ length: 100 }, (_, index) => ({
      net: `net_${index}`,
    }))
    expect(
      parseStepDetails({
        antenna_check: { violation_count: 1000 },
        violations,
        violations_truncated: true,
      })?.violationCount,
    ).toBe(1000)
    expect(parseStepDetails({ violations })?.violationCount).toBe(100)
  })

  it.each(['feature/lvs_detail.json.gz', '../data/lvs/lvs_reporter/ilvs.json'])(
    'paginates the preview and displays the truncated LVS detail path %s',
    async (detailArtifact) => {
      const violations = Array.from({ length: 35 }, (_, idx) => ({
        type: 'RoutingShort',
        net: `net_${idx}`,
        total_shape_count: idx + 1,
      }))
      const summary = parseStepDetails({
        violation_count: 109,
        violations_truncated: true,
        detail_artifact: detailArtifact,
        non_routing_supply_summary: { total: 657576 },
        violations,
      })
      const wrapper = mount(StepDetailsPanel, {
        props: {
          title: 'LVS',
          kind: 'lvs',
          source: 'Layout versus schematic',
          summary,
        },
      })

      expect(wrapper.get('.step-details-violation-count strong').text()).toBe('109')
      expect(wrapper.text()).toContain(detailArtifact)
      expect(wrapper.findAll('.step-details-master-row')).toHaveLength(25)
      expect(wrapper.get('.step-details-detail-pane').text()).toContain('net_0')

      await wrapper.findAll('.step-details-master-row')[1].trigger('click')
      expect(wrapper.get('.step-details-detail-pane').text()).toContain('net_1')

      const nextButton = wrapper
        .findAll('.step-details-pager-btn')
        .find((btn) => btn.text().includes('Next') || btn.text().includes('下一页'))
      await nextButton!.trigger('click')
      expect(wrapper.findAll('.step-details-master-row')).toHaveLength(10)
      wrapper.unmount()
    },
  )
})
