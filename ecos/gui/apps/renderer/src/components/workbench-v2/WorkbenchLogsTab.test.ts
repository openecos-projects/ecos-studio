// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { studioSourcesApi } from '@/api/studioSources'
import type { FlowLogSegment, FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import { useI18n } from '@/i18n'
import WorkbenchLogsTab from './WorkbenchLogsTab.vue'
import { stepLogKey } from './workbenchLogTools'

vi.mock('@/api/studioSources', () => ({
  studioSourcesApi: { readWorkspaceStepLog: vi.fn() },
}))

const synth: FlowLogSegment = {
  stepName: 'Synthesis',
  tool: 'yosys',
  state: 'Success',
  failed: false,
  missing: false,
  contentComplete: true,
}
const sta: FlowLogSegment = {
  stepName: 'STA',
  tool: 'ecc',
  state: 'Success',
  failed: false,
  missing: false,
}
const projectRoot = '/work/design'
const workspacePath = projectRoot + '/current'
const baseline = projectRoot + '/baseline'
const readLog = vi.mocked(studioSourcesApi.readWorkspaceStepLog)
const cleanups: (() => void)[] = []

beforeEach(() => {
  useI18n().setLocale('en')
  readLog.mockReset().mockResolvedValue({
    found: true,
    content: '20261205 07:38:58 Warning: same\nWNS -0.12\n',
    truncated: false,
  })
})
afterEach(() => cleanups.splice(0).forEach((unmount) => unmount()))

function setup(overrides: Partial<InstanceType<typeof WorkbenchLogsTab>['$props']> = {}) {
  const ensureContent = vi.fn(async (segment: FlowLogSegment) => {
    logView.contentByKey[stepLogKey(segment)] = 'WNS 0.08\nWarning: sta rtl/top.sv:12\n'
    segment.contentComplete = true
    return true
  })
  const logView = reactive<FlowLogViewProps>({
    workspacePath,
    activeStepName: 'Synthesis',
    contentByKey: {
      [stepLogKey(synth)]: '20261205 09:38:58 Warning: same\nWNS 0.10\n',
    },
    ensureContent,
    error: null,
    executionActive: false,
    loading: false,
    segments: [{ ...synth }, { ...sta }],
  })
  const wrapper = mount(WorkbenchLogsTab, {
    props: {
      step: 'Synthesis',
      steps: ['Synthesis', 'STA'],
      flowSteps: ['CTS'],
      projectRoot,
      baselineWorkspaceId: 'baseline',
      baselineWorkspacePath: baseline,
      logView,
      historyLog: '',
      logLoading: false,
      runs: [],
      ...overrides,
    },
    global: { stubs: { BackendLiveLogDock: true, WorkbenchRunHistory: true } },
  })
  cleanups.push(() => wrapper.unmount())
  const button = (label: string) =>
    wrapper.findAll('button').find((item) => item.text() === label)!
  return { wrapper, button, ensureContent }
}

describe('WorkbenchLogsTab', () => {
  it('starts in Current Log and hides empty history and extra panels', () => {
    const { wrapper, button, ensureContent } = setup()
    expect(button('Current Log').attributes('aria-pressed')).toBe('true')
    expect(
      wrapper.getComponent({ name: 'BackendLiveLogDock' }).props('segments'),
    ).toMatchObject([synth])
    expect(wrapper.findComponent({ name: 'WorkbenchRunHistory' }).exists()).toBe(false)
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
    expect(ensureContent).not.toHaveBeenCalled()
    expect(readLog).not.toHaveBeenCalled()
  })

  it('loads unselected steps on search and offers step and source jumps', async () => {
    const { wrapper, button, ensureContent } = setup()
    await button('Search All Steps').trigger('click')
    expect(ensureContent).not.toHaveBeenCalled()
    await wrapper.get('input[type="search"]').setValue('warning')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(ensureContent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(sta))
    expect(wrapper.findAll('.log-match')).toHaveLength(2)
    await button('rtl/top.sv:12 ↗').trigger('click')
    expect(wrapper.emitted('open-source')).toEqual([[{ file: 'rtl/top.sv', line: 12 }]])
    await wrapper.findAll('.log-match')[1]!.trigger('click')
    expect(wrapper.emitted('select-step')).toEqual([['STA']])
    await wrapper.setProps({ step: 'STA' })
    expect(button('Current Log').attributes('aria-pressed')).toBe('true')
    expect(
      wrapper.getComponent({ name: 'BackendLiveLogDock' }).props('segments'),
    ).toMatchObject([expect.objectContaining({ stepName: 'STA' })])
  })

  it('shows invalid regex feedback without loading logs', async () => {
    const { wrapper, button, ensureContent } = setup()
    await button('Search All Steps').trigger('click')
    await button('.*').trigger('click')
    await wrapper.get('input[type="search"]').setValue('[')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.get('[role="alert"]').text()).toBe('Invalid regular expression.')
    expect(ensureContent).not.toHaveBeenCalled()
  })

  it('compares the selected log, toggles normalization, and picks another flow step', async () => {
    const { wrapper, button, ensureContent } = setup()
    await button('Diff vs Baseline').trigger('click')
    await flushPromises()
    expect(readLog).toHaveBeenCalledExactlyOnceWith({
      projectRoot,
      workspacePath: baseline,
      stepName: 'Synthesis',
      tool: 'yosys',
    })
    expect(wrapper.get('.diff-summary').text()).toMatch(/\+1\s*\/\s*-1/)
    expect(wrapper.get('.diff-added').text()).toContain('WNS 0.10')
    expect(wrapper.get('.diff-removed').text()).toContain('WNS -0.12')
    await wrapper.get('input[type="checkbox"]').setValue(false)
    expect(wrapper.get('.diff-summary').text()).toMatch(/\+2\s*\/\s*-2/)
    expect(readLog).toHaveBeenCalledTimes(1)
    await wrapper.get('select').setValue('STA')
    await flushPromises()
    expect(readLog).toHaveBeenLastCalledWith({
      projectRoot,
      workspacePath: baseline,
      stepName: 'STA',
      tool: 'ecc',
    })
    expect(ensureContent).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.log-diff').text()).toContain('WNS 0.08')
    await wrapper.get('select').setValue('CTS')
    await flushPromises()
    expect(wrapper.text()).toContain('No current log is available for this step.')
  })

  it('ignores a stale baseline response after changing steps', async () => {
    let resolveOld!: (result: Awaited<ReturnType<typeof readLog>>) => void
    readLog.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve
      }),
    )
    const { wrapper, button } = setup()
    await button('Diff vs Baseline').trigger('click')
    await wrapper.get('select').setValue('STA')
    await flushPromises()
    resolveOld({ found: true, content: 'stale baseline', truncated: false })
    await flushPromises()
    expect(wrapper.get('.log-diff').text()).toContain('WNS -0.12')
    expect(wrapper.text()).not.toContain('stale baseline')
  })

  it('explains why diff is disabled when the current workspace is the baseline', async () => {
    const { button } = setup({ baselineWorkspacePath: 'current' })
    expect(button('Diff vs Baseline').attributes('disabled')).toBeDefined()
    expect(button('Diff vs Baseline').attributes('title')).toBe(
      'This workspace is the baseline.',
    )
    await button('Diff vs Baseline').trigger('click')
    expect(readLog).not.toHaveBeenCalled()
  })
})
