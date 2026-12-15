// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import ChipViewerLayoutActions from './ChipViewerLayoutActions.vue'

const api = vi.hoisted(() => ({
  isOpen: vi.fn().mockResolvedValue({ open: false }),
  onStateChanged: vi.fn(),
  onSelectionChanged: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: api }),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

it('displays the selected shape or name until the viewer closes', async () => {
  const wrapper = mount(ChipViewerLayoutActions, {
    props: { workspacePath: '/work/demo', step: 'Route' },
  })
  await flushPromises()
  const state = { workspacePath: '/work/demo', step: 'Route', open: true, mode: 'view' }
  api.onStateChanged.mock.calls[0][0](state)
  api.onSelectionChanged.mock.calls[0][0]({ ...state, shapeId: 3 })
  await flushPromises()
  expect(wrapper.get('[role="status"]').text()).toBe('Selected shape 3')
  api.onSelectionChanged.mock.calls[0][0]({ ...state, shapeId: 3, netName: 'clk' })
  await flushPromises()
  expect(wrapper.get('[role="status"]').text()).toBe('Selected clk')
  api.onStateChanged.mock.calls[0][0]({ ...state, open: false })
  await flushPromises()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  wrapper.unmount()
})

it('shows only selections from open sessions on the displayed workspace and step', async () => {
  const workspacePath = '/work/demo'
  const wrapper = mount(ChipViewerLayoutActions, {
    props: { workspacePath, step: 'place' },
  })
  await flushPromises()
  const publishState = api.onStateChanged.mock.calls[0][0]
  const publishSelection = api.onSelectionChanged.mock.calls[0][0]
  const place = { workspacePath, step: 'place', open: true, mode: 'edit' }
  const route = { workspacePath, step: 'route', open: true, mode: 'view' }
  publishState(place)
  publishState(route)
  publishSelection({ ...route, shapeId: 3, netName: 'route_clk' })
  await flushPromises()
  expect(wrapper.find('.viewer-selection').exists()).toBe(false)
  publishSelection({ ...place, shapeId: 4, netName: 'place_clk' })
  await flushPromises()
  expect(wrapper.get('.viewer-selection').text()).toBe('Selected place_clk')
  publishState({ ...place, open: false })
  await flushPromises()
  expect(wrapper.find('.viewer-selection').exists()).toBe(false)
  wrapper.unmount()
})
