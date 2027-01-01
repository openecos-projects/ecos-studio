// @vitest-environment happy-dom
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildLocalServerTuningBudget,
  classifyAvailablePpaKnobs,
  estimateBackendInflationSafetyWindow,
  mergeTuningTargets,
  type AutopilotPendingDecision,
  type AutopilotSessionRecord,
  type AutopilotDeliverySummary,
  type PpaParetoSolution,
  type PpaRtlAttributionRecommendation,
  type TuningSessionRecord,
} from '@ecos/ai-core'
import {
  AiAutopilotTimeline,
  AiAutopilotDecisionCard,
  AiPpaOptionsPanel,
  AiParetoFrontierCard,
  AiRtlAttributionCard,
  AiDeliveryScorecard,
  AiAutoTuningPanel,
} from '../index'

enableAutoUnmount(afterEach)
function button(card: VueWrapper, label: string) {
  const found = card.findAll('button').find((b) => b.text().includes(label))
  if (!found) throw new Error('Missing button ' + label)
  return found
}
const createdAt = '2026-01-01T00:00:00Z'
const updatedAt = '2026-01-01T00:10:00Z'
const decision: AutopilotPendingDecision = {
  id: 'ask',
  kind: 'rtl_patch',
  title: '修复端口',
  summary: '端口位宽不匹配',
  reason: '预检未通过',
  failedStep: 'synthesis',
  diagnosticExcerpt: ['width mismatch'],
  recommendedOptionId: 'apply',
  createdAt,
  options: [
    {
      id: 'apply',
      label: '应用补丁',
      kind: 'apply_rtl_patch',
      description: '修改端口',
      rtlPatches: [
        {
          path: 'rtl/top.v',
          baseSha256: 'abc',
          patchedContent: 'full source',
          unifiedDiff: '-wire a;\n+wire [1:0] a;',
          rationale: '补齐位宽',
          fastcheckPassed: true,
          fastcheckSummary: 'ok',
        },
      ],
    },
    { id: 'expert', label: '手动处理', kind: 'switch_expert', description: '打开编辑器' },
  ],
}
const session: AutopilotSessionRecord = {
  id: 's',
  projectId: 'p',
  ownerId: 'u',
  workspaceId: 'ws',
  status: 'awaiting_decision',
  currentStage: 'repair',
  goalMode: 'safe_pass',
  rtlPolicy: 'confirm_before_edit',
  targetFrequencyMhz: null,
  config: {
    topModule: null,
    rtlFiles: [],
    excludedTestbenches: [],
    clockPort: null,
    noClock: true,
    frequencyMhz: null,
    useMpc66: false,
  },
  budget: { maxRepairRounds: 5, maxWallSec: 14400 },
  repairRound: 2,
  activeJobId: null,
  scout: null,
  repairHistory: [],
  pendingDecision: decision,
  rtlBackups: [],
  timeline: [
    {
      id: '2',
      timestamp: updatedAt,
      stage: 'repair',
      title: '修复',
      detail: '等待审阅',
      level: 'action',
    },
    {
      id: '1',
      timestamp: createdAt,
      stage: 'preflight',
      title: '体检',
      detail: '发现问题',
      level: 'warn',
    },
  ],
  delivery: null,
  stopReason: null,
  errorMessage: null,
  createdAt,
  updatedAt,
  finishedAt: null,
}
describe('Autopilot timeline', () => {
  const firstPass = {
    ...session,
    currentStage: 'first_pass',
    status: 'running_first_pass',
    repairRound: 0,
    pendingDecision: null,
  } as const

  it('keeps filler in implementation and clears its hint before LVS starts', async () => {
    const flowSteps = (state: string, lvs: string) => [
      { id: '08_filler_ecc', label: 'Filler', state },
      { id: 'lvs', label: 'LVS', state: lvs },
    ]
    const card = mount(AiAutopilotTimeline, {
      props: {
        session: firstPass,
        activeStep: 'filler',
        flowSteps: flowSteps('Ongoing', 'pending'),
      },
    })
    const physical = card.get('[data-stage="first_pass"]')
    const repair = card.get('[data-stage="repair"]')
    expect(physical.attributes('data-state')).toBe('active')
    expect(physical.get('.step-hint').text()).toBe('Filler')
    expect(repair.attributes('data-state')).toBe('pending')
    await card.setProps({ flowSteps: flowSteps('Success', 'pending') })
    expect(physical.attributes('data-state')).toBe('done')
    expect(repair.attributes('data-state')).toBe('active')
    expect(repair.find('.step-hint').exists()).toBe(false)
    expect(card.find('.timer').exists()).toBe(false)
    await card.setProps({ flowSteps: flowSteps('Success', 'running') })
    expect(repair.text()).toContain('签核检查中')
    expect(repair.get('.step-hint').text()).toBe('LVS')
    expect(card.get('.step-strip [aria-current]').text()).toBe('LVS')
  })

  it('does not blame blocked checks or packaging for a failed filler', () => {
    const card = mount(AiAutopilotTimeline, {
      props: {
        session: { ...firstPass, currentStage: 'repair', status: 'failed' },
        flowSteps: [
          { id: 'filler', state: 'failed' },
          { id: 'lvs', state: 'blocked' },
          { id: 'harden', state: 'blocked' },
        ],
      },
    })
    expect(card.get('[data-stage="first_pass"]').attributes('data-state')).toBe('failed')
    expect(card.get('[data-stage="repair"]').attributes('data-state')).toBe('pending')
  })

  it('keeps implementation active when filler was skipped even if STA is ongoing', () => {
    const card = mount(AiAutopilotTimeline, {
      props: {
        session: firstPass,
        flowSteps: [
          { id: 'filler', state: 'Skipped' },
          { id: 'STA', state: 'Ongoing' },
        ],
      },
    })
    expect(card.get('[data-stage="first_pass"]').attributes('data-state')).toBe('active')
    expect(card.get('[data-stage="repair"]').attributes('data-state')).toBe('pending')
  })

  it('follows live steps and resets the step clock without resetting the session', async () => {
    vi.useFakeTimers()
    try {
      const card = mount(AiAutopilotTimeline, {
        props: { session: firstPass, activeStep: 'routing' },
      })
      expect(card.get('.execution .rail').classes()).toContain('sweep')
      expect(card.get('[role="progressbar"]').attributes('aria-valuenow')).toBeUndefined()
      await card.setProps({
        activeStep: null,
        flowSteps: [
          { id: '08_filler_ecc', label: 'Filler', state: 'succeeded' },
          { id: '14_sta_ecc', label: 'STA', state: 'running' },
          { id: 'harden', state: 'pending' },
          { id: 'gds_lvs', state: 'failed' },
        ],
      })
      expect(card.get('header [role="status"]').text()).toBe('签核检查中')
      expect(card.get('[data-stage="repair"] .step-hint').text()).toBe('STA')
      expect(card.get('[data-stage="repair"] .rail').classes()).toContain('striped')
      expect(card.get('.execution .count').text()).toBe('已完成 1 / 4 步 (25%)')
      expect(card.get('.step-strip [data-state="done"]').text()).toContain('✓')
      expect(card.get('.step-strip [data-state="failed"]').text()).toContain('gds_lvs')
      expect(card.findAll('.wave i')).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(61000)
      expect(card.get('.timer').text()).toBe('本步已用 01:01')
      await card.setProps({
        activeStep: 'Harden',
        flowSteps: [],
        totalSteps: 4,
        completedSteps: 3,
      })
      expect(card.get('.timer').text()).toBe('本步已用 00:00')
      expect(card.get('[data-stage="repair"]').text()).toContain('签核通过')
      expect(card.get('[data-stage="harden"]').attributes('aria-current')).toBe('step')
      expect(card.get('header [role="status"]').text()).toBe('终版出图与打包中')
      await card.setProps({ session })
      expect(card.find('.execution').exists()).toBe(false)
      expect(card.find('.spinner').exists()).toBe(false)
      card.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
  it('renders the active pause, live detail and chronological log without sorting in place', async () => {
    const card = mount(AiAutopilotTimeline, {
      props: { session, persistenceMode: 'systemd_user' },
    })
    expect(card.findAll('[data-stage]')).toHaveLength(6)
    expect(card.get('[data-stage="repair"]').attributes('data-state')).toBe('waiting')
    expect(card.text()).toContain('systemd --user 后台常驻')
    expect(card.text()).toContain('04:00:00')
    expect(card.get('[aria-live]').text()).toContain('等待审阅')
    await card.get('summary').trigger('click')
    expect(card.findAll('time').map((t) => t.text())).toEqual([createdAt, updatedAt])
    expect(session.timeline[0].id).toBe('2')
    await button(card, '取消托管').trigger('click')
    expect(card.emitted('cancel')).toEqual([['s']])
    await card.setProps({
      session: {
        ...session,
        status: 'failed',
        errorMessage: '失败原因',
        finishedAt: updatedAt,
      },
    })
    expect(card.get('[role="alert"]').text()).toBe('失败原因')
    expect(card.text()).toContain('00:10:00')
    await button(card, '重试').trigger('click')
    expect(card.emitted('retry')).toEqual([['s']])
  })
  it('warns about window lifetime and shows the credential pause', () => {
    const card = mount(AiAutopilotTimeline, {
      props: {
        session: { ...session, status: 'awaiting_credentials' },
        persistenceMode: 'window_bound',
        busy: true,
      },
    })
    expect(card.text()).toContain('等待模型凭据')
    expect(card.text()).toContain('关闭窗口会中断任务')
    expect(button(card, '取消托管').element.disabled).toBe(true)
  })
  it('shows live repair round broadcast heading and repair history rounds', () => {
    const card = mount(AiAutopilotTimeline, {
      props: {
        session: {
          ...session,
          status: 'repairing',
          repairRound: 2,
          repairHistory: [
            {
              round: 1,
              category: 'setup_timing',
              diagnosisSummary: 'setup_timing',
              actionSummary: 'floorplan.core_util=0.55',
              fromStep: 'synthesis',
              appliedSets: ['floorplan.core_util=0.55'],
              jobId: 'r1',
              status: 'failed',
              createdAt,
              finishedAt: updatedAt,
            },
            {
              round: 2,
              category: 'setup_timing',
              diagnosisSummary: 'setup_timing',
              actionSummary: 'design.frequency_mhz=85',
              fromStep: 'synthesis',
              appliedSets: ['design.frequency_mhz=85'],
              jobId: 'r2',
              status: 'running',
              createdAt: updatedAt,
              finishedAt: null,
            },
          ],
        },
        broadcastDetail: '第 2 轮修复 · 正在执行：Placement（已完成 5 / 21 步）',
      },
    })
    expect(card.get('[aria-live] strong').text()).toBe('实时播报 · 第 2 轮修复')
    expect(card.get('[aria-live] p').text()).toContain('Placement（已完成 5 / 21 步）')
    const rounds = card.findAll('[data-repair-round]')
    expect(rounds.map((r) => r.attributes('data-repair-round'))).toEqual(['2', '1'])
    expect(rounds[0].text()).toContain('design.frequency_mhz=85')
    expect(rounds[0].text()).toContain('进行中')
    expect(rounds[1].text()).toContain('未通过')
  })
})
describe('Autopilot decision', () => {
  it('previews the unified diff and emits advice separately from consent', async () => {
    const card = mount(AiAutopilotDecisionCard, {
      props: { decision, sessionSummary: '第 2 轮' },
    })
    for (const line of [
      'AI 推荐',
      'width mismatch',
      'rtl/top.v',
      '+wire [1:0] a;',
      '预检通过',
    ])
      expect(card.text()).toContain(line)
    expect(card.text()).not.toContain('full source')
    await button(card, '问问 AI 怎么选').trigger('click')
    expect(card.emitted('askAi')).toEqual([[expect.stringContaining('第 2 轮')]])
    expect(card.emitted('choose')).toBeUndefined()
    await button(card, '应用补丁').trigger('click')
    expect(card.emitted('choose')).toEqual([['apply']])
  })
  it.each([
    'frequency_compromise',
    'preflight_fix',
    'macro_confirm',
    'pareto_choice',
  ] as const)('offers every option for %s', async (kind) => {
    const card = mount(AiAutopilotDecisionCard, {
      props: { decision: { ...decision, kind } },
    })
    await button(card, '手动处理').trigger('click')
    expect(card.emitted('choose')).toEqual([['expert']])
  })
  it('recovers credentials using dedicated actions even without a pending record', async () => {
    const card = mount(AiAutopilotDecisionCard, {
      props: { status: 'awaiting_credentials' },
    })
    expect(card.find('input').exists()).toBe(false)
    await button(card, '重新提供凭据').trigger('click')
    expect(card.emitted('provideCredentials')).toEqual([[]])
    await card.setProps({
      status: 'awaiting_decision',
      decision: { ...decision, kind: 'credentials_needed' },
    })
    await button(card, '切换离线模式').trigger('click')
    expect(card.emitted('fallbackOffline')).toEqual([[]])
    expect(card.emitted('choose')).toBeUndefined()
    expect(card.text()).not.toContain('应用补丁')
  })
})
describe('PPA options', () => {
  it('uses safe defaults and explains automatic edits and deep search', async () => {
    const card = mount(AiPpaOptionsPanel)
    const [goal, search, policy] = card.findAll('select')
    expect(goal.element.value).toBe('safe_pass')
    expect(policy.element.value).toBe('confirm_before_edit')
    expect(card.text()).not.toContain('运行时间上限')
    await goal.setValue('target_frequency')
    await card.get('input[max="10000"]').setValue('125.5')
    await search.setValue('deep_pareto')
    await policy.setValue('auto_fix_with_fastcheck')
    expect(card.text()).toContain('无法保证功能一致')
    expect(card.emitted('update:goalMode')).toEqual([['target_frequency']])
    expect(card.emitted('update:targetFrequencyMhz')).toEqual([[125.5]])
    expect(card.emitted('update:searchMode')).toEqual([['deep_pareto']])
    expect(card.emitted('update:rtlPolicy')).toEqual([['auto_fix_with_fastcheck']])
  })
  it('converts hours to seconds, preserves zero limits and clears optional fields', async () => {
    const card = mount(AiPpaOptionsPanel, {
      props: { showWallBudget: true, hardTargets: { maxDrcCount: 0 } },
    })
    expect(card.text()).toContain('本地服务器默认 4 小时')
    const hours = card.get('input[placeholder="4"]')
    await hours.setValue('2.5')
    expect(card.text()).toContain('自定义 2.5 小时')
    await hours.setValue('')
    expect(card.emitted('update:maxWallSec')).toEqual([[9000], [null]])
    await card.get('summary').trigger('click')
    const [area, power, tdrc] = card.findAll('details input')
    await area.setValue('12000')
    await power.setValue('1.2')
    await tdrc.setValue('0')
    await power.setValue('')
    expect(card.emitted('update:hardTargets')?.at(-1)).toEqual([
      { maxDrcCount: 0, maxDieAreaUm2: 12000, maxPowerMw: null, maxTdrcCount: 0 },
    ])
  })
})

const solution: PpaParetoSolution = {
  workspaceId: 'candidate',
  label: '方案 A',
  tradeoffTag: 'min_area',
  tradeoffLabel: '最省面积',
  score: 200,
  goalSatisfied: true,
  sets: ['floorplan.core_util=0.6'],
  metrics: {
    frequencyMaxMhz: 130,
    dieArea: 10000,
    powerTotalUw: 1250,
    drcCount: 0,
    tdrcCount: 0,
    lvsCount: 0,
    setupWns: 0.1,
    holdWns: 0.05,
    coreUtilization: 0.6,
  },
}
const rec: PpaRtlAttributionRecommendation = {
  id: 'r',
  readOnly: true,
  category: 'pipeline_depth',
  title: '缩短关键路径',
  summary: '逻辑层级过多',
  evidence: ['逻辑深度 14 级'],
  suggestedAction: '增加流水级',
  studioPromptHint: '分析关键路径',
}
describe('Pareto frontier and attribution', () => {
  it('displays units, overrides and recommended tuning actions', async () => {
    const card = mount(AiParetoFrontierCard, {
      props: {
        solutions: [solution],
        mode: 'tuning',
        showOpenLayout: true,
        recommendedWorkspaceId: 'candidate',
      },
    })
    for (const text of [
      '最省面积',
      '已达标',
      'AI 推荐',
      '130 MHz',
      '10000 µm²',
      '1.25 mW',
      'TDRC',
      'Hold WNS',
      'Setup WNS',
      solution.sets[0],
    ])
      expect(card.text()).toContain(text)
    await button(card, '预览并采纳').trigger('click')
    await button(card, '补跑 Harden').trigger('click')
    await button(card, '查看版图').trigger('click')
    expect(card.emitted('previewAdopt')).toEqual([[solution]])
    expect(card.emitted('harden')).toEqual([['candidate']])
    expect(card.emitted('openLayout')).toEqual([['candidate']])
  })
  it('isolates GDS selection, handles missing metrics and respects busy', async () => {
    const s = {
      ...solution,
      goalSatisfied: false,
      metrics: { ...solution.metrics, tdrcCount: null, powerTotalUw: null },
    }
    const card = mount(AiParetoFrontierCard, {
      props: { solutions: [s], mode: 'autopilot' },
    })
    expect(card.findAll('button')).toHaveLength(1)
    expect(card.text()).toContain('暂无数据')
    expect(card.text()).not.toContain('TDRC')
    await button(card, '选此方案出 GDS').trigger('click')
    expect(card.emitted('select')).toEqual([[s]])
    await card.setProps({ busy: true })
    expect(card.get('button').element.disabled).toBe(true)
  })
  it('keeps evidence read-only and hands off the complete prompt context on demand', async () => {
    const card = mount(AiRtlAttributionCard, { props: { recommendations: [rec] } })
    for (const text of ['流水线深度', rec.summary, rec.evidence[0], rec.suggestedAction])
      expect(card.text()).toContain(text)
    expect(card.find('button').exists()).toBe(false)
    await card.setProps({ showStudioAction: true })
    await button(card, 'AI RTL Studio').trigger('click')
    expect(card.emitted('handoffStudio')).toEqual([[rec]])
  })
})

const delivery: AutopilotDeliverySummary = {
  workspaceId: 'ws',
  readyForTapeout: false,
  signoffGateStatus: 'fail',
  gates: [{ id: 'timing', label: '时序', status: 'fail', detail: 'Hold 未收敛' }],
  metrics: {
    frequencyMhz: 100,
    setupWnsNs: 1,
    holdWnsNs: -0.1,
    dieAreaUm2: 1000,
    cellCount: 245,
    drcCount: 0,
    tdrcCount: 3,
    stdCellUtilization: 0.765,
    powerMw: 2,
    irDropMv: 5,
  },
  layoutPreviewArtifactId: 'img',
  submissionId: null,
  chipCardSlug: null,
  nextSteps: ['检查时钟树'],
}
describe('delivery checklist', () => {
  it('keeps all six gates visible with partial evidence, metrics and host slots', async () => {
    const card = mount(AiDeliveryScorecard, {
      props: { delivery },
      slots: {
        layoutPreview: '<span>布局预览</span>',
        secondaryActions: '<span>提交 MPW</span>',
      },
    })
    expect(card.findAll('[data-gate]').map((g) => g.attributes('data-gate'))).toEqual([
      'syntax',
      'lec',
      'timing',
      'drc',
      'lvs',
      'emir',
    ])
    for (const text of [
      '部分交付',
      'Hold 未收敛',
      '暂无结果',
      '检查时钟树',
      '100 MHz',
      '76.5 %',
      '2 mW',
      '5 mV',
      '布局预览',
      '提交 MPW',
    ])
      expect(card.text()).toContain(text)
    await card.setProps({
      delivery: {
        ...delivery,
        readyForTapeout: true,
        signoffGateStatus: 'pass',
        nextSteps: [],
        gates: [{ id: 'timing', label: '时序', status: 'pass', detail: 'ok' }],
      },
    })
    expect(card.text()).toContain('签核通过，可以流片')
    expect(card.text()).not.toContain('检查时钟树')
    for (const [label, event] of [
      ['导出签核报告', 'exportSignoff'],
      ['查看版图', 'openLayout'],
      ['查看签核详情', 'openSignoff'],
    ]) {
      await button(card, label).trigger('click')
      expect(card.emitted(event)).toEqual([['ws']])
    }
  })
})
const proposal = {
  label: '降低密度',
  rationale: '降低拥塞',
  sets: ['floorplan.core_util=0.65'],
  fromStep: 'pre_floorplan',
  parentWorkspaceId: 'base',
}
const tuning: TuningSessionRecord = {
  id: 't',
  projectId: 'p',
  ownerId: 'u',
  sourceWorkspaceId: 'base',
  label: '调优',
  status: 'awaiting_approval',
  plannerMode: 'step_approval',
  targets: mergeTuningTargets(),
  budget: buildLocalServerTuningBudget('deep_pareto'),
  currentRound: 2,
  stagnationCount: 1,
  knobTiers: classifyAvailablePpaKnobs([
    { param: 'place.target_density' },
    { param: 'synthesis.strategy' },
  ]),
  paretoFrontier: [solution],
  rtlRecommendations: [rec],
  inflationEstimate: estimateBackendInflationSafetyWindow({ plannedCoreUtil: 0.75 }),
  bestCandidateWorkspaceId: solution.workspaceId,
  bestScore: 200,
  bestGoalSatisfied: true,
  adoptRequiresConfirmation: true,
  createdAt,
  updatedAt,
  finishedAt: null,
  rounds: [
    {
      roundIndex: 1,
      plannerUsed: 'deterministic',
      analysisSummary: '已快筛',
      improved: true,
      createdAt,
      proposedCandidates: [
        {
          ...proposal,
          workspaceId: 'ws1',
          status: 'succeeded',
          jobId: null,
          funnelStage: 'synthesis_screen',
        },
        {
          ...proposal,
          workspaceId: 'ws2',
          status: 'pruned',
          jobId: null,
          funnelStage: 'full_candidate',
          pruneDetails: {
            reason: 'pruned_pre_route_congestion',
            stage: 'placement',
            stdCellUtilization: 0.9,
            congestionSeverity: 0.4,
            setupWnsNs: -1,
            thresholdDetail: '0.9 > 0.86',
            summary: '利用率过高',
          },
        },
        {
          ...proposal,
          workspaceId: 'candidate',
          status: 'succeeded',
          jobId: null,
          funnelStage: 'incremental_refine',
        },
      ],
    },
    {
      roundIndex: 2,
      plannerUsed: 'deterministic',
      analysisSummary: '再次尝试',
      improved: false,
      createdAt,
      proposedCandidates: [],
      pendingProposals: [proposal],
    },
  ],
}
describe('Auto-Tuning monitor', () => {
  it('launches from the empty state and switches sessions', async () => {
    const card = mount(AiAutoTuningPanel, { props: { sessions: [] } })
    await button(card, '启动调参').trigger('click')
    expect(card.emitted('launch')).toEqual([[]])
    await card.setProps({
      sessions: [tuning, { ...tuning, id: 'next', status: 'succeeded' }],
      selectedSessionId: 't',
    })
    await card.get('select').setValue('next')
    expect(card.emitted('update:selectedSessionId')).toEqual([['next']])
    expect(card.find('form').exists()).toBe(false)
    expect(card.text()).not.toContain('停止调参')
  })
  it('explains tiers, stages, early stop evidence and forwards host actions', async () => {
    const card = mount(AiAutoTuningPanel, {
      props: {
        sessions: [tuning],
        showStudioAction: true,
        showOpenLayout: true,
        persistenceMode: 'detached_daemon',
      },
    })
    expect(card.findAll('details')).toHaveLength(2)
    await card.get('summary').trigger('click')
    for (const text of [
      '独立守护进程',
      '深度 Pareto',
      'Tier-Core 1',
      'Tier-PPA 1',
      '预计后端面积增长',
      'L1 综合快筛',
      'L2 完整候选',
      '增量优化',
      '布线前拥塞早停',
      '0.9 > 0.86',
      '利用率过高',
      '拥塞严重度 0.4',
      'Setup WNS -1 ns',
    ])
      expect(card.text()).toContain(text)
    for (const [label, event] of [
      ['预览并采纳', 'previewAdopt'],
      ['补跑 Harden', 'harden'],
      ['查看版图', 'openLayout'],
    ]) {
      await button(card, label).trigger('click')
      expect(card.emitted(event)).toEqual([['candidate']])
    }
    await button(card, 'AI RTL Studio').trigger('click')
    expect(card.emitted('handoffStudio')).toEqual([[rec]])
    await button(card, '停止调参').trigger('click')
    expect(card.emitted('cancel')).toEqual([['t']])
    await button(card, '导出调参收据').trigger('click')
    expect(card.emitted('exportReceipt')).toEqual([
      [
        expect.objectContaining({
          sessionId: 't',
          roundsCount: 2,
          candidatesEvaluated: 3,
        }),
      ],
    ])
  })
  it('keeps approval edits on poll, sends the edited proposal for advice and requires explicit approval', async () => {
    const card = mount(AiAutoTuningPanel, { props: { sessions: [tuning] } })
    await card.get('form input').setValue(' 新方案 ')
    await card
      .get('textarea')
      .setValue('floorplan.core_util=0.57\n  \n place.target_density=0.7 ')
    await card.setProps({ sessions: [structuredClone(tuning)] })
    await button(card, '问问 AI 怎么选').trigger('click')
    expect(card.emitted('askAi')).toEqual([
      [expect.stringContaining('floorplan.core_util=0.57')],
    ])
    expect(card.emitted('approveRound')).toBeUndefined()
    await card.get('form').trigger('submit')
    expect(card.emitted('approveRound')).toEqual([
      [
        't',
        [
          {
            ...proposal,
            label: '新方案',
            sets: ['floorplan.core_util=0.57', 'place.target_density=0.7'],
          },
        ],
      ],
    ])
    expect(proposal.sets).toEqual(['floorplan.core_util=0.65'])
    await card.setProps({ sessions: [{ ...tuning, id: 'other' }] })
    expect(card.get('textarea').element.value).toBe(proposal.sets[0])
  })
  it('blocks protected, malformed and busy submissions', async () => {
    const card = mount(AiAutoTuningPanel, { props: { sessions: [tuning] } })
    for (const bad of ['broken', 'flow.no_clock=true', 'pdk.path=x', 'foo=../rtl', '']) {
      await card.get('textarea').setValue(bad)
      expect(button(card, '批准推进').element.disabled).toBe(true)
      await card.get('form').trigger('submit')
    }
    await card.get('textarea').setValue('place.target_density=0.6')
    await card.setProps({ busy: true })
    await card.get('form').trigger('submit')
    expect(card.emitted('approveRound')).toBeUndefined()
    expect(card.get('textarea').element.disabled).toBe(true)
  })
  it('offers best candidate actions for quick searches without a frontier', async () => {
    const card = mount(AiAutoTuningPanel, {
      props: {
        sessions: [
          {
            ...tuning,
            budget: buildLocalServerTuningBudget('quick_converge'),
            paretoFrontier: [],
          },
        ],
      },
    })
    expect(card.text()).toContain('快速达标')
    await button(card, '预览并采纳').trigger('click')
    expect(card.emitted('previewAdopt')).toEqual([['candidate']])
  })
})
