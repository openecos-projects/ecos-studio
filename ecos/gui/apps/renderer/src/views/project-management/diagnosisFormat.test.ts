import { describe, expect, it } from 'vitest'
import { formatDiagnosisTitle } from './diagnosisFormat'

describe('formatDiagnosisTitle', () => {
  it.each([
    ['diag.timing.over_provisioned', 'Timing · Over-provisioned'],
    ['diag.quality.interconnect', 'Quality · Interconnect'],
    ['diag.place.congestion', 'Placement · Congestion'],
    ['diag.timing.setup', 'Timing · Setup'],
    ['diag.timing.hold', 'Timing · Hold'],
    ['diag.drc.violations', 'DRC · Violations'],
    ['diag.power.dynamic', 'Power · Dynamic power'],
    ['diag.power.leakage', 'Power · Leakage power'],
    ['diag.cts.clock_skew', 'CTS · Clock skew'],
    ['diag.signal_integrity.noise-margin', 'Signal integrity · Noise margin'],
    ['timing-watch', 'Timing watch'],
  ])('displays %s as %s', (id, title) => {
    expect(formatDiagnosisTitle(id)).toBe(title)
  })
})
