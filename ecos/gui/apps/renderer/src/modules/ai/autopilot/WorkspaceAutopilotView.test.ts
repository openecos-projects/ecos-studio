// @vitest-environment happy-dom
import { installDomTranslator } from '@/i18n/dom'
import { useI18n } from '@/i18n'
import { afterEach, expect, it, vi, beforeEach } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import {
  buildAutopilotDecisionCopilotPrompt,
  DEFAULT_AUTOPILOT_RTL_POLICY,
} from '@ecos/ai-core/autopilot'
import { invalidateProjectDiscovery } from '@/utils/projectManagementRead'
import { useCopilotStore } from '@/stores/copilotStore'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { activeEntry } from '../entry/desktopAiActions'
import {
  base,
  bridge,
  click,
  manifest,
  solution,
  projectRoot,
  recommendation,
} from '../runnerTestKit'
import WorkspaceAutopilotView from './WorkspaceAutopilotView.vue'

const { openProject, currentProject, readFlow } = vi.hoisted(() => ({
  readFlow: vi.fn(),
  openProject: vi.fn(async () => true),
  currentProject: { value: { path: '/work/gcd/build/main' } },
}))
vi.mock('@/api/workspaceResources', () => ({ readWorkspaceFlowResourceApi: readFlow }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, openProject }),
}))
afterEach(() => {
  activeEntry.value = undefined
  invalidateProjectDiscovery()
  delete window.ecosDesktop
  readFlow.mockReset()
  vi.clearAllMocks()
})
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)
const sessionId = 'ap-123'
const input = { projectRoot, sessionId }
const decision = {
  id: 'choice',
  kind: 'pareto_choice',
  title: '选择候选',
  summary: '评估',
  reason: '面积',
  createdAt: base.createdAt,
  recommendedOptionId: 'recommended',
  options: [
    {
      id: 'recommended',
      kind: 'select_pareto',
      workspaceId: 'winner',
      label: '选节能',
      description: '功耗较低',
    },
  ],
} as const
const running = {
  ...base,
  id: sessionId,
  sessionId,
  workspaceId: 'main',
  currentStage: 'repair',
  status: 'awaiting_decision',
  pendingDecision: decision,
  budget: { maxWallSec: 14400, maxRepairRounds: 5 },
  timeline: [],
  goalMode: 'safe_pass',
  paretoSolutions: [solution],
}
async function render(
  rows: unknown[],
  query = '?session=ap-123',
  mode = 'detached_daemon',
  options: {
    manifestDocument?: unknown
    operations?: Record<string, unknown>[]
    flowStates?: string[]
  } = {},
) {
  const { api, off } = bridge(rows, mode, options.manifestDocument)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace/autopilot', component: WorkspaceAutopilotView },
      { path: '/workspace/home', component: {} },
      { path: '/workspace/ai-tools', component: {} },
    ],
  })
  await router.push('/workspace/autopilot' + query)
  const pinia = createPinia()
  const copilot = useCopilotStore(pinia)
  copilot.setWorkspace(currentProject.value?.path ?? null)
  if (options.operations) {
    const background = useBackgroundOperationStore(pinia)
    background.operations = options.operations as never
  }
  if (options.flowStates) {
    useBackendWorkspaceSession(pinia).projection = {
      status: 'ready',
      data: {
        flow: {
          status: 'ready',
          data: { steps: options.flowStates.map((state) => ({ state })) },
        },
      },
    } as never
  }
  const view = mount(WorkspaceAutopilotView, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return {
    view,
    router,
    api,
    off,
    copilot,
    background: useBackgroundOperationStore(pinia),
  }
}
it.each(['confirm_before_edit', 'auto_fix_with_fastcheck', 'never_edit'])(
  'only requires manual confirmation for automatic RTL edits (%s)',
  async (policy) => {
    const { view, api } = await render([running], '?launch=1', 'systemd_user')
    expect(view.text()).toContain('systemd --user 后台常驻')
    expect(view.text()).toContain('loginctl enable-linger')
    expect(view.get('input[type=number]').element).toHaveProperty('value', '4')
    expect(view.findAll('[data-stage]')).toHaveLength(6)
    expect(api.subscribe).not.toHaveBeenCalled()
    await view.findAll('select').at(-1)!.setValue(policy)
    if (policy === 'auto_fix_with_fastcheck') {
      await view.get('form').trigger('submit')
      expect(api.startAutopilot).not.toHaveBeenCalled()
      expect(view.text()).toContain('请先勾选确认自动修改 RTL 策略')
      await view.get('input[type=checkbox][required]').setValue(true)
    }
    await view.get('form').trigger('submit')
    expect(api.startAutopilot).toHaveBeenCalledWith(
      expect.objectContaining({
        projectRoot,
        workspaceId: 'main',
        rtlPolicy: policy,
        budget: { maxWallSec: 14400, maxRepairRounds: 5 },
      }),
    )
    if (policy === 'auto_fix_with_fastcheck')
      expect(view.get('button[type=submit]').attributes('disabled')).toBeDefined()
  },
)
it('rejects a query for another project without subscribing or exposing details', async () => {
  const { view, api } = await render([{ ...running, projectRoot: '/other' }])
  expect(view.text()).toContain('当前工程中未找到')
  expect(api.subscribe).not.toHaveBeenCalled()
  expect(view.text()).not.toContain('选节能')
})
it('opens the global Copilot, maps Pareto IDs, opens native layout and hands off RTL advice', async () => {
  const { view, api, copilot } = await render([running])
  expect(view.text()).toContain('独立守护进程（关窗不中断）')
  expect(view.findAll('[data-stage]')).toHaveLength(6)
  expect(api.subscribe).toHaveBeenCalledWith({ ...input, afterSeq: 0 })
  await click(view, '问问 AI 怎么选')
  expect(copilot.open).toBe(true)
  expect(copilot.draft).toBe(
    buildAutopilotDecisionCopilotPrompt({ ...decision, options: [...decision.options] }),
  )
  expect(view.findComponent({ name: 'AiCopilotDrawer' }).exists()).toBe(false)
  await click(view, '查看版图')
  expect(api.openLayout).toHaveBeenCalledWith({ ...input, workspaceId: 'winner' })
  await click(view, '选此方案')
  expect(api.submitDecision).toHaveBeenCalledWith({ ...input, optionId: 'recommended' })
  await click(view, '前往 AI RTL Studio')
  expect(activeEntry.value).toEqual({
    id: 'rtl_studio',
    projectRoot,
    initialPrompt: recommendation.studioPromptHint,
  })
})
it('clears the temporary password on submit, never shows key errors, and offers offline fallback', async () => {
  const { view, api } = await render([
    { ...running, status: 'awaiting_credentials', pendingDecision: null },
  ])
  const field = view.get('input[type=password]')
  await field.setValue('temporary-test-value')
  api.resumeWithCredentials.mockRejectedValue(Error('temporary-test-value'))
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.resumeWithCredentials).toHaveBeenCalledWith({
    ...input,
    ephemeralKey: 'temporary-test-value',
  })
  expect(field.element).toHaveProperty('value', '')
  expect(view.html()).not.toContain('temporary-test-value')
  await click(view, '改用纯离线')
  expect(api.submitDecision).toHaveBeenCalledWith({
    ...input,
    optionId: 'fallback_offline',
    credentialsAction: 'fallback_offline',
  })
})
it('refreshes only the owned session on events, opens delivery and releases listeners', async () => {
  const { view, api, off, router } = await render([running])
  const receive = api.onEvent.mock.calls[0][0]
  api.getAutopilot.mockResolvedValue({
    ...running,
    status: 'succeeded',
    pendingDecision: null,
    paretoSolutions: [],
    delivery: {
      workspaceId: 'winner',
      gates: [],
      metrics: { frequencyMhz: 200 },
      nextSteps: [],
    },
  })
  receive({ ...input, seq: 2, projectRoot: '/elsewhere' })
  receive({ ...input, seq: 1 })
  await vi.waitFor(() => expect(view.findAll('[data-gate]')).toHaveLength(6))
  expect(api.getAutopilot).toHaveBeenCalledExactlyOnceWith(input)
  expect(view.text()).toContain('200')
  await click(view, '查看版图')
  expect(api.openLayout).toHaveBeenCalledWith({ ...input, workspaceId: 'winner' })
  await click(view, '导出签核报告')
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: projectRoot + '/build/winner' }),
    expect.anything(),
  )
  expect(router.currentRoute.value.query.tab).toBe('signoff')
  view.unmount()
  expect(off).toHaveBeenCalledOnce()
  expect(api.unsubscribe).toHaveBeenCalledWith(input)
})

