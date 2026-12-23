// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FrontendLibraryPicker from './FrontendLibraryPicker.vue'

const { list, scan } = vi.hoisted(() => ({ list: vi.fn(), scan: vi.fn() }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    pdkInventory: { list },
    workspace: { scanPdkDirectory: scan },
  }),
}))
const old = {
  id: 'old',
  familyId: 'ics55',
  version: '1.10.102',
  root: '/old',
  ownership: 'managed',
  readiness: 'ready',
}
const latest = { ...old, id: 'latest', version: '2.0.0', root: '/new' }
const typical = 'ICsprout55_9TSVT_tt_v1p2_25c_basic_nldm.lib'
const legacy = 'ics55_LLSC_H7CR_typ_tt_1p2_25_nldm.lib'
const low = typical.replace('SVT', 'LVT')
const slow = 'ICsprout55_9TLVT_ss_v0p9_-40c_basic_nldm.lib'
const result = (canonicalPath: string, files: string[]) => ({
  canonicalPath,
  detectedFiles: { files },
})
async function open(current = '') {
  const w = mount(FrontendLibraryPicker, { props: { current, disabled: false } })
  await flushPromises()
  return w
}
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  list.mockResolvedValue([old, latest, { ...latest, version: '3', readiness: 'missing' }])
  scan.mockImplementation(async (root) =>
    root === '/old'
      ? result(root, [legacy])
      : result(root, [slow, low, typical, 'io.lib']),
  )
})

it('shows only existing combinations and applies the displayed file on request', async () => {
  const w = await open()
  expect(scan).toHaveBeenCalledExactlyOnceWith('/new')
  expect(w.findAll('select')).toHaveLength(5)
  expect(w.findAll('[name=corner] option')).toHaveLength(1)
  await w.get('[name=cell]').setValue('LVT')
  expect(w.get('code').text()).toBe(low)
  await w.get('[name=corner]').setValue('SS')
  expect(w.get('[name=voltage]').text()).toBe('0.9 V')
  expect(w.get('[name=temperature]').text()).toBe('-40 °C')
  expect(w.get('code').text()).toBe(slow)
  expect(w.emitted('select')).toBeUndefined()
  await w.get('.apply').trigger('click')
  expect(w.emitted('select')).toEqual([['/new/' + slow]])
})

it('honors the saved file and keeps the typical recommendation independent of filters', async () => {
  const w = await open('/new/' + slow)
  expect(w.get('code').text()).toBe(slow)
  await w.get('.recommend button').trigger('click')
  expect(w.emitted('select')).toEqual([['/new/' + typical]])
})
it('prioritizes an existing workspace path over the newest platform', async () => {
  const w = await open('/old/' + legacy)
  expect(scan).toHaveBeenCalledExactlyOnceWith('/old')
  expect(w.get('code').text()).toBe(legacy)
  expect(w.get('.recommend').text()).toContain('H7CR')
})
it('discards a late scan when switching platforms', async () => {
  let finish!: (res: unknown) => void
  scan.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const w = await open()
  await w.get('select').setValue('old')
  await flushPromises()
  finish(result('/new', [typical]))
  await flushPromises()
  expect(w.get('code').text()).toBe(legacy)
})
it('supports retry and manual fallback for absent, unreadable and unknown libraries', async () => {
  list.mockResolvedValueOnce([])
  scan
    .mockRejectedValueOnce(new Error('Permission denied'))
    .mockResolvedValueOnce(result('/new', ['other.lib']))
  const w = await open()
  expect(w.text()).toContain('No installed')
  await w.get('.empty button').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('Permission denied')
  await w.get('.empty button').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('manually')
  expect(w.find('.apply').exists()).toBe(false)
  expect(w.emitted('select')).toBeUndefined()
})

it('shows paths instead of recommending an ambiguous file', async () => {
  scan.mockResolvedValue(result('/new', ['a/' + typical, 'b/' + typical]))
  const w = await open()
  expect(w.find('.recommend').exists()).toBe(false)
  const path = w.findAll('select')[5]!
  expect(path.text()).toContain('/new/b/')
  path.element.selectedIndex = 1
  await path.trigger('change')
  await w.get('.apply').trigger('click')
  expect(w.emitted('select')).toEqual([['/new/b/' + typical]])
})
