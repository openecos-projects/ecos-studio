import { describe, expect, it } from 'vitest'
import { RtlIndex } from './rtlIndex'
import type { RtlDocument, RtlQuery } from './rtlTypes'

const fifo = {
  path: '/rtl/fifo.sv',
  text: [
    'module fifo #(',
    '  parameter int WIDTH = 8, DEPTH = $clog2(16)',
    ') (',
    '  input logic clk, rst,',
    '  input logic [WIDTH-1:0] din,',
    '  output logic [WIDTH-1:0] dout',
    ');',
    '  localparam int INTERNAL = 3;',
    '  assign dout = din;',
    'endmodule',
  ].join('\r\n'),
}

const pkg = {
  path: '/rtl/helpers.sv',
  text: [
    'package helpers;',
    '  function automatic int add(input int x, input int y);',
    '    return x + y;',
    '  endfunction',
    'endpackage',
  ].join('\n'),
}

function query(
  source: string,
  kind: RtlQuery['kind'] = 'definition',
  files: RtlDocument[] = [fifo, pkg],
  defines: string[] = [],
) {
  const offset = source.indexOf('|')
  const head = source.slice(0, offset).split('\n')
  const path = '/rtl/top.sv'
  const docs = [...files, { path, text: source.replace('|', '') }]
  return new RtlIndex(docs, defines).query({
    path,
    kind,
    line: head.length,
    column: head.at(-1)!.length + 1,
  })
}

