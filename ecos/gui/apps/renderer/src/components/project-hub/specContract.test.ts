import { describe, expect, it } from 'vitest'
import type { ProjectQorMetricRecord } from '@ecos-studio/shared'
import { evaluateDesignSpec, extractSpecMetricsFromComparison } from './specContract'

const record = (metricName: string, value: number) =>
  ({ metricName, value }) as ProjectQorMetricRecord

describe('Design Spec', () => {
  it.each([0, -1])('treats a die area of %s as pending', (dieAreaUm2) => {
    const score = evaluateDesignSpec({ maxDieAreaUm2: 12000 }, { dieAreaUm2 })
    expect(score.overall).toBe('pending')
    expect(score.items[0]).toMatchObject({
      status: 'pending',
      actualText: '—',
      deltaText: '',
    })
  })

  it('reports unset, pending, pass and gap with zero targets intact', () => {
    expect(evaluateDesignSpec({ notes: 'draft' }, {}).overall).toBe('unset')
    expect(evaluateDesignSpec({ maxDrcCount: 0 }, { drcCount: NaN }).overall).toBe(
      'pending',
    )
    expect(evaluateDesignSpec({ minHoldWnsNs: 0 }, { holdWnsNs: 0 })).toMatchObject({
      overall: 'pass',
      passed: 1,
      failed: 0,
    })
    const score = evaluateDesignSpec(
      { minSetupWnsNs: 0, maxDrcCount: 0, maxPowerMw: 25 },
      { setupWnsNs: -0.2, drcCount: 0 },
    )
    expect(score).toMatchObject({ overall: 'gap', passed: 1, failed: 1, pending: 1 })
    expect(score.items[0]).toMatchObject({
      actionKind: 'timing_tune',
      actualText: '-0.2 ns',
      deltaText: '-0.2 ns',
    })
    expect(score.items[0]?.advice).toBeTruthy()
  })

  it('uses worst corners, achieved setup frequency, and converts µW to mW', () => {
    const metrics = extractSpecMetricsFromComparison(
      {
        records: [
          record('sta_setup_wns', -0.2),
          record('power_total_uw', 3200),
          record('drc_count', 0),
          record('die_area', 4200),
        ],
        comparisonRecords: [
          record('sta_setup_wns', -0.4),
          record('sta_hold_wns', -0.1),
          record('emir_ir_drop', 20),
        ],
      },
      100,
    )
    expect(metrics).toMatchObject({
      setupWnsNs: -0.4,
      holdWnsNs: -0.1,
      powerMw: 3.2,
      drcCount: 0,
      dieAreaUm2: 4200,
      irDropMv: 20,
    })
    expect(metrics.frequencyMhz).toBeCloseTo(1000 / 10.4)
    expect(
      extractSpecMetricsFromComparison({ records: [record('frequency_max_mhz', 100)] })
        .frequencyMhz,
    ).toBeUndefined()
  })
})
