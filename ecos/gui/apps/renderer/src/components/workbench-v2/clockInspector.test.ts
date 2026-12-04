import { expect, it } from 'vitest'
import {
  clockConstraintCandidates,
  inspectClockConstraint,
  reciprocalClockValue,
} from './clockInspector'

it('converts frequency to period and period to frequency', () => {
  expect(reciprocalClockValue(100)).toBe(10)
  expect(reciprocalClockValue(10)).toBe(100)
  expect(reciprocalClockValue(125)).toBe(8)
})

it.each([null, undefined, 0, -5, NaN, Infinity, Number.MIN_VALUE])(
  'rejects an invalid clock value (%s)',
  (value) => expect(reciprocalClockValue(value)).toBeNull(),
)

it('checks the configured timing file before fallback SDC and template files', () => {
  expect(clockConstraintCandidates(' constraints/custom.tcl ')).toEqual([
    'constraints/custom.tcl',
    'design.sdc',
    'timing_constraints_template.tcl',
  ])
  expect(clockConstraintCandidates('design.sdc')).toHaveLength(2)
  expect(inspectClockConstraint([{ file: 'design.sdc', content: null }])).toBeNull()
  expect(inspectClockConstraint([{ file: 'design.sdc', content: '' }])).toEqual({
    file: 'design.sdc',
    periodNs: null,
  })
})

it('uses the first active primary clock in a timing template', () => {
  const file = 'timing_constraints_template.tcl'
  expect(
    inspectClockConstraint([
      { file: 'design.sdc', content: null },
      {
        file,
        content: [
          'create_clock -period 20 [get_ports other]',
          "primary_clocks = '''",
          '# create_clock -period 4 [get_ports inactive]',
          'create_clock -name main \\',
          '  -period {8} [get_ports clk]',
          'create_clock -period 12 [get_ports aux]',
          "'''",
        ].join('\n'),
      },
    ]),
  ).toEqual({ file, periodNs: 8 })
})

it('recognizes literal SDC periods and leaves Tcl expressions unevaluated', () => {
  const file = 'design.sdc'
  expect(
    inspectClockConstraint([
      { file, content: 'create_clock -period 1e1 [get_ports clk]' },
    ]),
  ).toEqual({ file, periodNs: 10 })
  expect(
    inspectClockConstraint([
      { file, content: 'create_clock -period $period [get_ports clk]' },
    ]),
  ).toEqual({ file, periodNs: null })
})
