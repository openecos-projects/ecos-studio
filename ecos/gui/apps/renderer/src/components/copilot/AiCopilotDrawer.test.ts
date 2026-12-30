// @vitest-environment happy-dom
import { useI18n } from '@/i18n'

import { mount, flushPromises } from '@vue/test-utils'
import { routerKey } from 'vue-router'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useEcosupStore } from '@/stores/ecosupStore'
import { createPinia } from 'pinia'
import type {
  CopilotStoredTurn,
  CopilotStreamEvent,
  CopilotSweepComparison,
} from '@ecos-studio/shared'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { useCopilotStore } from '@/stores/copilotStore'
import AiCopilotDrawer from './AiCopilotDrawer.vue'
import { useConnectionCheck } from './copilotConnection'

const { fetchTools } = vi.hoisted(() => ({ fetchTools: vi.fn() }))
vi.mock('@/stores/pluginStore', () => ({ usePluginStore: () => ({ fetchTools }) }))

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: bridge }))

const context = {
  workspacePath: '/work/demo',
  workspaceId: 'demo',
  projectRoot: '/work',
  projectId: 'work',
}

const metrics = {
  wnsNs: -0.2,
  tnsNs: -2,
  coreAreaUm2: 1150,
  utilization: 0.55,
  drcCount: 0,
  lvsClean: true,
  wirelengthUm: 6700,
}
const comparison: CopilotSweepComparison = {
  baselineWorkspaceId: 'demo',
  baseline: { workspaceId: 'demo', status: 'succeeded', metrics },
  objectives: ['wns', 'area'],
  candidates: [
    {
      workspaceId: 'cand1',
      status: 'succeeded',
      metrics: { ...metrics, wnsNs: 0.03 },
      deltas: { wnsNs: 0.23 },
      paramDiffs: [{ param: 'density', baseline: '0.55', candidate: '0.5|low' }],
      paretoOptimal: true,
      dominatedBy: [],
    },
  ],
  paretoFrontier: ['cand1'],
  recommendedCandidateId: 'cand1',
  rationale: 'Timing closed.',
  adoptRequiresConfirmation: true,
}

