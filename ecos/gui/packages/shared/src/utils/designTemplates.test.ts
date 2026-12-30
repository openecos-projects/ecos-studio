import { describe, expect, it } from 'vitest'
import { BUILTIN_DESIGN_TEMPLATES, getDesignTemplate } from './designTemplates.ts'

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
    expect(template.files[0].content).toMatch(new RegExp(`^module ${id} #?\\(`))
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
})
