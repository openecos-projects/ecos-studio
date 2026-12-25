// @vitest-environment happy-dom
import { useI18n } from '@/i18n'

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, expect, it, vi, beforeEach } from 'vitest'
import { AiAutoClosurePanel, AiAutoTuningPanel } from '@ecos/ai-ui'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { base, bridge, click, projectRoot } from '../runnerTestKit'
import WorkspaceAiToolsView from './WorkspaceAiToolsView.vue'

const { openProject, autoClosureStatus } = vi.hoisted(() => ({
  openProject: vi.fn(async () => true),
  autoClosureStatus: vi.fn(async () => ({ candidates: [] })),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: { value: { path: projectRoot + '/build/main' } },
    openProject,
  }),
}))
vi.mock('@/api/aiWorkspace', () => ({ aiWorkspaceApi: { autoClosureStatus } }))
vi.mock('@/composables/usePowerSummary', () => ({
  usePowerSummary: () => ({ summary: { value: null } }),
}))
vi.mock('@/composables/useStepDetails', () => ({
  useLvsSummary: () => ({ summary: { value: null } }),
  useAntennaSummary: () => ({ summary: { value: null } }),
}))

afterEach(() => {
  delete window.ecosDesktop
  vi.clearAllMocks()
})
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)

const tuningId = 'tune-42'
const tuningSession = {
  ...base,
  id: tuningId,
  sessionId: tuningId,
  sourceWorkspaceId: 'main',
  currentRound: 1,
  status: 'cancelled',
  budget: { maxRounds: 3, stagnationLimit: 2 },
  targets: { objective: 'balanced' },
  rounds: [],
}

async function render(query = '', sessions: unknown[] = []) {
  const { api } = bridge(sessions)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace/ai-tools', component: WorkspaceAiToolsView },
      { path: '/workspace/home', component: { template: '<div />' } },
      { path: '/workspace/autopilot', component: { template: '<div />' } },
    ],
  })
  await router.push('/workspace/ai-tools' + query)
  const pinia = createPinia()
  const view = mount(WorkspaceAiToolsView, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return {
    view,
    router,
    api,
    background: useBackgroundOperationStore(pinia),
    backend: useBackendWorkspaceSession(pinia),
  }
}

it('shows the workspace and both tabs, expands each panel directly, and returns to Flow', async () => {
  const { view, router } = await render()
  expect(view.text()).toContain('GCD / main')
  const tabs = view.get('[role=tablist]')
  expect(tabs.attributes('aria-label')).toBe('AI 调参与收敛')
  expect(tabs.findAll('button').map((button) => button.text())).toEqual([
    'AI 自动调参',
    'ICS55 9T 自动收敛',
  ])
  expect(tabs.get('#ai-tools-tab-tuning').attributes('aria-selected')).toBe('true')
  expect(view.getComponent(AiAutoTuningPanel).isVisible()).toBe(true)
  expect(view.find('.tuning > .wb-row').exists()).toBe(false)
  expect(autoClosureStatus).not.toHaveBeenCalled()

  await tabs.trigger('keydown', { key: 'ArrowRight' })
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ tab: 'closure' })
  expect(tabs.get('#ai-tools-tab-closure').attributes('aria-selected')).toBe('true')
  expect(view.getComponent(AiAutoClosurePanel).isVisible()).toBe(true)
  expect(view.find('.closure-section button[aria-expanded]').exists()).toBe(false)
  expect(autoClosureStatus).toHaveBeenCalledExactlyOnceWith({ projectRoot })
  await click(view, '← 返回工作区 Flow')
  expect(router.currentRoute.value.fullPath).toBe('/workspace/home')
})

it('loads closure from the tab query and selects the requested tuning session when the URL changes', async () => {
  const { view, router, api } = await render('?tab=closure', [tuningSession])
  expect(view.get('#ai-tools-tab-closure').attributes('aria-selected')).toBe('true')
  expect(view.getComponent(AiAutoClosurePanel).isVisible()).toBe(true)
  await router.push({ query: { tab: 'closure', tuning: tuningId } })
  await flushPromises()
  expect(view.get('#ai-tools-tab-tuning').attributes('aria-selected')).toBe('true')
  expect(view.getComponent(AiAutoTuningPanel).props('selectedSessionId')).toBe(tuningId)
  expect(api.listSessions).toHaveBeenCalledWith({ projectRoot })
  await click(view, 'ICS55 9T 自动收敛')
  expect(router.currentRoute.value.query).toEqual({ tab: 'closure' })
})

