// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildIcs55_9tClosureRecipes } from '@ecos/ai-core/closure'
import DesktopAutoClosureSection from './DesktopAutoClosureSection.vue'
const { autoClosureStatus, launchAutoClosure, selectBaseline, openCandidate, store } =
  vi.hoisted(() => ({
    autoClosureStatus: vi.fn(),
    launchAutoClosure: vi.fn(),
    selectBaseline: vi.fn(),
    openCandidate: vi.fn(),
    store: {
      experienceMode: 'beginner',
      status: { config: { policy: 'candidate' } } as {
        config: { policy: 'read-only' | 'candidate' | 'workspace-write' }
      } | null,
      openSettings: vi.fn(),
      refresh: vi.fn(),
    },
  }))
vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: { autoClosureStatus, launchAutoClosure, selectBaseline, openCandidate },
}))
vi.mock('@/stores/copilotStore', () => ({ useCopilotStore: () => store }))
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)
const winner = {
  workspaceId: 'cand_closure_9t_timing_9t',
  recipe: 'timing_9t',
  status: 'success',
  score: 85,
  feasibility: 'PASS',
  wns: 0.1,
}
const status = {
  bestWorkspaceId: winner.workspaceId,
  candidates: [winner, { ...winner, workspaceId: 'bad', status: 'failed', score: 100 }],
}
const props = { projectRoot: '/project', metrics: { setupWnsNs: -0.1 } }
beforeEach(() => {
  vi.resetAllMocks()
  store.experienceMode = 'beginner'
  store.status = { config: { policy: 'candidate' } }
  autoClosureStatus.mockResolvedValue(status)
  launchAutoClosure.mockResolvedValue(status)
  selectBaseline.mockResolvedValue({ ...status, baselineWorkspaceId: winner.workspaceId })
})
it('launches only selected mirrored recipes with the candidate prefix and no cloud quota', async () => {
  autoClosureStatus.mockResolvedValue({ candidates: [] })
  const section = mount(DesktopAutoClosureSection, {
    props: { ...props, workspaceId: 'source' },
  })
  await flushPromises()
  expect(section.text()).not.toMatch(/配额|额度/)
  const expected = buildIcs55_9tClosureRecipes({}, props.metrics).map((r) => r.id)
  expect(expected).toEqual(['timing_9t', 'balanced_9t', 'congestion_9t'])
  await section.get('.launch-btn').trigger('click')
  await flushPromises()
  expect(launchAutoClosure).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot: '/project',
      sourceWorkspaceId: 'source',
      policy: 'candidate',
      prefix: 'cand_closure_9t',
      recipes: expected,
    }),
  )
  expect(section.emitted('refresh')).toHaveLength(1)
  expect(section.get('.winner-banner').text()).toContain(winner.workspaceId)
  await section.get('.winner-banner button').trigger('click')
  await flushPromises()
  expect(selectBaseline).toHaveBeenCalledWith({
    projectRoot: '/project',
    workspaceId: winner.workspaceId,
  })
  expect(section.emitted('refresh')).toHaveLength(2)
  expect(section.text()).toContain('当前基线')
  expect(section.text()).not.toContain('workspace-write')
})
it('keeps a Hold selection in displayed order and omits the deselected recipe', async () => {
  const metrics = { setupWnsNs: 0.2, holdWnsNs: -0.04, drcCount: 0 }
  const expected = buildIcs55_9tClosureRecipes({}, metrics)
  const section = mount(DesktopAutoClosureSection, {
    props: { ...props, workspaceId: 'source', metrics },
  })
  await flushPromises()
  const toggles = section.findAll('.recipe-toggle input')
  expect(toggles).toHaveLength(3)
  expect(toggles.map((toggle) => toggle.attributes('aria-label'))).toEqual(
    expected.map((recipe) => '选择配方 ' + recipe.title),
  )
  await toggles.at(-1)!.setValue(false)
  await section.get('.launch-btn').trigger('click')
  await flushPromises()
  expect(launchAutoClosure).toHaveBeenCalledWith(
    expect.objectContaining({ recipes: expected.slice(0, 2).map((r) => r.id) }),
  )
})
it('keeps expert workbench compact and delegates promotion, switching and native viewer', async () => {
  store.experienceMode = 'expert'
  store.status = { config: { policy: 'workspace-write' } }
  const section = mount(DesktopAutoClosureSection, { props })
  expect(autoClosureStatus).not.toHaveBeenCalled()
  expect(section.text()).not.toMatch(/RTL Studio|导入本地 RTL|RTL 快速评估/)
  await section.get('button[aria-expanded=false]').trigger('click')
  await flushPromises()
  const request = { projectRoot: '/project', workspaceId: winner.workspaceId }
  await section.get('.winner-banner button').trigger('click')
  await flushPromises()
  expect(selectBaseline).toHaveBeenCalledWith(request)
  expect(section.text()).toContain('当前基线')
  const buttons = section.findAll('.row-actions button')
  await buttons[1].trigger('click')
  expect(section.emitted('openWorkspace')).toEqual([[winner.workspaceId]])
  await buttons[2].trigger('click')
  expect(openCandidate).toHaveBeenCalledWith(request)
})
it('disables launches for read-only policy, still allows baseline promotion, and discards responses after project changes', async () => {
  store.status = { config: { policy: 'read-only' } }
  const delayed = Promise.withResolvers<typeof status>()
  autoClosureStatus
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue({ candidates: [] })
  const section = mount(DesktopAutoClosureSection, { props })
  expect(section.get('.launch-btn').attributes('disabled')).toBeDefined()
  await section
    .findAll('button')
    .find((button) => button.text() === '切换权限设置')!
    .trigger('click')
  expect(store.openSettings).toHaveBeenCalledOnce()
  await section.setProps({ projectRoot: '/other' })
  delayed.resolve(status)
  await flushPromises()
  expect(section.text()).not.toContain(winner.workspaceId)
  expect(autoClosureStatus).toHaveBeenLastCalledWith({ projectRoot: '/other' })
})

