// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  parseQualityAnalysisReport,
  type QualityAnalysisResult,
} from '@ecos-studio/shared'
import { qualityReportFixture } from '../../../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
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
  q.timing.status = 'available'
  q.timing.setup = {
    wnsNs: -0.008,
    wnsCorner: 'slow',
    tnsNs: 0,
    tnsCorner: 'typical',
    nvp: 1,
  }
  q.timing.paths = [
    {
      id: 'path-a',
      corner: 'slow',
      analysisType: 'setup',
      checkType: 'max',
      pathGroup: 'out',
      startPoint: 'reg:Q',
      endPoint: 'io_master_arvalid',
      launchClock: 'core',
      captureClock: 'virtual',
      kind: 'output',
      slackNs: -0.007927509456422,
      arrivalNs: 3.807927509456422,
      requiredNs: 3.8,
      cpprNs: 0,
      clockDeltaNs: -0.46,
      cellDelayNs: 3.29,
      netDelayNs: null,
      dominantStage: {
        kind: 'cell_arc',
        instance: 'hold450',
        pin: 'hold450:Y',
        cell: 'buffer',
        delayNs: 0.867,
      },
    },
  ]
  Object.assign(q.timing.pathPreview, {
    total: 5,
    returned: 1,
    truncated: true,
    sourceLimited: true,
    uniqueEndpoints: 4,
    uniqueViolatingEndpoints: 1,
  })
  q.timing.reviewActions = ['inspect_output_delay']
  q.comparison.baselineId = 'reference'
  q.comparison.match = 'observational'
  q.timing.comparison = {
    status: 'partial',
    currentSamples: 5,
    baselineSamples: 3,
    matched: 1,
    ambiguous: 1,
    unmatched: 3,
    truncated: true,
    paths: [
      {
        currentId: 'path-a',
        baselineId: 'path-b',
        corner: 'slow',
        analysisType: 'setup',
        relation: 'same_endpoints',
        baselineSlackNs: -0.01,
        currentSlackNs: -0.007927509456422,
        deltaNs: 0.002072490543578,
        arrivalDeltaNs: -0.002072490543578,
        requiredDeltaNs: 0,
        cellDeltaNs: null,
        netDeltaNs: null,
        clockDeltaNs: 0,
        cpprDeltaNs: 0,
      },
    ],
  }
  q.evidence.physical.drc = {
    total: 1,
    detail: 'complete',
    dbuPerMicron: 1000,
    inspected: 1,
    truncated: false,
    groups: [{ rule: 'spacing', layer: 'MET2', count: 1, relatedCount: 0 }],
    regions: [
      {
        rule: 'spacing',
        layer: 'MET2',
        count: 1,
        bbox: [311650, 397405, 311750, 397475],
      },
    ],
    placement: { mapped: 1, overflow: 0, cells: 100, overflowCells: 4 },
    samples: [
      {
        rule: 'spacing',
        layer: 'MET2',
        bbox: [311650, 397405, 311750, 397475],
        nets: ['net1', 'net2'],
        relatedCount: 0,
        placementOverflow: 0,
      },
    ],
  }
  q.evidence.physical.lvs = {
    total: 5757,
    detail: 'preview',
    dbuPerMicron: null,
    inspected: 100,
    truncated: true,
    groups: [{ rule: 'short', layer: null, count: 5757, relatedCount: null }],
    regions: [],
    samples: [
      {
        rule: 'short',
        layer: null,
        bbox: [10, 20, 30, 40],
        nets: ['bus'],
        relatedCount: null,
      },
    ],
  }
  q.evidence.power.totalUw = 0
  q.evidence.power.emir.synthetic = true
  q.evidence.stages = [
    { step: 'custom_step', tool: 'engine-a', metrics: { custom_area: 0 } },
    { step: 'missing_step', tool: 'engine-b', metrics: {} },
    { step: 'last', tool: 'engine-c', metrics: { custom_area: 11 } },
  ]
  q.evidence.units = { custom_area: 'um^2' }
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
  const view = mount(QualityPanel, { props: { source, revision: 12 } })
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
    await source.locate({ kind: 'timing', path: sample().timing.paths[0] })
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

