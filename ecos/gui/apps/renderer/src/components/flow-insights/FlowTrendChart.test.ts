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
      ['quantum-indigo', '#818cf8'],
      ['foundry-emerald', '#34d399'],
      ['amber-litho', '#fbbf24'],
      ['silicon-obsidian', '#38bdf8'],
    ] as const
    for (const [preset, color] of samples) {
      wrapper.element.style.setProperty('--accent-color', color)
      chart.setOption.mockClear()
      theme.themePreset = preset
      await flushPromises()
      expect(JSON.stringify(chart.setOption.mock.lastCall)).toContain(color)
    }
    wrapper.element.style.removeProperty('--accent-color')
    theme.themeName = 'light'
    await flushPromises()
    expect(JSON.stringify(chart.setOption.mock.lastCall)).toContain('#0284c7')
  } finally {
    wrapper.unmount()
  }
})
