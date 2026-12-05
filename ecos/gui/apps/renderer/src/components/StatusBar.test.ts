// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useSweepQueueStore } from '@/stores/sweepQueueStore'
import { useThemeStore } from '@/stores/themeStore'
import StatusBar from './StatusBar.vue'

enableAutoUnmount(afterEach)
afterEach(() => {
  useI18n().setLocale('en')
})

function testRouter() {
  const component = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component },
      { path: '/projects', component },
    ],
  })
}

describe('StatusBar', () => {
  it('shows sweep progress only while work is outstanding and opens Projects', async () => {
    const pinia = createPinia()
    const router = testRouter()
    await router.push('/')
    const queue = useSweepQueueStore(pinia)
    const wrapper = mount(StatusBar, { global: { plugins: [pinia, router] } })
    expect(wrapper.find('.status-sweep').exists()).toBe(false)

    queue.progressTotal = 4
    queue.tasks = ['succeeded', 'running', 'pending', 'pending'].map((status, i) => ({
      status: status as 'succeeded' | 'running' | 'pending',
      projectRoot: '/demo',
      batchId: 'run',
      workspaceId: String(i),
      workspacePath: `/demo/${i}`,
      fromStep: 'placement',
    }))
    await nextTick()
    expect(wrapper.get('.status-sweep').text()).toBe('Sweep 1/4')
    await wrapper.get('.status-locale-toggle').trigger('click')
    expect(wrapper.get('.status-sweep').text()).toBe('扫描 1/4')
    await wrapper.get('.status-sweep').trigger('click')
    await vi.waitFor(() =>
      expect(router.currentRoute.value).toMatchObject({
        path: '/projects',
        query: { projectRoot: '/demo', sweepBatch: 'run' },
      }),
    )
    expect(wrapper.emitted('open-background-tasks')).toBeUndefined()
    queue.tasks.forEach((task) => {
      task.status = 'succeeded'
    })
    await nextTick()
    expect(wrapper.find('.status-sweep').exists()).toBe(false)
  })

  it('exposes environment, task and terminal controls and keeps the theme and locale in sync', async () => {
    const pinia = createPinia()
    const background = useBackgroundOperationStore(pinia)
    const theme = useThemeStore(pinia)
    const wrapper = mount(StatusBar, {
      props: { terminalExpanded: false },
      global: { plugins: [pinia, testRouter()] },
    })
    expect(wrapper.find('.shell-live-dot').exists()).toBe(false)
    background.operations = [
      {
        workspaceId: 'ws1',
        workspaceDirectory: '/work/demo',
        workspaceHandle: 'handle',
        operationId: 'op1',
        kind: 'flow',
        state: 'running',
        origin: 'cli',
        createdAt: 0,
        updatedAt: 0,
        currentStep: 'sta',
        currentTool: '',
        step: '',
        rerun: false,
        error: null,
        result: null,
      },
    ]
    await nextTick()
    expect(wrapper.find('.shell-live-dot').exists()).toBe(true)
    await wrapper.get('[title="Open Background Tasks"]').trigger('click')
    await wrapper.get('[aria-label="Environment Doctor"]').trigger('click')
    await wrapper.get('.status-terminal-toggle').trigger('click')
    expect(wrapper.emitted('open-background-tasks')).toHaveLength(1)
    expect(wrapper.emitted('open-doctor')).toHaveLength(1)
    expect(wrapper.emitted('toggle-terminal')).toHaveLength(1)
    await wrapper.setProps({ terminalExpanded: true })
    expect(wrapper.get('.status-terminal-toggle').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('.status-preset').text()).toBe('Graphite Dark')
    await wrapper.get('.status-preset').trigger('click')
    expect(theme.themePreset).toBe('quantum-indigo')
    expect(wrapper.get('.status-preset').text()).toBe('Midnight Slate')
    await wrapper.get('.status-locale-toggle').trigger('click')
    expect(wrapper.get('.status-preset').text()).toBe('极客深蓝')
  })
})
