// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectQorTrendWorkspaceSummary } from '@ecos-studio/shared'
import ProjectQorRadarCard from './ProjectQorRadarCard.vue'

const mocks = vi.hoisted(() => ({
  setOption: vi.fn(),
  clear: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({
    setOption: mocks.setOption,
    clear: mocks.clear,
    resize: mocks.resize,
    dispose: mocks.dispose,
  })),
}))
vi.mock('echarts/charts', () => ({ RadarChart: {} }))
vi.mock('echarts/components', () => ({ LegendComponent: {}, TooltipComponent: {} }))
vi.mock('echarts/renderers', () => ({ SVGRenderer: {} }))

function makeQorWorkspace(workspaceId: string, timing: number) {
  return {
    workspaceId,
    records: [
      { metricName: 'drc_total_violations', value: 0 },
    ] as unknown as ProjectQorTrendWorkspaceSummary['records'],
    comparisonRecords: [],
    qorSnapshotExtension: {
      qphys: {
        timing: { value: timing },
        area: { value: 80 },
        power: { value: 75 },
        robustness: { value: 90 },
      },
    },
  }
}

describe('ProjectQorRadarCard', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
  })

  it('plots selected workspace against baseline when both have radar dimensions', async () => {
    const wrapper = mount(ProjectQorRadarCard, {
      props: {
        selectedWorkspace: makeQorWorkspace('ws_opt', 88),
        baselineWorkspace: makeQorWorkspace('ws_base', 72),
        selectedWorkspaceId: 'ws_opt',
        baselineWorkspaceId: 'ws_base',
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.qor-radar-viewport').exists()).toBe(true)
    expect(wrapper.text()).toContain('ws_opt vs baseline ws_base')
    expect(mocks.setOption).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('plots a single workspace radar when selected is the baseline', () => {
    const wrapper = mount(ProjectQorRadarCard, {
      props: {
        selectedWorkspace: makeQorWorkspace('ws_base', 72),
        baselineWorkspace: makeQorWorkspace('ws_base', 72),
        selectedWorkspaceId: 'ws_base',
        baselineWorkspaceId: 'ws_base',
      },
    })

    expect(wrapper.find('.qor-radar-viewport').exists()).toBe(true)
    expect(wrapper.text()).toContain('ws_base · 5-axis QoR breakdown')
    wrapper.unmount()
  })

  it('shows an empty message when fewer than three dimensions are available', () => {
    const wrapper = mount(ProjectQorRadarCard, {
      props: {
        selectedWorkspace: {
          workspaceId: 'ws_new',
          records: [],
          comparisonRecords: [],
        },
        baselineWorkspace: null,
        selectedWorkspaceId: 'ws_new',
        baselineWorkspaceId: null,
      },
    })

    expect(wrapper.find('.qor-radar-viewport').exists()).toBe(false)
    expect(wrapper.text()).toContain(
      'At least three QoR dimensions are needed to plot the radar.',
    )
    wrapper.unmount()
  })
})
