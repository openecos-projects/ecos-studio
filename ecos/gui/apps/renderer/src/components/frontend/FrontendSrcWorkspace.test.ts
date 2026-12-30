// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import FrontendSrcWorkspace from './FrontendSrcWorkspace.vue'
import FrontendSourceEditor from '../FrontendSourceEditor.vue'

const readText = vi.hoisted(() => vi.fn())
vi.mock('@/utils/projectFiles', () => ({ readOptionalProjectTextFileTail: readText }))

afterEach(() => vi.useRealTimers())

it('filters paths and emits exact file positions for content matches while ignoring stale searches', async () => {
  vi.useFakeTimers()
  const first = { label: 'core.sv', path: '/work/core.sv' }
  const second = { label: 'alu.sv', path: '/work/alu.sv' }
  let resolveStale!: (value: { content: string; truncated: boolean }) => void
  readText.mockReset().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveStale = resolve
      }),
  )
  readText.mockImplementation(async (path: string) => ({
    content: path === second.path ? '// RTL\n  SENTINEL;' : 'module core;',
    truncated: false,
  }))
  const wrapper = mount(FrontendSrcWorkspace, {
    props: {
      activeSource: null,
      sourceArtifacts: [first, second],
      sourceFocusTarget: null,
      sourceItems: [first, second],
      projectPath: '/work',
      fileIcon: () => '',
      shortPath: (path) => path,
      sourceDiagnosticLabel: () => '',
      sourceDisplayName: (item) => item.label,
    },
    global: { stubs: { FrontendSourceEditor: true } },
  })
  const query = wrapper.get('input[type="search"]')
  await query.setValue('alu')
  expect(wrapper.findAll('.source-row')).toHaveLength(1)
  expect(wrapper.get('.source-row').text()).toContain('alu.sv')

  await wrapper.get('input[type="checkbox"]').setValue(true)
  await vi.runOnlyPendingTimersAsync()
  await query.setValue('sentinel')
  await vi.runOnlyPendingTimersAsync()
  await flushPromises()
  resolveStale({ content: 'alu', truncated: false })
  await flushPromises()

  expect(wrapper.findAll('.source-row')).toHaveLength(1)
  expect(wrapper.get('.source-row').text()).toContain('alu.sv:2')
  await wrapper.get('.source-row').trigger('click')
  expect(wrapper.emitted('open-source')).toEqual([[second, { line: 2, column: 3 }]])
  wrapper.unmount()
})

const workspace = vi.hoisted(() => ({
  frontendInputs: vi.fn(),
  listFrontendDirectory: vi.fn(async () => [
    { name: 'dut.sv', path: '/work/dut.sv', directory: false },
  ]),
  saveFrontendSources: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ workspace }) }))

it('uses Files even with prepared sources and keeps the draft across searches', async () => {
  const path = '/work/dut.sv'
  const item = { path, label: 'dut.sv' }
  const report = {
    root: '/work',
    files: [{ role: 'source', path, origin: 'design.f' }],
    selection: { paths: [path], revision: 'one' },
    defines: [],
    extensions: [],
    unsupported: [],
  }
  workspace.frontendInputs.mockResolvedValueOnce(report)
  const w = mount(FrontendSrcWorkspace, {
    props: {
      genericRtl: true,
      activeSource: null,
      sourceFocusTarget: null,
      sourceItems: [item],
      sourceArtifacts: [item],
      projectPath: '/work',
      fileIcon: () => '',
      shortPath: (p: string) => p,
      sourceDiagnosticLabel: () => '',
      sourceDisplayName: (i) => i.label,
    },
    global: { stubs: { FrontendSourceEditor: true } },
  })
  await flushPromises()
  const click = async (text: string) =>
    w
      .findAll('button')
      .find((b) => b.text().trim().startsWith(text))!
      .trigger('click')
  expect(w.get('.manager').isVisible()).toBe(true)
  await w.get('.disk').trigger('click')
  expect(w.emitted('open-source')).toEqual([[item]])
  await click('New file')
  await w.get('.new input').setValue('defs.svh')
  await click('Sources')
  expect(w.get('.source-search').isVisible()).toBe(true)
  await click('Files')
  await click('Add to list')
  await w.setProps({ inputsBlocked: true })
  expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
  await w.setProps({ inputsBlocked: false })
  workspace.saveFrontendSources.mockResolvedValueOnce({
    ...report,
    selection: { revision: 'two', paths: [path, '/work/include/defs.svh'] },
  })
  await click('Save changes')
  await flushPromises()
  expect(w.emitted('refresh')).toHaveLength(1)
  expect(w.get('.manager').attributes('data-dirty')).toBe('false')
  expect(workspace.frontendInputs).toHaveBeenCalledTimes(1)
  expect(workspace.saveFrontendSources).toHaveBeenCalledWith(
    expect.objectContaining({ paths: [path, '/work/include/defs.svh'] }),
  )
  expect(w.text()).not.toContain('Design inputs')
  expect(w.get('[title="/work"]').attributes('aria-expanded')).toBe('true')
  w.unmount()
})

it('limits navigation to the selected revision and opens the precise source location', async () => {
  const item = { path: '/work/old/core.sv', label: 'core.sv' }
  const path = '/work/revision/core.sv'
  workspace.frontendInputs.mockResolvedValueOnce({
    root: '/work',
    files: [
      { role: 'source', path },
      { role: 'header', path: '/work/revision/defs.vh' },
      { role: 'library', path: '/lib/cells.v' },
      { role: 'missing', path: '/work/absent.v' },
    ],
    defines: ['TEST=1'],
    project: { workspaces: [{ root: '/work', revision: '1234' }] },
  })
  const wrapper = mount(FrontendSrcWorkspace, {
    props: {
      genericRtl: true,
      projectPath: '/work',
      activeSource: null,
      sourceFocusTarget: null,
      sourceItems: [item],
      sourceArtifacts: [item],
      fileIcon: () => '',
      shortPath: (p) => p,
      sourceDiagnosticLabel: () => '',
      sourceDisplayName: (i) => i.label,
    },
    global: {
      stubs: {
        FrontendSourceEditor: true,
        FrontendSourceManager: true,
        FrontendInputTree: true,
      },
    },
  })
  await flushPromises()
  const editor = wrapper.getComponent(FrontendSourceEditor)
  expect(editor.props('readOnly')).toBe(true)
  expect(editor.props('rtlSources')).toEqual({
    paths: [path, '/work/revision/defs.vh'],
    defines: ['TEST=1'],
  })
  editor.vm.$emit('navigate', { path, line: 12, column: 3, endColumn: 7 })
  expect(wrapper.emitted('open-source')).toEqual([
    [
      { path, label: 'core.sv' },
      { line: 12, column: 3 },
    ],
  ])
  wrapper.unmount()
})
