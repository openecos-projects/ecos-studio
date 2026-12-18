// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import DrcPanel from './DrcPanel.vue'

const { focusTarget } = vi.hoisted(() => ({
  focusTarget: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: { focusTarget } }),
}))

it('cross-probes a DRC rule from its committed layout and reports unavailable data', async () => {
  const wrapper = mount(DrcPanel, {
    props: {
      workspacePath: '/work/demo',
      model: {
        headers: ['Rule', 'met1', 'total'],
        layerColumns: ['met1'],
        totalColumn: 'total',
        types: [{ name: 'MetalSpacing', values: [2], total: 2, maxLayer: 'met1' }],
        totalByLayer: [2],
        totalCount: 2,
      },
    },
    global: { stubs: { FlowTrendChart: true } },
  })
  const button = wrapper.get('[aria-label="Highlight in Chip Viewer"]')
  await button.trigger('click')
  expect(focusTarget).toHaveBeenCalledExactlyOnceWith({
    workspacePath: '/work/demo',
    step: 'drc',
    kind: 'drc',
    id: 'MetalSpacing',
    name: 'MetalSpacing',
    bbox: null,
  })
  await wrapper.get('button[aria-label="MetalSpacing · met1"]').trigger('click')
  expect(focusTarget).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: 'MetalSpacing', layer: 'met1' }),
  )
  expect(wrapper.find('.drc-type-list .is-active').exists()).toBe(false)
  expect(wrapper.find('[aria-label="Ask Agent"]').exists()).toBe(false)
  focusTarget.mockRejectedValueOnce(new Error('No saved layout data'))
  await button.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('chip-viewer-error')).toHaveLength(1)
  expect(wrapper.find('.drc-matrix').exists()).toBe(true)
  await wrapper.setProps({ inline: true })
  expect(wrapper.find('.drc-matrix').exists()).toBe(false)
  expect(wrapper.get('.drc-type-list').text()).toContain('MetalSpacing')
  expect(wrapper.find('[aria-label="Highlight in Chip Viewer"]').exists()).toBe(true)
  wrapper.unmount()
})
