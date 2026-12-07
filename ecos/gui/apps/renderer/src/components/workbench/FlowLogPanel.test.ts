// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { useI18n } from '@/i18n'
import { expect, it, vi } from 'vitest'
import { StepEnum } from '@/api/type'
import { consumeRequestedStepConfigStep } from '@/composables/stepConfigDialogState'
import FlowLogPanel from './FlowLogPanel.vue'

const askCopilot = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useAskCopilot', () => ({ useAskCopilot: () => ({ askCopilot }) }))

it('filters the visible log, jumps to the mapped source error and opens diagnostic config', async () => {
  const revealLine = vi.fn()
  const wrapper = mount(FlowLogPanel, {
    props: {
      activeStepName: 'place',
      selectedNode: null,
      segments: [
        {
          stepName: 'place',
          tool: 'DreamPlace',
          state: 'failed',
          failed: true,
          missing: false,
        },
      ],
      contentByKey: {
        ['place\u001fDreamPlace']:
          '========\nWARN: density\nERROR: HPWL = inf\nERROR: second',
      },
      executionActive: false,
      loading: false,
      error: null,
      ensureContent: vi.fn().mockResolvedValue(true),
    },
    global: {
      stubs: {
        Dialog: { props: ['visible'], template: '<div v-if="visible"><slot /></div>' },
        FlowLogCodeViewer: defineComponent({
          props: ['content'],
          setup(_props, { expose }) {
            expose({ revealLine })
          },
          template: '<pre>{{ content }}</pre>',
        }),
      },
    },
  })
  const button = (label: string) =>
    wrapper.findAll('button').find((item) => item.text() === label)!
  expect(wrapper.get('pre').text()).not.toContain('========')
  await button('Warnings (1)').trigger('click')
  expect(wrapper.get('pre').text()).toBe('WARN: density')
  await button('Jump to first error').trigger('click')
  expect(revealLine).toHaveBeenCalledExactlyOnceWith(2)
  // Zero-match filter unmounts the viewer; Jump must resolve the remounted viewer after nextTick.
  await wrapper.get('input[type="search"]').setValue('nomatch-xyz')
  expect(wrapper.find('.flow-log-filter-empty').exists()).toBe(true)
  expect(wrapper.find('pre').exists()).toBe(false)
  await button('Jump to first error').trigger('click')
  expect(wrapper.find('.flow-log-filter-empty').exists()).toBe(false)
  expect(revealLine).toHaveBeenCalledTimes(2)
  expect(revealLine).toHaveBeenLastCalledWith(2)
  await button('Errors (2)').trigger('click')
  expect(wrapper.get('pre').text()).toBe('ERROR: HPWL = inf\nERROR: second')
  await wrapper.get('input[type="search"]').setValue('second')
  expect(wrapper.get('pre').text()).toBe('ERROR: second')
  await wrapper.get('[aria-label="Regular expression"]').trigger('click')
  await wrapper.get('input[type="search"]').setValue('[')
  expect(wrapper.get('[role="status"]').text()).toBe('Invalid regular expression.')
  await button('Ask Copilot').trigger('click')
  expect(askCopilot).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      step: 'place',
      title: 'Placement overflow',
      prompt: expect.stringMatching(
        /Errors: 2[\s\S]*Placement overflow[\s\S]*ERROR: HPWL = inf/,
      ),
    }),
  )
  await button('Open Placement Config').trigger('click')
  expect(consumeRequestedStepConfigStep()).toBe(StepEnum.PLACEMENT)
  await wrapper.get('[aria-label="Dismiss Placement overflow"]').trigger('click')
  expect(wrapper.find('.flow-log-diagnostics').exists()).toBe(false)
  await wrapper.get('[aria-label="Collapse log"]').trigger('click')
  expect(wrapper.find('pre').exists()).toBe(false)
  wrapper.unmount()
})

it('distinguishes an empty source from a filter with no matches and clears the filter', async () => {
  const wrapper = mount(FlowLogPanel, {
    props: {
      activeStepName: 'route',
      selectedNode: null,
      segments: [],
      contentByKey: {},
      executionActive: true,
      loading: false,
      error: null,
      ensureContent: vi.fn().mockResolvedValue(true),
    },
    global: {
      stubs: {
        Dialog: true,
        FlowLogCodeViewer: {
          props: ['content'],
          template: '<pre>{{ content || "No log content yet" }}</pre>',
        },
      },
    },
  })
  const { setLocale } = useI18n()
  try {
    expect(wrapper.text()).toContain('Waiting for the first flow step log.')
    await wrapper.setProps({
      segments: [
        {
          stepName: 'route',
          tool: 'ecc',
          state: 'Ongoing',
          failed: false,
          missing: false,
        },
      ],
    })
    expect(wrapper.get('pre').text()).toBe('No log content yet')
    expect(wrapper.find('.flow-log-filter-empty').exists()).toBe(false)
    await wrapper.setProps({ contentByKey: { ['route\u001fecc']: 'route completed' } })
    await wrapper.get('input[type="search"]').setValue('missing')
    expect(wrapper.get('.flow-log-filter-empty').text()).toContain(
      'No log lines match the current filter.',
    )
    expect(wrapper.find('pre').exists()).toBe(false)
    setLocale('zh-CN')
    await nextTick()
    expect(wrapper.get('.flow-log-filter-empty').text()).toContain(
      '没有日志行符合当前筛选条件。',
    )
    for (const label of ['复制日志', '打开日志', '收起日志']) {
      expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
    }
    await wrapper.get('.flow-log-filter-empty button').trigger('click')
    expect(wrapper.get('pre').text()).toBe('route completed')
    expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('')
  } finally {
    setLocale('en')
    wrapper.unmount()
  }
})
