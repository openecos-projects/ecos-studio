// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import type { AiActionSuggestion, AiHostAdapter, LayoutTarget } from '@ecos/ai-core'
import { AI_HOST_KEY, AiActionChips, AiProposalGuardBanner } from '../index'

const targets: LayoutTarget[] = [
  { kind: 'point', xUm: 0, yUm: -3, rule: 'M2' },
  { kind: 'bbox', x1: 0, y1: 1, x2: 2, y2: 3 },
  { kind: 'drc', rule: 'spacing' },
  { kind: 'instance', name: 'u0' },
  { kind: 'net', name: 'clk' },
]
const actions: AiActionSuggestion[] = [
  ...targets.map((layoutTarget) => ({
    id: layoutTarget.kind,
    label: layoutTarget.kind,
    kind: 'jump_layout' as const,
    layoutTarget,
  })),
  { id: 'file', label: 'Open', kind: 'open_file', filePath: 'rtl/a.v', line: 4 },
  { id: 'step', label: 'Go', kind: 'jump_step', stepId: 'sta' },
  {
    id: 'fork',
    label: 'Run',
    kind: 'fork_and_run',
    sets: ['a=1'],
    requiresConfirmation: true,
  },
  { id: 'ask', label: 'Ask', kind: 'prompt', prompt: 'Why?', detail: 'Explain' },
]

it('renders every action and emits its complete target without requiring a host', async () => {
  const wrapper = mount(AiActionChips, { props: { actions } })
  expect(wrapper.classes()).toContain('ecos-ai')
  const buttons = wrapper.findAll('button')
  expect(buttons.map((button) => button.text())).toEqual(
    actions.map((action) => action.label),
  )
  expect(buttons.at(-1)?.attributes('title')).toBe('Explain')
  for (const button of buttons) await button.trigger('click')
  expect(wrapper.emitted('select')).toEqual(actions.map((action) => [action]))
})

it('dispatches only when opted in and enabled', async () => {
  const dispatch = vi.fn()
  const host = { actions: { dispatch } } satisfies Pick<AiHostAdapter, 'actions'>
  const wrapper = mount(AiActionChips, {
    props: { actions },
    global: { provide: { [AI_HOST_KEY]: host } },
  })
  const button = wrapper.get('button')
  await button.trigger('click')
  expect(dispatch).not.toHaveBeenCalled()
  await wrapper.setProps({ autoDispatch: true })
  await button.trigger('click')
  expect(dispatch).toHaveBeenCalledWith(actions[0])
  await wrapper.setProps({ disabled: true })
  expect(button.attributes('disabled')).toBeDefined()
  await button.trigger('click')
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(wrapper.emitted('select')).toHaveLength(2)
})

it('explains confirmation and budget review with semantic tones', async () => {
  const banner = mount(AiProposalGuardBanner)
  expect(banner.text()).toContain('预览卡片')
  for (const tone of ['warn', 'info', 'offline', 'local'] as const) {
    await banner.setProps({ tone, mode: 'expert' })
    expect(banner.attributes('data-tone')).toBe(tone)
    expect(banner.text()).toContain('预算')
  }
})
