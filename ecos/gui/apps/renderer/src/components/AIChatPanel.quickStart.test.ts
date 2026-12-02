// @vitest-environment happy-dom

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  DesktopAgentEvent,
  DesktopApi,
  EccRuntimeOperation,
} from '@ecos-studio/shared'
import AIChatPanel from './AIChatPanel.vue'
import { getAgentSessionUi, removeAgentSessionUi } from './agentSessionUi'
import { useAgentShellStore } from '@/stores/agentShellStore'
import { useMessageStore } from '@/stores/messageStore'
import { quickStartRunnerKey, type QuickStartRunner } from '@/composables/quickStartUi'
import {
  runQuickStartFlow,
  type QuickStartFlowResult,
} from '@/composables/quickStartFlow'
import { useAskAgent, workspaceAskAgentAvailable } from '@/composables/useAskAgent'
import { defineComponent, h, ref } from 'vue'
import { agentWorkspaceSetupKey } from '@/composables/agentWorkspaceSetup'

vi.mock('@/composables/useWorkspace', async () => {
  const { ref } = await import('vue')
  return {
    useWorkspace: () => ({
      currentProject: ref(null),
      workspaceSession: ref({ workspaceId: 'workspace-handle' }),
      runtimeEvents: ref([]),
      backendRuntimeEvents: ref([]),
      openProject: vi.fn(),
      invalidateWorkspaceResources: vi.fn(),
      waitForRuntimeOperation: vi.fn(),
    }),
  }
})
vi.mock('@/composables/useWorkspaceLifecycle', () => ({
  useWorkspaceLifecycle: () => ({}),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ runAllFlow: vi.fn() }),
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function guide(completed = false): DesktopAgentEvent {
  return {
    providerId: 'ecos_agent',
    sessionId: 'owner',
    messageId: completed ? 'completed-message' : 'home-message',
    type: 'interaction',
    interaction: {
      schema_version: 'flow-agent.interaction_request.v1',
      requestId: completed ? 'completed-request' : 'home-request',
      kind: 'choice',
      purpose: 'execution',
      status: 'pending',
      title: completed ? 'The GCD example flow completed. What next?' : 'Get started',
      interaction: {
        kind: 'choice',
        variant: 'buttons',
        options: completed
          ? [
              { id: 'optimize_current', label: 'Optimize the current design' },
              { id: 'manual_rerun', label: 'Configure parameters and rerun stages' },
              { id: 'create_flow', label: 'Run your own RTL-to-GDS flow' },
            ]
          : [{ id: 'quick_start', label: 'Quick Start: run the GCD example' }],
      },
    },
  }
}

const wrappers: VueWrapper[] = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  removeAgentSessionUi('owner')
  removeAgentSessionUi('other')
  delete window.ecosDesktop
})

