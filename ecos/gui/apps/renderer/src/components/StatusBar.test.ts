// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useSweepQueueStore } from '@/stores/sweepQueueStore'
import StatusBar from './StatusBar.vue'

vi.mock('@/composables/useVersion', () => ({
  useVersion: () => ({ versions: { value: { gui: '1.2.3' } } }),
}))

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

  it('shows the version, live jobs, terminal and language controls', async () => {
    const pinia = createPinia()
    const background = useBackgroundOperationStore(pinia)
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
    expect(wrapper.find('[aria-label="Environment Doctor"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Local Storage"]').exists()).toBe(false)
    expect(wrapper.find('.status-preset, .ri-palette-line').exists()).toBe(false)
    expect(wrapper.get('.status-text').text()).toBe('ECOS Studio v1.2.3')
    await wrapper.get('.status-terminal-toggle').trigger('click')
    expect(wrapper.emitted('open-background-tasks')).toHaveLength(1)
    expect(wrapper.emitted('toggle-terminal')).toHaveLength(1)
    await wrapper.setProps({ terminalExpanded: true })
    expect(wrapper.get('.status-terminal-toggle').attributes('aria-pressed')).toBe('true')
    const language = wrapper.get('.status-locale-toggle')
    expect(language.get('.locale-active').text()).toBe('EN')
    await language.trigger('click')
    expect(language.get('.locale-active').text()).toBe('中文')
  })

  it('shows the retained workspace chip when activeWorkspaceLabel is provided and emits open-workspace', async () => {
    const pinia = createPinia()
    const wrapper = mount(StatusBar, {
      props: { activeWorkspaceLabel: 'gcd / ws_0036' },
      global: { plugins: [pinia, testRouter()] },
    })

    const workspaceChip = wrapper.get('.status-chip.status-workspace')
    expect(workspaceChip.text()).toContain('gcd / ws_0036')
    expect(workspaceChip.attributes('title')).toContain('gcd / ws_0036')
    await workspaceChip.trigger('click')
    expect(wrapper.emitted('open-workspace')).toHaveLength(1)

    await wrapper.setProps({ activeWorkspaceLabel: null })
    expect(wrapper.find('.status-workspace').exists()).toBe(false)
  })
})

it('round-trips the active locale without changing the workspace label', async () => {
  const wrapper = mount(StatusBar, {
    props: { activeWorkspaceLabel: 'Save' },
    global: { plugins: [createPinia(), testRouter()] },
  })
  const button = wrapper.get('.status-locale-toggle')
  for (const lang of ['zh-CN', 'en']) {
    await button.trigger('click')
    expect(document.documentElement.lang).toBe(lang)
    expect(localStorage.getItem('ecos-studio-locale')).toBe(lang)
    expect(wrapper.get('.status-workspace-label').text()).toBe('Save')
  }
})