function setup() {
  let listener: ((payload: CopilotStreamEvent) => void) | undefined
  let selectedThreadId = 'default'
  const threads = [
    { id: 'default', title: '默认' },
    { id: 'second', title: '第二个' },
  ]
  const copilot = {
    listThreads: vi.fn(async () => [...threads]),
    selectThread: vi.fn(async (id: string) => {
      selectedThreadId = id
    }),
    createThread: vi.fn(async (title: string) => {
      threads.push({ id: 'third', title })
      selectedThreadId = 'third'
    }),
    deleteThread: vi.fn(async () => {
      threads.pop()
      selectedThreadId = 'default'
    }),
    confirmProjectConfigProposal: vi.fn(),
    confirmTuningLaunchProposal: vi.fn(),
    focusLayoutTarget: vi.fn(),
    dismissProposal: vi.fn(),
    getStatus: vi.fn(async () => ({
      selectedThreadId,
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
      eccMcp: {
        availability: 'ready',
        prerequisitesReady: true,
        mcpSupported: true,
        missingPrerequisites: [] as string[],
      },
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
  const push = vi.fn()
  const wrapper = mount(AiCopilotDrawer, {
    global: {
      plugins: [pinia],
      provide: {
        [routerKey as symbol]: {
          push,
          currentRoute: { value: { path: '/workspace/route', query: {} } },
        },
      },
    },
    props: { workspacePath: context.workspacePath, activeStep: 'route' },
  })
  return {
    store,
    wrapper,
    copilot,
    chipViewer,
    push,
    pinia,
    noticeAction: (label: string) => {
      const button = wrapper
        .findAll('.readiness-notice button')
        .find((b) => b.text() === label)
      if (!button) throw Error('Missing readiness action ' + label)
      return button
    },
    dispatch: (event: CopilotStreamEvent) => listener?.(event),
  }
}

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

describe('EDA Copilot drawer', () => {
  it('prevents submissions and rechecks after guided setup', async () => {
    const { store, wrapper, copilot } = setup()
    const status = await copilot.getStatus()
    copilot.getStatus.mockResolvedValueOnce({
      ...status,
      eccMcp: {
        availability: 'missing_cli',
        mcpSupported: false,
        prerequisitesReady: false,
        missingPrerequisites: ['ecos-agent', 'ecc-fe'],
      },
    })
    const run = vi.fn().mockResolvedValue({ available: true })
    bridge.mockReturnValue({ copilot, ecosup: { run, onProgress: () => vi.fn() } })
    store.open = true
    await flushPromises()
    store.draft = 'Review'
    await wrapper.get('.composer').trigger('submit')
    expect(copilot.sendMessage).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('ecos-agent、ecc-fe')
    useI18n().setLocale('en')
    await flushPromises()
    expect(wrapper.text()).toContain('Missing local components (ecos-agent, ecc-fe).')
    await wrapper.get('.install').trigger('click')
    await flushPromises()
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'install', withAgent: true })
    expect(fetchTools).toHaveBeenCalledOnce()
    expect(wrapper.find('.agent-setup').exists()).toBe(false)
    expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('opens on demand, sends quick actions, streams sanitized Markdown, and stops', async () => {
    const { store, wrapper, copilot, dispatch } = setup()
    expect(wrapper.find('aside').exists()).toBe(false)
    store.open = true
    await flushPromises()
    expect(wrapper.get('aside').text()).toContain('route')
    await wrapper.get('[aria-label="快捷提问"] button').trigger('click')
    expect(copilot.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        activeStep: 'route',
        prompt: '检查代码和配置能不能直接跑',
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

  it('localizes a streamed service notice without translating the response or history', async () => {
    const { store, wrapper, dispatch } = setup()
    store.open = true
    await flushPromises()
    await wrapper.get('[aria-label="快捷提问"] button').trigger('click')
    const text = '当前模型未开启工具调用，已切换为纯对话诊断。\n\n**保存**\n\n    取消'
    dispatch({ runId: 'run', type: 'text.delta', text })
    await flushPromises()
    const original = wrapper.get('.markdown').html()
    useI18n().setLocale('en')
    await flushPromises()
    expect(wrapper.get('.markdown').text()).toContain('Switched to chat-only diagnosis')
    expect(wrapper.get('.markdown strong').text()).toBe('保存')
    expect(wrapper.get('.markdown code').text()).toBe('取消')
    expect(store.turns[0].text).toBe(text)
    useI18n().setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('.markdown').html()).toBe(original)
    wrapper.unmount()
  })

  it('opens with an editable diagnostic draft and waits for explicit Send', async () => {
    const { store, wrapper, copilot } = setup()
    const prompt = 'Please diagnose the RTL review finding in rtl/mux.sv:12.'
    store.openWithPrompt(prompt)
    await flushPromises()
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea')
    expect(textarea.element.value).toBe(prompt)
    expect(copilot.sendMessage).not.toHaveBeenCalled()

    const edited = `${prompt} Check the reset path too.`
    await textarea.setValue(edited)
    await wrapper.get('.composer').trigger('submit')
    expect(copilot.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: edited, activeStep: 'route' }),
    )
    expect(textarea.element.value).toBe('')
    store.openWithPrompt(prompt)
    await wrapper.setProps({ workspacePath: '/work/other' })
    expect(store.draft).toBe('')
    wrapper.unmount()
  })

  it.each(['button[aria-label="Copilot 设置"]', 'button.model-pill'])(
    'opens separate settings from %s and keeps the conversation list visible',
    async (selector) => {
      const { store, wrapper } = setup()
      const openSettings = vi.spyOn(store, 'openSettings')
      store.open = true
      await flushPromises()
      expect(store.showConfig).toBe(false)
      await wrapper.get(selector).trigger('click')
      expect(openSettings).toHaveBeenCalledOnce()
      expect(store.showConfig).toBe(true)
      expect(wrapper.find('form.config').exists()).toBe(false)
      expect(wrapper.get('.threads').isVisible()).toBe(true)
      expect(wrapper.get('.threads select').text()).toContain('第二个')
      store.draft = 'Keep this draft'
      await flushPromises()
      expect(store.showConfig).toBe(true)
      store.open = false
      await flushPromises()
      expect(wrapper.find('aside').exists()).toBe(false)
      expect(store.showConfig).toBe(true)
      wrapper.unmount()
    },
  )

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

it('renders a completed sweep tool trace and previews adoption before offering confirmation', async () => {
  const { store, wrapper, copilot, dispatch } = setup()
  store.open = true
  await flushPromises()
  await wrapper.findAll('.modes button')[1]!.trigger('click')
  await flushPromises()
  await wrapper.get('button[aria-label^="多候选 Sweep"]').trigger('click')
  expect(store.draft).toContain('Pareto')
  expect(copilot.sendMessage).not.toHaveBeenCalled()
  await wrapper.get('.composer').trigger('submit')
  await flushPromises()
  expect(copilot.sendMessage.mock.calls[0]?.[0].prompt).toContain('预览采纳')
  dispatch({ runId: 'run', type: 'turn.started', context })
  dispatch({
    runId: 'run',
    type: 'tool.call',
    id: 'compare',
    name: 'mcp__ecc__ecc_sweep_compare',
    source: 'ecc-mcp',
    args: { workspaceId: 'demo' },
  })
  dispatch({
    runId: 'run',
    type: 'tool.result',
    id: 'compare',
    ok: true,
    durationMs: 2,
    result: [{ type: 'text', text: JSON.stringify(comparison) }],
  })
  await flushPromises()
  const panel = wrapper.get('.pareto-panel')
  expect(panel.get('svg').findAll('.point')).toHaveLength(2)
  expect(panel.get('.preview-cell button').attributes('disabled')).toBeDefined()
  dispatch({ runId: 'run', type: 'turn.completed' })
  await flushPromises()
  copilot.sendMessage.mockResolvedValueOnce({ runId: 'preview' })
  await panel.get('.preview-cell button').trigger('click')
  await flushPromises()
  const request = copilot.sendMessage.mock.calls[1]?.[0]
  expect(request.previewCandidateAdopt).toEqual({
    workspaceId: 'demo',
    candidateId: 'cand1',
  })
  expect(request.confirmedCandidateAdopt).toBeUndefined()
  expect(wrapper.find('.confirmation').exists()).toBe(false)
  dispatch({
    runId: 'preview',
    type: 'candidate.summary',
    candidate: {
      workspaceId: 'demo',
      candidateId: 'cand1',
      expectedRevision: 4,
      diffPreview: { sets: ['density=0.5'], unsets: [] },
      requiresConfirmation: true,
      summary: 'Preview ready',
    },
  })
  dispatch({ runId: 'preview', type: 'turn.completed' })
  await flushPromises()
  await wrapper.get('.candidate button').trigger('click')
  expect(copilot.sendMessage).toHaveBeenCalledTimes(2)
  await wrapper.get('.confirmation button').trigger('click')
  expect(copilot.sendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      confirmedCandidateAdopt: expect.objectContaining({
        workspaceId: 'demo',
        candidateId: 'cand1',
        expectedRevision: 4,
      }),
    }),
  )
  wrapper.unmount()
})

it('captures a viewport from the visual request and opens the same step in Chip Viewer', async () => {
  const { store, wrapper, copilot, chipViewer, dispatch } = setup()
  store.open = true
  await flushPromises()
  await store.sendMessage('请用 Chip Viewer 分析宏单元布局', 'route')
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
  expect(wrapper.get('details.capture summary').text()).toMatch(/Routing.*120 × 80/)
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
    sweepComparisons: [comparison],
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
  copilot.getHistory.mockResolvedValueOnce([turn]).mockResolvedValueOnce([
    {
      ...turn,
      runId: 'two',
      context: other,
      prompt: 'Other workspace question',
      sweepComparisons: undefined,
    },
  ])
  store.open = true
  await flushPromises()
  expect(copilot.getHistory).toHaveBeenCalledWith(context.workspacePath)
  expect(wrapper.text()).toContain('Stored question')
  expect(wrapper.find('.candidate button').exists()).toBe(false)
  expect(wrapper.get('.pareto-panel').text()).toContain('Timing closed.')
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
    expect(report).toContain('### Sweep QoR / Pareto')
    expect(report).toContain('| cand1 | succeeded | 0.03 | +0.23 |')
    expect(report).toContain('★ Pareto · 推荐')
    expect(report).toContain('density: 0.55 → 0.5\\|low')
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
  expect(wrapper.find('.pareto-panel').exists()).toBe(false)
  await wrapper.get('button[aria-label="清空对话"]').trigger('click')
  await flushPromises()
  expect(copilot.clearHistory).toHaveBeenCalledWith(other.workspacePath)
  expect(wrapper.text()).not.toContain('Other workspace question')
  expect(wrapper.get('.notice').text()).toContain('已清空')
  wrapper.unmount()
})
it('dispatches a shared layout chip and only submits saved proposal IDs on confirmation', async () => {
  const { wrapper, store, copilot, dispatch } = setup()
  store.open = true
  await flushPromises()
  await store.sendMessage('diagnose')
  dispatch({ type: 'turn.started', runId: 'run', context })
  dispatch({
    type: 'visual.action',
    runId: 'run',
    action: {
      id: 'layout',
      step: 'route',
      label: 'Locate net',
      kind: 'focusTarget',
      args: { kind: 'net', target: 'clk' },
    },
  })
  dispatch({
    type: 'project_config.proposal',
    runId: 'run',
    proposal: {
      id: 'configure',
      summary: 'Configure top',
      tool: 'ecc_project_configure',
      args: { topModule: 'gcd' },
      status: 'pending',
    },
  })
  dispatch({ type: 'turn.completed', runId: 'run' })
  await flushPromises()
  expect(copilot.confirmProjectConfigProposal).not.toHaveBeenCalled()
  await wrapper.get('.ai-chips button').trigger('click')
  await flushPromises()
  expect(copilot.focusLayoutTarget).toHaveBeenCalledWith(
    { kind: 'net', name: 'clk', stepId: 'route' },
    { step: 'route' },
  )
  await wrapper.get('[aria-label="项目配置建议"] button').trigger('click')
  await flushPromises()
  expect(copilot.confirmProjectConfigProposal).toHaveBeenCalledExactlyOnceWith(
    'configure',
  )
  expect(wrapper.get('[aria-label="项目配置建议"]').text()).toContain('已应用')
  wrapper.unmount()
})

it('shows the model, scope, capabilities, warning, policy and modes in the model bar', async () => {
  const { wrapper, store } = setup()
  store.open = true
  await flushPromises()
  const status = store.status!
  status.config.egressPolicy = 'intranet_only'
  status.config.sourceKind = 'intranet-server'
  status.config.roleBindings = { chat: 'LAN-7B' }
  status.capabilities = {
    streaming: true,
    toolCalling: false,
    structuredOutput: true,
    vision: false,
    unattended: false,
  }
  status.hints = ['工具不可用']
  await flushPromises()
  const bar = wrapper.get('.model-bar')
  const badge = bar.get('button.model-pill')
  expect(badge.attributes('data-state')).toBe('ready')
  expect(badge.attributes('data-scope')).toBe('intranet')
  expect(badge.find('.status-dot').exists()).toBe(true)
  expect(badge.get('.model-name').text()).toBe('LAN-7B')
  expect(badge.get('.scope-tag').text()).toBe('内网')
  expect(badge.attributes('title')).toContain('工具不可用')
  expect(badge.attributes('title')).toContain('流式')
  expect(badge.attributes('title')).toContain('结构化')
  expect(bar.get('.policy-tag').text()).toBe('workspace-write')
  expect(bar.findAll('.modes button').map((button) => button.text())).toEqual([
    '流片极简',
    'EDA 专家',
  ])
  expect(wrapper.find('div.status').exists()).toBe(false)
  expect(bar.find('.mcp-tag').exists()).toBe(false)
  status.eccMcp.availability = 'unsupported_cli'
  await flushPromises()
  expect(bar.get('.mcp-tag').text()).toContain('ECC MCP 不可用')
  status.eccMcp.availability = 'ready'
  status.config.experienceMode = 'expert'
  status.config.sourceKind = 'offline'
  await flushPromises()
  expect(badge.attributes('data-scope')).toBe('offline')
  expect(badge.attributes('data-state')).toBe('offline')
  expect(wrapper.get('.ai-guard').text()).toContain('安全副本')
  wrapper.unmount()
})

it('persists only presentation mode, responds to live health, and never increases permissions', async () => {
  const { wrapper, store, copilot, pinia } = setup()
  store.open = true
  await flushPromises()
  store.status!.config.policy = 'read-only'
  const session = useBackendWorkspaceSession(pinia)
  session.workspacePath = context.workspacePath
  session.projection = {
    status: 'ready',
    data: {
      flow: { status: 'ready', data: { steps: [{ stepId: 'place', state: 'failed' }] } },
      qor: {
        status: 'ready',
        data: {
          metrics: [
            { id: 'sta_setup_wns', value: -0.1 },
            { id: 'route_drc_count', value: 2 },
          ],
        },
      },
    },
  } as typeof session.projection
  await flushPromises()
  expect(wrapper.get('.ai-chips button').attributes('data-tone')).toBe('rescue')
  await wrapper.findAll('.modes button')[1]!.trigger('click')
  await flushPromises()
  expect(copilot.saveConfig).toHaveBeenCalledExactlyOnceWith({ experienceMode: 'expert' })
  expect(store.status!.config.policy).toBe('read-only')
  expect(wrapper.get('.ai-chips').text()).toContain('分析时序违例')
  expect(wrapper.get('.ai-chips').text()).toContain('定位 DRC 违例')
  await wrapper.get('.ai-chips button').trigger('click')
  expect(store.draft).toContain('place')
  expect(copilot.sendMessage).not.toHaveBeenCalled()
  await wrapper.findAll('.modes button')[0]!.trigger('click')
  await flushPromises()
  expect(copilot.saveConfig).toHaveBeenLastCalledWith({ experienceMode: 'beginner' })
  expect(store.status!.config.policy).toBe('read-only')
  await wrapper.get('.ai-chips button').trigger('click')
  expect(copilot.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: '排查失败原因并给修复方案' }),
  )
  wrapper.unmount()
})

it('selects, creates and deletes workspace conversations and clears the previous draft', async () => {
  const { wrapper, store, copilot } = setup()
  store.open = true
  await flushPromises()
  store.draft = 'draft'
  await wrapper.get('.threads select').setValue('second')
  await flushPromises()
  expect(copilot.selectThread).toHaveBeenCalledWith('second')
  expect(store.draft).toBe('')
  await wrapper.get('.threads button').trigger('click')
  await flushPromises()
  expect(store.status?.selectedThreadId).toBe('third')
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  )
  await wrapper.findAll('.threads button')[1]!.trigger('click')
  await flushPromises()
  vi.unstubAllGlobals()
  expect(copilot.deleteThread).toHaveBeenCalledExactlyOnceWith('third')
  expect(store.status?.selectedThreadId).toBe('default')
  expect(copilot.getHistory).toHaveBeenCalledTimes(4)
  wrapper.unmount()
})

it('previews tuning budgets, confirms by ID and dismisses either proposal without executing it', async () => {
  const { wrapper, store, copilot, dispatch } = setup()
  store.open = true
  await flushPromises()
  await store.sendMessage('tune')
  for (const id of ['launch', 'reject', 'config']) {
    const tune = id !== 'config'
    dispatch({
      runId: 'run',
      type: tune ? 'tuning_launch.proposal' : 'project_config.proposal',
      proposal: {
        id,
        tool: tune ? 'ecc_tune_session' : 'ecc_project_configure',
        summary: id,
        status: 'pending',
        args: tune
          ? { maxRounds: 2, candidatesPerRound: 3, maxWallSec: 600 }
          : { topModule: 'mux', clockPort: 'clk', frequencyMhz: 80 },
      },
    })
  }
  dispatch({ runId: 'run', type: 'turn.completed' })
  await flushPromises()
  const [launch, reject] = wrapper.findAll('[aria-label="自动调优"]')
  expect(launch!.text()).toContain('候选上限6')
  expect(launch!.text()).toContain('600 秒')
  await launch!.get('button').trigger('click')
  await flushPromises()
  expect(copilot.confirmTuningLaunchProposal).toHaveBeenCalledExactlyOnceWith('launch')
  expect(launch!.text()).toContain('已启动')
  const config = wrapper.get('[aria-label="项目配置建议"]')
  expect(config.text()).toContain('80 MHz')
  for (const card of [reject!, config]) {
    await card.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(card.text()).toContain('已忽略')
  }
  expect(copilot.dismissProposal.mock.calls).toEqual([['reject'], ['config']])
  expect(copilot.confirmProjectConfigProposal).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('scopes running jobs to the workspace and routes suggested actions to Studio', async () => {
  const { wrapper, store, pinia, push, dispatch } = setup()
  store.open = true
  await flushPromises()
  const background = useBackgroundOperationStore(pinia)
  background.operations = [context.workspacePath, '/other'].map(
    (workspaceDirectory, i) => ({
      workspaceDirectory,
      operationId: String(i),
      currentStep: i ? 'other' : 'route',
      state: 'running',
      kind: 'flow',
    }),
  ) as typeof background.operations
  await store.sendMessage('navigate')
  dispatch({ runId: 'run', type: 'turn.started', context })
  dispatch({ runId: 'run', type: 'text.delta', text: 'rtl/gcd.sv:12' })
  dispatch({
    runId: 'run',
    type: 'tool.call',
    source: 'ecc-mcp',
    id: 'a',
    name: 'ecc_report',
    args: { step: 'place' },
  })
  dispatch({
    runId: 'run',
    type: 'tool.result',
    id: 'a',
    ok: false,
    durationMs: 1,
    result: 'missing',
  })
  dispatch({ runId: 'run', type: 'turn.completed' })
  const focus = vi.spyOn(store, 'focusLayoutTarget')
  store.turns[0]!.suggestedActions = [
    {
      kind: 'jump_layout',
      id: 'layout',
      label: '定位',
      layoutTarget: { kind: 'net', name: 'reset', stepId: 'place' },
    },
  ]
  await flushPromises()
  expect(wrapper.findAll('[aria-label="任务进度"] article')).toHaveLength(1)
  await wrapper.get('[aria-label="任务进度"] button').trigger('click')
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/home',
    query: { tab: 'logs', step: 'route' },
  })
  for (const button of wrapper.findAll('.turn .ai-chips button'))
    await button.trigger('click')
  await flushPromises()
  expect(focus).toHaveBeenCalledWith({ kind: 'net', name: 'reset', stepId: 'place' })
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/home',
    query: { tab: 'flow', step: 'place' },
  })
  expect(push).toHaveBeenCalledWith(
    expect.objectContaining({
      path: '/workspace/projects',
      query: expect.objectContaining({ file: 'rtl/gcd.sv', line: '12' }),
    }),
  )
  expect(store.draft).toContain('失败')
  wrapper.unmount()
})

