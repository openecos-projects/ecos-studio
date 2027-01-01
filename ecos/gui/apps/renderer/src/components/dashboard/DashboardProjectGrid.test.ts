// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import type { Project } from '@/types'
import DashboardProjectGrid from './DashboardProjectGrid.vue'
import { groupDashboardProjects } from './dashboardModel'

enableAutoUnmount(afterEach)

const project: Project = {
  id: 'base',
  name: 'GCD/ws_base',
  path: '/work/gcd/ws_base',
  lastOpened: new Date(),
  pdk: 'ics55',
  topModule: 'gcd',
  frequencyTarget: 100,
  status: 'failed',
  completedSteps: 3,
  totalSteps: 4,
}

describe('DashboardProjectGrid', () => {
  it.each([
    [90.9090909090909, '90.91 MHz'],
    [100, '100 MHz'],
    [125.5, '125.5 MHz'],
  ] as const)(
    'displays %s MHz without rounding the project value',
    (frequencyTarget, label) => {
      const props = groupDashboardProjects([{ ...project, frequencyTarget }], {
        runningPaths: new Set(),
      })
      expect(mount(DashboardProjectGrid, { props }).get('article').text()).toContain(
        label,
      )
      expect(props.groups[0].primaryWorkspace.frequencyTarget).toBe(frequencyTarget)
    },
  )

  it('shows a single project card per group and opens the actionable workspace or its hub', async () => {
    const sibling = {
      ...project,
      id: 'other',
      path: '/work/gcd/ws_other',
      status: 'success' as const,
    }
    const context = { projectRoot: '/work/gcd', projectName: 'GCD' }
    const props = groupDashboardProjects([sibling, project], {
      runningPaths: new Set(),
      projectContexts: new Map([
        [project.path, context],
        [sibling.path, context],
      ]),
    })
    const wrapper = mount(DashboardProjectGrid, { props })
    const card = wrapper.get('article.project-card')
    expect(wrapper.findAll('article')).toHaveLength(1)
    expect(card.get('h3').text()).toBe('GCD')
    expect(card.text()).toContain('2 workspaces · ws_base')
    expect(card.text()).toContain('ics55 · gcd · 100 MHz')
    expect(card.get('progress').attributes('value')).toBe('75')
    const [debug, manage] = card.findAll('button')
    expect(debug.text()).toBe('Debug')
    expect(debug.attributes('title')).toBe(project.path)
    await debug.trigger('click')
    await manage.trigger('click')
    await wrapper.get('header button').trigger('click')
    expect(wrapper.emitted('open-workspace')).toEqual([[project, 'debug_failed']])
    expect(wrapper.emitted('open-project')).toEqual([['/work/gcd']])
    expect(wrapper.emitted('open-projects')).toHaveLength(1)
  })

  it('disables unavailable workspaces and caps cards at six while showing the full count', () => {
    const workspaces = Array.from({ length: 7 }, (_, index) => ({
      ...project,
      path: `/work/missing/${index}`,
      workspaceRecognized: false,
    }))
    const props = groupDashboardProjects(workspaces, {
      runningPaths: new Set(),
      limit: 7,
    })
    const wrapper = mount(DashboardProjectGrid, { props })
    expect(wrapper.findAll('article')).toHaveLength(6)
    expect(wrapper.get('header .dashboard-chip').text()).toBe('7')
    const button = wrapper.get('article button')
    expect(button.text()).toBe('Unavailable')
    expect(button.attributes('disabled')).toBeDefined()
  })
})
