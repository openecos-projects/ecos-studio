// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { expect, it } from 'vitest'
import LeftSidebar from './LeftSidebar.vue'

it('routes Metrics and stage shortcuts to inline workbench tabs', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/workspace/home', component: { template: '<div />' } }],
  })
  await router.push(
    '/workspace/home?projectRoot=/work/project&workspaceId=current&insight=db-trends',
  )
  const wrapper = mount(LeftSidebar, { global: { plugins: [router] } })
  try {
    expect(wrapper.get('[aria-current="page"]').text()).toBe('Step & DB Trends')
    await router.push({ query: { ...router.currentRoute.value.query, insight: 'emir' } })
    expect(wrapper.get('[aria-current="page"]').text()).toBe('Power')
    await wrapper
      .findAll('a')
      .find((link) => link.text() === 'Metrics')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      projectRoot: '/work/project',
      workspaceId: 'current',
      tab: 'analysis',
      analysisTab: 'overview',
    })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    await wrapper
      .findAll('a')
      .find((link) => link.text() === 'Signoff')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      projectRoot: '/work/project',
      workspaceId: 'current',
      tab: 'signoff',
    })
  } finally {
    wrapper.unmount()
  }
})
