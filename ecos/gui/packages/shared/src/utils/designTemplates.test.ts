import { describe, expect, it } from 'vitest'
import {
  BUILTIN_DESIGN_TEMPLATES,
  getDesignTemplate,
  validateDesignTemplate,
  type DesignTemplate,
} from './designTemplates.ts'

const gcd = BUILTIN_DESIGN_TEMPLATES[0]

function replaceFile(extension: string, content: string): DesignTemplate {
  return {
    ...gcd,
    files: gcd.files.map((file) =>
      file.relativePath.endsWith(extension) ? { ...file, content } : file,
    ),
  }
}

describe('built-in design templates', () => {
  it.each([
    ['gcd', 'GCD Accelerator', 100, 10],
    ['uart_tx', 'UART 8N1 Transmitter', 100, 10],
    ['alu_regfile', '16-bit ALU & Register File', 125, 8],
  ])('ships %s with matching RTL and SDC', (id, name, frequencyMhz, period) => {
    const template = getDesignTemplate(id)!
    expect(template).toMatchObject({
      id,
      name,
      topModule: id,
      frequencyMhz,
      clockPort: 'clk',
    })
    expect(template.files.map((file) => file.relativePath)).toEqual([
      `rtl/${id}.v`,
      'constraints/design.sdc',
    ])
    expect(template.files[1].content).toBe(
      `create_clock -name clk -period ${period} [get_ports {clk}]\n`,
    )
    expect(validateDesignTemplate(template)).toBe(true)
  })

  it('uses an exact catalog ID lookup', () => {
    expect(BUILTIN_DESIGN_TEMPLATES.map(({ id }) => id)).toEqual([
      'gcd',
      'uart_tx',
      'alu_regfile',
    ])
    expect(getDesignTemplate('GCD')).toBeUndefined()
    expect(getDesignTemplate('toString')).toBeUndefined()
  })

  it.each([
    '',
    'module gcd_extra(input clk); endmodule',
    'module gcd(input clk);',
    'module gcd input clk; endmodule',
    '// module gcd(input clk); endmodule\nmodule actual; endmodule',
    '/* module gcd(input clk); endmodule */',
    'module other; initial $display("module gcd; endmodule"); endmodule',
  ])('rejects a missing or malformed top declaration in %j', (rtl) => {
    expect(validateDesignTemplate(replaceFile('.v', rtl))).toBe(false)
  })

  it('accepts the top among multiple modules and handles Verilog comments', () => {
    expect(
      validateDesignTemplate(
        replaceFile(
          '.v',
          'module helper; endmodule\nmodule /* comment */ gcd(input clk); endmodule',
        ),
      ),
    ).toBe(true)
  })

  it.each([
    '',
    '# create_clock -period 10 [get_ports clk]',
    'create_clock -period 8 [get_ports clk]',
    'create_clock -period -10 [get_ports clk]',
    'create_clock -period 10ns [get_ports clk]',
    'create_clock -period 0 [get_ports clk]',
    'create_clock -period 1e400 [get_ports clk]',
    'create_clock -period 10 [get_ports clk_div]',
    'create_clock -period 10 [get_ports clk',
    'create_clock -period 10',
  ])('rejects a missing or invalid matching clock in %j', (sdc) => {
    expect(validateDesignTemplate(replaceFile('.sdc', sdc))).toBe(false)
  })

  it('accepts decimal periods and SDC line continuations', () => {
    expect(
      validateDesignTemplate(
        replaceFile(
          '.sdc',
          '# Primary clock\ncreate_clock -period \\\n  1e1 -name main [get_ports clk]',
        ),
      ),
    ).toBe(true)
  })

  it.each([0, -100, Infinity, NaN])('rejects a frequency of %s MHz', (frequencyMhz) => {
    expect(validateDesignTemplate({ ...gcd, frequencyMhz })).toBe(false)
  })

  it('requires both source files and consistent metadata', () => {
    expect(validateDesignTemplate({ ...gcd, files: gcd.files.slice(0, 1) })).toBe(false)
    expect(validateDesignTemplate({ ...gcd, files: gcd.files.slice(1) })).toBe(false)
    expect(validateDesignTemplate({ ...gcd, topModule: 'gcd extra' })).toBe(false)
    expect(validateDesignTemplate({ ...gcd, clockPort: 'clk2' })).toBe(false)
  })
})
