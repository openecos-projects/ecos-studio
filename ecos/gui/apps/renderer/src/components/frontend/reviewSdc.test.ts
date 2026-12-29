import { expect, it } from 'vitest'
import { frontendSdcText } from '@ecos-studio/shared'
import { clockDesign, inputTargets, savedSdc } from './reviewSdc'

const parameters = {
  Clock: 'clk',
  'Frequency max [MHz]': 100,
  'Top module': 'sim',
  frontend_design_kind: 'cpu_core',
  required_cpu_top_module: 'wrapper',
}
const wrapper = {
  ports: {
    clock: { direction: 'input', bits: [2] },
    reset: { direction: 'input', bits: [3] },
    data: { direction: 'input', bits: [4, 5] },
    done: { direction: 'output', bits: [6] },
  },
  cells: { register: { connections: { CLK: [2] } } },
}
const netlist = { modules: { wrapper } }
const spec = {
  clock: 'clock',
  frequencyMHz: 125,
  inputDelayNs: 1,
  outputDelayNs: 0.5,
  inputs: ['reset', 'data*'],
}

it('uses the real Review clock instead of the simulation clock, with bus inputs only once', () => {
  const design = clockDesign(parameters, netlist)!
  expect(design).toMatchObject({
    top: 'wrapper',
    clock: 'clock',
    frequencyMHz: 100,
    source: 'netlist',
  })
  expect(inputTargets(design, 'clock')).toEqual(spec.inputs)
  const text = frontendSdcText(spec)
  expect(text).toContain('create_clock -name CLK_clock -period 8 [get_ports clock]')
  expect(text).toContain('set_input_delay 1 -clock CLK_clock [get_ports {reset data*}]')
  expect(text).toContain('set_output_delay 0.5 -clock CLK_clock [all_outputs]')
  expect(savedSdc(text, design)).toEqual(spec)
  expect(savedSdc(text + '# user modifications', design)).toBeUndefined()
})
it('uses CPU interface metadata before a Review, and rejects an unrelated report', () => {
  expect(
    clockDesign(
      {
        ...parameters,
        required_cpu_top_port_contract: [{ name: 'clock', direction: 'input', width: 1 }],
      },
      null,
    )?.clock,
  ).toBe('clock')
  expect(clockDesign(parameters, null)).toBeNull()
  expect(clockDesign(parameters, { modules: { other: wrapper } })).toBeNull()
})
it('detects multiple actual clock inputs without silently choosing one', () => {
  const other = {
    ...wrapper,
    cells: { ...wrapper.cells, second: { connections: { CLK: [3] } } },
  }
  expect(clockDesign(parameters, { modules: { wrapper: other } })).toMatchObject({
    clock: '',
    candidates: ['clock', 'reset'],
  })
})
it('rejects unsafe port names, ambiguous wildcard and non-literal numbers', () => {
  for (const bad of [
    { clock: 'clk] ; exit' },
    { inputs: ['abc\nexit'] },
    { inputs: ['cl*'] },
    { inputs: ['clock'] },
  ]) {
    expect(() => frontendSdcText({ ...spec, ...bad })).toThrow('Invalid Review SDC ports')
  }
  for (const frequencyMHz of [0, Infinity]) {
    expect(() => frontendSdcText({ ...spec, frequencyMHz })).toThrow(
      'Invalid clock frequency',
    )
  }
  for (const bad of [{ inputDelayNs: NaN }, { outputDelayNs: 1e-15 }]) {
    expect(() => frontendSdcText({ ...spec, ...bad })).toThrow('finite decimal numbers')
  }
  expect(frontendSdcText({ ...spec, inputs: [] })).not.toContain('set_input_delay')
})

it('rejects incomplete, duplicated or malformed port contracts from the RTL parser', () => {
  const params = { ...parameters, frontend_design_kind: 'generic_rtl' }
  const port = { name: 'clk', direction: 'input', width: 1 }
  for (const ports of [
    [],
    [port, port],
    [port, { ...port, name: 'data', width: 0 }],
    [{ ...port, name: 'bad;name' }],
    [{ ...port, direction: 'unknown' }],
  ]) {
    expect(clockDesign(params, null, { top: 'sim', ports })).toBeNull()
  }
  expect(clockDesign(params, null, { top: 'other', ports: [port] })).toBeNull()
})
