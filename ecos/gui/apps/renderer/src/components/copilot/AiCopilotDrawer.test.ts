// @vitest-environment happy-dom

import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import type { CopilotStreamEvent } from '@ecos-studio/shared'
import { describe, expect, it, vi } from 'vitest'
import { useCopilotStore } from '@/stores/copilotStore'
import AiCopilotDrawer from './AiCopilotDrawer.vue'

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: bridge }))

const context = {
  workspacePath: '/work/demo',
  workspaceId: 'demo',
  projectRoot: '/work',
  projectId: 'work',
}

function setup() {
  let listener: ((payload: CopilotStreamEvent) => void) | undefined
  const copilot = {
    getStatus: vi.fn(async () => ({
      config: {
        mode: 'byok',
        policy: 'workspace-write',
        model: 'model',
        byokProvider: 'openai-compatible',
        baseUrl: 'https://example.test/v1',
        localCliTool: 'claude',
        hasApiKey: true,
        encryptionAvailable: true,
      },
      eccMcp: { mcpSupported: true },
      localClis: {
        claude: { availability: 'ready' },
        codex: { availability: 'missing' },
      },
      activeContext: context,
      activeRunId: null,
    })),
    sendMessage: vi.fn().mockResolvedValue({ runId: 'run' }),
    abort: vi.fn(),
    saveConfig: vi.fn().mockImplementation(async (config) => ({
      ...config,
      hasApiKey: true,
      encryptionAvailable: true,
    })),
    onEvent: vi.fn((callback) => {
      listener = callback
      return () => undefined
    }),
  }
  bridge.mockReturnValue({ copilot })
  const pinia = createPinia()
  const store = useCopilotStore(pinia)
  const wrapper = mount(AiCopilotDrawer, {
    global: { plugins: [pinia] },
    props: { workspacePath: context.workspacePath, activeStep: 'route' },
  })
  return {
    store,
    wrapper,
    copilot,
    dispatch: (event: CopilotStreamEvent) => listener?.(event),
  }
}

describe('EDA Copilot drawer', () => {
  it('opens on demand, sends quick actions, streams sanitized Markdown, and stops', async () => {
    const { store, wrapper, copilot, dispatch } = setup()
    expect(wrapper.find('aside').exists()).toBe(false)
    store.open = true
    await flushPromises()
    expect(wrapper.get('aside').text()).toContain('route')
    await wrapper.findAll('.quick-actions button')[0]!.trigger('click')
    expect(copilot.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        activeStep: 'route',
        prompt: expect.stringContaining('诊断'),
      }),
    )
    dispatch({
      runId: 'run',
      type: 'text.delta',
      text: '**Report** <img src=x onerror=alert(1)> ![pixel](https://example.test/pixel.png)',
    })
    await flushPromises()
    expect(wrapper.get('.markdown strong').text()).toBe('Report')
    expect(wrapper.find('.markdown img').exists()).toBe(false)
    await wrapper.get('.composer-actions button').trigger('click')
    expect(copilot.abort).toHaveBeenCalledWith('run')
    wrapper.unmount()
  })

  it('offers a blank write-only API key field and saves a new key', async () => {
    const { store, wrapper, copilot } = setup()
    store.open = true
    await flushPromises()
    await wrapper.get('button[aria-label="Copilot 设置"]').trigger('click')
    const field = wrapper.get('input[type="password"]')
    expect((field.element as HTMLInputElement).value).toBe('')
    await field.setValue('new-secret-key')
    await wrapper.get('form.config').trigger('submit')
    await flushPromises()
    expect(copilot.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'new-secret-key' }),
    )
    expect((field.element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })

  it('requires a separate explicit candidate confirmation in the drawer', async () => {
    const { store, wrapper, copilot, dispatch } = setup()
    store.open = true
    await flushPromises()
    await store.sendMessage('Preview')
    dispatch({
      runId: 'run',
      type: 'candidate.summary',
      candidate: {
        workspaceId: 'demo',
        candidateId: 'cand',
        diffPreview: { density: 0.5 },
        requiresConfirmation: true,
        summary: 'Preview',
      },
    })
    dispatch({ runId: 'run', type: 'turn.completed' })
    await flushPromises()
    await wrapper.get('.candidate button').trigger('click')
    expect(copilot.sendMessage).toHaveBeenCalledOnce()
    await wrapper.get('.confirmation button').trigger('click')
    expect(copilot.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        confirmedCandidateAdopt: expect.objectContaining({ candidateId: 'cand' }),
      }),
    )
    wrapper.unmount()
  })
})
