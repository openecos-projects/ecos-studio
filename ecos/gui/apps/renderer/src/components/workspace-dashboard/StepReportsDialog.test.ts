// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import StepReportsDialog from './StepReportsDialog.vue'
import type { DashboardFlowStep } from './flowDashboardData'

const { refresh, openFind, writeText } = vi.hoisted(() => ({
  refresh: vi.fn(),
  openFind: vi.fn(),
  writeText: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/composables/useStepReportsBrowser', () => ({
  useStepReportsBrowser() {
    const selectedPath = ref('')
    const content = ref('')
    return {
      files: ref([
        {
          label: 'report/sta/SS/max_fanout.rpt',
          path: '/work/report/sta/SS/max_fanout.rpt',
        },
        { label: 'reports/sta/TT/setup.rpt', path: '/work/reports/sta/TT/setup.rpt' },
      ]),
      selectedPath,
      content,
      refresh,
      selectReport(file: { path: string }) {
        selectedPath.value = file.path
        content.value = 'report body'
      },
      loading: ref(false),
      truncated: ref(false),
      contentLoading: ref(false),
      error: ref(''),
      contentError: ref(''),
    }
  },
}))
vi.mock('@/components/flowLogCopy', () => ({
  copyFlowLogText: async (value: string) => {
    await writeText(value)
    return { ok: true }
  },
}))

it('expands matching folders and provides preview, find, copy and refresh actions', async () => {
  const step: DashboardFlowStep = {
    id: 'sta',
    label: 'STA',
    path: 'sta',
    status: 'succeeded',
    runtime: '',
    peakMemoryMb: null,
    checklist: [],
    checkState: 'passed',
    thumbnail: null,
    macroPlacementSource: null,
  }
  const wrapper = mount(StepReportsDialog, {
    props: { step },
    global: {
      stubs: {
        Dialog: { template: '<div><slot /></div>' },
        FlowLogCodeViewer: defineComponent({
          props: ['content'],
          setup(_props, { expose }) {
            expose({ openFind })
          },
          template: '<pre>{{ content }}</pre>',
        }),
      },
    },
  })
  expect(wrapper.get('button[title="sta"]').attributes('aria-expanded')).toBe('false')
  await wrapper.get('button[title="sta"]').trigger('click')
  expect(wrapper.get('button[title="sta"]').attributes('aria-expanded')).toBe('true')
  expect(wrapper.find('button[title="sta/TT"]').exists()).toBe(true)
  await wrapper.get('input[type="search"]').setValue('FANOUT')
  expect(wrapper.find('button[title="sta/TT"]').exists()).toBe(false)
  await wrapper.get('button[title="sta/SS/max_fanout.rpt"]').trigger('click')
  expect(wrapper.get('pre').text()).toBe('report body')
  const button = (label: string) =>
    wrapper.findAll('button').find((item) => item.text() === label)!
  await button('Find (Ctrl+F)').trigger('click')
  expect(openFind).toHaveBeenCalledOnce()
  await button('Copy report').trigger('click')
  await button('Copy path').trigger('click')
  await flushPromises()
  expect(writeText.mock.calls).toEqual([
    ['report body'],
    ['/work/report/sta/SS/max_fanout.rpt'],
  ])
  await wrapper.get('button[aria-label="Refresh reports"]').trigger('click')
  expect(refresh).toHaveBeenCalledOnce()
  wrapper.unmount()
})
