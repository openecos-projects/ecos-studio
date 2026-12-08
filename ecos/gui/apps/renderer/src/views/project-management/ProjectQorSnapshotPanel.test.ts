// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ProjectQorSnapshotPanel from './ProjectQorSnapshotPanel.vue'
import type { DashboardQorInsights } from './projectDashboard'

function insights(overrides: Partial<DashboardQorInsights> = {}): DashboardQorInsights {
  return {
    status: 'available',
    score: 74.2,
    scalarStatus: 'YELLOW',
    scoreTone: 'warn',
    dimensions: [
      {
        key: 'timing',
        label: 'Timing',
        value: 74.2,
        display: '74.2',
        state: 'PASS',
        tone: 'good',
        percent: 74.2,
      },
    ],
    diagnoses: [
      {
        id: 'diag.timing.over_provisioned',
        state: 'WATCH',
        tone: 'warn',
        severity: 0.4,
        confidence: 'HIGH',
        evidence: ['timing.setup'],
        interventions: ['Review clock uncertainty'],
        validationRequired: 'Run STA',
      },
    ],
    evidence: {
      index: 90,
      state: 'HIGH',
      integrity: 1,
      coverage: 1,
      consistency: 1,
    },
    feasibility: { status: 'PASS', gates: [] },
    power: { totalUw: 12.5, budgetUw: 20, sourceKind: 'signoff', corner: 'tt' },
    ...overrides,
  }
}

describe('ProjectQorSnapshotPanel', () => {
  it('labels interim progress only while the primary score is unrated', async () => {
    const partial = insights({
      scoringEngine: 'qor-v4',
      score: null,
      scalarStatus: 'NOT_RATED',
      interimScore: 84.5,
    })
    const wrapper = mount(ProjectQorSnapshotPanel, { props: { insights: partial } })
    expect(wrapper.get('.dash-section-head small').text()).toBe('NR · QoR')
    expect(wrapper.text()).toContain('Interim 84.5 (unverified)')
    await wrapper.setProps({ insights: { ...partial, score: 90, scalarStatus: 'GREEN' } })
    expect(wrapper.text()).not.toContain('Interim')
  })

  it('renders typed Qphys and diagnosis facts without recomputing them', () => {
    const wrapper = mount(ProjectQorSnapshotPanel, {
      props: { insights: insights() },
    })

    expect(wrapper.get('.dash-qphys-value').text()).toBe('74.2')
    expect(wrapper.get('.dash-qphys-state').text()).toBe('PASS')
    expect(wrapper.get('.dash-qphys-bar i').attributes('style')).toContain('74.2%')
    expect(wrapper.get('.dash-section-head small').text()).toBe('74.2 · YELLOW · QoR')
    const diagnosis = wrapper.get('.dash-diagnoses summary')
    expect(diagnosis.text()).toContain('Timing · Over-provisioned')
    expect(diagnosis.text()).toContain('WATCH · HIGH')
    expect(diagnosis.text()).not.toContain('diag.')
    expect(diagnosis.attributes('title')).toBe('diag.timing.over_provisioned')
    expect(wrapper.get('.dash-diagnosis-id').text()).toBe('diag.timing.over_provisioned')
    expect(wrapper.get('.dash-diagnosis-evidence').text()).toContain('timing.setup')
    expect(wrapper.get('.dash-diagnosis-hypothesis').text()).toBe(
      'Review clock uncertainty',
    )
    expect(wrapper.get('.dash-diagnosis-validation').text()).toContain('Run STA')
    expect(wrapper.get('.dash-qor-facts').text()).toContain('12.5 uW')
    expect(wrapper.get('.dash-qor-facts').text()).toContain('Coverage 100%')
  })

  it('renders an explicit unavailable state when the extension has no dimensions', () => {
    const wrapper = mount(ProjectQorSnapshotPanel, {
      props: {
        insights: insights({
          status: 'unavailable',
          score: null,
          scalarStatus: 'NOT_RATED',
          scoreTone: 'neutral',
          dimensions: [],
          diagnoses: [],
          evidence: null,
          feasibility: null,
          power: null,
        }),
      },
    })

    expect(wrapper.get('.dash-qphys-empty').text()).toBe('QoR Snapshot unavailable')
    expect(wrapper.get('.dash-section-head small').text()).toBe('QoR')
  })

  it('shows measured power and explains that an undeclared budget is not scored', () => {
    const wrapper = mount(ProjectQorSnapshotPanel, {
      props: {
        insights: insights({
          dimensions: [
            {
              key: 'power',
              label: 'Power',
              value: null,
              display: '61.3 uW',
              state: 'NO BUDGET',
              tone: 'neutral',
              percent: null,
              hint: 'Declare qor_power_budget_w to score Power.',
            },
          ],
          power: {
            totalUw: 61.285,
            budgetUw: null,
            sourceKind: 'signoff',
            corner: 'powerAnalysis',
          },
        }),
      },
    })

    expect(wrapper.get('.dash-qphys-value').text()).toBe('61.3 uW')
    expect(wrapper.get('.dash-qphys-state').text()).toBe('NO BUDGET')
    expect(wrapper.get('.dash-qphys-row').attributes('title')).toContain(
      'qor_power_budget_w',
    )
    expect(wrapper.get('.dash-qphys-bar').attributes('aria-label')).toBe('Power 61.3 uW')
    expect(wrapper.get('.dash-qor-facts').text()).toContain(
      '61.3 uW · no budget declared',
    )
  })
})
