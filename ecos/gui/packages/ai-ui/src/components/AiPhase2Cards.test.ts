// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import {
  buildIcs55_9tClosureRecipes,
  buildPhasedIntakeReport,
  RTL_STUDIO_OFFLINE_TEMPLATES,
  type RtlStudioSimulationDiagnostics,
} from '@ecos/ai-core'
import {
  AiStartHub,
  AiRtlIntakeReport,
  AiRtlDraftPreview,
  AiAutoClosurePanel,
  type AiStartHubCard,
} from '../index'

const draft = RTL_STUDIO_OFFLINE_TEMPLATES.mpc66_pwm_breather!
const files = draft.files
const fastcheck = { available: true, executed: true, passed: true }
const report = buildPhasedIntakeReport({ files, fastcheck })
const simulation: RtlStudioSimulationDiagnostics = {
  summary: '输出异常',
  failureKind: 'xz_unknown',
  failedChecks: ['FAIL: got=x'],
  xzSignals: ['dut.io_out'],
  signals: [
    {
      name: 'dut.io_out',
      width: 66,
      lastValue: '0xXX',
      transitions: 17,
      hasUnknown: true,
    },
  ],
  waveformSummary: {
    timescale: '1ps',
    endTime: 200,
    signalCount: 1,
    totalTransitions: 17,
    truncated: true,
  },
  tailEvents: [],
}

describe('AiStartHub', () => {
  const cards: AiStartHubCard[] = [
    {
      id: 'local',
      icon: 'file',
      title: '打开目录',
      description: '从本机开始',
      ctaLabel: '选择目录',
      primary: true,
    },
    {
      id: 'example',
      icon: 'spark',
      title: '示例',
      description: '离线体验',
      ctaLabel: '试用',
      badge: 'MPC66',
    },
    {
      id: 'model',
      icon: 'settings',
      title: '生成',
      description: '生成草稿',
      ctaLabel: '开始',
      disabled: true,
      disabledReason: '请配置模型',
    },
  ]
  it('renders host copy and forwards only enabled selections and the secondary action', async () => {
    const wrapper = mount(AiStartHub, {
      props: {
        title: '新设计',
        eyebrow: 'ECOS',
        subtitle: '选择起点',
        cards,
        secondaryAction: { label: '继续上次设计', hint: '已保存' },
      },
    })
    expect(wrapper.classes()).toContain('ecos-ai')
    expect(wrapper.text()).not.toMatch(/上传|云端/)
    expect(wrapper.text()).toContain('请配置模型')
    expect(wrapper.text()).toContain('已保存')
    expect(wrapper.get('.primary').text()).toContain('选择目录')
    expect(wrapper.findAll('.choice')).toHaveLength(3)
    for (const button of wrapper.findAll('button')) await button.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['local'], ['example']])
    expect(wrapper.emitted('secondary')).toEqual([[]])
    await wrapper.setProps({
      cards: [{ ...cards[0], title: '上传源码' }],
      secondaryAction: null,
    })
    expect(wrapper.text()).toContain('上传源码')
    expect(wrapper.find('footer').exists()).toBe(false)
  })
  it('leaves collapse state controlled by the host', async () => {
    const wrapper = mount(AiStartHub, {
      props: { cards, collapsible: true, collapsed: true },
    })
    expect(wrapper.find('.choices').exists()).toBe(false)
    await wrapper.get('header button').trigger('click')
    await wrapper.setProps({ collapsed: false })
    expect(wrapper.get('header button').attributes('aria-expanded')).toBe('true')
    await wrapper.get('header button').trigger('click')
    expect(wrapper.emitted('update:collapsed')).toEqual([[false], [true]])
  })
})

