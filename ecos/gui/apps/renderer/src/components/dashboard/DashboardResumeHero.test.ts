// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import DashboardResumeHero from './DashboardResumeHero.vue'

enableAutoUnmount(afterEach)
afterEach(() => {
  useI18n().setLocale('en')
})

const project: Project = {
  id: 'gcd',
  name: 'GCD',
  path: '/work/gcd',
  lastOpened: new Date(),
  pdk: 'ics55',
  topModule: 'gcd_core',
  frequencyTarget: 120,
  totalSteps: 8,
  completedSteps: 5,
}

describe('DashboardResumeHero', () => {
  it('shows direct first-run actions', async () => {
    const wrapper = mount(DashboardResumeHero, { props: { resume: null } })
    expect(wrapper.get('h2').text()).toBe('Silicon Precision')
    const buttons = wrapper.findAll('button')
    expect(buttons.map((button) => button.text())).toEqual([
      'New Backend Workspace',
      'Frontend RTL Design',
      'Open Project Hub',
    ])
    for (const button of buttons) await button.trigger('click')
    expect(wrapper.emitted('new-backend')).toHaveLength(1)
    expect(wrapper.emitted('open-frontend')).toHaveLength(1)
    expect(wrapper.emitted('open-projects')).toHaveLength(1)
  })

  it('presents running step and telemetry and emits the correct project', async () => {
    const wrapper = mount(DashboardResumeHero, {
      props: {
        resume: {
          kind: 'running',
          title: 'GCD',
          path: project.path,
          stepLabel: 'route',
          project,
        },
      },
    })
    expect(wrapper.find('.shell-live-dot').exists()).toBe(true)
    expect(wrapper.text()).toContain('Flow running')
    expect(wrapper.findAll('.dashboard-chip').map((item) => item.text())).toEqual([
      'Backend',
      'PDK ics55',
      'Top gcd_core',
      '120 MHz',
      'Steps 5/8',
      'route',
    ])
    expect(wrapper.get('.dashboard-button--primary').text()).toBe('View Running Flow')
    await wrapper.get('.dashboard-button--primary').trigger('click')
    expect(wrapper.emitted('open-workspace')).toEqual([[project]])
    await wrapper.setProps({ busy: true })
    expect(wrapper.get('.dashboard-button--primary').attributes('disabled')).toBeDefined()
  })

  it('renders localized resume copy for a recent frontend workspace', () => {
    useI18n().setLocale('zh-CN')
    const wrapper = mount(DashboardResumeHero, {
      props: {
        resume: { kind: 'recent', project: { ...project, designTool: 'frontend' } },
      },
    })
    expect(wrapper.text()).toContain('继续上次设计')
    expect(wrapper.text()).toContain('前端')
    expect(wrapper.get('.dashboard-button--primary').text()).toBe('继续工作区')
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
  })
})
