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
      ['quantum-indigo', '#8b5cf6', '#6d28d9'],
      ['foundry-emerald', '#10b981', '#059669'],
      ['amber-litho', '#f59e0b', '#d97706'],
      ['rose-titanium', '#f43f5e', '#e11d48'],
      ['silicon-obsidian', '#38bdf8', '#0284c7'],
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