it('resolves a dashboard tuning link to the owning project panel', async () => {
  const { router, api } = await render([
    { ...base, sessionId, sourceWorkspaceId: 'main' },
  ])
  expect(router.currentRoute.value.path).toBe('/workspace/ai-tools')
  expect(router.currentRoute.value.query).toEqual({
    tuning: sessionId,
    projectRoot,
    workspaceId: 'main',
  })
  expect(api.subscribe).not.toHaveBeenCalled()
})

it('detects a running manual flow and defaults to attach_active with its runId', async () => {
  const manualManifest = {
    ...manifest,
    runtime_processes: { main: { run_id: 'manual-run-42' } },
  }
  const { view, api, router } = await render([], '?launch=1', 'detached_daemon', {
    manifestDocument: manualManifest,
  })
  const banner = view.get('[role="region"][aria-label="检测到运行中的手动任务"]')
  expect(banner.text()).toContain(
    '检测到当前工作区 (main) 正在后台运行手动 Flow（manual-run-42）。切到此页面不会中断该任务，也不会自动接管。',
  )
  const modeSelect = view.get('select[aria-label="启动方式"]')
  expect((modeSelect.element as HTMLSelectElement).value).toBe('attach_active')
  expect(modeSelect.attributes('disabled')).toBeDefined()
  expect(view.findAll('input[type=checkbox]')).toHaveLength(0)
  expect(view.get('button[type=submit]').text()).toContain('接管当前运行并启动 AI 托管')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot,
      workspaceId: 'main',
      startMode: 'attach_active',
      attachRunId: 'manual-run-42',
      rtlPolicy: DEFAULT_AUTOPILOT_RTL_POLICY,
      ppaPreflight: false,
    }),
  )
  api.startAutopilot.mockClear()
  await click(view, '立即交由 AI 接管当前运行')
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot,
      workspaceId: 'main',
      startMode: 'attach_active',
      attachRunId: 'manual-run-42',
      rtlPolicy: DEFAULT_AUTOPILOT_RTL_POLICY,
      ppaPreflight: false,
    }),
  )
  await click(view, '返回工作区查看实时日志')
  await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/workspace/home'))
})

