// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import DashboardActivityPanel from './DashboardActivityPanel.vue'
import type { DashboardAttentionItem } from './dashboardModel'

enableAutoUnmount(afterEach)

describe('DashboardActivityPanel', () => {
  it('renders up to four events and emits an action for the correct workspace', async () => {
    const items = (
      [
        { kind: 'running', action: 'view_running', stepLabel: 'route' },
        { kind: 'issue', action: 'debug_failed', stepLabel: 'sta' },
        { kind: 'completed', action: 'open', stepLabel: '' },
        { kind: 'completed', action: 'open', stepLabel: '' },
        { kind: 'completed', action: 'open', stepLabel: '' },
      ] satisfies Omit<DashboardAttentionItem, 'project'>[]
    ).map((item, index) => ({
      ...item,
      project: {
        id: String(index),
        name: `Run ${index}`,
        path: `/work/${index}`,
        lastOpened: new Date(),
      },
    }))
    const wrapper = mount(DashboardActivityPanel, { props: { attentionItems: items } })
    const buttons = wrapper.findAll('.dashboard-activity-row button')
    expect(buttons.map((button) => button.text())).toEqual([
      'View',
      'Debug',
      'Open',
      'Open',
    ])
    expect(wrapper.text()).toContain('sta')
    for (const button of buttons.slice(0, 3)) await button.trigger('click')
    expect(wrapper.emitted('open-workspace')).toEqual(
      items.slice(0, 3).map(({ project, action }) => [project, action]),
    )
    await wrapper.setProps({ busy: true })
    expect(
      wrapper.get('.dashboard-activity-row button').attributes('disabled'),
    ).toBeDefined()
  })

  it('keeps quick launch available when there are no events', async () => {
    const wrapper = mount(DashboardActivityPanel, { props: { attentionItems: [] } })
    expect(wrapper.text()).toContain('No active runs or failures.')
    const buttons = wrapper.findAll('.dashboard-launch button')
    expect(buttons.map((button) => button.text())).toEqual([
      'New Backend RTL-to-GDS Workspace',
      'Frontend RTL Design',
      'Templates & MPC Library',
    ])
    for (const button of buttons) await button.trigger('click')
    for (const event of ['new-backend', 'open-frontend', 'open-templates']) {
      expect(wrapper.emitted(event)).toHaveLength(1)
    }
  })
})