it('refreshes an open Copilot drawer when external ecosup or resource updates complete', async () => {
  let onEcosup: ((event: import('@ecos-studio/shared').EcosupEvent) => void) | undefined
  let onResources: (() => void) | undefined
  const stopEcosup = vi.fn()
  const stopResources = vi.fn()
  const status = {
    selectedThreadId: 'default',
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
    eccMcp: {
      availability: 'ready',
      prerequisitesReady: true,
      mcpSupported: true,
      missingPrerequisites: [] as string[],
    },
    localClis: {
      claude: { availability: 'ready' },
      codex: { availability: 'missing' },
    },
    activeContext: context,
    activeRunId: null,
  }
  const copilot = {
    listThreads: vi.fn(async () => [{ id: 'default', title: '默认' }]),
    selectThread: vi.fn(),
    createThread: vi.fn(),
    deleteThread: vi.fn(),
    confirmProjectConfigProposal: vi.fn(),
    confirmTuningLaunchProposal: vi.fn(),
    focusLayoutTarget: vi.fn(),
    dismissProposal: vi.fn(),
    getStatus: vi.fn(async () => status),
    sendMessage: vi.fn(),
    abort: vi.fn(),
    getHistory: vi.fn(async () => []),
    clearHistory: vi.fn(),
    saveConfig: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
  }
  bridge.mockReturnValue({
    copilot,
    ecosup: {
      run: vi.fn(),
      onProgress: (cb: (event: import('@ecos-studio/shared').EcosupEvent) => void) => {
        onEcosup = cb
        return stopEcosup
      },
    },
    resources: {
      onChanged: (cb: () => void) => {
        onResources = cb
        return stopResources
      },
    },
  })
  const pinia = createPinia()
  const store = useCopilotStore(pinia)
  const wrapper = mount(AiCopilotDrawer, {
    global: { plugins: [pinia] },
    props: { workspacePath: context.workspacePath, activeStep: 'route' },
  })
  store.open = true
  await flushPromises()
  const callsAfterOpen = copilot.getStatus.mock.calls.length

  onEcosup?.({
    protocol_version: 1,
    event: 'complete',
    ok: true,
    profile: 'studio-0.1.0-alpha.12',
  })
  await flushPromises()
  expect(copilot.getStatus.mock.calls.length).toBeGreaterThan(callsAfterOpen)

  const callsAfterEcosup = copilot.getStatus.mock.calls.length
  onResources?.()
  await flushPromises()
  expect(copilot.getStatus.mock.calls.length).toBeGreaterThan(callsAfterEcosup)

  wrapper.unmount()
  expect(stopEcosup).not.toHaveBeenCalled()
  useEcosupStore().$dispose()
  expect(stopEcosup).toHaveBeenCalledOnce()
  expect(stopResources).toHaveBeenCalledOnce()
})

