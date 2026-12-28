// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FrontendSdcEditor from './FrontendSdcEditor.vue'

const workspace = vi.hoisted(() => ({
  readProjectTextFile: vi.fn(),
  readOptionalProjectTextFile: vi.fn(),
  frontendInputs: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ workspace }) }))

const root = '/project/100MHz_rvcore'
const params = {
  frontend_design_kind: 'generic_rtl',
  'Top module': 'rvcore',
  'Frequency max [MHz]': 100,
  Clock: 'sys_tick',
}
const inputs = {
  root,
  layout: 'workspace',
  top: 'rvcore',
  ports: [
    { name: 'sys_tick', direction: 'input', width: 1 },
    { name: 'enable', direction: 'input', width: 1 },
    { name: 'bus', direction: 'input', width: 32 },
    { name: 'done', direction: 'output', width: 1 },
  ],
}
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  workspace.readProjectTextFile.mockResolvedValue(JSON.stringify(params))
  workspace.frontendInputs.mockResolvedValue(inputs)
})
async function show() {
  const wrapper = mount(FrontendSdcEditor, {
    props: { root, current: '', disabled: false },
  })
  await flushPromises()
  return wrapper
}

it('uses current RTL before Review and limits the clock selector to scalar inputs', async () => {
  const editor = await show()
  expect(workspace.frontendInputs).toHaveBeenCalledWith(true)
  expect(workspace.readOptionalProjectTextFile).not.toHaveBeenCalled()
  expect(editor.get('.source').text()).toContain('RTL ports')
  expect(editor.findAll('option').map((option) => option.text())).toEqual([
    'Select a clock input',
    'sys_tick',
    'enable',
  ])
  expect(editor.get('pre').text()).toContain('-period 10 [get_ports sys_tick]')
  expect(editor.get('pre').text()).toContain('[get_ports {enable bus*}]')
  await editor.get('.apply').trigger('click')
  expect(editor.emitted('select')).toEqual([
    [
      {
        clock: 'sys_tick',
        frequencyMHz: 100,
        inputDelayNs: 1,
        outputDelayNs: 1,
        inputs: ['enable', 'bus*'],
      },
    ],
  ])
})

it('asks for confirmation instead of guessing from the name when the configured clock is absent', async () => {
  workspace.frontendInputs.mockResolvedValue({
    ...inputs,
    ports: [{ name: 'clk', direction: 'input', width: 1 }, ...inputs.ports.slice(1)],
  })
  const editor = await show()
  expect(editor.get('select').element.value).toBe('')
  expect(editor.get('.apply').attributes('disabled')).toBeDefined()
  await editor.get('select').setValue('clk')
  expect(editor.get('pre').text()).toContain('-period 10 [get_ports clk]')
})

it('reports failures, retries and never substitutes a stale netlist for an unsuccessful scan', async () => {
  workspace.frontendInputs.mockResolvedValueOnce({
    ...inputs,
    ports: [],
    port_error: 'Ambiguous definition of rvcore.',
  })
  const editor = await show()
  expect(editor.get('[role=alert]').text()).toContain('Ambiguous definition')
  expect(editor.find('.apply').exists()).toBe(false)
  await editor.get('.notice button').trigger('click')
  await flushPromises()
  expect(editor.find('.apply').exists()).toBe(true)
  expect(workspace.readOptionalProjectTextFile).not.toHaveBeenCalled()
})

it.each([{ root: '/another/ws' }, { layout: 'project' }, { top: 'other' }])(
  'rejects a different design returned after opening the editor %j',
  async (change) => {
    workspace.frontendInputs.mockResolvedValueOnce({ ...inputs, ...change })
    const editor = await show()
    expect(editor.get('[role=alert]').text()).toContain('workspace or top module changed')
    expect(editor.find('.apply').exists()).toBe(false)
    expect(workspace.readOptionalProjectTextFile).not.toHaveBeenCalled()
  },
)

it('keeps the new design when a previous workspace responds late', async () => {
  let finish!: (inputs: unknown) => void
  workspace.frontendInputs.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const editor = await show()
  workspace.frontendInputs.mockResolvedValueOnce({ ...inputs, root: '/next' })
  await editor.setProps({ root: '/next' })
  await flushPromises()
  finish({ ...inputs, ports: [] })
  await flushPromises()
  expect(editor.get('pre').text()).toContain('[get_ports sys_tick]')
})

it('preserves the netlist path for runtimes without RTL port discovery', async () => {
  workspace.frontendInputs.mockResolvedValueOnce({ ...inputs, ports: undefined })
  workspace.readOptionalProjectTextFile.mockResolvedValueOnce(
    JSON.stringify({
      modules: { rvcore: { ports: { sys_tick: { direction: 'input', bits: [1] } } } },
    }),
  )
  const editor = await show()
  expect(editor.get('.source').text()).toContain('Review netlist')
  expect(editor.get('pre').text()).toContain('[get_ports sys_tick]')
})

it('does not request source access after the editor has been closed', async () => {
  let finish!: (json: string) => void
  workspace.readProjectTextFile.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const editor = await show()
  editor.unmount()
  finish(JSON.stringify(params))
  await flushPromises()
  expect(workspace.frontendInputs).not.toHaveBeenCalled()
})

it('keeps the CPU contract available before Review without scanning generic sources', async () => {
  workspace.readProjectTextFile.mockResolvedValueOnce(
    JSON.stringify({
      ...params,
      frontend_design_kind: 'cpu_core',
      required_cpu_top_module: 'cpu_wrapper',
      required_cpu_top_port_contract: inputs.ports,
    }),
  )
  const editor = await show()
  expect(workspace.frontendInputs).not.toHaveBeenCalled()
  expect(editor.get('.source').text()).toContain('CPU interface')
  expect(editor.get('pre').text()).toContain('sys_tick')
})

it('leaves manual constraints available when the current RTL has multiple clocks', async () => {
  workspace.frontendInputs.mockResolvedValueOnce({
    ...inputs,
    ports: [],
    port_error: 'Multiple clocks detected: tick_a, tick_b. Use custom SDC constraints.',
  })
  const editor = await show()
  expect(editor.get('[role=alert]').text()).toContain('tick_a, tick_b')
  expect(editor.find('.apply').exists()).toBe(false)
  expect(editor.text()).toContain('select a .sdc file')
  expect(workspace.readOptionalProjectTextFile).not.toHaveBeenCalled()
})
