// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { expect, it } from 'vitest'
import { useAgentShellStore } from '@/stores/agentShellStore'
import { useAskAgent, workspaceAskAgentAvailable } from './useAskAgent'

it('queues diagnostics for their workspace tab and consumes each queue only once', () => {
  const pinia = createPinia()
  const shell = useAgentShellStore(pinia)
  const available = ref(true)
  let bridge!: ReturnType<typeof useAskAgent>
  const wrapper = mount(
    defineComponent({
      setup() {
        bridge = useAskAgent()
        return () => h('div')
      },
    }),
    {
      global: {
        plugins: [pinia],
        provide: { [workspaceAskAgentAvailable as symbol]: available },
      },
    },
  )

  const other = shell.createTab({ mode: 'workspace', workspacePath: '/work/b' })
  bridge.askAgent({ prompt: 'Diagnose congestion', workspacePath: '/work/a/' })
  const target = shell.activeTab!
  expect(shell.workspaceAgentOpen).toBe(true)
  expect(target.workspacePath).toBe('/work/a')
  expect(target.id).not.toBe(other.id)

  shell.activateTab(other.id)
  bridge.askAgent({ prompt: 'Diagnose timing', workspacePath: '/work/a' })
  expect(shell.activeTabId).toBe(target.id)
  expect(shell.tabs).toHaveLength(2)
  expect(shell.takeAskAgentRequests(other.id)).toEqual([])
  expect(shell.takeAskAgentRequests(target.id)).toEqual([
    {
      id: expect.any(String),
      targetSessionId: target.id,
      targetWorkspacePath: '/work/a',
      prompt: 'Diagnose congestion',
    },
    {
      id: expect.any(String),
      targetSessionId: target.id,
      targetWorkspacePath: '/work/a',
      prompt: 'Diagnose timing',
    },
  ])
  expect(shell.takeAskAgentRequests(target.id)).toEqual([])

  available.value = false
  const home = shell.createTab({ mode: 'home' })
  bridge.askAgent({ prompt: 'Diagnose from Workspace A', workspacePath: '/work/a/' })
  expect(shell.homeAgentOpen).toBe(true)
  expect(shell.activeTab).toMatchObject({
    id: target.id,
    mode: 'workspace',
    workspacePath: '/work/a',
  })
  bridge.askAgent({ prompt: 'Diagnose from Workspace B', workspacePath: '/work/b' })
  expect(shell.activeTab).toMatchObject({
    id: other.id,
    mode: 'workspace',
    workspacePath: '/work/b',
  })
  expect(shell.takeAskAgentRequests(home.id)).toEqual([])
  expect(shell.takeAskAgentRequests(target.id)).toEqual([
    expect.objectContaining({
      targetWorkspacePath: '/work/a',
      prompt: 'Diagnose from Workspace A',
    }),
  ])
  expect(shell.takeAskAgentRequests(other.id)).toEqual([
    expect.objectContaining({
      targetWorkspacePath: '/work/b',
      prompt: 'Diagnose from Workspace B',
    }),
  ])
  wrapper.unmount()
})
