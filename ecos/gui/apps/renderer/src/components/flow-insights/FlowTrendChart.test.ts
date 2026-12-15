// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { useThemeStore } from '@/stores/themeStore'
import FlowTrendChart from './FlowTrendChart.vue'

const chart = vi.hoisted(() => ({
  setOption: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  clear: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}))
vi.mock('echarts/core', () => ({
  init: vi.fn(() => chart),
  use: vi.fn(),
  registerTheme: vi.fn(),
}))

it('repaints trends with the active accent after preset and mode changes', async () => {
  const pinia = createPinia()
  const wrapper = mount(FlowTrendChart, {
    attachTo: document.body,
    global: { plugins: [pinia] },
    props: {
      label: 'Db Trends',
      categories: ['CTS'],
      series: [{ id: 'wns', label: 'WNS', type: 'line', unit: 'ns', values: [1] }],
    },
  })
  const theme = useThemeStore(pinia)
  try {
    await flushPromises()
    expect(chart.setOption).toHaveBeenCalled()
    const samples = [
      ['quantum-indigo', '#58a6ff', '#1651ad'],
      ['foundry-emerald', '#14b8a6', '#008975'],
      ['amber-litho', '#e59a38', '#b45309'],
      ['silicon-obsidian', '#4c8dff', '#1d5fd6'],
    ] as const
    for (const [preset, dark, light] of samples) {
      wrapper.element.style.setProperty('--accent-color', dark)
      chart.setOption.mockClear()
      theme.themePreset = preset
      theme.themeName = 'dark'
      await flushPromises()
      expect(JSON.stringify(chart.setOption.mock.lastCall)).toContain(dark)

      wrapper.element.style.setProperty('--accent-color', light)
      chart.setOption.mockClear()
      theme.themeName = 'light'
      await flushPromises()
      expect(JSON.stringify(chart.setOption.mock.lastCall)).toContain(light)
    }
  } finally {
    wrapper.unmount()
  }
})