it('shares Resource Manager progress and cancellation with an open drawer', async () => {
  const { wrapper, store, copilot, pinia } = setup()
  const status = await copilot.getStatus()
  copilot.getStatus.mockResolvedValue({
    ...status,
    eccMcp: {
      ...status.eccMcp,
      availability: 'missing_cli',
      prerequisitesReady: false,
      mcpSupported: false,
    },
  })
  const pending = Promise.withResolvers<object>()
  const run = vi.fn().mockReturnValueOnce(pending.promise)
  const onProgress = vi.fn((_listener: (event: unknown) => void) => vi.fn())
  bridge.mockReturnValue({ copilot, ecosup: { run, onProgress } })
  store.open = true
  await flushPromises()
  const ecosup = useEcosupStore(pinia)
  const install = ecosup.install({ tier: 'full' })
  const task = {
    taskId: 'from-manager',
    phase: 'downloading',
    operation: 'install',
    revision: 1,
    origin: 'pdk',
    cancellable: true,
    downloadedBytes: 1,
    totalBytes: 4,
    components: {},
  }
  onProgress.mock.calls[0]![0]({
    event: 'state',
    state: { available: true, revision: 1, activeTask: task },
  })
  await flushPromises()
  expect(wrapper.get('.agent-setup').text()).toContain('25%')
  expect(wrapper.get<HTMLButtonElement>('.install').element.disabled).toBe(true)
  run.mockResolvedValueOnce({
    available: true,
    revision: 2,
    activeTask: { ...task, phase: 'cancelling', cancellable: false },
  })
  await wrapper.get('.progress button').trigger('click')
  expect(run).toHaveBeenLastCalledWith({ action: 'cancel', taskId: 'from-manager' })
  pending.resolve({
    available: true,
    revision: 3,
    lastResult: { outcome: 'cancelled', previousActivePreserved: true },
  })
  await install
  await flushPromises()
  expect(wrapper.get('.agent-setup').text()).toContain('已保留原环境')
  expect(ecosup.busy).toBe(false)
  wrapper.unmount()
})

