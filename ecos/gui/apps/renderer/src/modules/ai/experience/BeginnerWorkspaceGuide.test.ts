// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { mount } from '@vue/test-utils'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import BeginnerWorkspaceGuide from './BeginnerWorkspaceGuide.vue'
const setExperienceMode = vi.hoisted(() => vi.fn())
vi.mock('@/stores/copilotStore', () => ({
  useCopilotStore: () => ({ status: {}, setExperienceMode }),
}))
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

it('follows live flow transitions and switches experience independently of execution', async () => {
  const guide = mount(BeginnerWorkspaceGuide, {
    props: { state: 'ready_to_run', layout: false, busy: false },
  })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('run')).toHaveLength(1)
  await guide.setProps({ state: 'failed' })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('inspect')).toHaveLength(1)
  await guide.setProps({ state: 'finished', layout: true })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('viewer')).toHaveLength(1)
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('signoff')).toHaveLength(1)
  await guide.setProps({ state: 'running', busy: true })
  await guide.get('button:last-child').trigger('click')
  expect(setExperienceMode).toHaveBeenCalledExactlyOnceWith('expert')
  guide.unmount()
})

it('labels the autopilot entry for running manual flow and active autopilot states', async () => {
  const guide = mount(BeginnerWorkspaceGuide, {
    props: { state: 'running', layout: false, busy: true },
  })
  try {
    const autopilotButton = () =>
      guide.findAll('button').find((b) => b.text().includes('AI'))!
    expect(guide.text()).toContain('交由 AI 接管当前运行')
    expect(autopilotButton().attributes('title')).toBe(
      '当前有手动流程运行中：点击进入 AI 托管页面，可一键接管当前运行，不会中断或重跑',
    )
    await autopilotButton().trigger('click')
    expect(guide.emitted('autopilot')).toEqual([[]])
    await guide.setProps({
      activeAutopilot: { sessionId: 'ap-1', status: 'repairing' },
    })
    expect(guide.text()).toContain('查看 AI 托管中')
    expect(autopilotButton().attributes('title')).toBe(
      '当前工作区 AI 托管中（修复中），点击查看当前 AI 托管进度',
    )
  } finally {
    guide.unmount()
  }
})