it('detects running manual flow operations from the background store and hides attach under active autopilot ownership', async () => {
  const operations = [
    {
      operationId: 'op-manual-9',
      projectRoot,
      workspaceDirectory: projectRoot + '/build/main',
      workspaceId: 'main',
      state: 'running',
      currentStep: 'sta',
      currentTool: 'ecc',
    },
  ]
  const { view, api } = await render([], '?launch=1', 'detached_daemon', {
    operations,
  })
  const banner = view.get('[role="region"][aria-label="检测到运行中的手动任务"]')
  expect(banner.text()).toContain('op-manual-9')
  expect(banner.text()).toContain('sta · ecc')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      startMode: 'attach_active',
      attachRunId: 'op-manual-9',
      ppaPreflight: false,
    }),
  )
  view.unmount()
  const owned = await render(
    [
      {
        ...running,
        id: 'ap-owner',
        sessionId: 'ap-owner',
        workspaceId: 'main',
        status: 'running_first_pass',
        currentStage: 'first_pass',
        pendingDecision: null,
      },
    ],
    '?launch=1',
    'detached_daemon',
    { operations },
  )
  expect(
    owned.view.find('[role="region"][aria-label="检测到运行中的手动任务"]').exists(),
  ).toBe(false)
})

it('does not offer a cancelled repair run for takeover when the job ID is cleared', async () => {
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  )
  try {
    const repair = { ...running, status: 'repairing', pendingDecision: null }
    const { view, api } = await render(
      [{ ...repair, activeJobId: 'repair-run' }],
      '?session=' + sessionId,
      'detached_daemon',
      {
        manifestDocument: {
          ...manifest,
          runtime_processes: { main: { run_id: 'repair-run' } },
        },
      },
    )
    api.cancelSession.mockResolvedValue({ ...repair, status: 'cancelled' })
    await click(view, '取消')
    expect(api.cancelSession).toHaveBeenCalledWith(input)
    expect(view.find('.attach-banner').exists()).toBe(false)
    expect(view.text()).not.toContain('接管当前运行')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('temporarily suppresses an unidentified operation after cancellation on reload', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const updatedAt = new Date(Date.now() - 7000).toISOString()
    const { view } = await render(
      [{ ...running, status: 'cancelled', updatedAt }],
      '?launch=1',
      'detached_daemon',
      {
        operations: [
          {
            operationId: 'op-42',
            projectRoot,
            workspaceDirectory: projectRoot + '/build/main',
            workspaceId: 'main',
            state: 'running',
          },
        ],
      },
    )
    expect(view.find('.attach-banner').exists()).toBe(false)
    expect(view.get('button[type=submit]').text()).not.toContain('接管')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(view.get('.attach-banner').text()).toContain('op-42')
  } finally {
    vi.useRealTimers()
  }
})

