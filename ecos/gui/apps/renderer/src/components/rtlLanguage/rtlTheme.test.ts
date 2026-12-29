// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import { editor, languages } from 'monaco-editor/esm/vs/editor/editor.api.js'
import { getThemePreset, isThemePresetId, THEME_PRESETS } from '@/styles/themePresets'
import { registerRtlLanguages, rtlThemeRules } from './rtlTheme'

beforeAll(() => registerRtlLanguages(languages))

function tokens(source: string, id: string) {
  const lines = source.split('\n')
  return editor
    .tokenize(source, id)
    .flatMap((line, n) =>
      line.map((token, i) => [
        lines[n].slice(token.offset, line[i + 1]?.offset),
        token.type,
      ]),
    )
}

describe('Monaco RTL colors', () => {
  it.each(['verilog', 'systemverilog'])('styles the real %s Monarch tokens', (id) => {
    const pairs = tokens(
      `module fifo #(parameter int WIDTH=8) (input logic clk);
  localparam MASK = 8'hFF;
  always_ff @(posedge clk)
    if (WIDTH) q <= 4'b1010;
  adder #(.WIDTH(WIDTH)) u_add (.din(din));
  // module comment
endmodule`,
      id,
    )
    expect(pairs).toEqual(
      expect.arrayContaining([
        ['module', 'keyword.module.sv'],
        ['fifo', 'rtl.unit.sv'],
        ['adder', 'rtl.unit.sv'],
        ['logic', 'keyword.logic.sv'],
        ['WIDTH', 'rtl.constant.sv'],
        ['MASK', 'rtl.constant.sv'],
        ["8'hFF", 'number.hex.sv'],
        ["4'b1010", 'number.binary.sv'],
        ['always_ff', 'keyword.always-ff.sv'],
        ['if', 'keyword.if.sv'],
        ['(', 'delimiter.parenthesis.sv'],
        ['// module comment', 'comment.sv'],
      ]),
    )
  })

  it('keeps block comments and strings isolated from declarations and macros', () => {
    const pairs = tokens(
      '/* module fake; */\nmodule automatic\n  core;\n  initial $display("WIDTH", `WIDTH);\nendmodule',
      'systemverilog',
    )
    expect(pairs).toContainEqual(['core', 'rtl.unit.sv'])
    expect(pairs).not.toContainEqual(['fake', 'rtl.unit.sv'])
    expect(pairs).toContainEqual(['"WIDTH"', 'string.sv'])
    expect(pairs).toContainEqual(['`WIDTH', 'rtl.constant.sv'])
  })

  for (const preset of Object.keys(THEME_PRESETS).filter(isThemePresetId)) {
    it.each(['dark', 'light'] as const)(
      preset + ' %s has legible distinct RTL-only roles',
      (mode) => {
        const rules = rtlThemeRules(preset, mode)
        const bg = getThemePreset(preset).monacoColors[mode].colors['editor.background']
        const map = new Map(rules.map((rule) => [rule.token, rule.foreground]))
        const roles = [
          'keyword.module',
          'keyword.logic',
          'keyword.always-ff',
          'number.binary',
          'rtl.constant',
          'comment',
          'identifier',
          'string',
        ]
        expect(map.get('keyword.always-ff.sv')).toBe(map.get('keyword.if.sv'))
        const colors = roles.map((token) => map.get(token + '.sv'))
        expect(rules.every((rule) => rule.token.endsWith('.sv'))).toBe(true)
        expect(new Set(colors).size).toBe(roles.length)
        for (const color of new Set(rules.map((rule) => rule.foreground))) {
          expect(color).toMatch(/^[0-9a-f]{6}$/i)
          const ratio = (luminance(bg.slice(1)) + 0.05) / (luminance(color!) + 0.05)
          expect(Math.max(ratio, 1 / ratio)).toBeGreaterThanOrEqual(4.5)
        }
      },
    )
  }
})

function luminance(hex: string) {
  const [r, g, b] = hex.match(/../g)!.map((part) => {
    const c = parseInt(part, 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
