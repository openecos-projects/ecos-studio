import { describe, expect, it } from 'vitest'
import { buildPreRunIssues, sdcClockPeriods } from './preRunChecks'

describe('preflight', () => {
  it('blocks missing or unresolved design bindings with fix actions', () => {
    expect(
      buildPreRunIssues({
        pdk: 'ics55',
        pdkResolved: false,
        topModule: ' ',
        rtlSources: [' '],
      }).map(({ id, severity, targetTab }) => [id, severity, targetTab]),
    ).toEqual([
      ['pdk', 'error', 'params'],
      ['top', 'error', 'params'],
      ['rtl', 'error', 'params'],
    ])
    expect(
      buildPreRunIssues({ pdk: 'ics55', topModule: 'gcd', inputMode: 'def' }),
    ).toEqual([])
    expect(
      buildPreRunIssues({ pdk: 'ics55', topModule: 'gcd', rtlFilelist: 'design.f' }),
    ).toEqual([])
  })
  it('compares only the primary clock and recognizes continued Tcl commands', () => {
    const sdc =
      'create_clock -period 20 [get_ports test_clk]; create_clock -name core \\\n-period 2e0 [get_ports {clk}]\ncreate_generated_clock -period 5 [get_ports {clk}]'
    expect(sdcClockPeriods(sdc, 'clk')).toEqual([2])
    expect(
      buildPreRunIssues({
        pdk: 'ics55',
        topModule: 'gcd',
        inputMode: 'postSynthesis',
        clock: 'clk',
        sdcText: sdc,
        frequencyMhz: 500,
      }),
    ).toEqual([])
    const issues = buildPreRunIssues({
      pdk: 'ics55',
      topModule: 'gcd',
      rtlSources: ['gcd.v'],
      clock: 'clk',
      sdcText: sdc,
      frequencyMhz: 100,
      freshness: 'mixed',
      manualMacroGate: true,
    })
    expect(issues.map(({ id, severity }) => [id, severity])).toEqual([
      ['clock', 'warning'],
      ['stale', 'warning'],
      ['macros', 'warning'],
    ])
    expect(issues[0]?.message).toContain('SDC -period')
  })
  it('warns on high core utilization and target density below core utilization', () => {
    const issues = buildPreRunIssues({
      pdk: 'ics55',
      topModule: 'gcd',
      rtlSources: ['gcd.v'],
      dieAreaMode: 'utilization_margin',
      coreUtil: 0.8,
      targetDensity: 0.2,
    })
    expect(issues.map(({ id, severity }) => [id, severity])).toEqual([
      ['high_utilization', 'warning'],
      ['low_target_density', 'warning'],
    ])
    expect(issues[0]?.message).toContain('99%')
    expect(issues[1]?.message).toContain('0.2')
    expect(
      buildPreRunIssues({
        pdk: 'ics55',
        topModule: 'gcd',
        rtlSources: ['gcd.v'],
        dieAreaMode: 'utilization_margin',
        coreUtil: 0.55,
        targetDensity: 0.65,
      }),
    ).toEqual([])
  })
  it('suppresses stale warning on unexecuted workspaces and macro pause warning when placements are complete', () => {
    expect(
      buildPreRunIssues({
        pdk: 'ics55',
        topModule: 'ysyxSoC_direct_clock',
        rtlFilelist: 'rtl/files.f',
        freshness: 'stale',
        hasExecutedSteps: false,
        manualMacroGate: true,
        hasConfiguredMacroPlacements: true,
      }),
    ).toEqual([])
    expect(
      buildPreRunIssues({
        pdk: 'ics55',
        topModule: 'ysyxSoC_direct_clock',
        rtlFilelist: 'rtl/files.f',
        freshness: 'stale',
        hasExecutedSteps: true,
        manualMacroGate: true,
        hasConfiguredMacroPlacements: false,
      }).map(({ id }) => id),
    ).toEqual(['stale', 'macros'])
  })
})