it('explains why chat is disabled and opens model settings from the notice', async () => {
  const { wrapper, store, copilot, noticeAction } = setup()
  const status = await copilot.getStatus()
  copilot.getStatus.mockResolvedValue({
    ...status,
    activeContext: { ...status.activeContext, workspacePath: null },
  } as unknown as typeof status)
  await wrapper.setProps({ workspacePath: null })
  store.open = true
  await flushPromises()
  expect(wrapper.get('.readiness-notice').text()).toContain('请先打开一个后端工作区')
  await noticeAction('配置 AI 模型').trigger('click')
  expect(store.showConfig).toBe(true)
  wrapper.unmount()
})

it('reports missing local prerequisites explicitly and enables sending after one-click import refresh', async () => {
  const { wrapper, store, copilot, noticeAction } = setup()
  const readyStatus = await copilot.getStatus()
  const localConfig = {
    id: 'cfg-1',
    label: 'Claude Code 配置 · deepseek-flash',
    sourceType: 'claude-settings' as const,
    sourcePath: '/home/user/.claude/settings.json',
    provider: 'anthropic' as const,
    baseUrl: 'https://api.example.test',
    model: 'deepseek-flash',
    hasApiKey: true,
    networkScope: 'external' as const,
  }
  const importedConfig = {
    ...readyStatus.config,
    sourceKind: 'cloud-byok' as const,
    egressPolicy: 'external_allowed' as const,
    byokProvider: 'anthropic' as const,
    baseUrl: 'https://api.example.test',
    model: 'deepseek-flash',
    credentialMode: 'file' as const,
    hasApiKey: true,
  }
  ;(copilot as Record<string, unknown>).importLocalConfig = vi.fn(
    async () => importedConfig,
  )
  copilot.getStatus
    .mockResolvedValueOnce({
      ...readyStatus,
      localConfigs: [localConfig],
      eccMcp: {
        availability: 'prerequisites_missing',
        prerequisitesReady: false,
        mcpSupported: false,
        missingPrerequisites: ['pdk:ics55'],
      },
    } as unknown as typeof readyStatus)
    .mockResolvedValue({
      ...readyStatus,
      config: importedConfig,
      localConfigs: [localConfig],
      eccMcp: {
        availability: 'ready',
        prerequisitesReady: true,
        mcpSupported: true,
        missingPrerequisites: [],
      },
    } as unknown as typeof readyStatus)
  store.open = true
  await flushPromises()
  expect(wrapper.get('.readiness-notice').text()).toContain('ICS55 9T PDK')
  expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(
    true,
  )

  await noticeAction('配置 AI 模型').trigger('click')
  expect(store.showConfig).toBe(true)
  expect(wrapper.find('form.config').exists()).toBe(false)
  await store.importLocalConfig({
    sourcePath: localConfig.sourcePath,
    allowExternal: true,
  })
  await flushPromises()
  expect(wrapper.find('.readiness-notice').exists()).toBe(false)
  expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.title).toBe(
    '请先输入提问内容',
  )
  await wrapper.get('textarea').setValue('检查当前工作区')
  expect(store.showConfig).toBe(true)
  store.closeSettings()
  const submit = wrapper.get<HTMLButtonElement>('button[type="submit"]')
  expect(submit.element.disabled).toBe(false)
  await wrapper.get('.composer').trigger('submit')
  expect(copilot.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: '检查当前工作区' }),
  )
  wrapper.unmount()
})

