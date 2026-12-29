import { describe, expect, it } from 'vitest'
import {
  formatBottleneckClass,
  formatDiagnosisTitle,
  formatFailureDomain,
  formatFeasibilityVerdict,
  formatGateTitle,
  formatParamPatchEntries,
  formatRootCauseTitle,
} from './diagnosisFormat'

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
    ['setup.caused_by_congestion', 'Setup · Caused by congestion'],
  ])('displays %s as %s', (id, title) => {
    expect(formatDiagnosisTitle(id)).toBe(title)
  })
})

describe('formatRootCauseTitle', () => {
  it.each([
    ['setup.caused_by_congestion', 'Setup · Caused by congestion'],
    ['setup.caused_by_hold_bloat', 'Setup · Caused by hold-buffer bloat'],
    ['setup.caused_by_drv_slew', 'Setup · Caused by DRV / slew'],
    ['setup.rtl_logic_depth_bound', 'Setup · RTL logic-depth bound'],
    ['physical.congestion_cliff', 'Physical · Congestion cliff'],
    ['area.mpc66_io_overhead', 'Area · MPC66 I/O overhead'],
    ['hold.violation', 'Hold · Violation'],
    ['tdrc.slew_cap_violation', 'tDRC · Slew / capacitance violation'],
    ['power.over_provisioned_vt_or_cts', 'Power · Over-provisioned Vt / CTS'],
    ['cts.clock_skew_excess', 'CTS · Clock skew excess'],
  ])('displays root cause %s as %s', (code, label) => {
    expect(formatRootCauseTitle(code)).toBe(label)
  })
})

describe('formatGateTitle', () => {
  it.each([
    ['GATE_LEC', 'Logical equivalence check'],
    ['GATE_DRC', 'Design rule checks'],
    ['GATE_SETUP_SLACK', 'Setup slack'],
    ['GATE_CUSTOM_CHECK', 'Custom check'],
  ])('displays gate %s as %s', (id, label) => {
    expect(formatGateTitle(id)).toBe(label)
  })
})

describe('formatFeasibilityVerdict and helpers', () => {
  it('distinguishes TIMING_FAIL from PHYSICAL_FAIL', () => {
    expect(formatFeasibilityVerdict('TIMING_FAIL')).toBe('Timing fail')
    expect(formatFeasibilityVerdict('PHYSICAL_FAIL')).toBe('Physical fail')
    expect(formatFeasibilityVerdict('PASS')).toBe('Pass')
    expect(formatFeasibilityVerdict('NOT_VERIFIED')).toBe('Not verified')
    expect(formatFeasibilityVerdict('UNKNOWN')).toBe('Unknown')
  })

  it('formats failure domains, bottleneck classes, and param patches', () => {
    expect(formatFailureDomain('timing_only')).toBe('Timing only')
    expect(formatFailureDomain('physical_and_timing')).toBe('Physical and timing')
    expect(formatBottleneckClass('logic_dominated')).toBe('Logic-dominated')
    expect(formatBottleneckClass('interconnect_dominated')).toBe('Interconnect-dominated')
    expect(formatBottleneckClass('io_constrained')).toBe('I/O-constrained')
    expect(
      formatParamPatchEntries({
        'floorplan.core_util': 0.42,
        'route.RT.-enable_timing': 1,
        'routing:route.enable_timing': true,
        'timing_opt.vt_suffixes': ['_9TLVT', '_9TSVT'],
      }),
    ).toEqual(['floorplan.core_util=0.42'])
    expect(
      formatParamPatchEntries(
        {
          'route.RT.-enable_timing': 1,
          'timing_opt.hold_margin': 0.05,
        },
        (key) => key === 'route.RT.-enable_timing',
      ),
    ).toEqual(['route.RT.-enable_timing=1'])
  })
})