async function setup(
  options: {
    activeOptimization?: boolean
    diagnosticOnly?: boolean
    retryableStop?: boolean
  } = {},
) {
  const pinia = createPinia()
  const shell = useAgentShellStore(pinia)
  const messages = useMessageStore(pinia)
  shell.createTab({ mode: 'home' }, { id: 'owner' })
  shell.createTab({ mode: 'home' }, { id: 'other', activate: false })
  shell.markTabStarted('owner')
  shell.markTabStarted('other')
  messages.setActiveSessionId('owner')
  messages.addMessage('Run Quick Start')
  messages.upsertAgentEvent(guide())
  const answer = deferred<{ canUndo: boolean }>()
  const flow = deferred<QuickStartFlowResult>()
  const listeners = new Set<(event: DesktopAgentEvent) => void>()
  const sendMessage = vi.fn(async () => {
    for (const listener of listeners) {
      listener({
        providerId: 'ecos_agent',
        sessionId: 'owner',
        messageId: 'workspace-welcome',
        type: 'message',
        text: 'ECOS Agent is bound to the open workspace. Project: /runs/gcd.',
      })
    }
    for (const listener of listeners) listener(guide(true))
    return { sessionId: 'owner' }
  })
  const answerInteraction = vi.fn(() => answer.promise)
  const interrupt = vi.fn(async () => ({}))
  window.ecosDesktop = {
    agent: {
      onEvent: (listener: (event: DesktopAgentEvent) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getModelSettings: async () => ({
        model: 'test',
        displayName: 'Test',
        reasoningEffort: 'medium',
        models: [],
      }),
      answerInteraction,
      sendMessage,
      interrupt,
      optimizationProjection: vi.fn(async () => ({
        episodes: options.activeOptimization
          ? [
              {
                agentSessionId: 'owner',
                episodeId: 'episode-1',
                inFlightCount: 1,
                optimization: {
                  episode_id: 'episode-1',
                  schema_version: 'ecos.optimization_status.v2',
                  state: 'running',
                  workspace: '/runs/gcd',
                },
                parentWorkspaceDirectory: '/runs/gcd',
                parentWorkspaceId: 'workspace-handle',
                parentWorkspaceRevision: 1,
                providerId: 'ecos_agent',
                startedAt: 1,
                state: 'running',
                turnCount: 1,
                updatedAt: 2,
              },
            ]
          : [],
        generation: 1,
      })),
      onOptimizationProjectionInvalidated: vi.fn(() => () => undefined),
      controlOptimizationEpisode: vi.fn(async () => undefined),
    },
  } as unknown as DesktopApi
  const requestStop = vi.fn(async () => {})
  const runner = vi.fn<QuickStartRunner>(
    async (_event, _signal, narrate, registerStop) => {
      narrate?.('Running CTS: build the clock distribution network.')
      if (options.retryableStop) registerStop?.(requestStop)
      return flow.promise
    },
  )
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()
  const mountPanel = (mode: 'home' | 'workspace' = 'home') => {
    const wrapper = mount(AIChatPanel, {
      attachTo: options.diagnosticOnly ? document.body : undefined,
      props: { shell: mode },
      global: {
        plugins: [pinia, router],
        provide: { [quickStartRunnerKey]: runner, [agentWorkspaceSetupKey]: vi.fn() },
        stubs: {
          MessageItem: true,
          AgentModelSettingsMenu: true,
          AgentActivityStream: true,
          AgentSessionContractPanels: true,
          AgentCodexSetupCard: true,
          Dialog: {
            props: ['visible'],
            template: '<div v-if="visible" class="dialog-stub"><slot /></div>',
          },
        },
      },
    })
    wrappers.push(wrapper)
    return wrapper
  }
  const wrapper = mountPanel()
  await flushPromises()
  if (!options.activeOptimization && !options.diagnosticOnly) {
    await wrapper.get('.interaction-card__option').trigger('click')
    expect(answerInteraction).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'owner',
        optionId: 'quick_start',
        requestId: 'home-request',
      }),
    )
  }
  return {
    wrapper,
    mountPanel,
    shell,
    messages,
    runner,
    answer,
    flow,
    interrupt,
    requestStop,
    sendMessage,
  }
}

it('focuses a diagnostic draft without discarding or sending the existing composer text', async () => {
  const state = await setup({ diagnosticOnly: true })
  const input = state.wrapper.get<HTMLTextAreaElement>('textarea.composer-input')
  await input.setValue('My draft')
  state.wrapper.vm.$.appContext.app.runWithContext(() => {
    useAskAgent().askAgent({ prompt: 'Diagnose placement\nStep: Placement' })
  })
  await flushPromises()
  expect(input.element.value).toBe('My draft\n\nDiagnose placement\nStep: Placement')
  expect(document.activeElement).toBe(input.element)
  expect(state.sendMessage).not.toHaveBeenCalled()
})

