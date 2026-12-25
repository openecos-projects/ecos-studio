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

  it.each(['GCD', 'GCD/ws_base', 'GCD / ws_base'])(
    'omits the project chip when the focus title is %s',
    (name) => {
      const wrapper = mount(DashboardResumeHero, {
        props: {
          resume: { kind: 'recent', project: { ...project, name } },
          projectName: 'GCD',
        },
      })
      expect(wrapper.get('.dashboard-focus-identity h2').text()).toBe(name)
      expect(wrapper.find('.dashboard-focus-identity .dashboard-chip').exists()).toBe(
        false,
      )
    },
  )

  it('presents the running step and emits the correct project', async () => {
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
    expect(wrapper.text()).toContain('Flow Running')
    expect(wrapper.get('h2').text()).toBe('GCD')
    expect(wrapper.text()).toContain('GCD')
    expect(wrapper.text()).toContain('Routing')
    expect(wrapper.get('progress').attributes('value')).toBe('63')
    expect(wrapper.get('.dashboard-button--primary').text()).toBe('View Running Flow')
    await wrapper.get('.dashboard-button--primary').trigger('click')
    expect(wrapper.emitted('open-workspace')).toEqual([[project]])
    await wrapper.setProps({ busy: true })
    expect(wrapper.get('.dashboard-button--primary').attributes('disabled')).toBeDefined()
  })

  it('shows failure, specs, and a cached snapshot with independent shortcuts', async () => {
    const failed: Project = {
      ...project,
      status: 'failed',
      currentStep: 'sta',
      totalRuntime: '3m',
    }
    const wrapper = mount(DashboardResumeHero, {
      props: {
        resume: { kind: 'current', project: failed },
        projectRoot: '/projects/chip',
        projectName: 'Chip',
        liveSnapshot: {
          thumbnailUrl: 'blob:layout-test',
          qorScore: '91',
          setupWns: '-0.15 ns',
          drcCount: '0',
          checklist: '7/8',
        },
      },
    })
    for (const text of [
      'Failed · STA',
      'Chip',
      'ics55',
      'gcd_core',
      '120 MHz',
      '3m',
      '5 / 8',
      'QoR',
      '91',
      '-0.15 ns',
      '7/8',
    ]) {
      expect(wrapper.text()).toContain(text)
    }
    expect(wrapper.get('img').attributes()).toMatchObject({
      src: 'blob:layout-test',
      width: '56',
      height: '56',
    })

    const button = (label: string) =>
      wrapper.findAll('button').find((item) => item.text() === label)!
    await button('Inspect Failure').trigger('click')
    await button('Logs').trigger('click')
    await button('Analysis').trigger('click')
    await button('Project Hub').trigger('click')
    expect(wrapper.emitted('open-workspace')).toEqual([[failed]])
    expect(wrapper.emitted('open-logs')).toEqual([[failed]])
    expect(wrapper.emitted('open-analysis')).toEqual([[failed]])
    expect(wrapper.emitted('open-project')).toEqual([['/projects/chip']])
  })

  it('renders localized resume copy for a recent frontend workspace', () => {
    useI18n().setLocale('zh-CN')
    const wrapper = mount(DashboardResumeHero, {
      props: {
        resume: { kind: 'recent', project: { ...project, designTool: 'frontend' } },
      },
    })
    expect(wrapper.text()).toContain('当前焦点项目')
    expect(wrapper.text()).toContain('GCD')
    expect(wrapper.get('.dashboard-button--primary').text()).toBe('继续工作区')
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
      '继续工作区',
      '日志',
    ])
  })
})
