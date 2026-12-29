// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import ActivityRail from './ActivityRail.vue'

enableAutoUnmount(afterEach)

async function mountRail(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      '/',
      '/projects',
      '/tools',
      '/mpc',
      '/area-estimate',
      '/workspace/:step',
    ].map((route) => ({
      path: route,
      component: { template: '<div />' },
    })),
  })
  await router.push(path)
  const wrapper = mount(ActivityRail, {
    props: { workspaceOpen: false, activeCount: 0, resourcesNeedAttention: false },
    global: { plugins: [router] },
  })
  return { wrapper, router }
}

describe('ActivityRail', () => {
  it('groups design, resource, and utility actions in English and Chinese', async () => {
    const { wrapper } = await mountRail('/')
    const { locale, setLocale } = useI18n()
    const originalLocale = locale.value
    const groupItems = (group: 'primary' | 'secondary') =>
      wrapper
        .get(`[data-rail-group="${group}"]`)
        .findAll('button, .rail-divider')
        .map((item) =>
          item.classes('rail-divider') ? 'divider' : item.attributes('aria-label'),
        )

    try {
      setLocale('en')
      await nextTick()
      expect(groupItems('primary')).toEqual([
        'Design Dashboard',
        'Projects',
        'Active Workspace',
        'RTL Quick Estimate',
      ])
      expect(groupItems('secondary')).toEqual([
        'Resources & PDK',
        'MPC Templates',
        'divider',
        'Environment Doctor',
        'Keyboard Shortcuts',
        'Local Storage & Cleanup',
      ])

      setLocale('zh-CN')
      await nextTick()
      expect(groupItems('primary')).toEqual([
        '设计仪表板',
        '项目',
        '当前工作区',
        'RTL 快速评估',
      ])
      expect(groupItems('secondary')).toEqual([
        '资源与 PDK',
        'MPC 模板',
        'divider',
        '环境诊断',
        '键盘快捷键',
        '本地存储与清理',
      ])
    } finally {
      setLocale(originalLocale)
    }
  })

  it('moves the current page between secondary routes and keeps the resource warning', async () => {
    const { wrapper, router } = await mountRail('/')
    const secondary = wrapper.get('[data-rail-group="secondary"]')
    const resources = secondary.get('button[aria-label="Resources & PDK"]')
    const templates = secondary.get('button[aria-label="MPC Templates"]')
    await wrapper.setProps({ resourcesNeedAttention: true })

    await resources.trigger('click')
    await expect.poll(() => router.currentRoute.value.path).toBe('/tools')
    expect(resources.attributes('aria-current')).toBe('page')
    expect(resources.get('.rail-warning').attributes('aria-label')).toBe(
      'Resources need attention',
    )

    await templates.trigger('click')
    await expect.poll(() => router.currentRoute.value.path).toBe('/mpc')
    expect(templates.attributes('aria-current')).toBe('page')
    expect(resources.attributes('aria-current')).toBeUndefined()
    expect(resources.find('.rail-warning').exists()).toBe(true)
  })

  it('marks active routes, navigates, and labels the disabled workspace button', async () => {
    const { wrapper, router } = await mountRail('/')
    expect(
      wrapper.get('[aria-label="Design Dashboard"]').attributes('aria-current'),
    ).toBe('page')
    const workspace = wrapper.get('button[aria-label="Active Workspace"]')
    expect(workspace.attributes('disabled')).toBeDefined()
    expect(workspace.attributes('aria-description')).toContain('Open a workspace')
    await workspace.trigger('click')
    expect(wrapper.emitted('open-workspace')).toBeUndefined()
    await wrapper.get('[aria-label="RTL Quick Estimate"]').trigger('click')
    await expect.poll(() => router.currentRoute.value.path).toBe('/area-estimate')
    await wrapper.get('[aria-label="Projects"]').trigger('click')
    await router.isReady()
    await expect.poll(() => router.currentRoute.value.path).toBe('/projects')
    expect(wrapper.get('[aria-label="Projects"]').attributes('aria-current')).toBe('page')
  })

  it('marks nested workspace routes, shows live state, and emits utility actions', async () => {
    const { wrapper } = await mountRail('/workspace/sta')
    await wrapper.setProps({
      workspaceOpen: true,
      activeCount: 2,
      resourcesNeedAttention: true,
    })
    const workspace = wrapper.get('button[aria-label="Active Workspace"]')
    expect(workspace.attributes('aria-current')).toBe('page')
    expect(workspace.get('.shell-live-dot').attributes('aria-label')).toBe('2 active')
    expect(wrapper.find('[aria-label="Resources & PDK"] .rail-warning').exists()).toBe(
      true,
    )
    await workspace.trigger('click')
    await wrapper.get('[aria-label="Environment Doctor"]').trigger('click')
    await wrapper.get('[aria-label="Keyboard Shortcuts"]').trigger('click')
    await wrapper.get('[aria-label="Local Storage & Cleanup"]').trigger('click')
    expect(wrapper.emitted('open-workspace')).toHaveLength(1)
    expect(wrapper.emitted('open-doctor')).toHaveLength(1)
    expect(wrapper.emitted('open-shortcuts')).toHaveLength(1)
    expect(wrapper.emitted('open-storage')).toHaveLength(1)
    await wrapper.setProps({ activeCount: 0, resourcesNeedAttention: false })
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
    expect(wrapper.find('.rail-warning').exists()).toBe(false)
  })

  it('highlights the retained workspace with its name in the tooltip on non-workspace pages', async () => {
    const { wrapper, router } = await mountRail('/projects')
    await wrapper.setProps({
      workspaceOpen: true,
      workspaceName: 'gcd / ws_0036',
    })
    const workspace = wrapper.get('button[aria-label="Active Workspace"]')
    expect(workspace.attributes('disabled')).toBeUndefined()
    expect(workspace.attributes('aria-current')).toBeUndefined()
    expect(workspace.classes()).toContain('has-retained-workspace')
    expect(workspace.attributes('title')).toBe('Active Workspace: gcd / ws_0036')

    await workspace.trigger('click')
    expect(wrapper.emitted('open-workspace')).toHaveLength(1)

    await router.push('/workspace/home')
    expect(workspace.attributes('aria-current')).toBe('page')
    expect(workspace.classes()).not.toContain('has-retained-workspace')
  })
})
