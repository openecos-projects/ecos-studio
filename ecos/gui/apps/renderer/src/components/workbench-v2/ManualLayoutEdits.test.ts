// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import ManualLayoutEdits from './ManualLayoutEdits.vue'

afterEach(() => vi.unstubAllGlobals())

it('reads saved edits for the selected step and confirms a revision-bound reset', async () => {
  const readLayoutEditSummary = vi
    .fn()
    .mockResolvedValue({ count: 2, tcl: 'ecc edit pdn add-wire' })
  const resetLayoutEdits = vi.fn().mockResolvedValue({ workspace_revision: 9 })
  vi.stubGlobal('ecosDesktop', { workspace: { readLayoutEditSummary, resetLayoutEdits } })
  const wrapper = mount(ManualLayoutEdits, {
    props: { step: 'postFloorplan', workspaceHandle: 'ws', revision: 8 },
  })
  await flushPromises()
  expect(readLayoutEditSummary).toHaveBeenCalledExactlyOnceWith({
    step: 'post_floorplan',
    workspaceHandle: 'ws',
  })
  expect(wrapper.text()).toContain('Manual Edits (2)')
  expect(wrapper.get('details pre').text()).toBe('ecc edit pdn add-wire')
  await wrapper.get('button').trigger('click')
  expect(resetLayoutEdits).not.toHaveBeenCalled()
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(resetLayoutEdits).toHaveBeenCalledExactlyOnceWith({
    workspaceHandle: 'ws',
    step: 'post_floorplan',
    expectedWorkspaceRevision: 8,
    commandId: expect.any(String),
  })
  expect(wrapper.find('details').exists()).toBe(false)
  readLayoutEditSummary.mockResolvedValue(null)
  await wrapper.setProps({ step: 'route' })
  await flushPromises()
  expect(readLayoutEditSummary).toHaveBeenLastCalledWith({
    step: 'routing',
    workspaceHandle: 'ws',
  })
  expect(wrapper.find('section').exists()).toBe(false)
  wrapper.unmount()
})
