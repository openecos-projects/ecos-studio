// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { it, expect, vi } from 'vitest'
import type { FrontendInputs } from '@ecos-studio/shared'
import FrontendProjectPreview from './FrontendProjectPreview.vue'
const close = vi.hoisted(() => vi.fn())
const preview = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: {
      previewFrontendInput: preview,
      closeFrontendPreview: close,
      listFrontendDirectory: async () => [
        { name: 'b.v', path: '/root/b.v', directory: false },
      ],
    },
  }),
}))
const inputs: FrontendInputs = {
  kind: 'project_inputs',
  layout: 'project',
  root: '/root',
  top: 'dut',
  design: 'demo',
  clock: 'clk',
  design_kind: 'generic_rtl',
  runs: [],
  defines: ['USE_CLOCK'],
  extensions: [],
  unsupported: [],
  files: [
    { role: 'source', path: '/root/a.v', origin: '/root/rtl.f' },
    { role: 'source', path: '/root/b.v', origin: '/root/sub.f' },
    { role: 'missing', path: '/root/missing.v', origin: '/root/sub.f' },
  ],
}
it('shows a project before its first run, preserves order after filtering and ignores stale reads', async () => {
  const w = mount(FrontendProjectPreview, {
    props: { inputs },
    global: { stubs: { FrontendInputCode: true } },
  })
  expect(w.text()).toContain('0 runs')
  expect(preview).not.toHaveBeenCalled()
  await w.get('input').setValue('b.v')
  expect(w.get('.inputs button').text()).toContain('02')
  let finish!: (value: string) => void
  preview.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await w.get('.inputs button').trigger('click')
  expect(preview).toHaveBeenCalledWith('/root/b.v')
  await w.get('input').setValue('')
  await w.get('.missing button').trigger('click')
  finish('old content')
  await flushPromises()
  expect(w.get('.info').text()).toContain('sub.f')
  expect(w.text()).toContain('Input not found')
  expect(w.find('frontend-input-code-stub').exists()).toBe(false)
  w.unmount()
  expect(close).toHaveBeenCalledWith('/root')
})
it('opens only the selected saved run', async () => {
  const w = mount(FrontendProjectPreview, {
    props: { inputs: { ...inputs, runs: ['a', 'b'] } },
  })
  await w.get('select').setValue('b')
  await w.get('header .primary').trigger('click')
  expect(w.emitted('openRun')).toEqual([['/root/runs/b']])
  w.unmount()
})

it('keeps staged changes when switching views and guards leaving a project', async () => {
  const w = mount(FrontendProjectPreview, {
    attachTo: document.body,
    props: {
      inputs: {
        ...inputs,
        selection: { revision: 'rev', paths: ['/root/a.v', '/root/b.v'] },
      },
    },
  })
  const click = async (text: string) =>
    w
      .findAll('button')
      .find((b) => b.text().trim().startsWith(text))!
      .trigger('click')
  const confirm = vi.fn(() => false)
  vi.stubGlobal('confirm', confirm)
  try {
    await flushPromises()
    await w.get('[aria-label="Remove b.v"]').trigger('click')
    await click('Project inputs')
    expect(w.get('.manager').isVisible()).toBe(false)
    await click('Files')
    expect(w.get('.removed').text()).toContain('b.v')
    await w.get('.back').trigger('click')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(w.emitted('back')).toBeUndefined()
    await click('Discard')
    expect(w.find('.removed').exists()).toBe(false)
    await w.get('.back').trigger('click')
    expect(w.emitted('back')).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
    w.unmount()
  }
})
