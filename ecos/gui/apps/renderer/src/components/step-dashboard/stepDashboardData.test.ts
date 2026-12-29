import { describe, expect, it } from 'vitest'
import {
  checklistSummary,
  lecInsights,
  qorSummary,
  formatDashboardValue,
  runSummary,
} from './stepDashboardData'

describe('step dashboard data', () => {
  it('summarizes a step run', () => {
    expect(
      runSummary({
        run: { state: 'Success', runtime_seconds: 25.488, peak_memory_mb: 970.449 },
      }),
    ).toMatchObject({ state: 'Success', tone: 'good', runtimeSeconds: 25.488 })
  })

  it('preserves phase result evidence and formats small values', () => {
    const metrics = qorSummary(
      { gates: [{ metrics: [{ id: 'g' }] }] },
      {
        metrics: [
          { id: 'a', value: 1, rating: { score: true } },
          {
            id: 'b',
            value: 0,
            analysis_group: 'filler_phase_results',
            rating: { trend: true },
            source: { path: 'feature/filler.step.json', selector: '/filler/short_gaps' },
          },
          { id: 'g', value: 2, rating: { gate: true } },
        ],
      },
      {},
    ).metrics
    expect(metrics[1].evidence).toBe('feature/filler.step.json#/filler/short_gaps')
    expect(formatDashboardValue(0, 'bool')).toBe('No')
    expect(formatDashboardValue(0.00001, 'A')).toBe('0.00001 A')
  })

  it('parses the LEC result JSON with status, fingerprints, and sizes', () => {
    const proven = lecInsights({
      status: 'proven',
      golden_verilog: '/ws/Synthesis_yosys/output/gcd_Synthesis_golden.v',
      gate_verilog: '/ws/filler_ecc/output/gcd_filler.v.gz',
      golden_sha256: 'a'.repeat(64),
      gate_sha256: 'b'.repeat(64),
      golden_size_bytes: 512,
      gate_size_bytes: 2048,
      equiv_status: '/ws/postRouteLec_yosys_lec/report/equiv_status.rpt',
      status_report: '/ws/postRouteLec_yosys_lec/report/run_lec_status.rpt',
    })
    expect(proven).toEqual({
      status: 'proven',
      tone: 'good',
      metrics: [
        {
          id: 'lec-golden-netlist',
          label: 'Golden netlist',
          value: '/ws/Synthesis_yosys/output/gcd_Synthesis_golden.v',
        },
        {
          id: 'lec-gate-netlist',
          label: 'Gate netlist',
          value: '/ws/filler_ecc/output/gcd_filler.v.gz',
        },
        { id: 'lec-golden-sha256', label: 'Golden SHA-256', value: 'a'.repeat(64) },
        { id: 'lec-gate-sha256', label: 'Gate SHA-256', value: 'b'.repeat(64) },
        { id: 'lec-golden-size', label: 'Golden size', value: '512 B' },
        { id: 'lec-gate-size', label: 'Gate size', value: '2.0 KiB' },
      ],
    })

    expect(lecInsights({ status: 'incomplete' })).toEqual({
      status: 'incomplete',
      tone: 'bad',
      metrics: [],
    })
    expect(lecInsights({})).toEqual({
      status: 'unavailable',
      tone: 'neutral',
      metrics: [],
    })
    expect(lecInsights({ status: 'proven' })).toEqual({
      status: 'unavailable',
      tone: 'neutral',
      metrics: [],
    })
    expect(
      lecInsights({
        status: 'proven',
        golden_verilog: '/ws/golden.v',
        gate_verilog: '/ws/gate.v',
        golden_sha256: 'a'.repeat(64),
        gate_sha256: 'b'.repeat(64),
      }),
    ).toMatchObject({ status: 'unavailable', tone: 'neutral' })
    expect(
      lecInsights({
        status: 'proven',
        golden_verilog: '/ws/golden.v',
        gate_verilog: '/ws/gate.v',
        golden_sha256: 'not-a-digest',
        gate_sha256: 'b'.repeat(64),
        golden_size_bytes: 512,
        gate_size_bytes: 2048,
      }),
    ).toMatchObject({ status: 'unavailable', tone: 'neutral' })
    expect(
      lecInsights({
        status: 'proven',
        golden_verilog: '/ws/golden.v',
        gate_verilog: '/ws/gate.v',
        golden_sha256: 'a'.repeat(64),
        gate_sha256: 'b'.repeat(64),
        golden_size_bytes: -1,
        gate_size_bytes: 2.5,
      }),
    ).toMatchObject({ status: 'unavailable', tone: 'neutral' })
    expect(lecInsights(null)).toBeNull()
    expect(lecInsights('nope')).toBeNull()
  })

  it('defers to the backend-revalidated LEC status when provided', () => {
    const completePayload = {
      status: 'proven',
      golden_verilog: '/ws/golden.v',
      gate_verilog: '/ws/gate.v',
      golden_sha256: 'a'.repeat(64),
      gate_sha256: 'b'.repeat(64),
      golden_size_bytes: 512,
      gate_size_bytes: 2048,
    }
    expect(lecInsights(completePayload, 'proven')).toMatchObject({
      status: 'proven',
      tone: 'good',
    })
    expect(lecInsights(completePayload, 'stale')).toMatchObject({
      status: 'stale',
      tone: 'warn',
    })
    expect(lecInsights(completePayload, 'missing')).toMatchObject({
      status: 'unavailable',
      tone: 'neutral',
    })
    expect(lecInsights(completePayload, 'incomplete')).toMatchObject({
      status: 'incomplete',
      tone: 'bad',
    })
    // A backend claim of proven still requires the complete payload shape.
    expect(lecInsights({ status: 'incomplete' }, 'proven')).toMatchObject({
      status: 'unavailable',
    })
  })

  it('preserves checklist details and does not turn an empty checklist into pass', () => {
    expect(checklistSummary({ checklist: [] })).toMatchObject({ total: 0, passed: 0 })
    expect(
      checklistSummary({
        checklist: [
          { state: 'pass', id: 'timing', title: 'Timing closed' },
          {
            state: 'failed',
            blocked: false,
            id: 'drv',
            title: 'STA design rule violations',
          },
          { state: ' BLOCKED ', blocked: false, id: 'lvs', title: 'LVS clean' },
          {
            state: 'failed',
            id: 'drc',
            title: 'DRC clean',
            summary: '14 violations remain',
            blocked: true,
            category: 'signoff',
          },
        ],
      }),
    ).toMatchObject({
      total: 4,
      passed: 1,
      blocked: 2,
      warning: 1,
      slices: [
        { id: 'pass', value: 1 },
        { id: 'warning', value: 1 },
        { id: 'failed', value: 2 },
      ],
      items: [
        { id: 'timing', title: 'Timing closed', state: 'pass' },
        { id: 'drv', state: 'warning', blocked: false },
        { id: 'lvs', state: 'failed', blocked: true },
        {
          id: 'drc',
          title: 'DRC clean',
          state: 'failed',
          category: 'signoff',
          reconciled: null,
        },
      ],
    })
  })

  it('presents QoR from declared status and source metrics without inventing a score', () => {
    expect(
      qorSummary(
        {
          quality_status: 'blocked',
          metric_count: 12,
          gates: [
            {
              id: 'drc',
              title: 'Final DRC clean',
              state: 'failed',
              blocking: true,
              metrics: [{ id: 'drc', expected: 0, operator: '==' }],
            },
          ],
        },
        {
          metrics: [
            {
              id: 'drc',
              display_name: 'DRC Count',
              value: 14,
              unit: 'count',
              step_role: 'primary',
            },
            {
              id: 'runtime',
              display_name: 'Step Runtime',
              value: 3.5,
              unit: 's',
              step_role: 'secondary',
            },
          ],
        },
        { hotspots: [{ id: 'drc-hotspot' }] },
      ),
    ).toMatchObject({
      status: 'blocked',
      metricCount: 12,
      gateCount: 1,
      hotspotCount: 1,
      blocked: 1,
      metrics: [
        { id: 'drc', expected: 0, operator: '==', tone: 'bad' },
        { id: 'runtime', expected: null, tone: 'neutral' },
      ],
    })
  })
})
