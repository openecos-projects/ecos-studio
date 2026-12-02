// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import FrontendSrcWorkspace from './FrontendSrcWorkspace.vue'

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
