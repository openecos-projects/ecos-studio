// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import type { FrontendDiskEntry, FrontendInputs } from '@ecos-studio/shared'
import FrontendSourceManager from './FrontendSourceManager.vue'
import FrontendInputTree from './FrontendInputTree.vue'

const workspace = vi.hoisted(() => ({
  listFrontendDirectory: vi.fn(
    async (): Promise<FrontendDiskEntry[]> => [
      { name: 'a.sv', path: '/root/a.sv', directory: false },
    ],
  ),
  pickFrontendSources: vi.fn(async () => ['/external/lib.sv']),
  saveFrontendSources: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ workspace }) }))
const inputs: FrontendInputs = {
  kind: 'project_inputs',
  root: '/root',
  layout: 'project',
  design_kind: 'generic_rtl',
  top: 'dut',
  design: 'demo',
  clock: 'clk',
  runs: [],
  defines: [],
  extensions: [],
  unsupported: [],
  files: [],
  selection: { revision: 'old', paths: ['/root/dut.v'] },
}
it('reveals a header in Project inputs without stealing focus or emitting another selection', async () => {
  const path = '/rtl/definitions.svh'
  const w = mount(FrontendInputTree, {
    attachTo: document.body,
    props: {
      inputs: { ...inputs, files: [{ role: 'header', path, origin: 'design.f' }] },
    },
  })
  const search = w.get('input').element
  search.focus()
  expect(w.get('details').element.open).toBe(false)
  await w.setProps({ active: path })
  expect(w.get('details').element.open).toBe(true)
  expect(w.get('[aria-current=true]').text()).toContain('definitions.svh')
  expect(document.activeElement).toBe(search)
  expect(w.emitted('select')).toBeUndefined()
  w.unmount()
})

it('stages additions and reordering, keeps a failed draft and saves only on confirmation', async () => {
  const w = mount(FrontendSourceManager, { props: { inputs } })
  const click = async (text: string) =>
    w
      .findAll('button')
      .find((b) => b.text() === text)!
      .trigger('click')
  await flushPromises()
  await w.get('.disk').trigger('click')
  expect(w.get('.disk').attributes('aria-label')).toBe('Pending a.sv')
  expect(w.get('.disk').attributes('disabled')).toBeDefined()
  await click('Add files…')
  await flushPromises()
  await click('New file')
  await w.get('input').setValue('defs.svh')
  await w.get('textarea').setValue('// header')
  await click('Add to list')
  await w.get('[aria-label="Move defs.svh up"]').trigger('click')
  await w.get('[aria-label="Remove a.sv"]').trigger('click')
  expect(workspace.saveFrontendSources).not.toHaveBeenCalled()
  workspace.saveFrontendSources.mockRejectedValueOnce(new Error('Conflict'))
  await click('Save changes')
  await flushPromises()
  expect(w.get('[role=alert]').text()).toContain('Conflict')
  expect(w.emitted('saved')).toBeUndefined()
  expect(workspace.saveFrontendSources).toHaveBeenCalledWith({
    root: '/root',
    revision: 'old',
    paths: ['/root/dut.v', '/root/include/defs.svh', '/external/lib.sv'],
    create: { 'defs.svh': '// header' },
  })
  workspace.saveFrontendSources.mockResolvedValueOnce(inputs)
  await click('Save changes')
  await flushPromises()
  expect(w.emitted('saved')).toEqual([[inputs]])
  w.unmount()
})
it('keeps dirty or running workspaces and custom lists read only', async () => {
  const w = mount(FrontendSourceManager, { props: { inputs, blocked: true } })
  await flushPromises()
  expect(w.get('.disk').attributes('disabled')).toBeDefined()
  expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
  w.unmount()
  const view = mount(FrontendSourceManager, {
    props: { inputs: { ...inputs, selection: { reason: 'User filelist' } } },
  })
  expect(view.text()).toContain('User filelist')
  expect(view.text()).not.toContain('Save changes')
  view.unmount()
})

it('relinks missing files without changing their position', async () => {
  const w = mount(FrontendSourceManager, {
    props: {
      inputs: {
        ...inputs,
        selection: { revision: 'old', paths: ['/root/old.sv', '/root/dut.v'] },
        files: [{ role: 'missing', path: '/root/old.sv', origin: 'rtl.f' }],
      },
    },
  })
  await w.get('[aria-label="Locate old.sv"]').trigger('click')
  await flushPromises()
  expect(w.find('[aria-label="Pending lib.sv"]').exists()).toBe(true)
  workspace.saveFrontendSources.mockResolvedValueOnce(inputs)
  await w.get('footer .primary').trigger('click')
  await flushPromises()
  expect(workspace.saveFrontendSources).toHaveBeenLastCalledWith(
    expect.objectContaining({ paths: ['/external/lib.sv', '/root/dut.v'] }),
  )
  w.unmount()
})