it('defaults existing workspace progress to resume_existing and allows switching to fresh', async () => {
  const progressedManifest = {
    ...manifest,
    workspaces: [
      {
        workspace_id: 'main',
        workspace_path: projectRoot + '/build/main',
        status: 'failed',
      },
      {
        workspace_id: 'winner',
        workspace_path: projectRoot + '/build/winner',
        status: 'ready',
      },
    ],
  }
  const { view, api } = await render([], '?launch=1', 'detached_daemon', {
    manifestDocument: progressedManifest,
  })
  expect(view.find('[role="region"][aria-label="检测到运行中的手动任务"]').exists()).toBe(
    false,
  )
  const modeSelect = view.get('select[aria-label="启动方式"]')
  expect((modeSelect.element as HTMLSelectElement).value).toBe('resume_existing')
  expect(view.get('button[type=submit]').text()).toContain('从当前进度续接 AI 托管')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      startMode: 'resume_existing',
      ppaPreflight: false,
    }),
  )
  expect(api.startAutopilot.mock.calls[0][0]).not.toHaveProperty('attachRunId')
  api.startAutopilot.mockClear()
  await modeSelect.setValue('fresh')
  expect(view.get('button[type=submit]').text()).toContain('启动 AI 托管')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({ startMode: 'fresh' }),
  )
  expect(api.startAutopilot.mock.calls[0][0]).not.toHaveProperty('attachRunId')
})

it('badges attached and resumed sessions accurately', async () => {
  const attached = await render([
    { ...running, startMode: 'attach_active', attachedFromManualJob: true },
  ])
  expect(attached.view.text()).toContain('已接管手动运行')
  attached.view.unmount()
  const resumed = await render([{ ...running, startMode: 'resume_existing' }])
  expect(resumed.view.text()).toContain('进度续接')
})

const firstPass = {
  ...running,
  activeJobId: 'run-live',
  eccRunId: 'run-live',
  status: 'running_first_pass',
  currentStage: 'first_pass',
  repairRound: 0,
  repairHistory: [],
  pendingDecision: null,
}

it.each(['zh-CN', 'en'] as const)(
  'moves from filler to LVS without a stale broadcast in %s',
  async (locale) => {
    vi.useFakeTimers()
    const flow = (filler: string, lvs: string) => ({
      run_id: 'run-live',
      steps: [
        { name: '08_filler_ecc', state: filler },
        { name: 'lvs', state: lvs },
      ],
    })
    readFlow.mockResolvedValue(flow('Ongoing', 'Unstart'))
    const { view } = await render([firstPass], '?session=ap-123', 'detached_daemon', {
      operations: [
        {
          operationId: 'run-live',
          projectRoot,
          workspaceId: 'main',
          state: 'running',
          currentStep: 'filler',
        },
      ],
    })
    const stop = installDomTranslator(view.element)
    try {
      useI18n().setLocale(locale)
      await flushPromises()
      const physical = view.get('.stages [data-stage="first_pass"]')
      const repair = view.get('.stages [data-stage="repair"]')
      expect(physical.attributes('data-state')).toBe('active')
      expect(physical.get('strong').text()).toBe(
        locale === 'en' ? 'Place and route' : '布局布线',
      )
      expect(physical.get('.step-hint').text()).toBe('Filler')
      expect(repair.attributes('data-state')).toBe('pending')
      expect(repair.get('strong').text()).toBe(
        locale === 'en' ? 'Automated signoff repair' : '智能签核修复',
      )
      readFlow.mockResolvedValue(flow('Success', 'Unstart'))
      await vi.advanceTimersByTimeAsync(2000)
      expect(physical.attributes('data-state')).toBe('done')
      expect(repair.attributes('data-state')).toBe('active')
      expect(repair.find('.step-hint').exists()).toBe(false)
      expect(view.get('.inset[aria-live] p').text()).not.toContain('Filler')
      readFlow.mockResolvedValue(flow('Success', 'Ongoing'))
      await vi.advanceTimersByTimeAsync(2000)
      expect(repair.get('.step-hint').text()).toBe('LVS')
      expect(repair.text()).toContain(
        locale === 'en' ? 'Signoff check in progress' : '签核检查中',
      )
      expect(view.get('.inset[aria-live] p').text()).toContain('LVS')
    } finally {
      stop()
      view.unmount()
      vi.useRealTimers()
    }
  },
)