it('defers a delayed Quick Start answer until its owner is active and keeps that owner across remounts', async () => {
  const state = await setup()
  await state.wrapper.findAll('[role="tab"]')[1]!.trigger('click')
  state.answer.resolve({ canUndo: false })
  await flushPromises()
  expect(state.runner).not.toHaveBeenCalled()
  expect(getAgentSessionUi('owner').isRequestPending).toBe(false)
  expect(getAgentSessionUi('owner').pendingGuiAction?.type).toBe('quick_start')
  await state.wrapper.findAll('[role="tab"]')[0]!.trigger('click')
  await flushPromises()
  expect(state.runner).toHaveBeenCalledOnce()
  state.wrapper.unmount()
  const remounted = state.mountPanel('workspace')
  await flushPromises()
  expect(remounted.get('.quick-start-stop').text()).toBe('Stop Quick Start')
  await remounted.findAll('[role="tab"]')[1]!.trigger('click')
  state.flow.resolve({
    workspacePath: '/runs/gcd',
    operationId: 'flow-owner',
    state: 'succeeded',
  })
  await flushPromises()
  expect(state.sendMessage).toHaveBeenCalledWith({
    directory: '/runs/gcd',
    providerId: 'ecos_agent',
    sessionId: 'owner',
    message: 'quick_start_result:{"workspace":"/runs/gcd","operation_id":"flow-owner"}',
  })
  expect(getAgentSessionUi('other').isQuickStartRunning).toBe(false)
  expect(state.shell.tabs.find((tab) => tab.id === 'owner')).toMatchObject({
    mode: 'workspace',
    workspacePath: '/runs/gcd',
  })
  expect(state.messages.messagesBySessionId.other ?? []).toEqual([])
  expect(
    state.messages.messagesBySessionId.owner?.some((message) =>
      message.content.startsWith('ECOS Agent is bound to the open workspace.'),
    ),
  ).toBe(false)
  await remounted.findAll('[role="tab"]')[0]!.trigger('click')
  expect(remounted.get('.interaction-dock').attributes('open')).toBeDefined()
  expect(remounted.text()).toContain('Optimize the current design')
})

it('does not launch Quick Start when its owner closes before the answer returns', async () => {
  const state = await setup()
  await state.wrapper.findAll('[aria-label="Close chat"]')[0]!.trigger('click')
  await flushPromises()
  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['other'])
  state.answer.resolve({ canUndo: false })
  await flushPromises()
  expect(state.runner).not.toHaveBeenCalled()
  expect(state.sendMessage).not.toHaveBeenCalled()
  expect(getAgentSessionUi('other').isRequestPending).toBe(false)
})

it('keeps an active Optimization Episode running when its Agent tab is closed', async () => {
  const state = await setup({ activeOptimization: true })
  const ownerMessages = state.messages.messagesBySessionId.owner

  await state.wrapper.findAll('[aria-label="Close chat"]')[0]!.trigger('click')
  await flushPromises()

  expect(state.wrapper.get('.agent-close-dialog').text()).toContain('Keep Running')
  expect(state.wrapper.get('.agent-close-dialog').text()).toContain('Stop and Close')
  expect(state.wrapper.get('.agent-close-dialog').text()).toContain('Cancel')
  expect(state.interrupt).not.toHaveBeenCalled()

  await state.wrapper.get('.agent-close-keep').trigger('click')
  await flushPromises()

  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['other'])
  expect(state.messages.messagesBySessionId.owner).toBe(ownerMessages)
  expect(state.interrupt).not.toHaveBeenCalled()
})

it.each(['workspace', 'home'] as const)(
  'inserts diagnostic prompts into the matching workspace tab in the %s panel',
  async (panelMode) => {
    const state = await setup({ diagnosticOnly: true })
    state.wrapper.unmount()
    state.shell.bindTabToWorkspace('owner', '/work/a/')
    state.shell.bindTabToWorkspace('other', '/work/b')
    state.shell.activateTab('other')
    getAgentSessionUi('owner').inputValue = 'Workspace A draft'
    getAgentSessionUi('other').inputValue = 'Workspace B draft'
    const panel = state.mountPanel(panelMode)
    await flushPromises()
    const input = panel.get<HTMLTextAreaElement>('textarea.composer-input')
    expect(input.element.value).toBe('Workspace B draft')

    let askAgent!: ReturnType<typeof useAskAgent>['askAgent']
    const caller = mount(
      defineComponent({
        setup() {
          askAgent = useAskAgent().askAgent
          return () => h('div')
        },
      }),
      {
        global: {
          provide: { [workspaceAskAgentAvailable]: ref(panelMode === 'workspace') },
        },
      },
    )
    wrappers.push(caller)
    askAgent({ prompt: 'DRC diagnostic', workspacePath: '/work/a' })
    askAgent({ prompt: 'Timing diagnostic', workspacePath: '/work/a' })
    await flushPromises()
    expect(state.shell.activeTabId).toBe('owner')
    expect(input.element.value).toBe(
      'Workspace A draft\n\nDRC diagnostic\n\nTiming diagnostic',
    )
    await panel.findAll('[role="tab"]')[1]!.trigger('click')
    expect(input.element.value).toBe('Workspace B draft')
  },
)

