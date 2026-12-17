// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { buildAutopilotDecisionCopilotPrompt } from '@ecos/ai-core/autopilot'
import { useCopilotStore } from '@/stores/copilotStore'
import { activeEntry } from '../entry/desktopAiActions'
import {
  base,
  bridge,
  click,
  solution,
  projectRoot,
  recommendation,
} from '../runnerTestKit'
import WorkspaceAutopilotView from './WorkspaceAutopilotView.vue'

const { openProject, currentProject } = vi.hoisted(() => ({
  openProject: vi.fn(async () => true),
  currentProject: { value: { path: '/work/gcd/build/main' } },
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, openProject }),
}))
afterEach(() => {
  activeEntry.value = undefined
  delete window.ecosDesktop
  vi.clearAllMocks()
})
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
) {
  const { api, off } = bridge(rows, mode)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace/autopilot', component: WorkspaceAutopilotView },
      { path: '/workspace/home', component: {} },
    ],
  })
  await router.push('/workspace/autopilot' + query)
  const pinia = createPinia()
  const view = mount(WorkspaceAutopilotView, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return { view, router, api, off, copilot: useCopilotStore(pinia) }
}
it.each(['confirm_before_edit', 'auto_fix_with_fastcheck', 'never_edit'])(
  'requires fresh confirmation for %s and launches with the local budget',
  async (policy) => {
    const { view, api } = await render([running], '?launch=1', 'systemd_user')
    expect(view.text()).toContain('systemd --user 后台常驻')
    expect(view.text()).toContain('loginctl enable-linger')
    expect(view.get('input[type=number]').element).toHaveProperty('value', '4')
    expect(view.findAll('[data-stage]')).toHaveLength(6)
    expect(api.subscribe).not.toHaveBeenCalled()
    await view.findAll('select').at(-1)!.setValue(policy)
    await view.get('form').trigger('submit')
    expect(api.startAutopilot).not.toHaveBeenCalled()
    await view.get('input[type=checkbox]').setValue(true)
    await view.get('form').trigger('submit')
    expect(api.startAutopilot).toHaveBeenCalledWith(
      expect.objectContaining({
        projectRoot,
        workspaceId: 'main',
        rtlPolicy: policy,
        budget: { maxWallSec: 14400, maxRepairRounds: 5 },
      }),
    )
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
  expect(router.currentRoute.value.path).toBe('/workspace/home')
  expect(router.currentRoute.value.query).toEqual({
    tuning: sessionId,
    projectRoot,
    workspaceId: 'main',
  })
  expect(api.subscribe).not.toHaveBeenCalled()
})