it.each(['zh-CN', 'en'] as const)(
  'keeps a failed filler on the physical card in %s',
  async (locale) => {
    readFlow.mockResolvedValue({
      run_id: 'run-live',
      steps: [
        { name: 'filler', state: 'Failed' },
        { name: 'lvs', state: 'Blocked' },
        { name: 'harden', state: 'Blocked' },
      ],
    })
    const { view } = await render([
      { ...firstPass, activeJobId: null, status: 'failed', currentStage: 'repair' },
    ])
    const stop = installDomTranslator(view.element)
    try {
      useI18n().setLocale(locale)
      await flushPromises()
      const physical = view.get('.stages [data-stage="first_pass"]')
      expect(physical.attributes('data-state')).toBe('failed')
      expect(physical.text()).toContain(locale === 'en' ? 'Place and route' : '布局布线')
      expect(view.get('.stages [data-stage="repair"]').attributes('data-state')).toBe(
        'pending',
      )
    } finally {
      stop()
    }
  },
)

it.each(['Skipped', 'Unstart'])(
  'keeps signoff repair pending when filler is %s even with live STA',
  async (state) => {
    readFlow.mockResolvedValue({
      run_id: 'run-live',
      steps: [
        { name: 'filler', state },
        { name: 'sta', state: 'Ongoing' },
      ],
    })
    const { view } = await render([firstPass])
    expect(view.get('.stages [data-stage="repair"]').attributes('data-state')).toBe(
      'pending',
    )
    expect(view.get('.stages [aria-current]').attributes('data-stage')).toBe('first_pass')
  },
)

