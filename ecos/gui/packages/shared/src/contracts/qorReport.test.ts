import { describe, expect, it } from 'vitest'
import { parseQorReport } from './qorReport'

function fullReport() {
  return {
    schema_version: 3,
    scoring_engine: 'qor-v3',
    design: 'gcd',
    workspace: '/projects/gcd/ws',
    timestamp: '2026-09-09T00:00:00.000Z',
    profile: 'balanced',
    tclk_ns: 20,
    feasibility: {
      status: 'PASS',
      gates: [
        {
          id: 'GATE_DRC',
          stage: 'DRC',
          state: 'passed',
          predicate: 'drc_count == 0',
          blocks_tapeout: true,
          metrics: ['drc_count'],
          availability: null,
          timing_slack: null,
        },
      ],
    },
    evidence: { index: 100, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    qor_record: {
      timing: { key: 'timing', value: 100, state: 'OPPORTUNITY', features: [] },
      interconnect: { key: 'interconnect', value: 75.4, state: 'PASS', features: [] },
      area: { key: 'area', value: 100, state: 'PASS', features: [] },
      power: { key: 'power', value: null, state: 'UNKNOWN', features: [] },
      robustness: { key: 'robustness', value: 94.1, state: 'PASS', features: [] },
    },
    scalar_summary: {
      score: 91.7,
      status: 'GREEN',
      profile: 'balanced',
      weights: { timing: 0.3 },
    },
    diagnoses: [],
    inflation: {
      i_place: 1.213,
      i_route: null,
      i_total: null,
      congestion_severity: 0,
      compatibility_status: 'INCOMPATIBLE',
    },
    flow_steps: { drc: 'Success' },
    config_warnings: [],
  }
}

describe('parseQorReport', () => {
  it('accepts the reference-shaped report', () => {
    const report = parseQorReport(JSON.stringify(fullReport()))
    expect(report?.scalar_summary.score).toBe(91.7)
    expect(report?.qor_record.robustness.value).toBe(94.1)
  })

  it.each(['qor-v3', 'qor-v4'])('accepts schema 3 with engine %s', (scoring_engine) => {
    const report = { ...fullReport(), scoring_engine }
    expect(parseQorReport(JSON.stringify(report))).toEqual(report)
  })

  it.each([
    null,
    { ...fullReport().scalar_summary, coverage: 0.45, band_provisional: true },
  ])('preserves optional ECC progress and supplementary features', (interim_summary) => {
    const report = {
      ...fullReport(),
      scoring_engine: 'qor-v4',
      calibration_preset: 'default',
      scalar_summary: {
        ...fullReport().scalar_summary,
        score: null,
        status: 'NOT_RATED',
        coverage: null,
        band_provisional: false,
      },
      interim_summary,
      supplementary_features: [
        {
          feature_id: 'timing.setup',
          value: null,
          unit: 'ns',
          formula: '',
          classification: 'observed',
          semantic_class: 'timing',
          state: 'UNKNOWN',
          input_metric_ids: [],
          input_source_artifacts: [],
        },
      ],
    }
    expect(parseQorReport(JSON.stringify(report))).toEqual(report)
  })

  it.each([
    { schema_version: 4 },
    { scoring_engine: 'qor-v2' },
    { scoring_engine: 'qor-v5' },
    { calibration_preset: '' },
    { calibration_preset: null },
    { interim_summary: {} },
    { interim_summary: { ...fullReport().scalar_summary, score: 101 } },
    { supplementary_features: {} },
    { supplementary_features: [null] },
    ...[
      { score: -1 },
      { coverage: -0.1 },
      { coverage: 1.01 },
      { band_provisional: 1 },
    ].map((fields) => ({
      scalar_summary: { ...fullReport().scalar_summary, ...fields },
    })),
  ])('rejects malformed report fields %j', (fields) => {
    expect(
      parseQorReport(
        JSON.stringify({ ...fullReport(), scoring_engine: 'qor-v4', ...fields }),
      ),
    ).toBeNull()
  })

  it('rejects broken JSON', () => {
    expect(parseQorReport('{')).toBeNull()
  })

  it('rejects foreign schema versions and engines', () => {
    const foreign = { ...fullReport(), schema_version: 2 }
    expect(parseQorReport(JSON.stringify(foreign))).toBeNull()
    const otherEngine = { ...fullReport(), scoring_engine: 'legacy' }
    expect(parseQorReport(JSON.stringify(otherEngine))).toBeNull()
  })

  it('rejects reports missing a Qphys dimension', () => {
    const incomplete = fullReport()
    delete (incomplete.qor_record as Record<string, unknown>).power
    expect(parseQorReport(JSON.stringify(incomplete))).toBeNull()
  })

  it('rejects malformed feasibility blocks', () => {
    const broken = { ...fullReport(), feasibility: { status: 'PASS' } }
    expect(parseQorReport(JSON.stringify(broken))).toBeNull()
  })

  it('rejects malformed nested gates, features, and diagnoses', () => {
    const brokenGate = {
      ...fullReport(),
      feasibility: { status: 'PASS', gates: [{ state: 'failed' }] },
    }
    expect(parseQorReport(JSON.stringify(brokenGate))).toBeNull()
    const brokenFeature = {
      ...fullReport(),
      qor_record: {
        ...fullReport().qor_record,
        timing: { ...fullReport().qor_record.timing, features: [null] },
      },
    }
    expect(parseQorReport(JSON.stringify(brokenFeature))).toBeNull()
    const brokenDiagnosis = {
      ...fullReport(),
      diagnoses: [{ diagnosis_id: 'broken', interventions: [null] }],
    }
    expect(parseQorReport(JSON.stringify(brokenDiagnosis))).toBeNull()
  })

  it('rejects non-numeric scalar scores', () => {
    const broken = { ...fullReport(), scalar_summary: { score: 'high' } }
    expect(parseQorReport(JSON.stringify(broken))).toBeNull()
  })

  it('preserves all additive ECC-QoR V5 fields including GATE_LEC, anatomy, trajectory, early warning, and prescriptions', () => {
    const v5Report = {
      ...fullReport(),
      scoring_engine: 'qor-v4',
      calibration_preset: 'ics55_9t_v2',
      feasibility: {
        status: 'PHYSICAL_FAIL',
        verdict: 'TIMING_FAIL',
        failure_domain: 'timing_only',
        closure_gap: 'Setup WNS -0.42 ns on ss_125/RCworst',
        gates: [
          ...fullReport().feasibility.gates,
          {
            id: 'GATE_LEC',
            stage: 'LEC',
            state: 'passed',
            predicate: 'lec_equivalent == true',
            blocks_tapeout: true,
            metrics: ['lec_status'],
            availability: null,
            timing_slack: null,
          },
        ],
      },
      scalar_summary: {
        score: 0,
        status: 'FAIL',
        profile: 'timing_critical',
        weights: { timing: 0.45, interconnect: 0.2 },
      },
      quality_potential_summary: {
        score: 78.4,
        status: 'YELLOW',
        profile: 'timing_critical',
        weights: { timing: 0.45, interconnect: 0.2 },
        coverage: 0.9,
        band_provisional: false,
      },
      priors_source: {
        path: '/pdk/ics55/priors.json',
        release_id: 'ics55-9t-r4',
        match_level: 'exact',
        active: true,
      },
      power: {
        total_uw: 420.5,
        budget_uw: null,
        source_path: 'power_analysis/report.rpt',
        source_kind: 'signoff',
        corner: 'tt_25',
        normalized_uw_per_mhz_kgate: 12.4,
        advisory_band: 'TYPICAL',
        reference_kind: 'pdk_normalized',
      },
      critical_path_anatomy: {
        analysis_type: 'setup',
        worst_corner: 'ss_125/RCworst',
        slack_ns: -0.42,
        arrival_ns: 10.42,
        required_ns: 10.0,
        start_point: 'u_core/reg_a/Q',
        end_point: 'u_core/reg_b/D',
        logic_levels: 18,
        buffer_count: 5,
        cell_delay_ns: 7.2,
        net_delay_ns: 2.9,
        total_data_delay_ns: 10.1,
        cell_delay_pct: 71.3,
        net_delay_pct: 28.7,
        is_io_path: false,
        bottleneck_class: 'logic_dominated',
      },
      stage_trajectory: {
        points: [
          {
            step: 'synthesis',
            cell_count: 1000,
            cell_growth_vs_synth: 1.0,
            std_ut: null,
            setup_wns_ns: -0.1,
            hold_wns_ns: null,
            congestion_severity: null,
          },
          {
            step: 'timing_optimization',
            cell_count: 1380,
            cell_growth_vs_synth: 1.38,
            std_ut: 0.72,
            setup_wns_ns: -0.42,
            hold_wns_ns: 0.02,
            congestion_severity: 0.65,
          },
        ],
        final_cell_growth: 1.38,
        sharpest_growth_step: 'timing_optimization',
        sharpest_growth_delta: 0.38,
      },
      pre_route_early_warning: {
        triggered: true,
        severity: 'PRUNE',
        reasons: ['std_ut 0.72 exceeds guard 0.70'],
        std_ut_guard: 0.7,
        congestion_limit: 0.8,
        setup_wns_period_ratio_guard: 0.15,
        recommended_action: 'Lower floorplan.core_util to 0.42 before routing',
        rerun_from_step: 'floorplan',
      },
      diagnoses: [
        {
          diagnosis_id: 'diag.timing.setup',
          state: 'FAIL',
          severity: 0.85,
          diagnosis_confidence: 'HIGH',
          trigger_features: ['F_STA_SETUP_WNS'],
          supporting_metrics: [
            { name: 'sta_setup_wns', value: -0.42, unit: 'ns', source: 'sta' },
          ],
          interpretation: 'Setup slack is dominated by logic depth.',
          affected_dimensions: ['timing'],
          interventions: [
            {
              hypothesis: 'Use DELAY 6 synthesis and enable LVT cells',
              tier: 'TIER_1_FEASIBILITY',
              confidence: 'HIGH',
              parameter_knob: 'synthesis.strategy',
              validation_procedure: 'Rerun synthesis through STA',
              rerun_from_step: 'synthesis',
              param_patch: {
                'synthesis.strategy': 'DELAY 6',
                'timing_opt.vt_suffixes': ['_9TLVT', '_9TSVT'],
                'route.RT.-enable_timing': 1,
                'place.routability_opt_flag': true,
              },
            },
          ],
          intervention_confidence: 'HIGH',
          validation_required: 'Verify STA setup WNS >= 0',
          priority_tier: 1,
          root_cause_code: 'setup.rtl_logic_depth_bound',
        },
      ],
      prescriptions: [
        {
          priority_rank: 1,
          priority_tier: 1,
          root_cause_code: 'setup.rtl_logic_depth_bound',
          title: 'Reduce critical-path logic delay',
          summary: 'Switch synthesis to DELAY 6 and enable LVT timing optimization.',
          rerun_from_step: 'synthesis',
          recommended_recipe: 'timing_9t',
          param_patch: {
            'synthesis.strategy': 'DELAY 6',
            'timing_opt.vt_suffixes': ['_9TLVT', '_9TSVT'],
          },
          cli_command: 'ecc param apply --set "synthesis.strategy=DELAY 6"',
          expected_impact: '+0.35 ns setup WNS',
          guardrails: ['Keep std_ut <= 0.70', 'Monitor leakage power'],
          escalation: 'Pipeline critical RTL cone if setup remains negative',
          confidence: 'HIGH',
        },
      ],
    }

    // Keep historical prescriptions intact for read-only reports.
    expect(parseQorReport(JSON.stringify(v5Report))).toEqual(v5Report)
    const placeopt = {
      ...v5Report,
      stage_trajectory: {
        ...v5Report.stage_trajectory,
        points: ['placement', 'cts', 'routing'].map((step) => ({
          ...v5Report.stage_trajectory.points[1],
          step,
        })),
        sharpest_growth_step: 'cts',
      },
      diagnoses: [],
      prescriptions: [
        {
          ...v5Report.prescriptions[0],
          rerun_from_step: 'cts',
          param_patch: { 'cts.skew_bound': 0.05 },
          summary: 'Tighten CTS skew',
          cli_command: 'ecc param apply --set "cts.skew_bound=0.05"',
        },
      ],
    }
    expect(parseQorReport(JSON.stringify(placeopt))).toEqual(placeopt)
    const warning = {
      ...v5Report.pre_route_early_warning,
      severity: 'WATCH',
      automatic_stop: false,
    }
    expect(
      parseQorReport(JSON.stringify({ ...v5Report, pre_route_early_warning: warning }))
        ?.pre_route_early_warning,
    ).toEqual(warning)
    expect(
      parseQorReport(
        JSON.stringify({
          ...v5Report,
          pre_route_early_warning: {
            ...warning,
            automatic_stop: true,
          },
        }),
      ),
    ).toBeNull()
  })

  it('accepts nullable V5 additive blocks when explicitly set to null', () => {
    const v5Nulls = {
      ...fullReport(),
      scoring_engine: 'qor-v4',
      feasibility: {
        ...fullReport().feasibility,
        verdict: 'PASS',
        failure_domain: 'none',
        closure_gap: null,
      },
      quality_potential_summary: null,
      priors_source: null,
      critical_path_anatomy: null,
      stage_trajectory: null,
      pre_route_early_warning: null,
      prescriptions: [],
    }
    expect(parseQorReport(JSON.stringify(v5Nulls))).toEqual(v5Nulls)
  })

  it.each([
    { feasibility: { ...fullReport().feasibility, verdict: 'BAD_VERDICT' } },
    { feasibility: { ...fullReport().feasibility, failure_domain: 'invalid_domain' } },
    { feasibility: { ...fullReport().feasibility, closure_gap: 123 } },
    { quality_potential_summary: { score: 150 } },
    {
      priors_source: {
        path: null,
        release_id: null,
        match_level: 'unknown',
        active: true,
      },
    },
    {
      power: {
        total_uw: 10,
        budget_uw: null,
        source_path: null,
        source_kind: 'signoff',
        corner: null,
        normalized_uw_per_mhz_kgate: -1,
      },
    },
    {
      power: {
        total_uw: 10,
        budget_uw: null,
        source_path: null,
        source_kind: 'signoff',
        corner: null,
        advisory_band: 'EXTREME',
      },
    },
    {
      power: {
        total_uw: 10,
        budget_uw: null,
        source_path: null,
        source_kind: 'signoff',
        corner: null,
        reference_kind: 'magic',
      },
    },
    {
      critical_path_anatomy: {
        analysis_type: 'setup',
        worst_corner: null,
        slack_ns: -0.1,
        arrival_ns: 1,
        required_ns: 0.9,
        start_point: 'a',
        end_point: 'b',
        logic_levels: -1,
        buffer_count: 0,
        cell_delay_ns: 0.5,
        net_delay_ns: 0.5,
        total_data_delay_ns: 1,
        cell_delay_pct: 50,
        net_delay_pct: 50,
        is_io_path: false,
        bottleneck_class: 'balanced',
      },
    },
    {
      critical_path_anatomy: {
        analysis_type: 'setup',
        worst_corner: null,
        slack_ns: -0.1,
        arrival_ns: 1,
        required_ns: 0.9,
        start_point: 'a',
        end_point: 'b',
        logic_levels: 2,
        buffer_count: 0,
        cell_delay_ns: 0.5,
        net_delay_ns: 0.5,
        total_data_delay_ns: 1,
        cell_delay_pct: 50,
        net_delay_pct: 50,
        is_io_path: false,
        bottleneck_class: 'unknown_class',
      },
    },
    {
      stage_trajectory: {
        points: [{ step: 'synthesis', cell_count: -5 }],
        final_cell_growth: null,
        sharpest_growth_step: null,
        sharpest_growth_delta: null,
      },
    },
    {
      pre_route_early_warning: {
        triggered: true,
        severity: 'CRITICAL',
        reasons: [],
        std_ut_guard: 0.7,
        congestion_limit: 0.8,
        setup_wns_period_ratio_guard: 0.15,
        recommended_action: null,
        rerun_from_step: null,
      },
    },
    {
      diagnoses: [
        {
          diagnosis_id: 'diag.timing.setup',
          state: 'FAIL',
          severity: 0.5,
          diagnosis_confidence: 'HIGH',
          trigger_features: [],
          supporting_metrics: [],
          interpretation: 'x',
          affected_dimensions: [],
          interventions: [],
          intervention_confidence: 'HIGH',
          validation_required: null,
          priority_tier: 9,
        },
      ],
    },
    {
      diagnoses: [
        {
          diagnosis_id: 'diag.timing.setup',
          state: 'FAIL',
          severity: 0.5,
          diagnosis_confidence: 'HIGH',
          trigger_features: [],
          supporting_metrics: [],
          interpretation: 'x',
          affected_dimensions: [],
          interventions: [
            {
              hypothesis: 'fix',
              tier: 'TIER_1_FEASIBILITY',
              confidence: 'HIGH',
              parameter_knob: null,
              validation_procedure: null,
              param_patch: { bad: { nested: true } },
            },
          ],
          intervention_confidence: 'HIGH',
          validation_required: null,
        },
      ],
    },
    {
      prescriptions: [
        {
          priority_rank: 1,
          priority_tier: 7,
          root_cause_code: 'hold.violation',
          title: 'Fix hold',
          summary: 'Increase hold margin',
          rerun_from_step: 'cts',
          recommended_recipe: null,
          param_patch: {},
          cli_command: null,
          expected_impact: null,
          guardrails: [],
          escalation: null,
          confidence: 'HIGH',
        },
      ],
    },
  ])('rejects malformed V5 additive field %j', (fields) => {
    expect(
      parseQorReport(
        JSON.stringify({ ...fullReport(), scoring_engine: 'qor-v4', ...fields }),
      ),
    ).toBeNull()
  })
})
