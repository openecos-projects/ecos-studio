// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it } from 'vitest'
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
    await wrapper.get('[aria-label="Tapeout Area Estimate"]').trigger('click')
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
    expect(wrapper.emitted('open-workspace')).toHaveLength(1)
    expect(wrapper.emitted('open-doctor')).toHaveLength(1)
    expect(wrapper.emitted('open-shortcuts')).toHaveLength(1)
    await wrapper.setProps({ activeCount: 0, resourcesNeedAttention: false })
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
    expect(wrapper.find('.rail-warning').exists()).toBe(false)
  })
})