it.each(['empty', 'failed'] as const)(
  'guides users with an %s model connection through settings and offline analysis',
  async (state) => {
    const { wrapper, store, copilot, noticeAction, pinia } = setup()
    const status = await copilot.getStatus()
    if (state === 'empty') status.config.model = ''
    copilot.getStatus.mockResolvedValue(status)
    store.open = true
    await flushPromises()
    if (state === 'failed') {
      const probe = vi
        .spyOn(store, 'probeCapabilities')
        .mockRejectedValue(Error('HTTP 503'))
      await useConnectionCheck(pinia).verify(store.status!.config, 'manual')
      await flushPromises()
      expect(wrapper.get('.readiness-notice').text()).toContain('HTTP 503')
      const refresh = vi.spyOn(store, 'refresh')
      await noticeAction('重新检测').trigger('click')
      await flushPromises()
      expect(refresh).toHaveBeenCalledOnce()
      expect(probe).toHaveBeenCalledTimes(2)
    }
    expect(wrapper.get('button.model-pill').attributes('data-state')).toBe(state)
    await wrapper.get('textarea').setValue('Review')
    expect(
      wrapper.get<HTMLButtonElement>('.composer button[type=submit]').element.disabled,
    ).toBe(true)
    await wrapper.get('.composer').trigger('submit')
    expect(copilot.sendMessage).not.toHaveBeenCalled()
    await noticeAction('配置 AI 模型').trigger('click')
    expect(store.showConfig).toBe(true)
    expect(wrapper.find('form.config').exists()).toBe(false)
    store.closeSettings()
    const offline = {
      ...status,
      config: { ...status.config, sourceKind: 'offline', egressPolicy: 'local_only' },
    }
    copilot.getStatus.mockResolvedValue(offline)
    await noticeAction('离线分析').trigger('click')
    await flushPromises()
    expect(copilot.saveConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sourceKind: 'offline', egressPolicy: 'local_only' }),
    )
    expect(wrapper.get('button.model-pill').attributes('data-state')).toBe('offline')
    expect(wrapper.get('.readiness-notice').text()).toContain('离线分析')
    expect(
      wrapper.get<HTMLButtonElement>('.composer button[type=submit]').element.disabled,
    ).toBe(false)
    wrapper.unmount()
  },
)

