// @vitest-environment happy-dom

import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import type { CopilotStoredTurn, CopilotStreamEvent } from '@ecos-studio/shared'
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
    getHistory: vi
      .fn<(path?: string) => Promise<CopilotStoredTurn[]>>()
      .mockResolvedValue([]),
    clearHistory: vi.fn().mockResolvedValue(undefined),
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
  const chipViewer = { open: vi.fn().mockResolvedValue(undefined) }
  bridge.mockReturnValue({ copilot, chipViewer })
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
    chipViewer,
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

it('captures a viewport from the visual shortcut and opens the same step in Chip Viewer', async () => {
  const { store, wrapper, copilot, chipViewer, dispatch } = setup()
  store.open = true
  await flushPromises()
  await wrapper.findAll('.quick-actions button')[4]!.trigger('click')
  expect(copilot.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining('宏单元布局'),
      activeStep: 'route',
    }),
  )
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
  dispatch({ runId: 'run', type: 'turn.started', context })
  dispatch({
    runId: 'run',
    type: 'visual.capture',
    capture: {
      id: 'capture',
      step: 'route',
      outputPath: '/work/demo/view.png',
      width: 120,
      height: 80,
      byteLength: 8,
      dataUrl,
    },
  })
  await flushPromises()
  expect(wrapper.get('details.capture summary').text()).toMatch(/route.*120 × 80/)
  expect(wrapper.get('.capture img').attributes('src')).toBe(dataUrl)
  expect(wrapper.get('.capture-path').text()).toBe('/work/demo/view.png')
  await wrapper.get('details.capture button').trigger('click')
  expect(chipViewer.open).toHaveBeenCalledWith({
    projectPath: context.workspacePath,
    step: 'route',
    mode: 'view',
  })
  wrapper.unmount()
})

it('loads workspace history, exports Markdown tool findings and clears only the selected workspace', async () => {
  const { store, wrapper, copilot } = setup()
  const other = { ...context, workspacePath: '/work/other', workspaceId: 'other' }
  const turn: CopilotStoredTurn = {
    runId: 'one',
    prompt: 'Stored question',
    text: 'Stored analysis',
    context,
    actions: [],
    state: 'completed',
    captures: [],
    traces: [
      {
        call: {
          type: 'tool.call',
          runId: 'one',
          id: 'tool',
          name: 'ecc_report',
          source: 'ecc-mcp',
          args: {},
        },
        result: {
          type: 'tool.result',
          runId: 'one',
          id: 'tool',
          ok: true,
          durationMs: 2,
          result: 'WNS -0.2',
        },
      },
    ],
    candidates: [
      {
        candidateId: 'candidate',
        workspaceId: 'demo',
        summary: 'Lower density',
        diffPreview: { density: 0.5 },
        requiresConfirmation: true,
      },
    ],
  }
  copilot.getHistory
    .mockResolvedValueOnce([turn])
    .mockResolvedValueOnce([
      { ...turn, runId: 'two', context: other, prompt: 'Other workspace question' },
    ])
  store.open = true
  await flushPromises()
  expect(copilot.getHistory).toHaveBeenCalledWith(context.workspacePath)
  expect(wrapper.text()).toContain('Stored question')
  expect(wrapper.find('.candidate button').exists()).toBe(false)
  const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report')
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined)
  try {
    await wrapper.get('button[aria-label="导出诊断报告"]').trigger('click')
    const report = await (createUrl.mock.calls[0]![0] as Blob).text()
    expect(report).toContain('# EDA Copilot 诊断报告')
    expect(report).toContain('Stored analysis')
    expect(report).toContain('WNS -0.2')
    expect(report).toContain('"density": 0.5')
    expect((click.mock.instances[0] as HTMLAnchorElement | undefined)?.download).toBe(
      'copilot-diagnostic.md',
    )
    expect(wrapper.get('.notice').text()).toContain('已下载')
  } finally {
    click.mockRestore()
    createUrl.mockRestore()
  }
  const status = await copilot.getStatus()
  copilot.getStatus.mockResolvedValue({ ...status, activeContext: other })
  await wrapper.setProps({ workspacePath: other.workspacePath })
  await flushPromises()
  expect(wrapper.text()).not.toContain('Stored question')
  expect(wrapper.text()).toContain('Other workspace question')
  await wrapper.get('button[aria-label="清空对话"]').trigger('click')
  await flushPromises()
  expect(copilot.clearHistory).toHaveBeenCalledWith(other.workspacePath)
  expect(wrapper.text()).not.toContain('Other workspace question')
  expect(wrapper.get('.notice').text()).toContain('已清空')
  wrapper.unmount()
})
