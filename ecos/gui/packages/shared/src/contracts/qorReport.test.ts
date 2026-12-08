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
})