describe('AiRtlIntakeReport', () => {
  it('keeps local MPC results distinct from pending and unavailable tools', async () => {
    const wrapper = mount(AiRtlIntakeReport, {
      props: { report: buildPhasedIntakeReport({ files }), loadingVerification: true },
    })
    expect(wrapper.findAll('ol li')).toHaveLength(3)
    for (const label of [
      '0–1s 结构识别',
      '1–5s 词法体检',
      '工具链校验',
      '校验中',
      'MPC66 通过',
    ])
      expect(wrapper.text()).toContain(label)
    await wrapper.setProps({
      report: buildPhasedIntakeReport({
        files,
        fastcheck: { ...fastcheck, available: false },
      }),
    })
    expect(wrapper.get('[data-state="unavailable"]').text()).toContain('不可用')
    expect(wrapper.text()).not.toContain('校验中')
    await wrapper.setProps({ report, loadingVerification: false })
    expect(wrapper.findAll('ol [data-state="pass"]')).toHaveLength(3)
  })
  it('bounds warning lists and identifies MPC defects and source locations', () => {
    const bad = buildPhasedIntakeReport({
      files: [
        {
          path: 'bad.v',
          content: 'module bad(input a,b,output q);\nassign q=a/b; endmodule',
        },
      ],
      mpcContract: 'mpc66_v1',
    })
    bad.designability.findings = Array.from(
      { length: 8 },
      () => bad.designability.findings[0],
    )
    const wrapper = mount(AiRtlIntakeReport, { props: { report: bad } })
    expect(wrapper.findAll('li code')).toHaveLength(6)
    expect(wrapper.text()).toContain('bad.v:2')
    expect(wrapper.text()).toContain('MPC66 未通过')
    expect(wrapper.text()).toContain('io_oe')
  })
})

