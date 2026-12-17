// @vitest-environment happy-dom

import { ics55V2Corners } from '../../../../fixtures/ics55V2Corners'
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

it('leaves room for all 13 corner labels and the dual-axis legend', async () => {
  const series = {
    id: 'setup',
    label: 'Setup WNS',
    type: 'bar' as const,
    unit: 'ns',
    values: ics55V2Corners.map((_, i) => i),
  }
  const wrapper = mount(FlowTrendChart, {
    global: { plugins: [createPinia()] },
    props: {
      label: 'STA',
      categories: ics55V2Corners,
      series: [series, { ...series, id: 'hold', label: 'Hold TNS', yAxisIndex: 1 }],
      markLineY: 0,
    },
  })
  try {
    await flushPromises()
    expect(chart.setOption.mock.lastCall?.[0]).toMatchObject({
      grid: { top: 54, bottom: 96 },
      xAxis: { data: ics55V2Corners, axisLabel: { interval: 0, rotate: 60 } },
    })
    await wrapper.setProps({ categories: ics55V2Corners.slice(0, 2) })
    await flushPromises()
    expect(chart.setOption.mock.lastCall?.[0]).toMatchObject({
      grid: { top: 32, bottom: 28 },
      xAxis: { axisLabel: { interval: 0, rotate: 0 } },
    })
  } finally {
    wrapper.unmount()
  }
})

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
