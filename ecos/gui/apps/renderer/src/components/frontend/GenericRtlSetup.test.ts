// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import GenericRtlSetup from './GenericRtlSetup.vue'

const pickFiles = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ dialog: { pickFiles } }),
}))

it('keeps verification inputs separate from design RTL and clears strict mode on removal', async () => {
  const form = mount(GenericRtlSetup, {
    props: {
      topModule: 'counter',
      clock: '',
      frequency: 100,
      rtlFiles: ['/rtl/counter.sv'],
      issues: [],
    },
  })
  const choose = form.findAll('button').find((b) => b.text() === 'Choose Suite')!
  pickFiles.mockResolvedValueOnce([]).mockResolvedValueOnce(['/tests/suite.json'])
  await choose.trigger('click')
  await flushPromises()
  expect(form.emitted('update:suite')).toBeUndefined()
  await choose.trigger('click')
  await flushPromises()
  expect(form.emitted('update:suite')).toEqual([['/tests/suite.json']])
  expect(form.emitted('update:strict')).toEqual([[true]])
  expect(form.emitted('update:rtlFiles')).toBeUndefined()
  await form.get('textarea').setValue(' WIDTH=8\n\nDEPTH=16')
  expect(form.emitted('update:overrides')).toEqual([[['WIDTH=8', 'DEPTH=16']]])
  await form.get('[aria-label="Remove suite"]').trigger('click')
  expect(form.emitted('update:strict')).toEqual([[true], [false]])
  expect(form.emitted('update:suite')).toEqual([['/tests/suite.json'], ['']])
  form.unmount()
})

it('keeps generated stimulus separate from suites and clears options when disabled', async () => {
  const form = mount(GenericRtlSetup, {
    props: {
      topModule: 'counter',
      clock: 'clk',
      frequency: 100,
      rtlFiles: ['counter.v'],
      issues: [],
    },
  })
  const toggle = form.get('input[type=checkbox]')
  expect(form.find('select').exists()).toBe(false)
  await toggle.setValue(true)
  expect(form.text()).not.toContain('Choose Suite')
  expect(form.text()).toContain('Sampling alone does not check output correctness')
  await form.get('input[placeholder*="rst_n"]').setValue('rst_n:low')
  await form.get('select').setValue('adder')
  await toggle.setValue(false)
  expect(form.emitted('update:stimulus')).toEqual([['auto'], ['off']])
  expect(form.emitted('update:reference')).toEqual([['adder'], ['off']])
  expect(form.emitted('update:reset')).toEqual([['rst_n:low'], ['']])
  expect(form.text()).toContain('Choose Suite')
  form.unmount()
})
