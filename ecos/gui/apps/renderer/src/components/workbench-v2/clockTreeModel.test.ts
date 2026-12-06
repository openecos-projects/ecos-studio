// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { init } from 'echarts/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { useThemeStore } from '@/stores/themeStore'
import { useI18n } from '@/i18n'
import ClockTreeTopologyPanel from './ClockTreeTopologyPanel.vue'
import { extractClockTreeSummary } from './clockTreeModel'

vi.mock('echarts/core', () => ({ use: vi.fn(), init: vi.fn() }))
vi.mock('@/utils/projectFiles', () => ({ readOptionalProjectTextFile: vi.fn() }))

describe('extractClockTreeSummary', () => {
  it('maps live ECC topology and timing-quality fields without converting the units', () => {
    const result = extractClockTreeSummary({
      cts: {
        buffer_area: 19.8,
        buffer_num: 3,
        clock_path_max_buffer: 1,
        clock_path_min_buffer: 1,
        max_clock_wirelength: 189536,
        max_level_of_clock_tree: 1,
        total_clock_wirelength: 473370,
        timing_quality: {
          analysis_stage: 'cts_fast_sta_post_optimization',
          availability: 'available',
          clock_count: 1,
          clocks: [
            {
              clock: 'CLK_clk',
              sink_count: 36,
              target_skew_ns: 0.08,
              initial_skew_ns: 0.3418,
              optimized_skew_ns: 0.3417,
              min_insertion_latency_ns: 0.00059,
              max_insertion_latency_ns: 0.3423,
              mean_insertion_latency_ns: 0.3,
              target_met: false,
            },
          ],
          worst_optimized_skew_ns: 0.3417,
          worst_max_insertion_latency_ns: 0.3423,
          target_unmet_count: 1,
        },
      },
    })

    expect(result).toEqual({
      available: true,
      summary: {
        bufferCount: 3,
        bufferAreaUm2: 19.8,
        maxLevel: 1,
        minPathBuffers: 1,
        maxPathBuffers: 1,
        totalWirelength: 473370,
        maxWirelength: 189536,
        clockCount: 1,
        worstSkewNs: 0.3417,
        worstLatencyNs: 0.3423,
        targetUnmetCount: 1,
      },
      clocks: [
        {
          name: 'CLK_clk',
          sinkCount: 36,
          targetSkewNs: 0.08,
          initialSkewNs: 0.3418,
          optimizedSkewNs: 0.3417,
          minLatencyNs: 0.00059,
          meanLatencyNs: 0.3,
          maxLatencyNs: 0.3423,
          targetMet: false,
        },
      ],
    })
  })

  it.each([
    undefined,
    null,
    '',
    [],
    {},
    { route: { buffer_num: 3 } },
    { cts: [] },
    { cts: { timing_quality: { availability: 'unavailable', clocks: [{}, null] } } },
  ])('marks a missing or empty artifact unavailable (%j)', (payload) => {
    const result = extractClockTreeSummary(payload)
    expect(result.available).toBe(false)
    expect(result.clocks).toEqual([])
    expect(Object.values(result.summary).every((value) => value === null)).toBe(true)
  })

  it('keeps legacy topology and zero values when timing is missing', () => {
    expect(
      extractClockTreeSummary({ cts: { buffer_num: 0, buffer_area: 0 } }),
    ).toMatchObject({
      available: true,
      summary: { bufferCount: 0, bufferAreaUm2: 0, clockCount: null, worstSkewNs: null },
      clocks: [],
    })
  })

  it('preserves named partial rows and rejects malformed metric types', () => {
    const result = extractClockTreeSummary({
      cts: {
        buffer_area: '19.8',
        total_clock_wirelength: Infinity,
        timing_quality: {
          clocks: [
            null,
            { clock: '' },
            { clock: 'control', sink_count: 0, initial_skew_ns: NaN, target_met: true },
            {
              clock: 'core',
              optimized_skew_ns: 0,
              target_met: 'false',
              sink_count: false,
            },
          ],
        },
      },
    })
    expect(result).toMatchObject({
      available: true,
      summary: { bufferAreaUm2: null, totalWirelength: null, clockCount: 2 },
      clocks: [
        { name: 'control', sinkCount: 0, initialSkewNs: null, targetMet: true },
        { name: 'core', sinkCount: null, optimizedSkewNs: 0, targetMet: null },
      ],
    })
  })
})

