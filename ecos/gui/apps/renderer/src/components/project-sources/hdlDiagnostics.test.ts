import { expect, it } from 'vitest'
import { analyzeProjectSources } from './hdlDiagnostics'

const rtl = (relativePath: string, content: string) => ({
  relativePath,
  content,
  category: 'rtl',
})

it('finds module declarations with exact lines through CRLF, comments and strings', () => {
  const result = analyzeProjectSources(
    [
      rtl(
        'rtl/top.sv',
        [
          '// module ignored; endmodule',
          '/* module ignored;',
          '   endmodule */',
          'module /* name follows */ automatic top(input logic clk);',
          '  initial $display("module fake; endmodule");',
          'endmodule',
          'module \\other.name ; endmodule',
        ].join('\r\n'),
      ),
    ],
    { topModule: 'top' },
  )
  expect(result).toEqual({
    modules: [
      { name: 'top', file: 'rtl/top.sv', line: 4 },
      { name: 'other.name', file: 'rtl/top.sv', line: 7 },
    ],
    diagnostics: [],
  })
})

it('reports duplicates, a missing top, empty RTL and unbalanced endmodule at their locations', () => {
  const { diagnostics } = analyzeProjectSources(
    [
      rtl('rtl/top.sv', 'module top; endmodule'),
      rtl('rtl/second.v', '// duplicate below\nmodule top;'),
      rtl('rtl/defines.vh', '// module pretend'),
      rtl('rtl/extra.v', 'module extra;\nendmodule\nendmodule'),
    ],
    { topModule: 'missing' },
  )
  expect(diagnostics).toEqual([
    expect.objectContaining({
      code: 'unbalanced-endmodule',
      severity: 'error',
      file: 'rtl/second.v',
      line: 2,
    }),
    expect.objectContaining({
      code: 'duplicate-module',
      severity: 'error',
      file: 'rtl/second.v',
      line: 2,
      messageEn: expect.stringContaining('rtl/top.sv:1'),
    }),
    expect.objectContaining({
      code: 'no-module',
      severity: 'warning',
      file: 'rtl/defines.vh',
      line: 1,
    }),
    expect.objectContaining({
      code: 'unbalanced-endmodule',
      severity: 'error',
      file: 'rtl/extra.v',
      line: 3,
    }),
    expect.objectContaining({
      code: 'top-module-missing',
      severity: 'error',
      file: 'project.json',
      line: 1,
    }),
  ])
  expect(diagnostics.every(({ messageEn, messageZh }) => messageEn && messageZh)).toBe(
    true,
  )
})

it('reports timing scripts without an active create_clock command', () => {
  const files = [
    ['constraints/empty.sdc', '# create_clock -period 10'],
    ['constraints/timing_setup.tcl', 'puts "create_clock -period 10"'],
    [
      'constraints/valid.sdc',
      'set period 10; create_clock -period $period [get_ports clk]',
    ],
    ['constraints/physical.tcl', 'set placement dense'],
  ].map(([relativePath, content]) => ({
    relativePath: relativePath!,
    content: content!,
    category: 'constraints',
  }))
  expect(analyzeProjectSources(files).diagnostics).toEqual(
    files.slice(0, 2).map(({ relativePath }) =>
      expect.objectContaining({
        code: 'missing-create-clock',
        severity: 'warning',
        file: relativePath,
        line: 1,
      }),
    ),
  )
})
