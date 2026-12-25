// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  parseQualityAnalysisReport,
  type QualityAnalysisResult,
} from '@ecos-studio/shared'
import {
  qualityReportFixture,
  qualityTuningFixture,
} from '../../../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import { useI18n } from '@/i18n'
import QualityPanel from './QualityPanel.vue'
import { formatValue, slackPs } from './qualityLabels'
import { desktopQualitySource } from './qualitySource'
import { checklistProbe } from '@/components/layoutProbe'
import { StepEnum } from '@/api/type'
import type { QualitySource } from './useQualityReport'

enableAutoUnmount(afterEach)
const { setLocale } = useI18n()
beforeEach(() => setLocale('zh-CN'))
afterEach(() => setLocale('en'))

function sample() {
  const q = qualityReportFixture('ws_sample', 12)
  q.states = {
    execution: 'gate_blocked',
    gate: 'blocked',
    evidence: 'partial',
    delivery: 'blocked',
    eligibility: 'excluded',
  }
  q.scope.startStep = 'synthesis'
  q.scope.endStep = 'harden'
  q.scope.requestedSteps = ['synthesis', 'sta', 'harden']
  q.scope.completedSteps = ['synthesis', 'sta']
  q.scope.blockedSteps = ['harden']
  q.findings = [
    {
      id: 'issue.setup',
      step: 'sta',
      code: 'quality_gate',
      severity: 'blocker',
      gate: 'qor.sta.setup_closed',
      metric: 'sta_setup_wns',
      value: -0.008,
      unit: 'ns',
      operator: '>=',
      threshold: 0,
      source: 'sta.qor',
      affectedSteps: ['harden'],
      action: 'inspect_io_constraints',
      relatedKeys: ['floorplan.core_util'],
    },
    {
      id: 'issue.drv',
      step: 'sta',
      code: 'advisory',
      severity: 'warning',
      gate: 'qor.sta.drv_clean',
      metric: null,
      value: null,
      unit: '',
      operator: null,
      threshold: null,
      source: 'checklist',
      affectedSteps: [],
      action: 'inspect_drv',
      relatedKeys: [],
    },
  ]
  q.issues = [{ code: 'metric_unavailable', source: 'step.stats', step: 'custom_step' }]
  q.parameters.records = [
    {
      key: 'floorplan.core_util',
      step: null,
      type: 'float',
      unit: '',
      firstAffected: 'pre_floorplan',
      outputOnly: false,
      status: 'overridden',
      source: 'workspace',
      creation: 0.7,
      current: 0.4,
      resolved: 0.4,
    },
  ]
  return parseQualityAnalysisReport(q)
}

async function render(source: QualitySource) {
  const view = mount(QualityPanel, {
    attachTo: document.body,
    props: { source, revision: 12 },
  })
  await flushPromises()
  return view
}
function sourceFor(q = sample()) {
  const read = vi.fn<QualitySource['read']>().mockResolvedValue({ ok: true, report: q })
  return { read, locate: vi.fn<QualitySource['locate']>().mockResolvedValue(undefined) }
}