it('keeps the Quick Start tab open until the workflow reaches a terminal state', async () => {
  const state = await setup()
  state.answer.resolve({ canUndo: false })
  await flushPromises()
  const signal = state.runner.mock.calls[0]?.[1]
  expect(signal?.aborted).toBe(false)
  const close = () =>
    state.wrapper.findAll('[aria-label="Close chat"]')[0]!.trigger('click')
  await close()
  const button = (label: string) =>
    state.wrapper
      .get('.dialog-stub')
      .findAll('button')
      .find((item) => item.text() === label)!
  await button('Cancel').trigger('click')
  expect(signal?.aborted).toBe(false)
  expect(state.shell.tabs.map((tab) => tab.id)).toContain('owner')
  await close()
  state.interrupt.mockImplementationOnce(async () => {
    expect(signal?.aborted).toBe(true)
    expect(state.shell.tabs.map((tab) => tab.id)).toContain('owner')
    return {}
  })
  await button('Stop Quick Start & Close').trigger('click')
  await flushPromises()
  expect(signal?.aborted).toBe(true)
  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['owner', 'other'])
  expect(state.wrapper.get('.quick-start-stop').attributes('disabled')).toBeDefined()
  expect(state.wrapper.get('.quick-start-stop').text()).toContain('Stopping Quick Start')
  expect(state.interrupt).not.toHaveBeenCalled()
  state.flow.resolve({
    workspacePath: '/runs/gcd',
    operationId: 'flow-owner',
    state: 'cancelled',
  })
  await flushPromises()
  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['other'])
  expect(state.sendMessage).not.toHaveBeenCalled()
})

it('keeps the owner tab and lets Stop be retried when ECC rejects cancellation', async () => {
  const state = await setup({ retryableStop: true })
  state.answer.resolve({ canUndo: false })
  await flushPromises()
  state.requestStop.mockRejectedValueOnce(new Error('ECC cancellation rejected'))
  await state.wrapper.findAll('[aria-label="Close chat"]')[0]!.trigger('click')
  await state.wrapper
    .get('.dialog-stub')
    .findAll('button')
    .find((button) => button.text() === 'Stop Quick Start & Close')!
    .trigger('click')
  await flushPromises()

  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['owner', 'other'])
  expect(state.wrapper.get('.quick-start-progress [role="alert"]').text()).toContain(
    'ECC cancellation rejected',
  )
  const stop = state.wrapper.get('.quick-start-stop')
  expect(stop.text()).toBe('Stop Quick Start')
  expect(stop.attributes('disabled')).toBeUndefined()
  await stop.trigger('click')
  expect(state.requestStop).toHaveBeenCalledTimes(2)
  expect(stop.attributes('disabled')).toBeDefined()

  state.flow.resolve({
    workspacePath: '/runs/gcd',
    operationId: 'flow-owner',
    state: 'cancelled',
  })
  await flushPromises()
  expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['owner', 'other'])
  expect(state.wrapper.find('.quick-start-stop').exists()).toBe(false)
})

