// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { afterEach, expect, it, vi, beforeEach } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { useCopilotStore } from '@/stores/copilotStore'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { activeEntry } from '../entry/desktopAiActions'
import {
  base,
  bridge,
  click,
  solution,
  projectRoot,
  recommendation,
} from '../runnerTestKit'
import DesktopAutoTuningSection from './DesktopAutoTuningSection.vue'

afterEach(() => {
  activeEntry.value = undefined
  delete window.ecosDesktop
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)
const sessionId = 'tune-42'
const input = { projectRoot, sessionId }
const proposal = {
  label: '优化拥塞',
  sets: ['floorplan.core_util=0.4'],
  rationale: '降低密度',
}
const session = {
  ...base,
  id: sessionId,
  sessionId,
  sourceWorkspaceId: 'main',
  currentRound: 1,
  status: 'awaiting_approval',
  budget: { maxRounds: 3, maxWallSec: 14400 },
  targets: { objective: 'balanced' },
  paretoFrontier: [solution],
  rtlRecommendations: [recommendation],
  rounds: [
    {
      roundIndex: 1,
      plannerUsed: 'deterministic',
      pendingProposals: [proposal],
      proposedCandidates: ['synthesis_screen', 'full_candidate'].map(
        (funnelStage, i) => ({
          ...proposal,
          funnelStage,
          workspaceId: 'c' + i,
          status: 'pruned',
          pruneDetails: {
            stage: i ? 'pre_route' : 'synthesis',
            summary: i ? '过度拥塞' : '综合超面积',
            thresholdDetail: '0.9',
            reason: i ? 'pruned_pre_route_congestion' : 'synthesis_screen_eliminated',
          },
        }),
      ),
    },
  ],
}
async function render(rows: unknown[], standalone?: boolean) {
  const { api } = bridge(rows)
  const pinia = createPinia()
  const view = mount(DesktopAutoTuningSection, {
    props: { projectRoot, workspaceId: 'main', standalone },
    global: { plugins: [pinia] },
  })
  await flushPromises()
  return {
    view,
    api,
    copilot: useCopilotStore(pinia),
    background: useBackgroundOperationStore(pinia),
  }
}
it('starts collapsed, launches an isolated deep search with the four hour default and optional limits', async () => {
  const { view, api } = await render([])
  expect(view.find('[aria-label=自动调参]').exists()).toBe(false)
  await click(view, '自动调参')
  await click(view, '启动调参')
  const form = view.get('dialog form')
  expect(form.get('input[type=number]').element).toHaveProperty('value', '4')
  for (const [i, value] of ['power', 'deep_pareto', 'step_approval'].entries())
    await form.findAll('select')[i].setValue(value)
  const warning = form.get('input[aria-describedby="pre-route-risk-note"]')
  expect(warning.element.closest('label')?.textContent).toContain('L2 布线前风险提示')
  expect(form.get('#pre-route-risk-note').text()).toContain('不会自动终止运行')
  expect(warning.element).toHaveProperty('checked', true)
  await warning.setValue(false)
  await warning.setValue(true)
  await form.findAll('input[type=checkbox]')[0].setValue(false)
  await form.findAll('input[placeholder=不限]').at(-1)!.setValue('0')
  api.startTuning.mockResolvedValue(session)
  await form.trigger('submit')
  await flushPromises()
  expect(api.startTuning).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot,
      sourceWorkspaceId: 'main',
      plannerMode: 'step_approval',
      targets: expect.objectContaining({ objective: 'power', maxTdrcCount: 0 }),
      budget: expect.objectContaining({
        mode: 'deep_pareto',
        maxWallSec: 14400,
        enableSynthesisScreen: false,
        enablePreRouteCongestionGate: true,
      }),
    }),
  )
  expect(view.find('dialog').exists()).toBe(false)
})
it('can turn off the L2 warning independently of the synthesis screen', async () => {
  const { view, api } = await render([], true)
  await click(view, '启动调参')
  const form = view.get('dialog form')
  await form.get('input[aria-describedby="pre-route-risk-note"]').setValue(false)
  api.startTuning.mockResolvedValue(session)
  await form.trigger('submit')
  await flushPromises()
  expect(api.startTuning).toHaveBeenCalledWith(
    expect.objectContaining({
      budget: expect.objectContaining({
        mode: 'quick_converge',
        enableSynthesisScreen: true,
        enablePreRouteCongestionGate: false,
      }),
    }),
  )
})
it('resumes step approval with both prune stages, pre-fills Copilot and forwards approved edits', async () => {
  const { view, api, copilot } = await render([session])
  expect(api.subscribe).toHaveBeenCalledWith({ ...input, afterSeq: 0 })
  for (const label of ['第 1 轮', '综合超面积', 'L2 布线前拥塞早停', '过度拥塞'])
    expect(view.text()).toContain(label)
  await view.get('textarea').setValue('floorplan.core_util=0.32')
  await click(view, '问问 AI 怎么选')
  expect(copilot.open).toBe(true)
  expect(copilot.draft).toContain('floorplan.core_util=0.32')
  expect(view.findComponent({ name: 'AiCopilotDrawer' }).exists()).toBe(false)
  await view.get('form').trigger('submit')
  expect(api.approveTuningRound).toHaveBeenCalledWith({
    ...input,
    proposals: [{ ...proposal, sets: ['floorplan.core_util=0.32'] }],
  })
})
it('requires confirmation to switch, opens a native layout and supports harden, handoff and cancellation', async () => {
  const { view, api } = await render([session])
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  await click(view, '预览并采纳')
  expect(view.emitted('openWorkspace')).toBeUndefined()
  await click(view, '预览并采纳')
  expect(view.emitted('openWorkspace')).toEqual([['winner']])
  await click(view, '查看版图')
  expect(api.openLayout).toHaveBeenCalledWith({ ...input, workspaceId: 'winner' })
  await click(view, 'Harden')
  expect(api.hardenTuningCandidate).toHaveBeenCalledWith({
    ...input,
    candidateWorkspaceId: 'winner',
  })
  await click(view, '前往 AI RTL Studio')
  expect(activeEntry.value).toEqual({
    id: 'rtl_studio',
    projectRoot,
    initialPrompt: recommendation.studioPromptHint,
  })
  await click(view, '停止调参')
  expect(api.cancelSession).toHaveBeenCalledWith(input)
})
it('exports only the mirrored receipt with the session filename', async () => {
  const { view } = await render([session])
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:receipt')
  await click(view, '导出调参收据')
  expect(save.mock.instances[0]).toHaveProperty('download', 'tune-42-receipt.json')
  const receipt = JSON.parse(await (blob.mock.calls[0][0] as Blob).text())
  expect(receipt).toMatchObject({
    sessionId,
    roundsCount: 1,
    adoptRequiresConfirmation: true,
  })
  expect(receipt).not.toHaveProperty('rounds')
})

it('shows the tuning panel directly in standalone mode without an active session', async () => {
  const { view } = await render([], true)
  expect(view.find('button[aria-expanded]').exists()).toBe(false)
  expect(view.get('[aria-label=自动调参]').isVisible()).toBe(true)
  await click(view, '启动调参')
  expect(view.find('dialog').exists()).toBe(true)
})

it('refreshes tuning sessions when background runner reports a matching projectRoot with trailing slashes', async () => {
  const { api, background } = await render([], true)
  api.listSessions.mockClear()
  background.runnerSessions = [
    {
      kind: 'tuning',
      projectRoot: projectRoot + '/',
      workspaceId: 'main',
      sessionId: 'tune-new',
      status: 'running_round',
    },
  ] as typeof background.runnerSessions
  await flushPromises()
  expect(api.listSessions).toHaveBeenCalledOnce()
})