it('scopes native timing IDs to their corner and opens the existing LVS probe', async () => {
  const focusTarget = vi.fn()
  vi.stubGlobal('ecosDesktop', { chipViewer: { focusTarget } })
  try {
    const workspacePath = '/project/active'
    const source = desktopQualitySource(workspacePath)
    await source.locate({
      kind: 'timing',
      path: {
        corner: 'slow',
        id: 'path-a',
        startPoint: 'reg:Q',
        endPoint: 'io_master_arvalid',
      } as ReturnType<typeof sample>['timing']['paths'][number],
    })
    expect(focusTarget).toHaveBeenCalledExactlyOnceWith({
      workspacePath,
      kind: 'timing_path',
      step: StepEnum.STA,
      id: 'slow:path-a',
      name: 'slow:path-a',
      highlightNet: 'io_master_arvalid',
    })
    await source.locate({ kind: 'lvs' })
    expect(focusTarget).toHaveBeenLastCalledWith({
      workspacePath,
      step: StepEnum.LVS,
      ...checklistProbe(StepEnum.LVS),
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('shows one answer above closed controls and hands off the exact preview, step and candidate', async () => {
  const report = qualityTuningFixture('ws_sample', 12)
  report.comparison.catalog.push(
    { metric: 'die_area', direction: 'minimize', unit: 'um2' },
    { metric: 'power_analysis_computed_total_uw', direction: 'minimize', unit: 'µW' },
    { metric: 'drc_count', direction: 'minimize', unit: 'count' },
  )
  const source = sourceFor(report)
  const view = await render(source)
  expect(view.get('h2').text()).toBe('调参建议')
  expect(view.find('[data-quality-tab]').exists()).toBe(false)
  expect(view.findAll('.qt-presets button').map((b) => b.text())).toEqual([
    '收敛时序',
    '减小面积',
    '降低功耗',
    '减少违例 (DRC)',
  ])
  expect(view.get('.ea-card').classes()).toContain('qt-decision')
  expect(view.findAll('details[open]')).toHaveLength(0)
  expect(view.findAll('.qt-disclosure > summary').map((b) => b.text())).toEqual([
    '手动试改其他参数并预览代价',
    '自定义目标、约束与对照基线',
    '规则版本与技术诊断详情',
  ])
  expect(view.findAll('.qt-suggestion button')).toHaveLength(2)
  await view.get('.qt-presets button').trigger('click')
  await flushPromises()
  expect(source.read).toHaveBeenLastCalledWith(
    { objectives: ['sta_setup_wns'], expectedRevision: 12 },
    expect.any(AbortSignal),
  )
  await view.setProps({ canFork: () => true })
  const [inspect, edit, fork] = view.findAll('.qt-suggestion button')
  await edit.trigger('click')
  expect(view.emitted('open-params-step')).toEqual([['timing_opt']])
  await fork.trigger('click')
  expect(view.emitted('fork-suggestion')).toEqual([
    [{ key: 'timing_opt.hold_margin', value: 0.05, fromStep: 'timing_opt' }],
  ])
  const result = structuredClone(report)
  Object.assign(result.parameters.preview, {
    firstAffected: 'timing_opt',
    affected: ['timing_opt', 'sta'],
    changes: [
      {
        key: 'timing_opt.hold_margin',
        before: 0.1,
        after: 0.05,
        changed: true,
        firstAffected: 'timing_opt',
      },
    ],
    cost: {
      elapsedSeconds: 23,
      peakRssMiB: 112,
      coveredSteps: ['timing_opt', 'sta'],
      missingSteps: [],
    },
  })
  source.read.mockResolvedValueOnce({ ok: true, report: result })
  await inspect.trigger('click')
  await flushPromises()
  expect(source.read).toHaveBeenLastCalledWith(
    {
      objectives: ['sta_setup_wns'],
      overrides: ['timing_opt.hold_margin=0.05'],
      expectedRevision: 12,
    },
    expect.any(AbortSignal),
  )
  const impact = view.get('.qt-impact')
  expect(impact.text()).toContain('Timing optimization → STA')
  expect(impact.text()).toContain('112 MiB')
  expect(impact.text()).toContain('23 s')
  await impact.get('.ea-link').trigger('click')
  await flushPromises()
  expect(view.find('.qt-impact').exists()).toBe(false)
  setLocale('en')
  await flushPromises()
  expect(view.get('h2').text()).toBe('Tuning Advisor')
  expect(view.text()).not.toMatch(/\p{Script=Han}/u)
  await view.get('[data-action=compare]').trigger('click')
  expect(view.emitted('open-project-compare')).toEqual([[]])
})

it('opens the evidence behind ECC guidance without proposing another action or value', async () => {
  const report = sample()
  report.tuning = {
    ruleVersion: 'ecc.tuning/1',
    decisionDigest: 'a'.repeat(64),
    action: 'resolve_blockers',
    reasons: ['gate_blocked'],
    selection: null,
    references: [],
    omitted: 0,
  }
  const source = sourceFor(parseQualityAnalysisReport(report))
  const view = await render(source)
  expect(view.findAll('.qt-decision')).toHaveLength(1)
  expect(view.find('.qt-legacy').exists()).toBe(false)
  await view.get('[data-action=resolve_blockers] header button').trigger('click')
  expect(view.get('.qt-blocked').attributes('open')).toBeDefined()
  expect(view.findAll('.qa-origin')).toHaveLength(report.findings.length)
  expect(view.find('.qt-suggestion').exists()).toBe(false)
  expect(source.read).toHaveBeenCalledTimes(1)
})

it('explains evidence gaps in both languages without translating source IDs or unknown codes', async () => {
  const report = sample()
  const entries = [
    [
      'sta_sdc_conflict',
      'SDC 记录与时序指标中的约束不一致',
      'SDC evidence disagrees with the recorded timing constraints',
    ],
    [
      'gate_unavailable',
      '当前门禁没有可用的检查结果',
      'No result is available for this gate',
    ],
    ['rss_unavailable', '缺少可信的峰值 RSS 实测值', 'No reliable peak RSS measurement'],
    [
      'missing_parameters',
      '参数记录缺失或无法读取',
      'Parameter records are missing or unreadable',
    ],
    [
      'violation_count_conflict',
      '违例总数与分类统计或明细不一致',
      'The violation total disagrees with the breakdown or details',
    ],
    ['future_issue', 'future_issue', 'future_issue'],
  ] as const
  report.issues = entries.map(([code]) => ({
    code,
    source: 'step.stats',
    step: 'custom_step',
  }))
  const view = await render(sourceFor(report))

  for (const locale of ['zh-CN', 'en'] as const) {
    setLocale(locale)
    await flushPromises()
    const rows = view.findAll('.qa-sources .ea-row')
    expect(rows.map((row) => row.get('b').text())).toEqual(
      entries.map((entry) => entry[locale === 'zh-CN' ? 1 : 2]),
    )
    for (const row of rows) {
      expect(row.findAll('span').map((node) => node.text())).toEqual([
        'custom_step',
        'step.stats',
      ])
    }
  }
})

it.each([
  ['review_hold_paths', 'timing'],
  ['inspect_io_constraints', 'timing'],
  ['review_antenna', 'physical'],
  ['trace_connectivity', 'verification'],
  ['inspect_geometry', 'verification'],
  ['review_power_model', 'power'],
  ['unknown', 'convergence'],
])('jumps from %s to the outer %s tab', async (action, tab) => {
  const report = sample()
  Object.assign(report.findings[0], {
    action,
    step: 'new_step',
    gate: null,
    metric: null,
  })
  const source = sourceFor(report)
  const view = await render(source)
  await view.get('[data-action=' + action + ']').trigger('click')
  expect(view.emitted('navigate-tab')).toEqual([[tab]])
  expect(source.read).toHaveBeenCalledTimes(1)
})
it('takes a source check to its matching evidence, execution record or existing QoR view', async () => {
  const report = sample()
  report.findings[0]!.action = 'verify_coverage'
  report.findings[1]!.action = 'verify_scope'
  report.findings.push({ ...report.findings[1]!, id: 'check.qor', action: 'review_gate' })
  const source = sourceFor(report)
  const view = await render(source)

  expect(view.find('.qa-section details[open]').exists()).toBe(false)
  await view.get('[data-action=verify_coverage]').trigger('click')
  expect(view.get('.qa-section details[open]').text()).toContain('step.stats')
  await view.get('[data-action=verify_scope]').trigger('click')
  expect(view.findAll('.qa-section details[open]')).toHaveLength(2)
  expect(view.get('.qa-section details[open]').text()).toContain('Synthesis → Harden')
  await view.get('[data-action=review_gate]').trigger('click')
  expect(view.emitted('navigate-tab')).toEqual([['overview']])
  expect(source.read).toHaveBeenCalledTimes(1)
})

it('retains the last successful report after stale history refreshes, then re-reads the baseline', async () => {
  const source = sourceFor()
  const view = await render(source)

  source.read.mockResolvedValueOnce({ ok: false, error: 'stale' })
  await view.get('[data-action=refresh]').trigger('click')
  await flushPromises()
  expect(source.read).toHaveBeenLastCalledWith(
    { expectedRevision: 12 },
    expect.any(AbortSignal),
  )
  expect(view.get('[role=alert]').text()).toContain('工作区已更新')
  expect(view.text()).toContain('ws_sample')
  expect(view.get('form button[type=submit]').attributes('disabled')).toBeDefined()
  await view.get('[data-action=refresh]').trigger('click')
  await flushPromises()
  expect(source.read).toHaveBeenLastCalledWith({}, expect.any(AbortSignal))
  expect(view.find('[role=alert]').exists()).toBe(false)
})

it('focuses a finding parameter without writing or pre-filling a proposed value', async () => {
  const source = sourceFor()
  const view = await render(source)

  await view.get('.qa-finding .qa-tags button').trigger('click')
  expect(view.get('.qt-manual').attributes('open')).toBeDefined()
  expect(view.get('.qa-tuning').text()).toContain('floorplan.core_util')
  expect(view.get('.qa-tuning').text()).toContain('0.7')
  expect(view.get('.qa-tuning').text()).toContain('0.4')
  expect(source.read).toHaveBeenCalledTimes(1)
  expect(source.locate).not.toHaveBeenCalled()
})

it('shows unsupported settings only as historical evidence, including expanded lists and overrides', async () => {
  const report = sample()
  const key = 'custom_step.trace_option'
  const original = report.parameters.records[0]!
  report.parameters.records.push({
    ...original,
    key,
    support: {
      schemaVersion: 1,
      catalogued: true,
      native: 'unsupported',
      basis: 'source',
      sourceVersion: 'b'.repeat(40),
      consumption: 'unknown',
      improved: null,
      recommendable: false,
    },
  })
  report.findings[0]!.relatedKeys = [key, original.key]
  report.findings[1]!.relatedKeys = [original.key, 'partial.missing_record', key]
  const source = sourceFor(parseQualityAnalysisReport(report))
  const view = await render(source)

  const rows = () =>
    view
      .findAll('.qa-section .qa-tags .qa-source')
      .filter((row) => row.text().includes(key))
  expect(rows()).toHaveLength(2)
  expect(rows().every((row) => row.text().includes('原生工具不支持，仅供追溯'))).toBe(
    true,
  )
  expect(view.get('.qa-section').text()).toContain(
    'partial.missing_record · 未提供参数记录',
  )
  expect(view.findAll('.qa-section .qa-tags button').map((item) => item.text())).toEqual(
    Array(2).fill(original.key + ' ↗'),
  )
  setLocale('en')
  await flushPromises()
  expect(rows()[0]!.text()).toContain(
    'Unsupported by the native tool. Historical record only.',
  )
  expect(source.read).toHaveBeenCalledTimes(1)
})

it('discards mismatched revisions and never exposes transport error details', async () => {
  const source = sourceFor(qualityReportFixture('other', 90))
  const view = await render(source)
  expect(view.get('[role=alert]').text()).toContain('工作区已更新')
  expect(view.text()).not.toContain('other')
  source.read.mockRejectedValueOnce(new Error('sensitive/path'))
  await view.get('[data-action=refresh]').trigger('click')
  await flushPromises()
  expect(view.text()).not.toContain('sensitive')
  expect(view.text()).toContain('无法读取报告')
  await view.get('[role=alert] button').trigger('click')
  expect(view.emitted('navigate-tab')).toEqual([['overview']])
})

it('cancels active reads when the user leaves a workspace', async () => {
  const pending = Promise.withResolvers<QualityAnalysisResult>()
  const source = sourceFor()
  source.read.mockReturnValueOnce(pending.promise)
  const view = await render(source)
  const signal = source.read.mock.calls[0]![1]
  expect(signal.aborted).toBe(false)
  view.unmount()
  expect(signal.aborted).toBe(true)
  pending.resolve({ ok: true, report: sample() })
  await flushPromises()
})

it('distinguishes tiny negative slack, signed zero, unavailable values and measured zero', () => {
  expect(formatValue(null, 'ns')).toBe('—')
  expect(formatValue(-0, 'ns')).toBe('-0 ns')
  expect(formatValue(0, 'ns')).toBe('0 ns')
  expect(slackPs(-1e-9)).toBe('-0.000001 ps')
  expect(slackPs(null)).toBe('—')
})
