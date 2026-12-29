// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import GenericRtlSetup from './GenericRtlSetup.vue'

const pickRtlSources = vi.hoisted(() => vi.fn())
const pickFiles = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ dialog: { pickFiles, pickRtlSources } }),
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
  const toggle = form
    .findAll('label')
    .find((l) => l.text().includes('Generate automatic stimulus'))!
    .get('input[type=checkbox]')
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

it('merges overlapping folders in selection order and resets import options for filelists', async () => {
  const form = mount(GenericRtlSetup, {
    props: {
      topModule: 'dut',
      clock: '',
      frequency: 100,
      rtlFiles: ['/a/top.sv'],
      issues: [],
    },
  })
  const button = (text: string) =>
    form.findAll('button').find((item) => item.text() === text)!
  expect(button('Link').attributes('aria-pressed')).toBe('true')
  await button('Copy').trigger('click')
  await form.get('input[type=checkbox]').setValue(false)
  pickRtlSources
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ files: [] })
    .mockResolvedValueOnce({ files: ['/a/top.sv', '/b/header.vh', '/b/top.sv'] })
  const pick = async () => {
    await button('Add Folders').trigger('click')
    await flushPromises()
  }
  await pick()
  expect(form.emitted('update:rtlFiles')).toBeUndefined()
  await pick()
  expect(form.get('[role=alert]').text()).toContain('No .v')
  await pick()
  expect(pickRtlSources).toHaveBeenCalledWith(
    expect.objectContaining({ frontendFolders: true }),
  )
  expect(form.emitted('update:rtlFiles')).toEqual([
    [['/a/top.sv', '/b/header.vh', '/b/top.sv']],
  ])
  expect(form.find('[role=alert]').exists()).toBe(false)
  pickFiles.mockResolvedValueOnce(['/input.f'])
  await button('Choose Filelist').trigger('click')
  await flushPromises()
  expect(form.emitted('update:importMode')).toEqual([['copy'], ['link']])
  expect(form.emitted('update:preserveStructure')).toEqual([[false], [true]])
  expect(form.emitted('update:rtlFiles')?.[1]).toEqual([[]])
  expect(form.text()).not.toContain('Keep folder structure')
  form.unmount()
})

it('switches import labels without translating user source paths', async () => {
  const { locale, setLocale } = useI18n()
  const previous = locale.value
  const file = '/projects/Copy/Link.sv'
  const form = mount(GenericRtlSetup, {
    props: { topModule: 'dut', clock: '', frequency: 100, rtlFiles: [file], issues: [] },
  })
  try {
    setLocale('zh-CN')
    await flushPromises()
    expect(form.text()).toContain('添加文件夹')
    expect(form.get('[role=group]').text()).toContain('链接')
    expect(form.get('[data-user-content]').attributes('title')).toBe(file)
    expect(form.get('[data-user-content]').text()).toContain('Copy/Link.sv')
    setLocale('en')
    await flushPromises()
    expect(form.text()).toContain('Add Folders')
    expect(form.get('[role=group]').text()).toContain('Link')
  } finally {
    form.unmount()
    setLocale(previous)
  }
})
