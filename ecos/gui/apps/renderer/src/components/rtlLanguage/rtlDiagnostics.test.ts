import { describe, expect, it } from 'vitest'
import { diagnoseRtl } from './rtlDiagnostics'
import { RtlSyntax } from './rtlSyntax'

function check(text: string, defines: string[] = []) {
  return diagnoseRtl(new RtlSyntax({ path: 'test.sv', text }, defines))
}

function body(text: string) {
  return check('module top(input clk, input d, output logic q);\n' + text + '\nendmodule')
}

function loads(name: string, n: number) {
  const outputs = Array.from({ length: n }, (_, i) => 'y' + i)
  return [
    'module ' + name + ';',
    'wire src;',
    'wire ' + outputs.join(', ') + ';',
    ...outputs.map((out) => 'assign ' + out + ' = src & src;'),
    'endmodule',
  ].join('\n')
}

describe('diagnoseRtl', () => {
  it('marks assignment targets in clocked and combinational statements', () => {
    const issues = body(
      [
        'always_ff @(posedge clk or negedge d) begin',
        '  if (!d) q <= 0;',
        '  else begin',
        '    q = d;',
        '  end',
        'end',
        'always_comb q <= !d;',
      ].join('\n'),
    )
    expect(issues).toEqual([
      { code: 'blocking-clocked', line: 5, column: 5, endColumn: 6 },
      { code: 'nonblocking-comb', line: 8, column: 13, endColumn: 14 },
    ])
    expect(body("always_ff @(posedge clk) q = 1'b0;")).toEqual([
      { code: 'blocking-clocked', line: 2, column: 26, endColumn: 27 },
    ])
  })

  it('does not treat comparisons, declarations or unrelated procedures as assignments', () => {
    expect(
      body(
        [
          'always_ff @(posedge clk) if (q == d) q <= d;',
          'always_comb begin',
          '  if (q <= d) q = d; else q = (q <= d);',
          '  assert (q <= d);',
          'end',
          'initial q = d;',
          'always @(posedge clk) q = d;',
          'always_latch q <= d;',
          'always_ff @(posedge clk) begin int i = 0; i = 1; end',
          'always_ff @(posedge clk) missing = 1;',
          'always_ff @(posedge clk) q === d;',
          'always_comb q < = d;',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('excludes block locals, ambiguous names, parameters, instances and generated scopes', () => {
    const source = [
      'localparam int K = 1;',
      'child u();',
      'always_ff @(posedge clk) begin',
      '  logic q, temp;',
      '  q = d; temp = d; K = 2; u = d;',
      'end',
      'always_comb begin logic tmp; tmp <= d; end',
      'generate if (1) begin wire w; assign w = w; end endgenerate',
      'function logic f(input logic q); f = q; endfunction',
      'assign u = u;',
      'assign K = K;',
    ].join('\n')
    expect(body(source)).toEqual([])
  })

  it('flags only a plain direct self assignment at a declared target', () => {
    const source = [
      'assign q = d;',
      'assign q = q[0];',
      'assign q[0] = q[0];',
      'assign q = q + d;',
      'assign q = other.q;',
      'assign missing = missing;',
      'assign q = q == d;',
      'assign q = /* comment */ q;',
    ].join('\n')
    expect(body(source)).toEqual([
      { code: 'self-assign', line: 9, column: 8, endColumn: 9 },
    ])
  })

  it('counts distinct resolved inputs to a complete continuous assignment', () => {
    const source = [
      'wire a,b,c,e,f,g,h,i;',
      'localparam int K = 1;',
      'assign q = a+b+c+e+f+g+h+a+K+absent;',
      'assign q = {a,b,c,e,f,g,h,i,a};',
      'assign q = a+b+c+e+f+g+h+other.i;',
      'assign q = a+b+c+e+f+g+h+i+;',
      'assign q = a+b+c+e+f+g+h+i',
    ].join('\n')
    expect(body(source)).toEqual([
      { code: 'wide-expression', line: 5, column: 8, endColumn: 9, count: 8 },
    ])
  })

  it('counts a bus once across multiple slices and ignores similarly named task locals', () => {
    const source = [
      'wire [7:0] bus;',
      'wire a, b, c, e, f;',
      'task run; logic g; endtask',
      'assign q = bus[0] && bus[1] && a && b && c && d && e && f && g;',
      'assign q = {bus[7:0], bus[0], a, b, c, d, e, f, clk};',
    ].join('\n')
    expect(body(source)).toEqual([
      { code: 'wide-expression', line: 6, column: 8, endColumn: 9, count: 8 },
    ])
  })

  it('counts unique continuous assignment targets per declaration', () => {
    const repeated = loads('first', 15).replace(
      'endmodule',
      'assign y0 = src; assign src = src ^ y1; assign absent = src; endmodule',
    )
    expect(check(repeated + '\n' + loads('other', 15))).toEqual([])
    expect(check(loads('top', 16))).toEqual([
      { code: 'many-loads', line: 2, column: 6, endColumn: 9, count: 16 },
    ])
    expect(check(loads('top', 17).replace('wire src;', 'wire src; wire src;'))).toEqual(
      [],
    )
  })

  it('ignores comments, strings, macros and inactive code', () => {
    const source = [
      'module top; wire q;',
      '/* assign q = q; */',
      '// always_comb q <= 1;',
      'initial $display("assign q = q;");',
      'assign q = `q;',
      '`ifdef DEBUG',
      'assign q = q;',
      '`endif',
      'endmodule',
    ].join('\n')
    expect(check(source)).toEqual([])
    expect(check(source, ['DEBUG=1'])).toEqual([
      { code: 'self-assign', line: 7, column: 8, endColumn: 9 },
    ])
  })

  it.each([
    'always_ff @(posedge clk) q = ;',
    "always_ff @(posedge clk) q = 4'h;",
    'always_ff @(posedge clk) begin q = d;',
    'always_comb q <= a + ;',
    'always_comb q <= d',
    'assign q = q',
    'assign q = (q;',
    'assign q = q assign d = d;',
  ])('ignores incomplete draft %s', (text) => {
    expect(body(text)).toEqual([])
  })

  it('does not report a partial module or unbounded duplicate diagnostics', () => {
    expect(check('module top; wire q; assign q = q;')).toEqual([])
    expect(body('assign q = q;\n'.repeat(250))).toHaveLength(200)
    expect(body('always_comb ' + 'if (d) '.repeat(1000) + 'q <= 1;')).toEqual([])
  })
})
