// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type {
  StaCriticalPath,
  StaCriticalPathsModel,
} from '../flow-insights/flowInsightsData'
import TimingCriticalPaths from './TimingCriticalPaths.vue'

const askCopilot = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useAskCopilot', () => ({ useAskCopilot: () => ({ askCopilot }) }))

function path(
  id: string,
  analysisType: 'setup' | 'hold',
  slackNs: number,
): StaCriticalPath {
  return {
    id,
    corner: 'MAX_125/RCworst',
    analysisType,
    slackNs,
    stageCount: 2,
    stages: [
      { pin: 'u0/Q', cell: 'DFF_X1', arrivalNs: 0.5, delayNs: 0.5 },
      { pin: 'u9/A', cell: 'BUF_X2', arrivalNs: 1.1, delayNs: 0.6 },
    ],
  }
}

const focusTarget = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: { focusTarget } }),
}))
describe('TimingCriticalPaths', () => {
  it('locates the owning hierarchical instance of a timing pin', async () => {
    const setup = path('slow', 'setup', -0.1)
    setup.stages[0].pin = 'cpu/reg/Q'
    const wrapper = mount(TimingCriticalPaths, {
      props: { criticalPaths: { setup: [setup], hold: [] }, workspacePath: '/work/demo' },
    })
    await wrapper.get('tbody button').trigger('click')
    expect(focusTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: '/work/demo',
        step: 'sta',
        kind: 'instance',
        name: 'cpu/reg',
      }),
    )
    wrapper.unmount()
  })
  it('states the projection bound when the critical paths are a truncated head', () => {
    const criticalPaths: StaCriticalPathsModel = {
      setup: [
        path('a', 'setup', -0.5),
        path('b', 'setup', -0.4),
        path('c', 'setup', -0.3),
      ],
      hold: [path('d', 'hold', -0.02), path('e', 'hold', -0.01)],
      issueCount: 640,
      issuesTruncated: true,
    }
    const wrapper = mount(TimingCriticalPaths, { props: { criticalPaths } })

    expect(wrapper.text()).toContain('Showing the 5 worst-slack issues of 640 committed.')
  })

  it('omits the bound note when the projection is the complete list', () => {
    const criticalPaths: StaCriticalPathsModel = {
      setup: [path('a', 'setup', -0.5)],
      hold: [],
      issueCount: 1,
      issuesTruncated: false,
    }
    const wrapper = mount(TimingCriticalPaths, { props: { criticalPaths } })

    expect(wrapper.text()).not.toContain('worst-slack issues of')
  })

  it('omits the bound note for lazily loaded full path data without truth fields', () => {
    const criticalPaths: StaCriticalPathsModel = {
      setup: [path('a', 'setup', -0.5)],
      hold: [path('b', 'hold', 0.01)],
    }
    const wrapper = mount(TimingCriticalPaths, { props: { criticalPaths } })

    expect(wrapper.text()).not.toContain('worst-slack issues')
    expect(wrapper.text()).toContain('DFF_X1')
  })

  it('renders a split-pane master list and only mounts stages for the selected path', async () => {
    const setup = {
      ...path('MAX_125/RCworst:path-1', 'setup', 7.457),
      startPoint: 'u0/Q',
      endPoint: 'u1/D',
      pathGroup: 'clk',
    }
    const second = {
      ...path('MAX_125/RCworst:path-2', 'setup', 5.125),
      startPoint: 'u2/Q',
      endPoint: 'u3/D',
      pathGroup: 'bus',
      stages: [{ pin: 'u2/Q', cell: 'INV_X4', arrivalNs: 0.2, delayNs: 0.2 }],
      stageCount: 1,
    }
    const wrapper = mount(TimingCriticalPaths, {
      props: { criticalPaths: { setup: [setup, second], hold: [] } },
    })
    const rows = wrapper.findAll('.timing-path-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('u0/Q → u1/D')
    expect(rows[0].text()).toContain('Group: clk')
    expect(wrapper.findAll('table.timing-path-stages')).toHaveLength(1)
    expect(wrapper.find('table.timing-path-stages').text()).toContain('Arrival (ns)')
    expect(wrapper.find('table.timing-path-stages').text()).toContain('1.100 ns')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)

    await rows[1].trigger('click')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.find('table.timing-path-stages').text()).toContain('INV_X4')
    wrapper.unmount()
  })

  it('paginates large path lists instead of rendering every row at once', async () => {
    const setup = Array.from({ length: 40 }, (_, index) =>
      path(`MAX_125/RCworst:path-${index}`, 'setup', -0.5 + index * 0.01),
    )
    const wrapper = mount(TimingCriticalPaths, {
      props: { criticalPaths: { setup, hold: [] } },
    })
    expect(wrapper.findAll('.timing-path-row')).toHaveLength(25)
    expect(wrapper.find('.timing-pager-info').text()).toBe('1 / 2')
    const nextButton = wrapper
      .findAll('.timing-pager button')
      .find(
        (button) => button.text().includes('Next') || button.text().includes('下一页'),
      )
    await nextButton!.trigger('click')
    expect(wrapper.findAll('.timing-path-row')).toHaveLength(15)
    expect(wrapper.find('.timing-pager-info').text()).toBe('2 / 2')
    wrapper.unmount()
  })
})

it('offers diagnosis only for failing paths and includes the timing context', async () => {
  const failing = {
    ...path('failure', 'hold', -0.2),
    startPoint: 'u0/Q',
    endPoint: 'u9/A',
  }
  const wrapper = mount(TimingCriticalPaths, {
    props: { criticalPaths: { setup: [path('passing', 'setup', 0.1)], hold: [failing] } },
  })
  expect(wrapper.findAll('[aria-label="Ask Copilot"]')).toHaveLength(1)
  await wrapper.get('[aria-label="Ask Copilot"]').trigger('click')
  expect(askCopilot).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: 'failure',
      prompt: expect.stringContaining(
        'Check: hold\nCorner: MAX_125/RCworst\nSlack: -0.2 ns\nEndpoints: u0/Q → u9/A\nStages: 2',
      ),
    }),
  )
})