it('shows the real link location and keeps the original path in the ordered selection', async () => {
  const path = '/external/dut.v'
  workspace.listFrontendDirectory
    .mockResolvedValueOnce([{ name: 'rtl', path: '/root/rtl', directory: true }])
    .mockResolvedValueOnce([{ name: 'core', path: '/root/rtl/core', directory: true }])
    .mockResolvedValueOnce([
      { name: 'dut.v', path: '/root/rtl/core/dut.v', directory: false, target: path },
    ])
  const w = mount(FrontendSourceManager, {
    props: {
      inputs: {
        ...inputs,
        selection: {
          revision: 'a',
          paths: [path, '/root/helper.sv'],
          links: { [path]: 'rtl/core/dut.v' },
        },
      },
    },
  })
  await flushPromises()
  await w.get('[title="/root/rtl/core"]').trigger('click')
  await flushPromises()
  expect(w.get('.disk').attributes('title')).toBe(path)
  expect(w.text()).not.toContain(path)
  expect(w.text()).not.toContain('Design inputs')
  expect(w.text()).not.toContain('Compile order')
  await w.get('[aria-label="Remove dut.v"]').trigger('click')
  expect(w.get('.removed').text()).toContain('Archive and unlink')
  w.unmount()
})

it('opens linked files by their actual source, expands subfolders and ignores stale refreshes', async () => {
  const file = { path: '/lib/dut.v', role: 'source' as const, origin: 'design.f' }
  const selection = {
    revision: 'rev',
    paths: [file.path],
    links: { [file.path]: 'rtl/dut.v' },
  }
  let resolve!: (entries: { name: string; path: string; directory: boolean }[]) => void
  workspace.listFrontendDirectory
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce([{ name: 'rtl', path: '/root/rtl', directory: true }])
    .mockResolvedValueOnce([
      { name: 'dut.v', path: '/root/rtl/dut.v', directory: false, target: file.path } as {
        name: string
        path: string
        directory: boolean
        target: string
      },
    ])
  const w = mount(FrontendSourceManager, {
    props: { inputs: { ...inputs, files: [file], selection } },
  })
  expect(w.find('dialog').exists()).toBe(false)
  await w.get('[aria-label="Refresh folder"]').trigger('click')
  await flushPromises()
  expect(workspace.listFrontendDirectory).toHaveBeenLastCalledWith('/root', '/root/rtl')
  resolve([{ name: 'stale.sv', path: '/root/stale.sv', directory: false }])
  await flushPromises()
  expect(w.text()).not.toContain('stale.sv')
  await w.get('[aria-label="Open dut.v"]').trigger('click')
  expect(w.emitted('select')).toEqual([[file]])
  expect(w.get('.manager').attributes('data-dirty')).toBe('false')
  const root = w.get('[title="/root"]')
  const rtl = w.get('[title="/root/rtl"]')
  for (const button of [root, rtl]) {
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(button.find('.ri-folder-open-fill').exists()).toBe(true)
  }
  await rtl.trigger('click')
  expect(rtl.attributes('aria-expanded')).toBe('false')
  expect(rtl.find('.ri-folder-fill').exists()).toBe(true)
  expect(w.find('.disk').exists()).toBe(false)
  await root.trigger('click')
  expect(root.attributes('aria-expanded')).toBe('false')
  expect(root.find('.ri-folder-fill').exists()).toBe(true)
  expect(w.find('[title="/root/rtl"]').exists()).toBe(false)
  workspace.listFrontendDirectory.mockResolvedValueOnce([
    { name: 'rtl', path: '/root/rtl', directory: true },
  ])
  await root.trigger('click')
  await flushPromises()
  expect(root.attributes('aria-expanded')).toBe('true')
  expect(w.get('[title="/root/rtl"]').attributes('aria-expanded')).toBe('false')
  expect(w.emitted('saved')).toBeUndefined()
  w.unmount()
})

it('follows the exact linked path through collapsed folders without reopening the editor', async () => {
  const path = '/external/dut.sv'
  const root = [{ name: 'rtl', path: '/root/rtl', directory: true }]
  const rtl = [
    { name: 'dut.sv', path: '/root/rtl/dut.sv', directory: false },
    { name: 'core', path: '/root/rtl/core', directory: true },
  ]
  const core = [
    { name: 'dut.sv', path: '/root/rtl/core/dut.sv', directory: false, target: path },
  ]
  workspace.listFrontendDirectory
    .mockResolvedValueOnce(root)
    .mockResolvedValueOnce(rtl)
    .mockResolvedValueOnce(root)
    .mockResolvedValueOnce(rtl)
    .mockResolvedValueOnce(core)
  const w = mount(FrontendSourceManager, {
    props: {
      inputs: {
        ...inputs,
        files: [
          { role: 'source', path, origin: 'design.f' },
          { role: 'source', path: '/root/rtl/dut.sv', origin: 'design.f' },
        ],
        selection: {
          revision: 'a',
          paths: [path, '/root/rtl/dut.sv'],
          links: { [path]: 'rtl/core/dut.sv' },
        },
      },
    },
  })
  await flushPromises()
  await w.get('[title="/root"]').trigger('click')
  expect(w.find('.disk').exists()).toBe(false)
  await w.setProps({ active: path })
  await flushPromises()
  expect(w.get('[title="/root/rtl/core"]').attributes('aria-expanded')).toBe('true')
  expect(w.get('.file.active .disk').attributes('title')).toBe(path)
  expect(w.findAll('[aria-current=true]')).toHaveLength(1)
  expect(w.emitted('select')).toBeUndefined()
  await w.setProps({ active: '/root/rtl/dut.sv' })
  expect(w.get('.file.active .disk').attributes('title')).toBe('/root/rtl/dut.sv')
  w.unmount()
})