it('refreshes Copilot status on mount when status is null and promotes baseline under read-only policy', async () => {
  store.status = null
  mount(DesktopAutoClosureSection, { props })
  await flushPromises()
  expect(store.refresh).toHaveBeenCalledOnce()

  store.status = { config: { policy: 'read-only' } }
  const readOnlySection = mount(DesktopAutoClosureSection, { props })
  await flushPromises()
  const promoteButton = readOnlySection
    .findAll('button')
    .find((button) => button.text() === '设为基线')
  expect(promoteButton).toBeDefined()
  await promoteButton!.trigger('click')
  await flushPromises()
  expect(selectBaseline).toHaveBeenCalledWith({
    projectRoot: '/project',
    workspaceId: winner.workspaceId,
  })
})

it('polls active candidates until completion and stops when collapsed', async () => {
  vi.useFakeTimers()
  try {
    autoClosureStatus.mockResolvedValueOnce({
      candidates: [{ ...winner, status: 'running' }],
    })
    const section = mount(DesktopAutoClosureSection, { props })
    await flushPromises()
    expect(section.find('.winner-banner').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(4000)
    expect(section.get('.winner-banner').text()).toContain(winner.workspaceId)
    await section.get('[aria-expanded=true]').trigger('click')
    await vi.advanceTimersByTimeAsync(8000)
    expect(autoClosureStatus).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('refreshes and shows the panel directly on the dedicated page in expert mode', async () => {
  store.experienceMode = 'expert'
  const section = mount(DesktopAutoClosureSection, {
    props: { projectRoot: '/project', standalone: true },
  })
  await flushPromises()
  expect(autoClosureStatus).toHaveBeenCalledExactlyOnceWith({ projectRoot: '/project' })
  expect(section.find('button[aria-expanded]').exists()).toBe(false)
  expect(section.get('.launch-btn').isVisible()).toBe(true)
  expect(section.text()).not.toMatch(/RTL Studio|导入本地 RTL|RTL 快速评估/)
})
