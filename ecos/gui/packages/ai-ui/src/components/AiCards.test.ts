// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import {
  AiActionChips,
  AiQuickChips,
  AiModelStatusBadge,
  AiProjectConfigCard,
  AiTuningLaunchCard,
  AiJobTrackerCard,
  AiFailureTriageCard,
  AiStepDiagnosticCard,
  type AiQuickChip,
  type AiJobTrackerItemData,
  type AiFailureTriageSummary,
  type AiStepDiagnosticData,
  type AiModelCapabilityBadgeState,
  type AiProjectConfigProposalCardData,
  type AiTuningLaunchProposalCardData,
} from '../index'

it('keeps draft and direct-send chips distinct and disables selection', async () => {
  const chips: AiQuickChip[] = [
    { id: '1', label: '诊断', prompt: '立即诊断', autoSend: true, tone: 'rescue' },
    { id: '2', label: '优化', prompt: '检查时序', autoSend: false, tone: 'optimize' },
  ]
  const wrapper = mount(AiQuickChips, { props: { chips } })
  expect(wrapper.classes()).toContain('ecos-ai')
  expect(wrapper.attributes('role')).toBe('group')
  const buttons = wrapper.findAll('button')
  expect(buttons.map((b) => b.attributes('data-tone'))).toEqual(['rescue', 'optimize'])
  expect(buttons[0].attributes('aria-label')).toContain('直接发送')
  expect(buttons[1].attributes('aria-label')).toContain('填入')
  for (const button of buttons) await button.trigger('click')
  await wrapper.setProps({ disabled: true })
  await buttons[0].trigger('click')
  expect(wrapper.emitted('select')).toEqual(chips.map((c) => [c]))
})

it.each([
  ['loopback', '本机'],
  ['intranet', '内网'],
  ['external', '外网'],
  ['offline', '离线'],
] as const)('reports %s capabilities even when compact', async (networkScope, label) => {
  const model: AiModelCapabilityBadgeState = {
    label: 'Provider',
    networkScope,
    transport: 'openai-compatible',
    capabilities: {
      streaming: true,
      toolCalling: false,
      structuredOutput: true,
      vision: false,
    },
    warning: '请检查网络',
  }
  const wrapper = mount(AiModelStatusBadge, { props: { model } })
  expect(wrapper.text()).toContain(label)
  expect(wrapper.text()).toContain('流式输出、结构化输出')
  expect(wrapper.text()).not.toContain('工具调用')
  await wrapper.setProps({ compact: true })
  expect(wrapper.text()).not.toContain('流式输出')
  expect(wrapper.attributes('aria-label')).toContain('流式输出')
  expect(wrapper.text()).toContain('请检查网络')
  await wrapper.trigger('click')
  expect(wrapper.emitted('configure')).toEqual([[]])
})

describe('proposal confirmation', () => {
  const config: AiProjectConfigProposalCardData = {
    id: 'c',
    status: 'pending',
    summary: '配置预览',
    topModule: 'top',
    clockPort: 'clk',
    frequencyMhz: 240,
    mpcContract: 'mpc66_v1',
    fileCount: 0,
    changes: [{ key: 'frequency', before: '200', after: '240' }],
  }
  const tuning: AiTuningLaunchProposalCardData = {
    id: 't',
    status: 'pending',
    goalLabel: '提频',
    maxRounds: 2,
    maxCandidates: 5,
    searchMode: 'quick',
    targetSummary: '250 MHz',
    sets: ['x=1'],
    rationale: '改善时序',
  }
  it('shows config changes and suppresses stale clock fields in no-clock mode', async () => {
    const wrapper = mount(AiProjectConfigCard, { props: { proposal: config } })
    for (const text of ['top', 'clk', '240 MHz', 'mpc66_v1', '源文件0', '200 → 240'])
      expect(wrapper.text()).toContain(text)
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([['c']])
    expect(wrapper.emitted('dismiss')).toEqual([['c']])
    await wrapper.setProps({
      proposal: { ...config, noClock: true, status: 'error', error: '无法应用' },
      busy: true,
    })
    expect(wrapper.text()).not.toMatch(/clk|MHz/)
    expect(wrapper.get('[role=alert]').text()).toBe('无法应用')
    for (const button of wrapper.findAll('button'))
      expect(button.element.disabled).toBe(true)
    for (const status of ['applying', 'applied', 'dismissed'] as const) {
      await wrapper.setProps({ proposal: { ...config, status }, busy: false })
      expect(wrapper.find('button').exists()).toBe(false)
    }
  })
  it('reviews the budget and binds session navigation only to a launched session', async () => {
    const wrapper = mount(AiTuningLaunchCard, { props: { proposal: tuning, busy: true } })
    for (const text of [
      '提频',
      'quick',
      '250 MHz',
      '轮次上限2',
      '候选上限5',
      'x=1',
      '改善时序',
    ])
      expect(wrapper.text()).toContain(text)
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    await wrapper.setProps({
      busy: false,
      proposal: { ...tuning, status: 'error', error: '启动失败' },
    })
    expect(wrapper.get('[role=alert]').text()).toBe('启动失败')
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([['t']])
    expect(wrapper.emitted('dismiss')).toEqual([['t']])
    for (const status of ['launching', 'launched', 'dismissed'] as const) {
      await wrapper.setProps({ proposal: { ...tuning, status } })
      expect(wrapper.find('button').exists()).toBe(false)
    }
    await wrapper.setProps({
      proposal: { ...tuning, status: 'launched', sessionId: 's' },
    })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('openSession')).toEqual([['s']])
  })
})