it('separates all five decisions and links a measured finding to the exact path and baseline proof', async () => {
  const source = sourceFor()
  const view = await render(source)
  expect(source.read).toHaveBeenCalledExactlyOnceWith(
    { expectedRevision: 12 },
    expect.any(AbortSignal),
  )
  expect(view.findAll('[data-state]').map((row) => row.get('dd').text())).toEqual([
    '门禁拦截',
    '阻断',
    '部分完成',
    '阻断',
    '已排除',
  ])
  expect(view.get('[data-state=gate]').attributes('data-tone')).toBe('bad')
  expect(view.get('.qa-finding[data-tone=warn]').text()).toContain('qor.sta.drv_clean')
  expect(view.text()).toContain('sta.qor')
  expect(view.text()).toContain('缺少该指标的实测值')
  await view.get('[data-action=inspect_io_constraints]').trigger('click')
  for (const item of [
    '-7.93 ps',
    '-0.007927509456422 ns',
    'io_master_arvalid',
    'hold450',
    'slow',
    'typical',
    '相同端点',
    '2.07 ps',
    '仅供排查',
    '全芯片路径总数未知',
    '输出延时',
  ]) {
    expect(view.text()).toContain(item)
  }
  await view.get('[data-action=locate-path]').trigger('click')
  expect(source.locate).toHaveBeenCalledWith({
    kind: 'timing',
    path: expect.objectContaining({ id: 'path-a', corner: 'slow' }),
  })
  await view.get('select').setValue('hold')
  expect(view.text()).not.toContain('io_master_arvalid')
  expect(source.read).toHaveBeenCalledTimes(1)
})

it('keeps explicit physical totals apart from previews, correlations and unavailable coordinates', async () => {
  const source = sourceFor()
  const view = await render(source)
  await view.get('[data-quality-tab=physical]').trigger('click')
  expect(view.text()).toContain('MET2')
  expect(view.text()).toContain('311.65, 397.405, 311.75, 397.475')
  expect(view.text()).toContain('仅作空间关联')
  await view.get('[data-action=locate-drc]').trigger('click')
  expect(source.locate).toHaveBeenCalledWith({
    kind: 'drc',
    rule: 'spacing',
    layer: 'MET2',
  })
  await view.get('[data-check=lvs]').trigger('click')
  expect(view.text()).toContain('LVS · 5757')
  expect(view.text()).toContain('DBU')
  expect(view.text()).toContain('10, 20, 30, 40')
  expect(view.text()).toContain('明细可能只覆盖部分标记')
  expect(view.text()).not.toContain('MET2')
  setLocale('en')
  await view.get('[data-quality-tab=power]').trigger('click')
  expect(view.text()).toContain('Synthetic model')
  expect(view.text()).toContain('0 µW')
  await view.get('[data-quality-tab=stages]').trigger('click')
  expect(view.text()).toContain('custom_area')
  expect(view.text()).toContain('2 / 3')
  expect(view.findAll('circle')).toHaveLength(2)
  expect(view.findAll('line')).toHaveLength(0)
})

it('retains the last successful report after stale history refreshes, then re-reads the baseline', async () => {
  const source = sourceFor()
  const view = await render(source)
  await view.get('[data-quality-tab=tuning]').trigger('click')
  source.read.mockResolvedValueOnce({ ok: false, error: 'stale' })
  await view.get('input[inputmode=numeric]').setValue('5')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(source.read).toHaveBeenLastCalledWith(
    { historyLimit: 5, expectedRevision: 12 },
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
  expect(view.get('[data-quality-tab=tuning]').attributes('aria-pressed')).toBe('true')
  expect(view.get('.qa-tuning').text()).toContain('floorplan.core_util')
  expect(view.get('.qa-tuning').text()).toContain('0.7')
  expect(view.get('.qa-tuning').text()).toContain('0.4')
  expect(source.read).toHaveBeenCalledTimes(1)
  expect(source.locate).not.toHaveBeenCalled()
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
  expect(view.emitted('overview')).toEqual([[]])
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

it('selects measured peaks independently without promoting generated settings to anomalies', async () => {
  const report = sample()
  report.parameters.records[0]!.status = 'adjusted'
  report.findings = []
  const base = {
    tool: 'engine',
    elapsedSeconds: null,
    peakRssMiB: null,
    failed: 0,
    excluded: 0,
    reference: 'none' as const,
    sourceIds: [],
    conditions: [],
  }
  report.history.steps = [
    { ...base, step: 'layout', currentSeconds: 18, currentPeakRssMiB: null },
    { ...base, step: 'optimization', currentSeconds: 0, currentPeakRssMiB: 125.75 },
    { ...base, step: 'verification', currentSeconds: 4, currentPeakRssMiB: 98 },
  ]
  const view = await render(sourceFor(report))
  expect(view.get('[data-resource=elapsed] dd').text()).toBe('18 s · layout')
  expect(view.get('[data-resource=memory] dd').text()).toBe('125.75 MiB · optimization')
  expect(view.text()).toContain('仅有一个工作区作为参考')
  expect(view.text()).not.toContain('floorplan.core_util')
  expect(formatValue(11234567)).toBe('11234567')
})

it('explains rounded signed zero while keeping the path slack and NVP independent', async () => {
  const q = sample()
  q.timing.setup.tnsNs = -0
  const view = await render(sourceFor(q))
  await view.get('[data-quality-tab=timing]').trigger('click')
  expect(view.text()).toContain('报告含负零')
  expect(view.text()).toContain('-0 ns')
  expect(view.text()).toContain('-7.93 ps')
})
