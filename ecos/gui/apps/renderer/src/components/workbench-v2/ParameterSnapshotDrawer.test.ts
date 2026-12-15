// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'
import type { WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import ParameterSnapshotDrawer from './ParameterSnapshotDrawer.vue'
import WorkbenchParameters from './WorkbenchParameters.vue'

enableAutoUnmount(afterEach)
afterEach(() => useI18n().setLocale('en'))

const snapshots: WorkspaceIterationSnapshot[] = [
  {
    id: 'old',
    workspaceId: 'ws',
    createdAt: '2026-08-01T05:00:00Z',
    label: 'Initial values',
    source: 'manual',
    sets: ['cts.max_fanout=10'],
  },
  {
    id: 'new',
    workspaceId: 'ws',
    createdAt: '2026-08-03T05:00:00Z',
    label: 'Timing',
    source: 'recipe',
    sets: ['placement:place.target_density=0.7', 'b=2', 'c=3', 'd=4', 'cts.max_fanout=8'],
  },
  {
    id: 'middle',
    workspaceId: 'ws',
    createdAt: '2026-08-02T05:00:00Z',
    label: 'Baseline',
    source: 'restore',
    sets: ['floorplan.core_util=0.6'],
  },
]
function render() {
  return mount(ParameterSnapshotDrawer, { attachTo: document.body, props: { snapshots } })
}

it('shows a compact count and newest-first sources, timestamps and complete saved changes', async () => {
  const wrapper = render()
  const trigger = wrapper.get('button')
  expect(trigger.text()).toContain('Snapshots')
  expect(trigger.get('.wb-pill').text()).toBe('3')
  expect(wrapper.find('dialog').exists()).toBe(false)
  await trigger.trigger('click')
  expect(wrapper.get('dialog').attributes('open')).toBeDefined()
  expect(wrapper.findAll('li strong').map((item) => item.text())).toEqual([
    'Timing',
    'Baseline',
    'Initial values',
  ])
  const newest = wrapper.get('li')
  expect(newest.text()).toContain('#3')
  expect(newest.get('time').attributes('datetime')).toBe(snapshots[1].createdAt)
  expect(newest.get('code').text()).toBe('placement:place.target_density=0.7')
  expect(newest.findAll('code')).toHaveLength(4)
  expect(newest.get('details pre').text()).toBe(snapshots[1].sets.join('\n'))
  for (const source of ['Manual save', 'PPA recipe', 'Snapshot restore'])
    expect(wrapper.text()).toContain(source)
  useI18n().setLocale('zh-CN')
  await nextTick()
  for (const value of [
    '本地参数快照',
    '手动保存',
    '优化方案',
    '恢复快照',
    '应用回滚',
    '派生工作区',
  ])
    expect(wrapper.text()).toContain(value)
})

it('dismisses with Escape, a backdrop click or Close and restores toolbar focus', async () => {
  const wrapper = render()
  const trigger = wrapper.get('button')
  await trigger.trigger('click')
  await wrapper.get('dialog').trigger('keydown', { key: 'Escape' })
  expect(wrapper.find('dialog').exists()).toBe(false)
  expect(document.activeElement).toBe(trigger.element)
  await trigger.trigger('click')
  await wrapper.get('section').trigger('click')
  expect(wrapper.find('dialog').exists()).toBe(true)
  await wrapper.get('dialog').trigger('click')
  expect(trigger.attributes('aria-expanded')).toBe('false')
  await trigger.trigger('click')
  await wrapper.get('[aria-label="Close"]').trigger('click')
  expect(wrapper.find('dialog').exists()).toBe(false)
})

it.each(['apply', 'fork'] as const)(
  'emits %s with the selected snapshot and closes',
  async (action) => {
    const wrapper = render()
    await wrapper.get('button').trigger('click')
    const button = wrapper
      .get('li')
      .findAll('button')
      .find((item) => item.text().toLowerCase() === action)!
    await button.trigger('click')
    expect(wrapper.emitted(action)).toEqual([[snapshots[1]]])
    expect(wrapper.find('dialog').exists()).toBe(false)
  },
)

it('disables an empty history and closes a drawer when editing locks', async () => {
  const wrapper = render()
  await wrapper.setProps({ snapshots: [] })
  const trigger = wrapper.get('button')
  expect(trigger.get('.wb-pill').text()).toBe('0')
  expect(trigger.attributes('disabled')).toBeDefined()
  await wrapper.setProps({ snapshots })
  await trigger.trigger('click')
  await wrapper.setProps({ disabled: true })
  expect(wrapper.find('dialog').exists()).toBe(false)
  expect(trigger.attributes('disabled')).toBeDefined()
})

it('keeps the parameter toolbar compatible and forwards both snapshot actions', async () => {
  const wrapper = mount(WorkbenchParameters, {
    props: { steps: [], metrics: {}, applyRequest: 0, busy: false },
    global: {
      stubs: {
        PpaRecipeBar: true,
        WorkspaceStepConfigDialog: {
          template: '<div><slot name="toolbar" :locked="false" /></div>',
        },
      },
    },
  })
  const drawer = wrapper.getComponent(ParameterSnapshotDrawer)
  expect(drawer.props('snapshots')).toEqual([])
  await wrapper.setProps({ snapshots })
  for (const action of ['apply', 'fork'] as const) {
    drawer.vm.$emit(action, snapshots[0])
    expect(wrapper.emitted(action + '-snapshot')).toEqual([[snapshots[0]]])
  }
  await wrapper.setProps({ busy: true })
  expect(drawer.props('disabled')).toBe(true)
})
