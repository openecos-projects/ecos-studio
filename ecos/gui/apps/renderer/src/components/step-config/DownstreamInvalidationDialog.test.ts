// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import { StepEnum } from '@/api/type'
import DownstreamInvalidationDialog from './DownstreamInvalidationDialog.vue'
import { computeDownstreamInvalidation } from './stepInvalidationPreview'

it('shows values and affected stages and emits each explicit decision', async () => {
  const step = StepEnum.PLACEMENT
  const preview = computeDownstreamInvalidation(
    [
      {
        step,
        stepLabel: 'Place',
        persistedStepId: 'placement',
        param: 'place.target_density',
        baseRevision: 1,
        committedValue: 0.5,
        after: 0.6,
      },
    ],
    [{ path: step, stepId: 'placement', label: 'Place', state: 'running' }],
  )
  const wrapper = mount(DownstreamInvalidationDialog, {
    props: { preview },
    global: {
      stubs: {
        Dialog: { props: ['header'], template: '<div>{{ header }}<slot /></div>' },
      },
    },
  })
  expect(wrapper.text()).toContain('Placement · Target Density')
  expect(wrapper.text()).toContain('place.target_density')
  expect(wrapper.text()).toContain('0.5 → 0.6')
  expect(wrapper.text()).toContain('Executed steps affected by these changes')
  expect(wrapper.text()).toContain('Save & Rerun Full Flow')
  try {
    useI18n().setLocale('zh-CN')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Placement · 目标密度')
    expect(wrapper.text()).toContain('place.target_density')
    expect(wrapper.text()).toContain('保存并重新运行完整流程')
  } finally {
    useI18n().setLocale('en')
    await wrapper.vm.$nextTick()
  }
  for (const button of wrapper.findAll('button')) await button.trigger('click')
  expect(wrapper.emitted('cancel')).toEqual([[]])
  expect(wrapper.emitted('save')).toEqual([[false], [true]])
  await wrapper.setProps({ disabled: true })
  expect(wrapper.findAll('button[disabled]')).toHaveLength(2)
})

it('describes pending removal and offers only cancel and save when impact is unknown', async () => {
  const preview = computeDownstreamInvalidation(
    [
      {
        step: StepEnum.PLACEMENT,
        stepLabel: 'Place',
        persistedStepId: 'placement',
        param: 'place.placement_initial_learning_rate_max',
        baseRevision: 1,
        committedValue: 0.1,
        after: null,
      },
    ],
    [],
    { flowProjectionAvailable: false },
  )
  const wrapper = mount(DownstreamInvalidationDialog, {
    props: { preview },
    global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
  })
  expect(wrapper.text()).toContain(
    '0.1 → Remove workspace override (restore inherited baseline)',
  )
  expect(wrapper.get('[role="alert"]').text()).toBe(
    'Flow execution state is unavailable. Saving may invalidate previously executed steps.',
  )
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
    'Cancel',
    'Save',
  ])
  try {
    useI18n().setLocale('zh-CN')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('0.1 → 移除工作区覆盖（恢复继承基线）')
    expect(wrapper.get('[role="alert"]').text()).toBe(
      '流程执行状态不可用。保存可能使已执行的步骤失效。',
    )
  } finally {
    useI18n().setLocale('en')
  }
  for (const button of wrapper.findAll('button')) await button.trigger('click')
  expect(wrapper.emitted('cancel')).toEqual([[]])
  expect(wrapper.emitted('save')).toEqual([[false]])
  wrapper.unmount()
})
