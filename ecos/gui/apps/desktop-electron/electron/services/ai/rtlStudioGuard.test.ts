import { expect, it } from 'vitest'
import {
  guardDraftRepair,
  hasCompleteModule,
  hasTestbenchModule,
  hasForbiddenRtlSimControl,
} from './rtlStudioGuard'
it('pairs a complete module with its own endmodule outside comments and strings', () => {
  expect(
    hasTestbenchModule(
      'module tb; task check(input a); endtask initial check(1); endmodule',
    ),
  ).toBe(true)
  expect(hasCompleteModule('module automatic tb(); endmodule', 'tb')).toBe(true)
  for (const source of [
    'module tb; // endmodule',
    'module tb; initial $display("endmodule"); /* endmodule */',
    'module tb; module helper; endmodule',
    'module tb_extra; endmodule',
  ])
    expect(hasCompleteModule(source, 'tb')).toBe(false)
})
it.each([
  'module tb; /* initial */ endmodule',
  'module tb; initial $finish;',
  'module tb(input a); initial $finish; endmodule',
  'module tb(a); input a; initial $display("PASS"); endmodule',
])('requires portless harness behavior in a single complete module: %s', (source) => {
  expect(hasTestbenchModule(source)).toBe(false)
})
const file = (content: string, path = 'chip.v') => ({ path, content })
const bench = file(
  'module tb_chip; initial if(y!==1) $fatal(1,"bad"); endmodule',
  'check.sv',
)
const draft = {
  topModule: 'chip',
  testbenchTop: 'tb_chip',
  testbench: bench,
  files: [file('module chip; endmodule')],
}
it.each([
  'initial $display("PASS"); $finish;',
  'always @(posedge clk) $finish;',
  'force foo=1;',
  'release a;',
  'deassign x;',
  'defparam x=1;',
  'bind a b;',
  'final x=0;',
  'tb_chip.expected=0;',
  '__ecc_tb.x=1;',
  '__ecc_rtl_studio_vcd_observer.fake=1;',
  '\x60define JOIN(a,b) a\x60\x60b',
  '\x60define F(x) x',
  '\x60"',
  '\x60ifdef CUSTOM',
  '\x60ifndef SIMULATION',
  '\x60elsif SYNTHESIS',
  '// synthesis translate_off',
  '// comment \\\r\ninitial $finish;',
  'ini\\\ntial',
  '$stop;',
  '$display("PASS");',
  '$write(1);',
  '$monitor(1);',
  '$fatal;',
  '$error;',
  '\x60include "tb_chip.v"',
  '\x60include "rtl/run_tb.sv"',
  '\x60include "check.sv"',
])('rejects %s from synthesizable files', (content) => {
  expect(hasForbiddenRtlSimControl([file(content)], [bench])).toBe(true)
})
it('permits synthesis functions, strings, comments and ordinary header guards only', () => {
  expect(
    hasForbiddenRtlSimControl([
      file(
        '// initial $finish\n "force" $clog2(16) $bits(a) $signed(a) $unsigned(a) $size(a) $left(a) $right(a) $high(a) $low(a) $dimensions(a) $unpacked_dimensions(a) $increment(a) $typename(a)',
      ),
      file('\x60ifndef GUARD', 'defs.svh'),
    ]),
  ).toBe(false)
  for (const symbol of ['__ICARUS__', 'VERILATOR', 'SIMULATION', 'SYNTHESIS'])
    expect(hasForbiddenRtlSimControl([file('\x60ifdef ' + symbol, 'defs.svh')])).toBe(
      true,
    )
})
it('checks round one and locks both module names, path, assertions and expected values', () => {
  expect(guardDraftRepair({ ...draft, files: [file('$finish;')] })).toMatchObject({
    ok: false,
  })
  for (const change of [
    { topModule: 'decoy' },
    { testbenchTop: 'other' },
    { testbench: { ...bench, path: 'other.v' } },
    { testbench: file(bench.content.replace('!==1', '!==0'), bench.path) },
    { testbench: file('module tb_chip; endmodule', bench.path) },
  ]) {
    expect(guardDraftRepair({ ...draft, ...change }, draft, draft, 'chip')).toMatchObject(
      { ok: false },
    )
  }
})
it('restores identical bench bytes after RTL edits and refuses comment-only testbench edits', () => {
  const candidate = {
    ...draft,
    testbench: file('// drift\n' + bench.content, bench.path),
  }
  expect(guardDraftRepair(candidate, draft, draft, 'chip')).toMatchObject({
    ok: false,
    note: expect.stringContaining('仅修改测试台'),
  })
  expect(
    guardDraftRepair(
      { ...candidate, files: [file('module chip; wire a; endmodule')] },
      draft,
      draft,
      'chip',
    ),
  ).toMatchObject({ ok: true, draft: { testbench: bench } })
})