describe('ClockTreeTopologyPanel', () => {
  const read = vi.mocked(readOptionalProjectTextFile)
  const chart = { resize: vi.fn(), setOption: vi.fn(), dispose: vi.fn() }
  const report = JSON.stringify({
    cts: {
      buffer_num: 3,
      timing_quality: {
        clock_count: 1,
        worst_optimized_skew_ns: 0.341724879,
        worst_max_insertion_latency_ns: 0.342349876,
        clocks: [
          {
            clock: 'CLK_clk',
            target_skew_ns: 0.08,
            initial_skew_ns: 0.341849123,
            optimized_skew_ns: 0.341724879,
            min_insertion_latency_ns: 0.00059,
            mean_insertion_latency_ns: 0.3,
            max_insertion_latency_ns: 0.342349876,
            target_met: false,
          },
        ],
      },
    },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    read.mockReset()
    read.mockResolvedValue(null)
    vi.mocked(init).mockReturnValue(chart as unknown as ReturnType<typeof init>)
  })

  it('emits the original clock label from each enabled row and localizes the action', async () => {
    const { setLocale } = useI18n()
    read.mockResolvedValueOnce(null).mockResolvedValueOnce(
      JSON.stringify({
        cts: { timing_quality: { clocks: [{ clock: 'CLK_clk' }, { clock: 'aux' }] } },
      }),
    )
    const wrapper = mount(ClockTreeTopologyPanel, {
      props: { workspacePath: '/project/source', busy: true },
      global: { plugins: [createPinia()] },
    })
    try {
      await flushPromises()
      const buttons = wrapper.findAll<HTMLButtonElement>('tbody button')
      expect(buttons.map((button) => button.element.disabled)).toEqual([true, true])
      await buttons[0].trigger('click')
      expect(wrapper.emitted('locate-clock')).toBeUndefined()

      await wrapper.setProps({ busy: false })
      expect(buttons.map((button) => button.text())).toEqual([
        'Locate in Chip Viewer',
        'Locate in Chip Viewer',
      ])
      await buttons[0].trigger('click')
      await buttons[1].trigger('click')
      expect(wrapper.emitted('locate-clock')).toEqual([['CLK_clk'], ['aux']])

      setLocale('zh-CN')
      await flushPromises()
      expect(buttons[0].text()).toBe('在版图查看器中定位')
      await wrapper.setProps({ workspacePath: undefined })
      expect(wrapper.find('tbody button').exists()).toBe(false)
    } finally {
      setLocale('en')
      wrapper.unmount()
    }
  })

  it('reads the saved CTS step directory and builds six SVG bar series with theme tokens', async () => {
    const pinia = createPinia()
    read.mockImplementation(async (path) => {
      if (path.endsWith('/home/flow.json')) {
        return JSON.stringify({ steps: [{ name: 'CTS', directory: '09_cts_ecc/' }] })
      }
      return path.endsWith('/09_cts_ecc/feature/cts.step.json') ? report : null
    })
    const wrapper = mount(ClockTreeTopologyPanel, {
      props: { workspacePath: '/project/source', stepState: 'succeeded' },
      global: { plugins: [pinia] },
    })
    try {
      await flushPromises()
      expect(read.mock.calls.map(([path]) => path)).toEqual([
        '/project/source/home/flow.json',
        '/project/source/09_cts_ecc/feature/cts.step.json',
      ])
      expect(wrapper.get('table').text()).toContain('CLK_clk')
      expect(wrapper.findAll('.cts-kpis dd').map((chip) => chip.text())).toEqual([
        '1',
        '3 / —',
        '0.3417 ns',
        '0.3423 ns',
        '—',
      ])
      expect(
        wrapper
          .findAll('tbody td')
          .slice(1, 4)
          .map((cell) => cell.text()),
      ).toEqual(['0.0800', '0.3418 → 0.3417', '0.0006 / 0.3000 / 0.3423'])
      expect(wrapper.get('[data-target-met=false]').text()).toBe('Unmet')
      expect(init).toHaveBeenCalledWith(wrapper.get('.cts-chart').element, undefined, {
        renderer: 'svg',
      })
      expect(chart.setOption).toHaveBeenLastCalledWith(
        expect.objectContaining({
          animation: false,
          grid: expect.objectContaining({ bottom: 68 }),
          legend: expect.objectContaining({ bottom: 0 }),
          xAxis: expect.objectContaining({ name: 'ns', nameGap: 24 }),
          yAxis: expect.objectContaining({ type: 'category', data: ['CLK_clk'] }),
          series: [0.08, 0.341849123, 0.341724879, 0.00059, 0.3, 0.342349876].map(
            (value) => expect.objectContaining({ type: 'bar', data: [value] }),
          ),
        }),
      )
      const dark = chart.setOption.mock.lastCall?.[0].color
      useThemeStore(pinia).themeName = 'light'
      await flushPromises()
      expect(chart.setOption.mock.lastCall?.[0].color).not.toEqual(dark)
      expect(chart.dispose).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
    expect(chart.dispose).toHaveBeenCalledTimes(2)
  })

  it('shows the quiet empty state, then reads the conventional path when CTS finishes', async () => {
    const warn = vi.spyOn(console, 'warn')
    const wrapper = mount(ClockTreeTopologyPanel, {
      props: { workspacePath: '/project/source', stepState: 'not-started' },
      global: { plugins: [createPinia()] },
    })
    try {
      await flushPromises()
      expect(wrapper.text()).toBe(
        'CTS clock tree data will appear after the CTS step completes.',
      )
      expect(warn).not.toHaveBeenCalled()
      expect(init).not.toHaveBeenCalled()

      read.mockImplementation(async (path) =>
        path.includes('08_cts_ecc') ? report : null,
      )
      await wrapper.setProps({ stepState: 'succeeded' })
      await flushPromises()
      expect(wrapper.get('table').text()).toContain('CLK_clk')
    } finally {
      warn.mockRestore()
      wrapper.unmount()
    }
  })

  it('ignores a CTS artifact that arrives after switching workspaces', async () => {
    let finishRead!: (text: string) => void
    read.mockImplementation((path) =>
      path === '/project/source/08_cts_ecc/feature/cts.step.json'
        ? new Promise((resolve) => {
            finishRead = resolve
          })
        : Promise.resolve(null),
    )
    const wrapper = mount(ClockTreeTopologyPanel, {
      props: { workspacePath: '/project/source' },
      global: { plugins: [createPinia()] },
    })
    try {
      await flushPromises()
      await wrapper.setProps({ workspacePath: '/project/other' })
      finishRead(report)
      await flushPromises()
      expect(wrapper.find('table').exists()).toBe(false)
      expect(init).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