it('switches the model bar and guided actions between Chinese and English in place', async () => {
  const { wrapper, store, noticeAction } = setup()
  store.open = true
  await flushPromises()
  store.status!.config.model = ''
  await flushPromises()
  expect(wrapper.get('.model-bar').text()).toContain('未配置模型')
  expect(wrapper.get('.readiness-notice').text()).toContain('配置 AI 模型')
  useI18n().setLocale('en')
  await flushPromises()
  for (const selector of ['.model-bar', '.readiness-notice']) {
    expect(wrapper.get(selector).element.outerHTML).not.toMatch(/\p{Script=Han}/u)
  }
  expect(wrapper.get('button.model-pill').attributes('data-state')).toBe('empty')
  useI18n().setLocale('zh-CN')
  await flushPromises()
  expect(wrapper.get('.model-bar').text()).toContain('未配置模型')
  await noticeAction('配置 AI 模型').trigger('click')
  expect(store.showConfig).toBe(true)
  wrapper.unmount()
})

it('keeps RTL creation shortcuts out of the context bar and routes launched tuning to AI tools', async () => {
  const { store, wrapper, push } = setup()
  try {
    store.open = true
    await flushPromises()
    expect(wrapper.get('.context[title]').text()).not.toMatch(/RTL Studio|本地 RTL/)
    store.launchedTuningId = 'tune-42'
    await flushPromises()
    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/workspace/ai-tools',
      query: { tuning: 'tune-42' },
    })
  } finally {
    wrapper.unmount()
  }
})
