// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useThemeStore } from '@/stores/themeStore'
import StatusBar from './StatusBar.vue'

enableAutoUnmount(afterEach)
afterEach(() => {
  useI18n().setLocale('en')
})

describe('StatusBar', () => {
  it('exposes environment, task and terminal controls and keeps the theme and locale in sync', async () => {
    const pinia = createPinia()
    const background = useBackgroundOperationStore(pinia)
    const theme = useThemeStore(pinia)
    const wrapper = mount(StatusBar, {
      props: { terminalExpanded: false },
      global: { plugins: [pinia] },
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
    expect(wrapper.get('.status-preset').text()).toBe('Obsidian Wafer')
    await wrapper.get('.status-preset').trigger('click')
    expect(theme.themePreset).toBe('quantum-indigo')
    expect(wrapper.get('.status-preset').text()).toBe('Quantum Nebula')
    await wrapper.get('.status-locale-toggle').trigger('click')
    expect(wrapper.get('.status-preset').text()).toBe('量子星云')
  })
})
