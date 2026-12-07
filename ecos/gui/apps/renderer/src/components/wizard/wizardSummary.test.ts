import { describe, expect, it } from 'vitest'
import {
  buildWizardSummary,
  wizardCanProceed,
  workspaceSpecsReady,
} from './wizardSummary'

describe('wizard validation and summary', () => {
  it('gates progression on each completed stage and requires runnable steps to create', () => {
    expect(wizardCanProceed(1, false, true, 3)).toBe(false)
    expect(wizardCanProceed(1, true, false, 0)).toBe(true)
    expect(wizardCanProceed(2, true, false, 3)).toBe(false)
    expect(wizardCanProceed(2, true, true, 0)).toBe(true)
    expect(wizardCanProceed(3, true, true, 0)).toBe(false)
    expect(wizardCanProceed(3, true, true, 1)).toBe(true)
  })

  it('validates core fields, STA limits, and die parameters', () => {
    const fields = {
      design: 'gcd',
      clock: 'clk',
      frequency_max: 100,
      max_fanout: 10,
      sta_max_parallel_corners: 2,
      target_density: 0.4,
      target_overflow: 0.1,
      utilitization: 0.5,
      margin: 2,
    }
    const options = {
      topModuleReady: true,
      staParallelCornerLimit: 2,
      dieAreaMode: 'utilization_margin' as const,
      mpcDieAreaError: false,
    }
    expect(workspaceSpecsReady(fields, options)).toBe(true)
    expect(workspaceSpecsReady(fields, { ...options, topModuleReady: false })).toBe(false)
    expect(workspaceSpecsReady(fields, { ...options, staParallelCornerLimit: 1 })).toBe(
      false,
    )
    expect(workspaceSpecsReady({ ...fields, target_density: NaN }, options)).toBe(false)
    expect(workspaceSpecsReady({ ...fields, margin: -1 }, options)).toBe(false)
    expect(
      workspaceSpecsReady(
        { ...fields, die_width: 100, die_height: 200 },
        { ...options, dieAreaMode: 'width_height', mpcDieAreaError: true },
      ),
    ).toBe(false)
  })

  it('summarizes the selected RTL, filelist, or netlist with its flow range', () => {
    const input = {
      project: 'demo',
      workspace: 'ws_0001',
      topModule: 'gcd',
      clock: 'clk',
      frequencyMhz: 400,
      pdk: 'ICS55',
      start: 'CTS',
      end: 'route',
    }
    const translate = (key: string) => key
    expect(
      buildWizardSummary({ ...input, source: { kind: 'rtl', count: 2 } }, translate),
    ).toContainEqual({ label: 'summaryRtl', value: '2' })
    expect(
      buildWizardSummary({ ...input, source: { kind: 'filelist' } }, translate),
    ).toContainEqual({ label: 'summaryRtl', value: 'rtlFilelist' })
    expect(
      buildWizardSummary(
        { ...input, source: { kind: 'netlist', path: '/design/gcd.v' } },
        translate,
      ),
    ).toEqual(
      expect.arrayContaining([
        { label: 'summaryNetlist', value: '/design/gcd.v' },
        { label: 'summaryClock', value: 'clk · 400 MHz' },
        { label: 'flowScope', value: 'CTS → route' },
      ]),
    )
    expect(
      buildWizardSummary(
        { ...input, frequencyMhz: '', source: { kind: 'filelist' } },
        translate,
      ),
    ).toContainEqual({ label: 'summaryClock', value: 'clk · — MHz' })
  })
})