describe('AiRtlDraftPreview', () => {
  it('switches code by path with keyboard and mouse and forwards edits without mutating props', async () => {
    const wrapper = mount(AiRtlDraftPreview, {
      props: { files, topModule: draft.topModule, clockPort: 'clock' },
    })
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs).toHaveLength(2)
    await tabs[0].trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.get('textarea').element.value).toBe(files[1].content)
    await wrapper.get('textarea').setValue('edited')
    expect(wrapper.emitted('updateFile')).toEqual([
      [{ path: files[1].path, content: 'edited' }],
    ])
    expect(files[1].content).toContain('module tb_')
    await tabs[0].trigger('click')
    expect(wrapper.get('textarea').element.value).toBe(files[0].content)
    await wrapper.setProps({ files: [files[1]] })
    expect(wrapper.get('textarea').element.value).toBe(files[1].content)
  })
  it('does not claim a pass for missing tools or enable empty draft actions', async () => {
    const wrapper = mount(AiRtlDraftPreview, {
      props: {
        files: [],
        noClock: true,
        fastcheckSummary: { available: false, passed: true, diagnostics: [] },
      },
    })
    expect(wrapper.text()).toContain('无时钟')
    expect(wrapper.text()).toContain('Fastcheck 不可用')
    expect(wrapper.text()).toContain('仿真 不可用')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('textarea').exists()).toBe(false)
    for (const button of wrapper.findAll('button'))
      expect(button.element.disabled).toBe(true)
    await wrapper.setProps({ files, simulationAvailable: true, fastcheckSummary: null })
    expect(wrapper.text()).toContain('仿真 未运行')
    expect(wrapper.text()).toContain('Fastcheck 未运行')
  })
  it('separates a previous successful run from current tool availability', () => {
    const wrapper = mount(AiRtlDraftPreview, {
      props: {
        files,
        simulationAvailable: false,
        simulation: {
          ...simulation,
          summary: '历史结果',
          failureKind: 'none',
          failedChecks: [],
          xzSignals: [],
          signals: [],
        },
      },
    })
    expect(wrapper.text()).toContain('仿真 不可用')
    expect(wrapper.text()).toContain('上次仿真')
    expect(wrapper.find('[data-state="pass"]').exists()).toBe(false)
  })
  it('shows diagnostic locations, waveform metadata, failed checks and invalidates stale results on edits', async () => {
    const wrapper = mount(AiRtlDraftPreview, {
      props: {
        files,
        mpc66Check: report.mpc66Check,
        simulation,
        simulationAvailable: true,
        fastcheckSummary: {
          available: true,
          passed: false,
          diagnostics: [
            { severity: 'error', message: '语法错误', path: 'top.v', line: 7 },
          ],
        },
      },
    })
    for (const label of [
      'top.v:7',
      '语法错误',
      'FAIL: got=x',
      '仿真 未通过',
      'MPC66 通过',
      '已截断',
      '1ps',
    ])
      expect(wrapper.text()).toContain(label)
    expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual([
      'dut.io_out',
      '66',
      '17',
      '0xXX',
      '有',
    ])
    await wrapper.get('textarea').setValue('module changed; endmodule')
    expect(wrapper.findAll('[data-state="stale"]')).toHaveLength(3)
    expect(wrapper.find('table').exists()).toBe(false)
    await wrapper.setProps({
      simulation: {
        ...simulation,
        summary: '成功',
        failureKind: 'none',
        failedChecks: [],
        signals: [],
        xzSignals: [],
      },
    })
    expect(wrapper.text()).toContain('仿真 通过')
    expect(wrapper.findAll('[data-state="stale"]')).toHaveLength(2)
  })
  it('trims refinement instructions, handles busy state and forwards all host actions', async () => {
    const wrapper = mount(AiRtlDraftPreview, {
      props: {
        files,
        canRefine: true,
        simulationAvailable: true,
        primaryApplyLabel: '应用并运行',
        secondaryApplyLabel: '仅保存',
      },
    })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('refine')).toBeUndefined()
    await wrapper.get('input').setValue('  修改占空比  ')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('refine')).toEqual([['修改占空比']])
    expect(wrapper.get('input').element.value).toBe('')
    expect(
      wrapper.findAll<HTMLButtonElement>('footer button').map((button) => button.text()),
    ).toEqual(['运行仿真', '仅保存', '应用并运行'])
    for (const button of wrapper.findAll<HTMLButtonElement>('footer button'))
      await button.trigger('click')
    for (const event of ['simulate', 'applySecondary', 'applyPrimary'])
      expect(wrapper.emitted(event)).toEqual([[]])
    await wrapper.setProps({ busy: true })
    expect(wrapper.get('textarea').element.readOnly).toBe(true)
    for (const button of wrapper.findAll<HTMLButtonElement>('footer button'))
      expect(button.element.disabled).toBe(true)
  })
})