it('keeps the tuning deep link in sync after launching and switching sessions', async () => {
  const { view, router, api } = await render('?workspaceId=main&tuning=' + tuningId, [
    tuningSession,
  ])
  const panel = view.getComponent(AiAutoTuningPanel)
  expect(panel.props('selectedSessionId')).toBe(tuningId)
  const nextId = 'tune-43'
  api.startTuning.mockResolvedValue({
    ...tuningSession,
    id: nextId,
    sessionId: nextId,
    status: 'running_round',
  })
  await click(view, '启动调参')
  await view.get('dialog form').trigger('submit')
  await flushPromises()
  expect(panel.props('selectedSessionId')).toBe(nextId)
  expect(router.currentRoute.value.query).toEqual({ workspaceId: 'main', tuning: nextId })

  await panel.get('select').setValue(tuningId)
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({
    workspaceId: 'main',
    tuning: tuningId,
  })
})

it('shows live badges scoped to the workspace and opens the active Autopilot session', async () => {
  const { view, router, background, backend } = await render('?tuning=' + tuningId, [
    tuningSession,
  ])
  background.runnerSessions = [
    {
      kind: 'tuning',
      projectRoot,
      workspaceId: 'other',
      sessionId: 'other',
      status: 'running_round',
    },
    {
      kind: 'tuning',
      projectRoot,
      workspaceId: 'main',
      sessionId: tuningId,
      status: 'awaiting_approval',
    },
    {
      kind: 'autopilot',
      projectRoot,
      workspaceId: 'main',
      sessionId: 'ap-123',
      status: 'running_first_pass',
    },
  ] as typeof background.runnerSessions
  const unavailable = { status: 'unavailable' as const, issues: [] }
  backend.projection = {
    status: 'ready',
    data: {
      identity: { projectName: 'GCD', workspaceName: 'main' },
      flow: unavailable,
      checklist: unavailable,
      qor: unavailable,
      keyMetrics: unavailable,
      baselineComparison: unavailable,
      configuration: {
        status: 'ready',
        issues: [],
        data: {
          pdk: 'ICS55',
          design: 'gcd',
          topModule: 'gcd',
          clock: 'clk',
          frequencyMaxMhz: 100,
          coreUtilization: 0.75,
          dieArea: null,
          maxFanout: null,
          mpcDisplayName: null,
          mpcConstraints: null,
        },
      },
    },
  }
  await nextTick()
  expect(view.get('#ai-tools-tab-tuning').text()).toContain('待批准')
  expect(view.get('#ai-tools-tab-closure').text()).toContain('建议探索')
  await click(view, 'AI 托管')
  expect(router.currentRoute.value).toMatchObject({
    path: '/workspace/autopilot',
    query: { session: 'ap-123' },
  })
})

it.each(['openWorkspace', 'openSignoff'] as const)(
  'opens the candidate workspace via %s',
  async (event) => {
    const { view, router } = await render('?tab=closure')
    view.getComponent(AiAutoClosurePanel).vm.$emit(event, 'winner')
    await flushPromises()
    expect(openProject).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: projectRoot + '/build/winner' }),
      expect.objectContaining({ projectContext: { projectRoot, projectName: 'GCD' } }),
    )
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/home',
      query: {
        projectRoot,
        projectName: 'GCD',
        workspaceId: 'winner',
        ...(event === 'openSignoff' ? { tab: 'signoff' } : {}),
      },
    })
  },
)

it('matches active Autopilot runner sessions even when projectRoot has trailing slashes', async () => {
  const { view, background } = await render()
  background.runnerSessions = [
    {
      kind: 'autopilot',
      projectRoot: projectRoot + '/',
      workspaceId: 'main',
      sessionId: 'ap-slash',
      status: 'running_first_pass',
    },
  ] as typeof background.runnerSessions
  await nextTick()
  expect(view.text()).toContain('AI 托管 · 运行中')
})
