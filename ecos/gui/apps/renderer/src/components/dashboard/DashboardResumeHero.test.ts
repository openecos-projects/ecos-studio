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
  it('leaves the start screen to the starter actions when there is no workspace', () => {
    const wrapper = mount(DashboardResumeHero, { props: { resume: null } })
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('presents the running step in one row and emits the correct project', async () => {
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
    expect(wrapper.get('h2').text()).toBe('Continue Recent Work')
    expect(wrapper.text()).toContain('GCD')
    expect(wrapper.text()).toContain('route')
    expect(wrapper.findAll('button')).toHaveLength(1)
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
    expect(wrapper.text()).toContain('GCD')
    expect(wrapper.get('.dashboard-button--primary').text()).toBe('继续工作区')
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
  })
})