describe('AiAutoClosurePanel', () => {
  it('omits quota copy on desktop and maps candidate prefixes once', async () => {
    const wrapper = mount(AiAutoClosurePanel, {
      props: { toolPolicy: 'candidate', workspaceQuota: null, fromStep: 'Placement' },
    })
    expect(wrapper.text()).not.toMatch(/订单|配额|沙箱|Tier/)
    expect(wrapper.findAll('.recipe-card')).toHaveLength(3)
    await wrapper.get('.launch-btn').trigger('click')
    expect(wrapper.emitted('launchSweep')?.[0][0]).toMatchObject({
      prefix: 'cand_closure_9t',
      from: 'Placement',
    })
    expect(wrapper.emitted('launchSweep')?.[0][1]).toHaveLength(3)
    await wrapper.setProps({ sweepPrefix: 'cand_alt' })
    await wrapper.get('.launch-btn').trigger('click')
    expect(wrapper.emitted('launchSweep')?.[1][0]).toMatchObject({ prefix: 'cand_alt' })
  })
  it('refreshes the selected IDs when Hold changes the active workspace presets', async () => {
    const registered = new Set<string>(buildIcs55_9tClosureRecipes().map((p) => p.id))
    const wrapper = mount(AiAutoClosurePanel, {
      props: {
        currentParams: { coreUtil: 0.45, fixedOutline: true },
        workspaceQuota: { used: 1, limit: 3 },
        currentMetrics: { setupWnsNs: -0.1, drcCount: 0 },
      },
    })
    for (const drcCount of [0, 1, 0]) {
      await wrapper.setProps({
        currentMetrics: { setupWnsNs: 0.1, holdWnsNs: -0.01, drcCount },
      })
      expect(wrapper.findAll('.recipe-card')).toHaveLength(3)
      expect(wrapper.findAll('.recipe-card.selected')).toHaveLength(2)
      await wrapper.get('.launch-btn').trigger('click')
      const recipes = wrapper.emitted('launchSweep')?.at(-1)?.[1]
      expect(recipes).toHaveLength(2)
      expect(JSON.stringify(recipes)).not.toMatch(/floorplan[.]core_util=|NaN/)
      const suffix = registered.has('hold_closure_9t') ? 'hold_closure_9t' : 'timing_9t'
      expect(recipes).toContainEqual(expect.objectContaining({ id: suffix }))
    }
    expect(wrapper.emitted('launchSweep')).toHaveLength(3)
  })
  it('adapts selections to quota and blocks read-only or busy launches', async () => {
    const wrapper = mount(AiAutoClosurePanel, {
      props: {
        workspaceQuota: { limit: 3, used: 1 },
        currentMetrics: { drcCount: 2, routeLaTotalOverflow: 16 },
      },
    })
    const selected = (title: string) =>
      wrapper.get<HTMLInputElement>(`input[aria-label="选择配方 ${title}"]`).element
        .checked
    expect(selected('9T 均衡稳健')).toBe(true)
    expect(selected('9T 高频冲刺')).toBe(false)
    expect(selected('9T 拥塞与 DRC 保守')).toBe(true)
    await wrapper.setProps({ workspaceQuota: { limit: 3, used: 2 } })
    expect(wrapper.get('[role="alert"]').text()).toContain('配额不足')
    expect(wrapper.get<HTMLButtonElement>('.launch-btn').element.disabled).toBe(true)
    await wrapper.setProps({ workspaceQuota: null, busy: true, error: '任务运行中' })
    expect(wrapper.get('[role="alert"]').text()).toBe('任务运行中')
    await wrapper.get('.launch-btn').trigger('click')
    await wrapper.setProps({ busy: false, toolPolicy: 'read-only' })
    await wrapper.get('.launch-btn').trigger('click')
    expect(wrapper.emitted('launchSweep')).toBeUndefined()
  })
  it('keeps failed or running trials visible without selecting inherited evidence', async () => {
    const wrapper = mount(AiAutoClosurePanel, {
      props: {
        candidates: [
          { workspaceId: 'a', status: 'failed', qorScore: 99 },
          { workspaceId: 'b', status: 'running', signoffPassed: true },
        ],
      },
    })
    expect(wrapper.find('.winner-banner').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无可比较的已完成候选')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    const buttons = wrapper.get('tbody tr').findAll('button')
    expect(buttons[0].attributes('disabled')).toBeDefined()
    await buttons[1].trigger('click')
    expect(wrapper.emitted('openWorkspace')).toEqual([['a']])
    wrapper.unmount()
  })

  it('ranks candidates and exposes layout only on request', async () => {
    const wrapper = mount(AiAutoClosurePanel, {
      props: {
        candidates: [
          { workspaceId: 'a', status: 'failed' },
          { workspaceId: 'b', signoffPassed: true },
        ],
        baselineWorkspaceId: 'a',
      },
    })
    expect(wrapper.text()).not.toContain('查看版图')
    await wrapper.setProps({ showLayoutAction: true })
    for (const button of wrapper.findAll('.winner-banner button'))
      await button.trigger('click')
    const row = wrapper.get('tbody tr')
    expect(row.text()).toContain('签核通过候选')
    for (const button of row.findAll('button').slice(1)) await button.trigger('click')
    for (const event of ['setBaseline', 'openSignoff', 'openWorkspace', 'openLayout'])
      expect(wrapper.emitted(event)).toEqual([['b']])
  })
})
