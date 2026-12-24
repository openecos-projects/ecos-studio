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
    expect(wrapper.get('.dash-section-head small').text()).toBe('74.2 · Yellow · QoR')
    const diagnosis = wrapper.get('.dash-diagnoses summary')
    expect(diagnosis.text()).toContain('Timing · Over-provisioned')
    expect(diagnosis.text()).toContain('WATCH · HIGH')
    expect(diagnosis.text()).not.toContain('diag.')
    expect(wrapper.get('.dash-diagnosis-evidence').text()).toContain('timing.setup')
    expect(wrapper.get('.dash-diagnosis-hypothesis').text()).toBe(
      'Review clock uncertainty',
    )
    expect(wrapper.get('.dash-diagnosis-validation').text()).toContain('Run STA')
    expect(wrapper.get('.dash-qor-facts').text()).toContain('12.5 µW')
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
              display: '61.3 µW',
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

    expect(wrapper.get('.dash-qphys-value').text()).toBe('61.3 µW')
    expect(wrapper.get('.dash-qphys-state').text()).toBe('NO BUDGET')
    expect(wrapper.get('.dash-qphys-row').attributes('title')).toContain(
      'qor_power_budget_w',
    )
    expect(wrapper.get('.dash-qphys-bar').attributes('aria-label')).toBe('Power 61.3 µW')
    expect(wrapper.get('.dash-qor-facts').text()).toContain(
      '61.3 µW · no budget declared',
    )
  })

  it('surfaces V5 TIMING_FAIL badge, closure gap, quality potential, early warning, critical path anatomy, and prescriptions', async () => {
    const timingFail = insights({
      scoringEngine: 'qor-v4',
      score: 0,
      scalarStatus: 'FAIL',
      scoreTone: 'bad',
      qualityPotentialScore: 78.4,
      qualityPotentialStatus: 'YELLOW',
      feasibility: {
        status: 'PHYSICAL_FAIL',
        verdict: 'TIMING_FAIL',
        failureDomain: 'timing_only',
        closureGap: 'Setup WNS -0.42 ns on ss_125/RCworst',
        gates: [
          {
            id: 'GATE_LEC',
            stage: 'LEC',
            state: 'passed',
            blocksTapeout: true,
            metrics: ['lec_status'],
            availability: null,
          },
        ],
      },
      preRouteEarlyWarning: {
        triggered: true,
        severity: 'PRUNE',
        reasons: ['std_ut 0.72 exceeds guard 0.70'],
        stdUtGuard: 0.7,
        congestionLimit: 0.8,
        setupWnsPeriodRatioGuard: 0.15,
        recommendedAction: 'Lower floorplan.core_util to 0.42 before routing',
        rerunFromStep: 'floorplan',
      },
      criticalPathAnatomy: {
        analysisType: 'setup',
        worstCorner: 'ss_125/RCworst',
        slackNs: -0.42,
        arrivalNs: 10.42,
        requiredNs: 10,
        startPoint: 'u_core/reg_a/Q',
        endPoint: 'u_core/reg_b/D',
        logicLevels: 18,
        bufferCount: 5,
        cellDelayNs: 7.2,
        netDelayNs: 2.9,
        totalDataDelayNs: 10.1,
        cellDelayPct: 71.3,
        netDelayPct: 28.7,
        isIoPath: false,
        bottleneckClass: 'logic_dominated',
      },
      prescriptions: [
        {
          priorityRank: 1,
          priorityTier: 1,
          rootCauseCode: 'setup.rtl_logic_depth_bound',
          title: 'Reduce critical-path logic delay',
          summary: 'Switch synthesis to DELAY 6 and enable LVT cells.',
          rerunFromStep: 'synthesis',
          recommendedRecipe: 'timing_9t',
          paramPatch: {
            'synthesis.strategy': 'DELAY 6',
            'timing_opt.vt_suffixes': ['_9TLVT', '_9TSVT'],
          },
          expectedImpact: '+0.35 ns setup WNS',
          guardrails: ['Keep std_ut <= 0.70'],
          escalation: null,
          confidence: 'HIGH',
        },
      ],
    })
    const wrapper = mount(ProjectQorSnapshotPanel, { props: { insights: timingFail } })

    const badge = wrapper.get('.dash-verdict-badge')
    expect(badge.text()).toBe('Timing fail')
    expect(badge.classes()).toContain('is-timing-fail')
    expect(wrapper.get('.dash-closure-gap').text()).toBe(
      'Setup WNS -0.42 ns on ss_125/RCworst',
    )
    expect(wrapper.get('.dash-qor-potential').text()).toContain('Quality potential 78.4')
    expect(wrapper.get('.dash-early-warning').classes()).toContain('is-watch')
    expect(wrapper.get('.dash-early-warning').text()).toContain(
      'This warning does not stop the run',
    )
    expect(wrapper.text()).not.toContain('Lower floorplan.core_util')
    expect(wrapper.get('.dash-early-warning').text()).toContain(
      'std_ut 0.72 exceeds guard 0.70',
    )
    expect(wrapper.get('.dash-critical-path').text()).toContain('Logic-dominated')
    expect(wrapper.get('.dash-critical-path').text()).toContain('18 levels')
    expect(wrapper.get('.dash-critical-path').text()).toContain('Cell 71% / Net 29%')
    expect(wrapper.get('.dash-prescriptions').text()).toContain('QoR diagnostic clues')
    expect(wrapper.get('.dash-prescriptions').text()).not.toContain(
      'timing_opt.vt_suffixes',
    )
    expect(wrapper.get('.dash-prescriptions').text()).toContain('For reference only')
    expect(wrapper.get('.dash-prescriptions').text()).toContain(
      'Engineering Analysis → Tuning advisor',
    )
    expect(wrapper.get('.dash-prescriptions').text()).toContain(
      'Reduce critical-path logic delay',
    )
    expect(wrapper.get('.dash-prescriptions').text()).toContain(
      'Setup · RTL logic-depth bound',
    )
    expect(wrapper.get('.dash-prescriptions').text()).toContain(
      'synthesis.strategy=DELAY 6',
    )
    expect(wrapper.get('.dash-prescriptions').text()).toContain('+0.35 ns setup WNS')
    expect(wrapper.get('.dash-prescriptions').text()).toContain('Keep std_ut <= 0.70')
    expect(wrapper.get('.dash-qor-gates').text()).toContain('Logical equivalence check')

    await wrapper.setProps({
      insights: {
        ...timingFail,
        feasibility: {
          ...timingFail.feasibility!,
          verdict: 'PHYSICAL_FAIL',
        },
      },
    })
    expect(wrapper.get('.dash-verdict-badge').text()).toBe('Physical fail')
    expect(wrapper.get('.dash-verdict-badge').classes()).toContain('is-physical-fail')
  })
})