it('moves the live card, status, strip and clock from STA to hardening across polls', async () => {
  vi.useFakeTimers()
  try {
    readFlow.mockResolvedValue({
      run_id: 'run-live',
      steps: [
        { name: 'filler', state: 'Success' },
        { name: '14_sta_ecc', state: 'Ongoing' },
        { name: 'Harden', state: 'Unstart' },
      ],
    })
    const { view } = await render([firstPass])
    const stage = () => view.get('.stages li[data-state="active"]')
    expect(stage().attributes('data-stage')).toBe('repair')
    expect(stage().text()).toContain('04 · 签核检查中')
    expect(stage().get('.step-hint').text()).toBe('STA')
    expect(stage().find('.beacon').exists()).toBe(true)
    expect(stage().find('.spinner').exists()).toBe(true)
    expect(stage().find('.rail.striped').exists()).toBe(true)
    expect(view.get('.card header [role="status"]').text()).toBe('签核检查中')
    expect(view.get('.execution .count').text()).toBe('已完成 1 / 3 步 (33%)')
    expect(view.findAll('.step-strip li')).toHaveLength(3)
    expect(view.get('.step-strip [data-state="active"]').text()).toBe('STA')
    expect(view.get('.step-strip [data-state="done"]').text()).toContain('✓')
    expect(view.findAll('.execution .wave i')).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(3000)
    expect(view.get('.timer').text()).toBe('本步已用 00:03')
    readFlow.mockResolvedValue({
      run_id: 'run-live',
      steps: [
        { name: 'filler', state: 'Success' },
        { name: 'sta', state: 'Success' },
        { name: 'Harden', state: 'Ongoing' },
      ],
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(stage().attributes('data-stage')).toBe('harden')
    expect(stage().text()).toContain('终版出图与打包')
    expect(view.get('.card header [role="status"]').text()).toBe('终版出图与打包中')
    expect(view.get('.stages [data-stage="repair"]').text()).toContain('签核通过')
    expect(view.get('.timer').text()).toBe('本步已用 00:00')
    expect(view.get('.step-strip [aria-current]').text()).toBe('Harden')
    expect(view.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('67')
    view.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('uses only the matching background operation while waiting for the first poll', async () => {
  const operation = {
    operationId: 'run-live',
    projectRoot,
    workspaceDirectory: projectRoot + '/build/main',
    workspaceId: 'main',
    state: 'running',
    currentStep: 'sta',
    flow: {
      steps: [
        { name: 'filler', state: 'success' },
        { name: 'sta', state: 'running' },
        { name: 'harden', state: 'pending' },
      ],
    },
  }
  readFlow.mockResolvedValue({
    run_id: 'old',
    steps: [{ name: 'harden', state: 'running' }],
  })
  const { view } = await render([firstPass], '?session=ap-123', 'detached_daemon', {
    operations: [
      { ...operation, operationId: 'old', currentStep: 'Harden', flow: undefined },
      { ...operation, projectRoot: '/elsewhere', currentStep: 'Harden', flow: undefined },
      operation,
    ],
  })
  expect(view.get('.stages [aria-current]').attributes('data-stage')).toBe('repair')
  expect(view.get('.execution .count').text()).toBe('已完成 1 / 3 步 (33%)')
  expect(view.get('.step-strip [aria-current]').text()).toBe('STA')
})

it('clears the previous session and ignores late responses when switching workspaces', async () => {
  const pending = Promise.withResolvers<unknown>()
  readFlow
    .mockResolvedValueOnce({
      run_id: 'run-live',
      steps: [{ name: 'sta', state: 'running' }],
    })
    .mockReturnValueOnce(pending.promise)
  const { view, router } = await render([
    firstPass,
    { ...firstPass, id: 'second', sessionId: 'second', activeJobId: 'second-run' },
    { ...firstPass, id: 'third', sessionId: 'third', workspaceId: 'winner' },
  ])
  expect(view.get('.step-strip').text()).toContain('STA')
  await router.push('/workspace/autopilot?session=second')
  await flushPromises()
  expect(view.find('.step-strip').exists()).toBe(false)
  expect(view.find('.timer').exists()).toBe(false)
  expect(readFlow).toHaveBeenCalledTimes(2)
  await router.push('/workspace/autopilot?session=third')
  pending.resolve({ run_id: 'second-run', steps: [{ name: 'harden', state: 'running' }] })
  await flushPromises()
  expect(view.find('.step-strip').exists()).toBe(false)
  expect(view.get('.stages [aria-current]').attributes('data-stage')).toBe('first_pass')
})

it.each([
  ['diagnosing', 'Success', 'active'],
  ['failed', 'Blocked', 'failed'],
])(
  'reads the completed ECC run after activeJobId clears during %s',
  async (status, state, expected) => {
    readFlow.mockResolvedValue({
      run_id: 'run-live',
      steps: [{ name: 'chip_finish', state }],
    })
    const { view } = await render([{ ...firstPass, activeJobId: null, status }])
    expect(view.get('[data-stage="harden"]').attributes('data-state')).toBe(expected)
    expect(view.find('.timer').exists()).toBe(false)
  },
)

it('shows progress and requires confirmation before cancelling', async () => {
  readFlow.mockResolvedValue({
    run_id: 'run-live',
    steps: [
      { name: 'synthesis', state: 'Success' },
      { name: 'routing', state: 'Ongoing' },
      { name: 'harden', state: 'Unstart' },
    ],
  })
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  try {
    const { view, api } = await render([
      {
        ...running,
        activeJobId: 'run-live',
        status: 'running_first_pass',
        pendingDecision: null,
        plannerModel: 'test-reasoner',
      },
    ])
    expect(view.text()).toContain('已完成 1 / 3 步')
    expect(view.text()).toContain('模型 test-reasoner')
    expect(view.text()).toContain('查看工作区实时日志')
    await click(view, '取消')
    expect(api.cancelSession).not.toHaveBeenCalled()
    await click(view, '取消')
    expect(api.cancelSession).toHaveBeenCalledWith(input)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('defaults a new workspace with mixed unstarted and skipped steps to fresh', async () => {
  const { view, api } = await render([], '?launch=1', 'detached_daemon', {
    flowStates: ['', ' Unstart ', 'Not_Started', 'unstarted', 'pending', 'SKIPPED'],
  })
  expect(view.find('select[aria-label="启动方式"]').exists()).toBe(false)
  await view.get('form').trigger('submit')
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      startMode: 'fresh',
      ppaPreflight: false,
    }),
  )
})

it('refreshes status, repair rounds and live step progress after accepting a recommended decision', async () => {
  const frequencyDecision = {
    id: 'freq-1',
    kind: 'frequency_compromise',
    title: '关键路径受限，是否降低频率？',
    summary: '关键路径受限，是否降低频率？',
    reason: 'Setup timing violation',
    createdAt: base.createdAt,
    recommendedOptionId: 'relax_frequency',
    options: [
      {
        id: 'relax_frequency',
        kind: 'relax_frequency',
        label: '85 MHz',
        description: '降低频率后重新签核。',
        proposedFrequencyMhz: 85,
      },
    ],
  } as const
  const pausedSession = {
    ...running,
    status: 'awaiting_decision',
    repairRound: 1,
    targetFrequencyMhz: 100,
    pendingDecision: frequencyDecision,
    repairHistory: [
      {
        round: 1,
        category: 'setup_timing',
        diagnosisSummary: 'setup_timing',
        actionSummary: 'floorplan.core_util=0.55',
        fromStep: 'synthesis',
        appliedSets: ['floorplan.core_util=0.55'],
        jobId: 'repair-1-run',
        status: 'failed',
        createdAt: base.createdAt,
        finishedAt: base.updatedAt,
      },
    ],
    timeline: [
      {
        id: 't1',
        timestamp: base.createdAt,
        stage: 'repair',
        level: 'info',
        title: 'repair',
        detail: '执行 repair',
      },
    ],
  }
  const resumedRepair = {
    ...pausedSession,
    status: 'repairing',
    pendingDecision: null,
    repairRound: 2,
    targetFrequencyMhz: 85,
    activeJobId: 'repair-2-run',
    updatedAt: '2026-01-01T02:00:00Z',
    repairHistory: [
      ...pausedSession.repairHistory,
      {
        round: 2,
        category: 'setup_timing',
        diagnosisSummary: 'setup_timing',
        actionSummary: 'design.frequency_mhz=85',
        fromStep: 'synthesis',
        appliedSets: ['design.frequency_mhz=85'],
        jobId: 'repair-2-run',
        status: 'running',
        createdAt: '2026-01-01T02:00:00Z',
        finishedAt: null,
      },
    ],
  }
  readFlow.mockResolvedValue({
    run_id: 'repair-2-run',
    steps: [
      { name: 'synthesis', state: 'Success' },
      { name: 'placement', state: 'Ongoing' },
      { name: 'sta', state: 'Unstart' },
    ],
  })
  const { view, api } = await render([pausedSession])
  api.submitDecision.mockResolvedValue(resumedRepair)
  api.getAutopilot.mockResolvedValue(resumedRepair)
  await click(view, '85 MHz')
  await vi.waitFor(() =>
    expect(view.text()).toContain('第 2 轮修复 · 正在执行：Placement（已完成 1 / 3 步）'),
  )
  expect(view.text()).toContain('实时播报 · 第 2 轮修复')
  expect(view.text()).toContain('design.frequency_mhz=85')
  expect(view.text()).toContain('修复 2 / 5 轮')
})

it('opens the session workspace on return and switch_expert when it differs from the current workspace', async () => {
  const expertDecision = {
    ...decision,
    options: [
      {
        id: 'switch_expert',
        kind: 'switch_expert',
        label: '停止托管并打开专家工作区',
        description: '切换到专家工作区',
      },
    ],
  } as const
  const siblingSession = {
    ...running,
    id: 'ap-winner',
    sessionId: 'ap-winner',
    workspaceId: 'winner',
    pendingDecision: expertDecision,
  }
  const { view, router, api, copilot } = await render(
    [siblingSession],
    '?session=ap-winner',
  )
  const openPromptSpy = vi.spyOn(copilot, 'openWithPrompt')

  await click(view, '问问 AI 怎么选')
  expect(openPromptSpy).toHaveBeenCalledWith(
    expect.any(String),
    projectRoot + '/build/winner',
  )
  expect(copilot.open).toBe(false)

  await click(view, '返回 Workspace')
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: projectRoot + '/build/winner' }),
    expect.anything(),
  )
  expect(router.currentRoute.value).toMatchObject({
    path: '/workspace/home',
    query: expect.objectContaining({ workspaceId: 'winner' }),
  })
  view.unmount()
  openProject.mockClear()

  const candidateManifest = {
    ...manifest,
    workspaces: [
      ...manifest.workspaces,
      { workspace_id: 'cand_auto_99', workspace_path: projectRoot + '/cand_auto_99' },
    ],
  }
  const candidateSession = {
    ...running,
    id: 'ap-cand',
    sessionId: 'ap-cand',
    workspaceId: 'cand_auto_99',
    pendingDecision: expertDecision,
  }
  const second = await render([candidateSession], '?session=ap-cand')
  window.ecosDesktop!.projectManagement!.readManifest = vi.fn(
    async () => candidateManifest,
  ) as never
  second.api.submitDecision.mockResolvedValue({
    ...candidateSession,
    status: 'cancelled',
    pendingDecision: null,
  })
  await click(second.view, '停止托管并打开专家工作区')
  expect(second.api.submitDecision).toHaveBeenCalledWith({
    projectRoot,
    sessionId: 'ap-cand',
    optionId: 'switch_expert',
  })
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: projectRoot + '/cand_auto_99' }),
    expect.anything(),
  )
  expect(second.router.currentRoute.value).toMatchObject({
    path: '/workspace/home',
    query: expect.objectContaining({ workspaceId: 'cand_auto_99' }),
  })
  void api
})

