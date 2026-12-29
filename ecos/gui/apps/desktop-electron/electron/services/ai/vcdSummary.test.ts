import { expect, it } from 'vitest'
import {
  parseVcd,
  formatSignalValue,
  summarizeSimulationDiagnostics,
  sanitizeSimulationDiagnostics,
} from './vcdSummary'

const vcdText =
  '$timescale 10 ps $end\n$scope module __ecc_rtl_studio_vcd_observer $end\n$scope module __ecc_tb $end\n$var wire 1 ! harness $end\n$var reg 1 % clk $end\n$scope module dut $end\n$var wire 1 ! io_out $end\n$var wire 4 & bus [3:0] $end\n$enddefinitions $end\n#0 $dumpvars x% 0! b0000 & $end\n#0 0%\n#4 1% x! b1010 &\n#9 z!'
const input = {
  status: 'runtime_error',
  passed: false,
  stdout: 'FAIL: got=x',
  stderr: '',
  vcdText,
} as const
it('ranks unknowns, selects DUT aliases, folds time-zero initialization and summarizes a bounded tail', () => {
  const d = summarizeSimulationDiagnostics(input)
  expect(d).toMatchObject({
    failureKind: 'xz_unknown',
    xzSignals: ['dut.io_out'],
    failedChecks: ['FAIL: got=x'],
    waveformSummary: {
      timescale: '10ps',
      endTime: 9,
      signalCount: 4,
      truncated: false,
      totalTransitions: 11,
    },
    signals: [
      { name: 'dut.io_out', lastValue: 'Z', transitions: 3, hasUnknown: true },
      { name: 'clk', hasUnknown: false },
      { name: 'dut.bus [3:0]', width: 4, lastValue: '0xA' },
    ],
  })
  expect(d.tailEvents.at(-1)).toEqual({ time: 9, changes: { 'dut.io_out': 'Z' } })
  expect(formatSignalValue('zzzz01xz', 8, 'hex')).toBe('0xZX')
})
it('truncates parser work and presentation independently, keeping log findings on malformed waveforms', () => {
  expect(parseVcd(vcdText, { maxBytes: 25 })).toMatchObject({ truncated: true })
  expect(parseVcd(vcdText, { maxTransitions: 3 }).totalTransitions).toBeLessThanOrEqual(3)
  expect(parseVcd(vcdText, { maxSignals: 1 }).signals).toHaveLength(1)
  expect(parseVcd(vcdText + ' #1').parseWarnings).toBeDefined()
  const d = summarizeSimulationDiagnostics({
    ...input,
    vcdOversized: true,
    limits: { maxTailEvents: 1, maxSignals: 2 },
  })
  expect(d.tailEvents).toHaveLength(1)
  expect(d.signals).toHaveLength(2)
  expect(d.waveformSummary?.truncated).toBe(true)
  expect(
    summarizeSimulationDiagnostics({
      ...input,
      vcdText: '$var wire nope $end',
      status: 'compile_error',
    }),
  ).toMatchObject({ failureKind: 'compile', failedChecks: ['FAIL: got=x'], signals: [] })
})
it('redacts secrets and host paths including waveform dictionary keys', () => {
  const d = summarizeSimulationDiagnostics({
    ...input,
    stdout: 'FAIL: C:\\private\\file.v /home/user/test.v secret42',
    vcdText: vcdText.replace('io_out', 'secret42'),
  })
  const sanitized = sanitizeSimulationDiagnostics(d, 'secret42')
  expect(JSON.stringify(sanitized)).not.toMatch(/secret42|private|\/home/)
  expect(sanitized.xzSignals).toEqual(['dut.[REDACTED]'])
  expect(sanitized.tailEvents.at(-1)?.changes).toEqual({ 'dut.[REDACTED]': 'Z' })
})