it('updates live job progress and cancels only permitted active jobs', async () => {
  const jobs: AiJobTrackerItemData[] = [
    { jobId: 'a', status: 'queued', canCancel: true },
    {
      jobId: 'b',
      title: 'Run',
      status: 'running',
      canCancel: true,
      currentStep: 'sta',
      completedSteps: 0,
      totalSteps: 8,
      elapsedSec: 0,
    },
    { jobId: 'c', status: 'running', canCancel: false },
  ]
  const wrapper = mount(AiJobTrackerCard, { props: { jobs } })
  expect(wrapper.get('progress').attributes('value')).toBe('0')
  expect(wrapper.text()).toContain('已用 0 秒')
  expect(wrapper.text()).toContain('sta')
  for (const button of wrapper.findAll('button')) await button.trigger('click')
  expect(wrapper.emitted('cancel')).toEqual([['a'], ['b']])
  expect(wrapper.emitted('openLog')).toEqual([['a'], ['b'], ['c']])
  for (const status of [
    'succeeded',
    'failed',
    'cancelled',
    'oom_killed',
    'timeout',
  ] as const) {
    await wrapper.setProps({
      jobs: [
        {
          ...jobs[1],
          status,
          completedSteps: 8,
          errorSummary: status === 'timeout' ? '任务超时' : null,
        },
      ],
    })
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.get('progress').attributes('value')).toBe('8')
  }
  expect(wrapper.get('[role=alert]').text()).toBe('任务超时')
  await wrapper.setProps({ jobs: [] })
  expect(wrapper.text()).toContain('暂无任务')
})

describe('diagnostic cards', () => {
  const triage: AiFailureTriageSummary = {
    plainConclusion: '流程失败',
    rootCauseLabel: '天线效应',
    category: 'antenna',
    knownCase: { caseId: 'case', title: '违规', advice: '检查二极管', calibrated: true },
    recommendedNextStep: '启用修复',
    fallbackStep: '查看报告',
    quickPrompt: '如何排查？',
    actions: [{ id: 'layout', kind: 'jump_layout', label: '查看布局' }],
    repairFields: [
      {
        key: 'routing.repair_antenna',
        label: '修复天线',
        valueType: 'boolean',
        currentValue: false,
        recommendedValue: true,
        rationale: '降低风险',
      },
    ],
    rerunFromStep: 'routing',
  }
  const payload = { fields: triage.repairFields, rerunFromStep: 'routing' }
  it('shows the three-part verdict, memory, and exact proposed repair without executing anything', async () => {
    const wrapper = mount(AiFailureTriageCard, { props: { triage } })
    for (const text of [
      '流程失败',
      '天线效应',
      '启用修复',
      '查看报告',
      '已校准案例',
      '检查二极管',
      'false → true',
      '降低风险',
      'routing',
    ])
      expect(wrapper.text()).toContain(text)
    expect(wrapper.findComponent(AiActionChips).exists()).toBe(true)
    expect(wrapper.emitted('applyRepair')).toBeUndefined()
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('action')).toEqual([[triage.actions[0]]])
    expect(wrapper.emitted('askAi')).toEqual([[triage.quickPrompt]])
    expect(wrapper.emitted('applyRepair')).toEqual([[payload]])
    await wrapper.setProps({ busy: true })
    expect(wrapper.findAll('button').every((b) => b.element.disabled)).toBe(true)
  })
  it('forwards source targets, action, prompt and fork preference', async () => {
    const diagnostic: AiStepDiagnosticData = {
      ...triage,
      stepId: 'route',
      stepLabel: '布线',
      state: 'blocked',
      summary: '布线失败',
      inspectionKind: 'antenna',
      inflationCallout: '面积增长 20%',
      sourceLocation: { path: 'rtl/top.sv', line: 18 },
      preferFork: true,
    }
    const wrapper = mount(AiStepDiagnosticCard, { props: { diagnostic, busy: true } })
    expect(wrapper.findAll('button').every((b) => b.element.disabled)).toBe(true)
    await wrapper.setProps({ busy: false })
    for (const text of [
      '布线失败',
      '被阻塞',
      '天线效应',
      '面积增长 20%',
      'rtl/top.sv:18',
      '检查二极管',
      '副本',
    ])
      expect(wrapper.text()).toContain(text)
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('openFile')).toEqual([[diagnostic.sourceLocation]])
    expect(wrapper.emitted('action')).toEqual([[triage.actions[0]]])
    expect(wrapper.emitted('askAi')).toEqual([[expect.stringContaining('route')]])
    expect(wrapper.emitted('applyRepair')).toEqual([[{ ...payload, preferFork: true }]])
  })
  it('omits missing evidence and never offers an empty repair', () => {
    const wrapper = mount(AiFailureTriageCard, {
      props: { triage: { ...triage, knownCase: null, repairFields: [], actions: [] } },
    })
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['问问 AI 排查'])
    expect(wrapper.find('aside').exists()).toBe(false)
  })
})
