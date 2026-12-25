// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import FrontendWaveWorkspace from './FrontendWaveWorkspace.vue'

it('reuses the viewer when changing waveforms or split mode and reloads on demand', async () => {
  const first = { path: '/work/first.vcd' }
  const second = { path: '/work/second.vcd' }
  const wrapper = mount(FrontendWaveWorkspace, {
    attachTo: document.body,
    props: {
      activeWaveform: first,
      surferViewerUrl: 'about:blank',
      waveItems: [first, second],
      waveStatusMessage: '',
      waveformError: '',
      fileName: (path) => path,
      shortPath: (path) => path,
    },
  })
  const initialFrame = wrapper.get('iframe').element
  await wrapper.setProps({ activeWaveform: second })
  expect(wrapper.get('iframe').element).toBe(initialFrame)
  const toggle = wrapper.get('button[aria-pressed]')
  await toggle.trigger('click')
  expect(wrapper.emitted('toggle-split')).toHaveLength(1)
  await wrapper.setProps({ split: true })
  expect(toggle.attributes('aria-pressed')).toBe('true')
  expect(wrapper.get('iframe').element).toBe(initialFrame)
  await wrapper.get('[aria-label="Hide waveform list"]').trigger('click')
  expect(wrapper.get('.wave-list').isVisible()).toBe(false)
  await wrapper.get('[aria-label="Show waveform list"]').trigger('click')
  expect(wrapper.get('.wave-list').isVisible()).toBe(true)
  expect(wrapper.get('iframe').element).toBe(initialFrame)
  await wrapper.get('[aria-label="Reload viewer"]').trigger('click')
  const manuallyReloadedFrame = wrapper.get('iframe').element
  expect(manuallyReloadedFrame).not.toBe(initialFrame)
  await wrapper.setProps({ viewerReloadKey: 1 })
  expect(wrapper.get('iframe').element).not.toBe(manuallyReloadedFrame)
  wrapper.unmount()
})