describe('RtlIndex', () => {
  it.each([
    'fi|fo #(8) u0()',
    'fifo #(.WIDTH(4 + (8/2))) u|0()',
    'fifo u|0()',
    'fifo u|0 [3:0] ()',
  ])('resolves module and instance names in %s', (instance) => {
    expect(query('module parent; ' + instance + '; endmodule').locations).toEqual([
      { path: fifo.path, line: 1, column: 8, endColumn: 12 },
    ])
  })

  it('binds names to the correct side of a named port and parameter connection', () => {
    const body =
      'module parent; parameter W=4; wire src; fifo #(.WIDTH(W)) u0 (.din(src)); endmodule'
    const locate = (part: string) =>
      query(body.replace(part.replace('|', ''), part)).locations?.[0]
    expect(locate('.d|in')).toEqual({
      path: fifo.path,
      line: 5,
      column: 27,
      endColumn: 30,
    })
    expect(locate('(s|rc)')).toMatchObject({
      path: '/rtl/top.sv',
      column: body.indexOf('src') + 1,
    })
    expect(locate('.WI|DTH')).toMatchObject({ path: fifo.path, line: 2 })
    expect(locate('(W|)')).toMatchObject({
      path: '/rtl/top.sv',
      column: body.indexOf('W=4') + 1,
    })
    expect(
      query('module parent; fifo u0(); assign out = u0.do|ut; endmodule').locations?.[0],
    ).toMatchObject({ path: fifo.path, line: 6 })
  })

  it('keeps duplicate definitions separate and does not pick one for navigation', () => {
    const files = [fifo, { ...fifo, path: '/alt/fifo.sv' }]
    const result = query('module tb; fifo i0(.d|in(x)); endmodule', 'definition', files)
    expect(result.locations?.map((x) => x.path)).toEqual(files.map((f) => f.path))
    expect(
      query('module tb; fifo i|0(); endmodule', 'definition', files).locations,
    ).toHaveLength(2)
  })

  it('resolves package and local function scopes', () => {
    expect(
      query('module t; assign a=helpers::a|dd(1,2); endmodule').locations?.[0],
    ).toMatchObject({ path: pkg.path, line: 2 })
    expect(
      query('module t; import helpers::*; assign a=ad|d(1,2); endmodule').locations?.[0],
    ).toMatchObject({ path: pkg.path, line: 2 })
    expect(
      query('module t; import helpers::add; assign a=ad|d(1,2); endmodule')
        .locations?.[0],
    ).toMatchObject({ path: pkg.path, line: 2 })
    expect(query('module t; assign a=ad|d(1,2); endmodule').locations).toEqual([])
    const local =
      'module m; logic x;\nfunction int f(input int x);\n return x|+1;\nendfunction\nassign z=f(x); endmodule'
    expect(query(local).locations?.[0].line).toBe(2)
    expect(query(local.replace('|', '').replace('z=f', 'z=f|')).locations?.[0].line).toBe(
      2,
    )
    expect(
      query(local.replace('|', '').replace('f(x)', 'f(x|)')).locations?.[0].line,
    ).toBe(1)
  })

  it('binds references by declaration rather than spelling across module scopes', () => {
    const top =
      'module t; wire din; fifo u0(.di|n(din)); endmodule\nmodule other; wire din; endmodule'
    const refs = query(top, 'references').locations
    expect(refs?.map((x) => [x.path, x.line])).toEqual([
      [fifo.path, 5],
      [fifo.path, 9],
      ['/rtl/top.sv', 1],
    ])
    const local = query(top.replace('di|n(din)', 'din(di|n)'), 'references')
    expect(local.locations?.map((x) => x.path)).toEqual(['/rtl/top.sv', '/rtl/top.sv'])
  })

  it('highlights only matching declarations and uses in the current file', () => {
    const source = [
      'module t; wire din;',
      '  fifo u(.di|n(din));',
      '  fifo v(.din(din)); // din',
      'endmodule',
      'module other; wire din; endmodule',
    ].join('\n')
    const ports = query(source, 'highlights').locations
    expect(ports).toEqual(
      [2, 3].map((line) => ({
        path: '/rtl/top.sv',
        line,
        column: 11,
        endColumn: 14,
      })),
    )
    const local = query(source.replace('di|n(din)', 'din(di|n)'), 'highlights')
    expect(local.locations?.map((item) => [item.line, item.column])).toEqual([
      [1, 16],
      [2, 15],
      [3, 15],
    ])
  })

  it('reports one-based UTF-16 columns and ignores strings and comments', () => {
    const top = 'module t; /* 🌙 */ wire signal; assign z = sig|nal; endmodule'
    expect(query(top).locations?.[0].column).toBe(top.indexOf('signal') + 1)
    for (const source of [
      '// fi|fo',
      '/* fi|fo */',
      '"fi|fo"',
      '"foo \\"fi|fo\\""',
      '/* fi|fo',
    ]) {
      expect(query(source).locations).toBeUndefined()
      expect(query(source, 'completion').completions).toBeUndefined()
    }
    expect(query('/* module fifo; */ "module fifo;"\nfi|fo u();').locations).toHaveLength(
      1,
    )
  })

  it('reads conditional compilation including indented inactive branches', () => {
    const top = [
      'module t;',
      '  `ifdef FAST',
      '  wire data;',
      '  `else',
      '  reg data;',
      '  `endif',
      '  assign out = da|ta;',
      'endmodule',
    ].join('\n')
    expect(
      query(top, 'definition', [], ['FAST=1']).locations?.map((x) => x.line),
    ).toEqual([3])
    expect(query(top).locations?.map((x) => x.line)).toEqual([5])
  })

  it('recognizes non-ANSI port types and common declaration lists', () => {
    const old = {
      path: 'old.v',
      text: 'module old(a,b);\n input a;\n output [7:0] b;\n endmodule',
    }
    expect(
      query('module top; old u(.b|(x)); endmodule', 'definition', [old]).locations,
    ).toEqual([{ path: 'old.v', line: 3, column: 15, endColumn: 16 }])
    const top = 'module t; wire a [0:3], b = f(x,y), c; assign z = c|; endmodule'
    expect(query(top).locations?.[0].column).toBe(top.indexOf('c;') + 1)
  })

  it('reads header imports before parameter and port lists', () => {
    const stage = {
      path: 'stage.sv',
      text: [
        'module stage import helpers::add; import types::*;',
        '  #(parameter types::config_t CFG = types::DEFAULT)',
        '  (input logic clk, input word_t value);',
        'endmodule',
      ].join('\n'),
    }
    const top = 'module top; stage #(.CFG(cfg)) u(.clk(c), .value(v)); endmodule'
    for (const [name, line] of [
      ['C|FG', 2],
      ['cl|k', 3],
      ['val|ue', 3],
    ] as const) {
      const source = top.replace(name.replace('|', ''), name)
      expect(query(source, 'definition', [stage]).locations).toEqual([
        expect.objectContaining({ path: stage.path, line }),
      ])
    }
    const call = stage.text.replace('endmodule', 'assign z = ad|d(1, 2); endmodule')
    expect(query(call).locations?.[0]).toMatchObject({ path: pkg.path, line: 2 })
  })

  it('binds custom types including package-qualified lists and array dimensions', () => {
    const source = [
      'module top;',
      '  riscv::xlen_t alu_result, csr_result;',
      '  fu_data_t alu_data;',
      '  packet [3:0] lanes [7:0] = init(1, 2);',
      '  alu u(.result_o(alu_result), .data(alu_data));',
      '  assign out = csr_result + lanes[2];',
      'endmodule',
    ].join('\n')
    for (const [name, line] of [
      ['alu_result', 2],
      ['csr_result', 2],
      ['alu_data', 3],
      ['lanes', 4],
    ] as const) {
      const offset = source.lastIndexOf(name)
      const use = source.slice(0, offset) + '|' + source.slice(offset)
      expect(query(use).locations?.map((item) => item.line)).toEqual([line])
    }
  })

  it('keeps instance arrays, parameters and assignments out of custom declarations', () => {
    const source = [
      'module top #(parameter types::width_t WIDTH = 1) ();',
      '  fifo #(.WIDTH(WIDTH)) inst [3:0] (.din(src));',
      '  assign missing = types::DEFAULT;',
      '  always_comb dst = src;',
      '  |',
      'endmodule',
    ].join('\n')
    const choices = query(source, 'completion').completions ?? []
    expect(
      choices.filter((item) => item.kind === 'signal').map((item) => item.label),
    ).toEqual(['inst'])
    expect(choices.find((item) => item.label === 'WIDTH')?.kind).toBe('parameter')
    const instance = source.replace('|', '').replace('inst', 'in|st')
    expect(query(instance).locations?.[0].path).toBe(fifo.path)
  })

  it('provides informative hover text for modules and ports', () => {
    expect(query('module t; fifo u|0(); endmodule', 'hover').hover).toContain(
      'module fifo',
    )
    expect(query('module t; fifo u0(.d|in(data)); endmodule', 'hover').hover).toContain(
      'input logic [WIDTH-1:0] din',
    )
  })

  it('suggests unconnected ports and parameters in incomplete instances', () => {
    const ports = query(
      'module t; fifo #(.DEPTH(3)) u0 (.clk(clk), .|',
      'completion',
    ).completions
    expect(ports?.map((item) => item.label)).toEqual(['rst', 'din', 'dout'])
    expect(ports?.[1]).toMatchObject({
      kind: 'port',
      insertText: 'din(${1:din})',
      snippet: true,
    })
    const params = query('module t; fifo #(.WIDTH(3), .D|', 'completion').completions
    expect(params?.map((item) => item.label)).toEqual(['DEPTH'])
    expect(
      query('module t; fifo u0(.di|(src)); endmodule', 'completion').completions?.[0]
        .insertText,
    ).toBe('din')
    expect(
      query('module t; wire src; fifo u0(.din(sr|)); endmodule', 'completion')
        .completions?.[0].label,
    ).toBe('src')
  })

  it('suggests a named-port instantiation snippet, qualified names and keywords', () => {
    const module = query('module t;\nfi|\nendmodule', 'completion').completions?.[0]
    expect(module).toMatchObject({ kind: 'module', label: 'fifo', snippet: true })
    expect(module?.insertText).toContain('fifo #(')
    expect(module?.insertText).toContain('.WIDTH(${2:8})')
    expect(module?.insertText).toContain('.DEPTH(${3:\\$clog2(16)})')
    expect(module?.insertText).not.toContain('INTERNAL')
    expect(module?.insertText).toContain('${1:u_fifo}')
    expect(module?.insertText).toContain('.din(${6:din})')
    expect(query('helpers::a|', 'completion').completions?.map((c) => c.label)).toEqual([
      'add',
    ])
    expect(
      query('module t; fifo u0(); u0.di|', 'completion').completions?.map((c) => c.label),
    ).toEqual(['din'])
    expect(query('always_f|', 'completion').completions?.[0].label).toBe('always_ff')
  })

  it('completes within a word without removing other connections or adding parentheses', () => {
    const list = query(
      'module top; fifo u(.clk(clk), .di|n(src), .rst(reset)); endmodule',
      'completion',
    ).completions
    expect(list).toEqual([expect.objectContaining({ label: 'din', insertText: 'din' })])
    const remaining = query(
      'module top; fifo u(.clk(clk), .|, .rst(reset)); endmodule',
      'completion',
    )
    expect(remaining.completions?.map((c) => c.label)).toEqual(['din', 'dout'])
    expect(
      query('module top; fi|fo #(.WIDTH(3)) u(); endmodule', 'completion')
        .completions?.[0].insertText,
    ).toBe('fifo')
    expect(
      query('module top; fifo #(.W|', 'completion').completions?.[0].insertText,
    ).toBe('WIDTH(${1:8})')
  })

  it('keeps port bindings when a later draft instance is still open', () => {
    const top = 'module t; fifo u1(.clk(a)), u2(.clk(b), .d|\nendmodule'
    expect(query(top, 'completion').completions?.map((c) => c.label)).toEqual([
      'din',
      'dout',
    ])
    expect(query(top.replace('u2', 'u|2').replace('.d|', '.d')).locations?.[0].path).toBe(
      fifo.path,
    )
    expect(query('module t; // fi|', 'completion')).toEqual({})
    expect(query('module t; string s = "fi|', 'completion')).toEqual({})
  })

  it('ignores disabled declarations and suggests known build macros', () => {
    const conditional = [
      '`define A',
      '`ifdef B',
      'module hidden; endmodule',
      '`elsif A',
      'module selected; endmodule',
      '`endif',
      'sel|',
    ].join('\n')
    expect(query(conditional, 'completion', []).completions?.[0].label).toBe('selected')
    expect(
      query(conditional.replace('sel|', 'hid|'), 'completion', []).completions,
    ).toEqual([])
    expect(
      query('`FA|', 'completion', [], ['FAST=1', 'SYNTHESIS']).completions?.map(
        (c) => c.label,
      ),
    ).toEqual(['FAST'])
  })

  it('replaces only the edited document and discards its stale symbols', () => {
    const path = 'draft.sv'
    const index = new RtlIndex([
      { path, text: 'module top; fifo u(.din(src)); endmodule' },
      fifo,
    ])
    const ask = () =>
      index.query({ path, kind: 'definition', line: 1, column: 22 }).locations
    expect(ask()?.[0].line).toBe(5)
    index.update({ ...fifo, text: 'module fifo(input din); endmodule' })
    expect(ask()?.[0].line).toBe(1)
    index.update({ ...fifo, text: 'module fifo(input data); endmodule' })
    expect(ask()).toEqual([])
  })
})