it('passes useMpc66 and project default frequency to AutopilotLaunch and normalizes projectRoot for runner ownership', async () => {
  const mpcManifest = {
    ...manifest,
    mpc: {
      resource_id: 'mpc66',
      display_name: 'MPC66',
      installed_version: '1.0.0',
      path: '/kits/mpc66',
      spec_path: '/kits/mpc66/macro.json',
      contract_version: 'mpc66_v1',
      design: { index: 0, design_name: 'slot' },
      core_template: {},
    },
    base_design: {
      top_module: 'gcd',
      clock: 'clk',
      parameters: { frequency_max: 240 },
    },
  }
  const operations = [
    {
      operationId: 'op-manual-trail',
      projectRoot,
      workspaceDirectory: projectRoot + '/build/main',
      workspaceId: 'main',
      state: 'running',
    },
  ]
  const { view, api, background } = await render([], '?launch=1', 'detached_daemon', {
    manifestDocument: mpcManifest,
    operations,
  })
  background.runnerSessions = [
    {
      kind: 'autopilot',
      projectRoot: projectRoot + '/',
      workspaceId: 'main',
      sessionId: 'ap-live',
      status: 'running_first_pass',
    },
  ] as typeof background.runnerSessions
  await flushPromises()
  expect(view.find('[role="region"][aria-label="检测到运行中的手动任务"]').exists()).toBe(
    false,
  )

  const goalSelect = view
    .findAll('select')
    .find((s) => s.find('option[value="target_frequency"]').exists())!
  await goalSelect.setValue('target_frequency')
  const freqInput = view.get('input[type=number][max="10000"]')
  expect((freqInput.element as HTMLInputElement).value).toBe('240')

  await view.get('form').trigger('submit')
  await flushPromises()
  expect(api.startAutopilot).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot,
      workspaceId: 'main',
      useMpc66: true,
      goalMode: 'target_frequency',
      targetFrequencyMhz: 240,
    }),
  )
})

it('switches the workspace launch view and its mirrored stages without resetting the form', async () => {
  const { view } = await render([], '?launch=1', 'systemd_user')
  const stop = installDomTranslator(view.element)
  try {
    const hours = view.get('input[type=number]')
    await hours.setValue(6)
    const initial = view.text()
    expect(initial).toContain('systemd --user 后台常驻')
    useI18n().setLocale('en')
    await flushPromises()
    expect(view.text()).not.toMatch(/\p{Script=Han}/u)
    expect(view.text()).toContain('Run as systemd --user daemon')
    useI18n().setLocale('zh-CN')
    await flushPromises()
    expect(view.text()).toBe(initial)
    expect(hours.element).toHaveProperty('value', '6')
  } finally {
    stop()
  }
})