it.each(['rejected', 'nonterminal'])(
  'guards Quick Start tab closure and retries Stop after a %s ECC wait',
  async (initialWait) => {
    const state = await setup()
    const request = { workspaceHandle: 'handle-owner', operationId: 'flow-owner' }
    const operation: EccRuntimeOperation = {
      createdAt: 0,
      currentStep: 'Synthesis',
      currentTool: 'ecc',
      error: null,
      kind: 'flow',
      operationId: request.operationId,
      origin: 'gui',
      rerun: false,
      result: null,
      state: 'running',
      step: '',
      updatedAt: 0,
      workspaceId: 'workspace-owner',
    }
    const waitForOperation = vi.fn<() => Promise<EccRuntimeOperation>>()
    if (initialWait === 'rejected')
      waitForOperation.mockRejectedValueOnce(new Error('ECC wait failed'))
    else waitForOperation.mockResolvedValueOnce(operation)
    const terminal = deferred<EccRuntimeOperation>()
    waitForOperation
      .mockResolvedValueOnce(operation)
      .mockReturnValueOnce(terminal.promise)
    const execute = vi.fn(async () => ({
      accepted: true,
      operationId: request.operationId,
    }))
    const api = Object.assign(window.ecosDesktop!, {
      ecc: { runtime: { waitForOperation } },
      productCommands: { execute },
      runtime: { events: { onEvent: () => () => undefined } },
    })
    state.runner.mockImplementation(async (_event, signal, narrate, registerStop) => {
      try {
        return await runQuickStartFlow({
          api,
          workspaceHandle: request.workspaceHandle,
          workspacePath: '/runs/gcd',
          start: async () => operation,
          onStarted: async () => undefined,
          narrate: narrate ?? (() => undefined),
          signal,
          registerStop,
        })
      } catch (error) {
        throw Object.assign(new Error('Quick Start step run-flow failed'), {
          cause: error,
        })
      }
    })
    state.answer.resolve({ canUndo: false })
    await flushPromises()

    const stop = () => state.wrapper.get('.quick-start-stop')
    const close = () =>
      state.wrapper.findAll('[aria-label="Close chat"]')[0]!.trigger('click')
    const confirmClose = () =>
      state.wrapper
        .get('.dialog-stub')
        .findAll('button')
        .find((button) => button.text() === 'Stop Quick Start & Close')!
        .trigger('click')
    expect(stop().text()).toBe('Stop Quick Start')
    await close()
    await confirmClose()
    await flushPromises()
    expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['owner', 'other'])
    expect(stop().attributes('disabled')).toBeUndefined()

    await stop().trigger('click')
    await flushPromises()
    expect(stop().attributes('disabled')).toBeDefined()
    expect(execute.mock.calls).toEqual(
      Array(2).fill([
        {
          command: 'workspace.cancel',
          payload: request,
        },
      ]),
    )
    expect(waitForOperation.mock.calls).toEqual(Array(3).fill([request]))
    terminal.resolve({ ...operation, state: 'cancelled' })
    await flushPromises()
    expect(state.wrapper.find('.quick-start-stop').exists()).toBe(false)
    expect(getAgentSessionUi('owner').unsettledQuickStartOperation).toBeUndefined()
    await close()
    await flushPromises()
    expect(state.shell.tabs.map((tab) => tab.id)).toEqual(['other'])
  },
)

it('makes Stop retryable if ECC accepts cancellation but keeps running', async () => {
  const state = await setup({ retryableStop: true })
  state.answer.resolve({ canUndo: false })
  await flushPromises()

  vi.useFakeTimers()
  try {
    const stop = state.wrapper.get('.quick-start-stop')
    await stop.trigger('click')
    expect(stop.attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(state.shell.tabs.map((tab) => tab.id)).toContain('owner')
    expect(stop.attributes('disabled')).toBeUndefined()
    expect(state.wrapper.get('.quick-start-progress [role="alert"]').text()).toContain(
      'Try Stop Quick Start again',
    )

    await stop.trigger('click')
    expect(state.requestStop).toHaveBeenCalledTimes(2)
    state.flow.resolve({
      workspacePath: '/runs/gcd',
      operationId: 'flow-owner',
      state: 'cancelled',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.wrapper.find('.quick-start-stop').exists()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
