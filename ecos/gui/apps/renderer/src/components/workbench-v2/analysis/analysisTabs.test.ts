// @vitest-environment happy-dom
import { ics55V2Corners } from '../../../../../fixtures/ics55V2Corners'
import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { it, expect, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import {
  canonicalStepKey,
  isStructuralJump,
  type DbTrendMetricRow,
} from '@/components/flow-insights/flowInsightsData'
import { fixture, comparisonFixture, trendsFixture } from './analysisFixtures'
import AnalysisTimingTab from './AnalysisTimingTab.vue'
import AnalysisPowerTab from './AnalysisPowerTab.vue'
import AnalysisPhysicalTab from './AnalysisPhysicalTab.vue'
import AnalysisOverviewTab from './AnalysisOverviewTab.vue'
import AnalysisConvergenceTab from './AnalysisConvergenceTab.vue'
import AnalysisVerificationTab from './AnalysisVerificationTab.vue'
import { exportCsv } from '../workbenchExport'
vi.mock('@/components/flow-insights/FlowTrendChart.vue', () => ({
  default: {
    name: 'FlowTrendChart',
    props: ['label', 'series', 'categories', 'logAxis'],
    template: '<div class="chart">{{ label }} {{ categories.join(" ") }}</div>',
  },
}))
vi.mock('../workbenchExport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../workbenchExport')>()),
  exportCsv: vi.fn(),
}))
enableAutoUnmount(afterEach)
const { setLocale } = useI18n()
afterEach(() => {
  setLocale('en')
  vi.restoreAllMocks()
  vi.useRealTimers()
})
async function click(w: VueWrapper, text: string) {
  const button = w.findAll('button').find((b) => b.text().includes(text))
  if (!button) throw new Error('Missing button ' + text + ' · ' + w.text())
  await button.trigger('click')
}
const overview = () => ({
  snapshot: fixture(),
  comparison: comparisonFixture(),
  specMetrics: null,
  findings: [],
  steps: [{ id: 'sta', state: 'succeeded' }],
})
it('keeps every unrun view actionable, localized and free from false clean results', async () => {
  setLocale('zh-CN')
  const wrappers = [
    mount(AnalysisOverviewTab, {
      props: { ...overview(), snapshot: null, comparison: null, steps: [] },
    }),
    mount(AnalysisTimingTab, { props: { timing: undefined } }),
    mount(AnalysisPhysicalTab, { props: { physical: undefined } }),
    mount(AnalysisPowerTab, { props: { power: undefined } }),
    mount(AnalysisVerificationTab, { props: { verification: undefined } }),
    mount(AnalysisConvergenceTab, {
      props: { dbTrends: null, instanceComposition: null, stepResources: null },
    }),
  ]
  for (const w of wrappers) {
    expect(w.text()).toContain('暂无分析结果')
    await w.get('button').trigger('click')
    expect(w.emitted('go-flow')).toHaveLength(1)
  }
  setLocale('en')
  await nextTick()
  for (const w of wrappers) expect(w.text()).toContain('Go to Flow')
})
it('prioritizes failures and warnings over passing QoR without counting the same DRV twice', async () => {
  const comparison = comparisonFixture()
  comparison.qorSnapshotExtension = {
    schemaVersion: 1,
    scoringEngine: 'qor-v3',
    status: 'available',
    score: comparison.score,
    scalarStatus: comparison.scalarStatus,
    profile: 'balanced',
    qphys: {},
    feasibility: {
      status: 'PASS',
      gates: Array.from({ length: 12 }, (_, i) => ({
        id: 'gate' + i,
        stage: 'sta',
        state: 'passed',
        blocksTapeout: true,
        metrics: [],
        availability: null,
      })),
    },
    evidence: { index: 100, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    diagnoses: [],
    inflation: {
      iPlace: null,
      iRoute: null,
      iTotal: null,
      congestionSeverity: null,
      compatibilityStatus: 'UNAVAILABLE',
    },
    power: { totalUw: null, budgetUw: null, sourceKind: null, corner: null },
    artifactIds: [],
  }
  const finding = {
    id: 'qor.sta.drv_clean',
    step: 'sta',
    category: 'quality',
    state: 'fail',
    blocked: false,
    title: 'STA max transition / capacitance / fanout',
    summary: '439 / 136 / 0',
  }
  const w = mount(AnalysisOverviewTab, {
    props: { ...overview(), comparison, snapshot: null, findings: [finding] },
  })
  const gate = () => w.get('header .ea-pill[data-tone]')
  expect(gate().text()).toBe('Signoff Gate · Warning')
  expect(gate().attributes('data-tone')).toBe('warn')
  const blocked = { ...finding, blocked: true }
  await w.setProps({ findings: [blocked] })
  expect(gate().text()).toBe('Signoff Gate · Blocked (1)')
  expect(gate().attributes('data-tone')).toBe('bad')
  const { timing } = fixture()
  timing.corners = []
  timing.targetFrequencyMhz = null
  timing.cts.available = false
  timing.drv.maxTransitionViolations = 439
  timing.drv.maxCapacitanceViolations = 136
  setLocale('zh-CN')
  await w.setProps({ snapshot: { workspacePath: '/test', timing } })
  expect(gate().text()).toBe('签核门禁 · 阻塞 (1)')
  expect(w.get('.ea-queue').text()).toContain('439 / 136 / 0')
  await w.setProps({
    findings: [
      blocked,
      { ...blocked, id: 'drc', title: 'DRC', step: 'drc', state: 'failed' },
    ],
  })
  expect(gate().text()).toBe('签核门禁 · 阻塞 (2)')
  await w.setProps({ snapshot: null, findings: [{ ...finding, state: 'warning' }] })
  expect(gate().attributes('data-tone')).toBe('warn')
  await w.setProps({ findings: [] })
  expect(gate().attributes('data-tone')).toBe('good')
  expect(gate().text()).toBe('签核门禁 · 通过')
  setLocale('en')
  const pass = fixture().timing
  pass.drv = {
    status: 'pass',
    maxTransitionViolations: 0,
    maxCapacitanceViolations: 0,
    maxFanoutViolations: 0,
  }
  pass.corners.forEach((c) => Object.assign(c.setup, { wnsNs: 6.968, nvp: 0, tnsNs: 0 }))
  pass.minimumFrequencyMhz = 30
  pass.targetFrequencyMhz = 50
  await w.setProps({ snapshot: { workspacePath: '/test', timing: pass } })
  expect(gate().text()).toBe('Signoff Gate · Warning')
  expect(w.text()).toContain('Soft target missed')
  expect(w.text()).toContain('Setup is closed')
  expect(w.text()).not.toContain('Blocked (')
})
it('navigates from all six cards, gates baseline columns and exposes direct blocker actions', async () => {
  const w = mount(AnalysisOverviewTab, { props: overview() })
  expect(w.findAll('.ea-dot')).toHaveLength(5)
  for (const card of w.findAll('.ea-kpi')) await card.trigger('click')
  expect(w.emitted('navigate-tab')?.flat()).toEqual([
    'timing',
    'timing',
    'physical',
    'power',
    'physical',
    'verification',
  ])
  expect(w.text()).not.toContain('HHL-r0')
  await w.get('input').setValue(true)
  expect(w.text()).toContain('HHL-r0')
  await click(w, 'Adjust parameters')
  await click(w, 'Open in Chip Viewer')
  expect(w.emitted('open-layout')).toEqual([['sta']])
  expect(w.emitted('open-params-step')).toEqual([['cts']])
  setLocale('zh-CN')
  await nextTick()
  expect(w.text()).toContain('收敛阻塞项')
  await w.setProps({
    snapshot: null,
    comparison: { ...comparisonFixture(), baselineWorkspaceName: null },
  })
  expect(w.get('input').attributes('disabled')).toBeDefined()
  expect(w.text()).toContain('当前无收敛阻塞项')
})
it('selects the worst executed corner, filters paths, expands the top five and copies exact identifiers', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const w = mount(AnalysisTimingTab, { props: { timing: fixture().timing } })
  expect(w.get('tr[aria-selected=true]').text()).toContain('ss_125')
  expect(w.text()).toContain('2 STA corners analyzed')
  expect(w.text()).not.toContain('Missing')
  await click(w, '**async_default**')
  expect(w.text()).not.toContain('u_p1/Q')
  await click(w, 'All')
  await w.get('input[type=checkbox]').setValue(true)
  expect(w.text()).not.toContain('u_p2/Q')
  await w.get('input[type=search]').setValue('absent')
  expect(w.text()).toContain('No matching records')
  await w.get('input[type=search]').setValue('acc')
  await w.get('[aria-expanded=false]').trigger('click')
  expect(w.findAll('tbody table tbody tr')).toHaveLength(5)
  vi.useFakeTimers()
  const stage = w.get('.slow-stages tbody tr')
  expect(stage.get('td:nth-child(3)').classes()).toContain('ea-left')
  expect(stage.findAll('.ea-copy').map((el) => el.attributes('title'))).toEqual([
    'u_add5/Z',
    'u_add5',
  ])
  await stage.get('button[aria-label="Copy u_add5/Z"]').trigger('click')
  await stage.get('button[aria-label="Copy u_add5"]').trigger('click')
  expect(write).toHaveBeenCalledWith('u_add5/Z')
  expect(write).toHaveBeenCalledWith('u_add5')
  expect(w.text()).not.toContain('u_add0/Z')
  await w.get('button[aria-label="Copy p1"]').trigger('click')
  await vi.advanceTimersByTimeAsync(1)
  expect(write).toHaveBeenCalledWith('p1')
  expect(w.text()).toContain('Copied')
  await vi.advanceTimersByTimeAsync(1700)
  expect(w.text()).not.toContain('Copied')
  vi.useRealTimers()
  await w.get('input[type=checkbox]').setValue(false)
  await click(w, 'Hold')
  expect(w.text()).toContain('u_p3/Q')
  await click(w, 'Setup')
  await click(w, 'ff_0')
  expect(w.text()).toContain('u_p4/Q')
  await click(w, 'WNS/TNS bars')
  expect(w.get('.chart').text()).toContain('ff_0')
  await click(w, 'Apply timing recipe')
  await click(w, 'Tune parameters')
  await click(w, 'Open STA')
  await click(w, 'CTS clock tree')
  expect(w.text()).toContain('53 ps')
  expect(w.text()).toContain('Soft target missed')
  await click(w, 'Open CTS')
  expect(w.emitted('open-layout')).toEqual([['sta'], ['cts']])
  expect(w.emitted('recipe')).toHaveLength(1)
  expect(w.emitted('open-params-step')).toEqual([['cts']])
})
it('keeps all 13 ics55-v2 corners in slack order and resets the group on selection', async () => {
  const { timing } = fixture()
  timing.loadedCorners = ics55V2Corners
  timing.corners = ics55V2Corners.map((corner, i) => ({
    ...timing.corners[1],
    corner,
    rcCorner: corner.split('/')[1],
    setup: { ...timing.corners[1].setup, wnsNs: -i },
    hold: { ...timing.corners[1].hold, wnsNs: i },
  }))
  timing.pathsByCorner = Object.fromEntries(
    ics55V2Corners.map((corner) => [
      corner,
      timing.pathsByCorner.ss_125.map((path) => ({ ...path, corner })),
    ]),
  )
  const w = mount(AnalysisTimingTab, { props: { timing } })
  expect(w.text()).toContain('13 STA corners analyzed')
  expect(w.text()).not.toContain('Missing')
  const ordered = [...ics55V2Corners].reverse()
  expect(w.findAll('th[scope=row]').map((cell) => cell.text())).toEqual(ordered)
  expect(w.get('tr[aria-selected=true]').text()).toContain('ML_125/RCbest')
  await click(w, '**async_default**')
  expect(w.text()).not.toContain('u_p1/Q')
  await click(w, 'WCL_m40/RCworst')
  expect(w.text()).toContain('u_p1/Q')
  await click(w, 'WNS/TNS bars')
  const chart = w.getComponent({ name: 'FlowTrendChart' })
  expect(chart.props('categories')).toEqual(ordered)
  expect(chart.props('series')[0].values).toEqual(
    timing.corners.map((c) => c.setup.wnsNs).reverse(),
  )
})

it('supports CTS alone and uses the worst hold corner if it is more critical', async () => {
  const { timing } = fixture()
  timing.corners[0].hold.wnsNs = -0.21
  timing.corners[0].hold.tnsNs = -0.004
  timing.corners[1].hold.tnsNs = -0
  timing.pathsByCorner.ff_0[0].launchClock = 'jtag_tck'
  timing.pathsByCorner.ff_0[0].captureClock = 'SPI_SCK'
  timing.missingCorners.push('ss_0')
  timing.cts.totalClockWirelength = 143025.66
  timing.cts.maxClockWirelength = 427.037
  const w = mount(AnalysisTimingTab, { props: { timing } })
  expect(w.get('tr[aria-selected=true]').text()).toContain('ff_0')
  expect(w.text()).toContain('Missing ss_0')
  expect(w.text()).toContain('TNS -0.004 ns')
  expect(w.text()).toContain('≈0⁻')
  for (const clock of ['core_clk', 'jtag_tck', 'SPI_SCK'])
    expect(w.text()).toContain(clock)
  await w.setProps({ timing: { ...timing, available: false, corners: [] } })
  expect(w.text()).toContain('Clock convergence')
  expect(w.text()).toContain('143.026 mm')
  expect(w.text()).toContain('427.037 µm')
})
it('switches congestion and metal data without mixing units or adding clock area', async () => {
  const { physical } = fixture()
  physical.sourceStepId = '11_routing_ecc'
  const w = mount(AnalysisPhysicalTab, { props: { physical } })
  expect(w.text()).toContain('1.35×')
  expect(w.text()).toContain('Effective cell density')
  expect(w.text()).toContain('63.25%')
  expect(w.text()).toContain('84%')
  expect(w.text()).toContain('72.5%')
  expect(w.text()).toContain('MET4')
  await click(w, 'Placement')
  expect(w.text()).toContain('V:H 1×')
  await click(w, 'Via counts')
  expect(w.get('.chart').text()).toContain('VIA1')
  await click(w, 'Patch distribution')
  expect(w.get('.chart').text()).toContain('MET2')
  await click(w, 'Open in Chip Viewer')
  expect(w.emitted('open-layout')).toEqual([['11_routing_ecc']])
  setLocale('zh-CN')
  await nextTick()
  expect(w.text()).toContain('逻辑（含时钟子集）')
  expect(w.text()).toContain('有效布局密度')
  expect(w.text()).toContain('核心物理占用率')
  expect(w.text()).toContain('芯片物理占用率')
  await w.setProps({
    physical: {
      ...physical,
      area: { ...physical.area, effectiveStdCellUtilizationPct: null },
    },
  })
  expect(w.findAll('.ea-kpi')[2].text()).toContain('—')
})
it('filters DRC by rule, layer or cell and exports just the selected report', async () => {
  const w = mount(AnalysisVerificationTab, {
    props: { verification: fixture().verification },
  })
  await click(w, 'Open in Chip Viewer')
  await w.get('[aria-label="spacing · MET1"]').trigger('click')
  expect(w.text()).toContain('data_0')
  expect(w.text()).not.toContain('data_1')
  await click(w, 'Export CSV')
  expect(vi.mocked(exportCsv).mock.calls[0][1]).toHaveLength(2)
  await click(w, 'MET2')
  expect(w.text()).toContain('data_1')
  await click(w, 'spacing')
  expect(w.text()).not.toContain('data_1')
  await click(w, 'LVS')
  expect(w.text()).toContain('Connectivity')
  expect(w.text()).not.toContain('Fault groups')
  await click(w, 'Open in Chip Viewer')
  await click(w, 'Antenna')
  expect(w.text()).toContain('n_clk')
  expect(w.findAll('.ea-kpi[data-tone=warn]')).toHaveLength(2)
  await click(w, 'Open in Chip Viewer')
  expect(w.emitted('open-layout')).toEqual([['drc'], ['lvs'], ['antenna_check']])
  await click(w, 'Post-route LEC')
  expect(w.text()).toContain('IDENTICAL (UNSAT)')
  expect(w.text()).toContain('hhl.v')
  expect(w.text()).not.toContain('/reports/')
  expect(w.text()).not.toContain('Open in Chip Viewer')
})
it('prioritizes failed LEC and warns about incomplete antenna coverage even at zero violations', async () => {
  const { verification: v } = fixture()
  v.drc.totalViolations = v.antenna.violationCount = 0
  v.lec.status = 'failed'
  v.lec.proven = false
  v.lec.diff1Inputs = 2
  const w = mount(AnalysisVerificationTab, { props: { verification: v } })
  expect(w.get('.ea-note').text()).toContain('Not equivalent')
  expect(w.get('td[data-tone=bad]').text()).toBe('2')
  await click(w, 'Antenna')
  expect(w.get('.ea-note').attributes('data-tone')).toBe('warn')
  await click(w, 'DRC')
  expect(w.text()).toContain('Clean · 0 violations')
})
it('localizes mixed-case power groups while preserving unrecognized names', async () => {
  const { power } = fixture()
  const keys = [
    'SeQuEnTiAl',
    'MACRO',
    'Pad',
    'TOTAL',
    'Clock Network',
    'io-pad',
    'Black_Box',
    'CustomCell',
  ]
  power.power.groups = keys.map((group) => ({ ...power.power.groups[0], group }))
  const w = mount(AnalysisPowerTab, { props: { power } })
  const labels = () =>
    w
      .get('tbody')
      .findAll('td:first-child')
      .map((cell) => cell.text())
  expect(labels()).toEqual([
    'Sequential',
    'Macro',
    'Pad',
    'Total',
    'Clock network',
    'I/O pad',
    'Black box',
    'CustomCell',
  ])
  setLocale('zh-CN')
  await nextTick()
  expect(labels()).toEqual([
    '时序单元',
    '宏单元',
    '焊盘',
    '总计',
    '时钟网络',
    'I/O 焊盘',
    '黑盒',
    'CustomCell',
  ])
})
it('labels each EMIR rail separately across locale changes', async () => {
  const { power } = fixture()
  Object.assign(power.emir, {
    vddWorstDropRatio: 0,
    vssWorstBounceRatio: 0.04,
    irDropRatio: 0.04,
  })
  const w = mount(AnalysisPowerTab, { props: { power } })
  expect(w.text()).toContain('Worst voltage deviation')
  expect(w.text()).toContain('VDD 0% · VSS 4%')
  setLocale('zh-CN')
  await nextTick()
  expect(w.text()).toContain('最大电压偏差')
  expect(w.text()).toContain('VDD 0% · VSS 4%')
})

it('shows synthetic coverage, copies EMIR data and distinguishes SPEF from STA', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const w = mount(AnalysisPowerTab, { props: { power: fixture().power } })
  expect(w.text()).toContain('Synthetic technology file')
  expect(w.text()).toContain('490 / 500')
  expect(w.text()).toContain('1.3 mA')
  expect(w.get('tbody tr').text()).toContain('Combinational')
  await w.get('button[aria-label="Copy 21.34, 88"]').trigger('click')
  await flushPromises()
  expect(write).toHaveBeenCalledWith('21.34, 88')
  await click(w, 'Open in Chip Viewer')
  await click(w, 'EMIR')
  await click(w, 'Open in Chip Viewer')
  expect(w.emitted('open-layout')).toEqual([['power_analysis'], ['emir']])
  await click(w, 'RCX corner matrix')
  expect(w.text()).toContain('SPEF only')
  expect(w.findAll('.ea-highlight')).toHaveLength(2)
  setLocale('zh-CN')
  await nextTick()
  expect(w.text()).toContain('已用于 STA')
})
it('marks only actual changes and distinguishes a measured interval from a single step', async () => {
  const props = trendsFixture()
  const row = (id: string) => props.dbTrends.rows.find((r) => r.id === id)!
  Object.assign(row('instance_count'), {
    values: [1000, 1010, 1010],
    deltas: [null, 10, 0],
  })
  Object.assign(row('wire_len'), {
    values: [10, 8, 9],
    deltas: [null, -2, 1],
    deltaStates: ['neutral', 'improvement', 'regression'],
  })
  Object.assign(row('core_utilization'), {
    values: [0.52, null, 0.545],
    deltas: [null, null, 0.025],
  })
  const w = mount(AnalysisConvergenceTab, { props })
  const instances = w.get('tbody tr')
  expect(instances.findAll('[data-change]')).toHaveLength(1)
  expect(instances.get('[data-change="neutral"]').text()).toContain('Δ +10')
  expect(instances.get('[data-change]').attributes('title')).toContain(
    '#1 Placement → #2 Routing',
  )
  expect(w.get('td[data-change="improvement"]').text()).toContain('✓ -2')
  expect(w.get('td[data-change="regression"]').text()).toContain('! +1')
  expect(w.get('td[data-change="interval"]').text()).toContain('#1 ↔ #3 +2.5 pp')
  await click(w, 'Core Utilization ·')
  expect(
    w.getComponent({ name: 'FlowTrendChart' }).props('series')[0].step,
  ).toBeUndefined()
  await click(w, 'Cells & netlist')
  await w.get('input').setValue(true)
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    'Metric × Step',
    '#2 Routing',
  ])
  const chart = w.getComponent({ name: 'FlowTrendChart' })
  expect(chart.props('categories')).toEqual(['#1 Placement', '#2 Routing', '#3 STA'])
  expect(chart.props('series')[0]).toMatchObject({
    step: 'end',
    values: [1000, 1010, 1010],
  })
  setLocale('zh-CN')
  await nextTick()
  await click(w, '面积与利用率')
  expect(w.get('td[data-change="interval"]').attributes('title')).toContain(
    '跨缺失步骤的区间变化 +2.5 个百分点',
  )
})

it('shows three area intervals and eight changed steps in the 17-step PlaceOpt fixture', async () => {
  const steps = ECC_FLOW_STEPS.filter((stage) => stage !== 'lec').map((stage) => {
    const name = persistedStepName(stage)
    return {
      name,
      key: canonicalStepKey(name),
      directory: name,
      tool: 'ecc',
      state: 'succeeded',
      successful: true,
      runtimeSeconds: null,
      peakMemoryMb: null,
    }
  })
  function trend(
    id: string,
    unit: string,
    samples: Record<string, number>,
  ): DbTrendMetricRow {
    const values = steps.map(({ name }) => samples[name] ?? null)
    let previous: number | null = null
    const deltas = values.map((value) => {
      if (value == null) return null
      const delta = previous == null ? null : value - previous
      previous = value
      return delta
    })
    return {
      id,
      label: id,
      group: unit === 'ratio' ? 'Utilization' : 'Area / Scale',
      unit,
      polarity: 'trend_only',
      values,
      deltas,
      deltaStates: deltas.map((delta, i) => {
        if (values[i] == null) return 'missing'
        const baseline = values[i - 1]
        return baseline != null &&
          delta != null &&
          isStructuralJump(steps[i].key, baseline, delta)
          ? 'structural'
          : 'neutral'
      }),
    }
  }
  // Match the sparse measurements in the desktop largeDataFixture.
  const rows = [
    trend('instance_area', 'um2', {
      synthesis: 4000,
      pre_floorplan: 4025,
      placement: 4050,
      cts: 4075,
      routing: 4100,
      sta: 4125,
      harden: 4150,
    }),
    trend('instance_count', 'count', {
      synthesis: 1000,
      pre_floorplan: 1020,
      macro_placement: 1020,
      post_floorplan: 1025,
      placement: 1030,
      cts: 1090,
      routing: 1095,
      filler: 3095,
    }),
    trend('core_utilization', 'ratio', { placement: 0.64 }),
  ]
  const w = mount(AnalysisConvergenceTab, {
    props: { dbTrends: { steps, rows }, instanceComposition: null, stepResources: null },
  })
  const area = w.findAll('tbody tr').find((row) => row.text().includes('Instance area'))!
  const instances = w.findAll('tbody tr').find((row) => row.text().includes('Instances'))!
  expect(area.findAll('td')).toHaveLength(17)
  expect(area.findAll('td[data-change]')).toHaveLength(6)
  expect(area.findAll('td[data-change="interval"]')).toHaveLength(3)
  expect(instances.get('td[data-change="structural"]').text()).toContain('+2,000')
  await w.get('input[type="checkbox"]').setValue(true)
  expect(area.findAll('td')).toHaveLength(8)
})

it('filters database trends, focuses a metric, toggles composition and sorts runtime vs memory', async () => {
  const w = mount(AnalysisConvergenceTab, { props: trendsFixture() })
  expect(w.findAll('.ea-kpi')[2].text()).toContain('STA')
  await click(w, 'Wirelength & vias')
  expect(w.findAll('tbody tr')).toHaveLength(2)
  await click(w, 'Wirelength ·')
  expect(w.getComponent({ name: 'FlowTrendChart' }).props('series')).toHaveLength(1)
  await click(w, 'All')
  await w.get('input').setValue(true)
  expect(w.text()).not.toContain('Nets ·')
  await w.findAll('details button')[1].trigger('click')
  expect(w.findAllComponents({ name: 'FlowTrendChart' })[1].props('series')[0].unit).toBe(
    'µm²',
  )
  await click(w, 'Runtime & memory')
  expect(w.get('tbody tr').text()).toContain('Routing')
  await click(w, 'Peak memory')
  expect(w.get('tbody tr').text()).toContain('STA')
  await w.get('input').setValue(true)
  expect(w.getComponent({ name: 'FlowTrendChart' }).props('logAxis')).toBe(true)
  await click(w, 'Export CSV')
  expect(w.emitted('export-csv')).toHaveLength(1)
})

it('isolates expanded rows without IDs and provides failure feedback on denied clipboard access', async () => {
  const { timing } = fixture()
  for (const p of timing.pathsByCorner.ss_125) p.pathId = ''
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
  const w = mount(AnalysisTimingTab, { props: { timing } })
  expect(w.findAll('tbody table')).toHaveLength(0)
  await w.get('[aria-expanded=false]').trigger('click')
  expect(w.findAll('tbody table')).toHaveLength(1)
  await w.get('button[aria-label="Copy u_p1/Q"]').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('Copy failed')
})
it('shows only loading guidance until a gate has results and preserves reported SHA256 evidence', async () => {
  const { verification } = fixture()
  const w = mount(AnalysisVerificationTab, {
    props: { verification: undefined, loading: true },
  })
  expect(w.text()).toContain('Loading analysis')
  expect(w.find('button').exists()).toBe(false)
  verification.lec.reportExcerpt = ['Golden SHA256 ' + 'a'.repeat(64)]
  await w.setProps({ verification, loading: false })
  await click(w, 'Post-route LEC')
  expect(w.text()).toContain('SHA256 aaaaaaaaaaaa…')
  expect(w.text()).not.toContain('gate.v · SHA256')
})
it('renders V5 TIMING_FAIL verdict, quality potential, early warning, critical path anatomy, and prescriptions in overview', async () => {
  const comparison = comparisonFixture()
  comparison.score = 0
  comparison.scalarStatus = 'FAIL'
  comparison.qorSnapshotExtension = {
    schemaVersion: 1,
    scoringEngine: 'qor-v4',
    status: 'available',
    score: 0,
    scalarStatus: 'FAIL',
    qualityPotentialScore: 76.8,
    qualityPotentialStatus: 'YELLOW',
    profile: 'timing_critical',
    qphys: {},
    feasibility: {
      status: 'PHYSICAL_FAIL',
      verdict: 'TIMING_FAIL',
      failureDomain: 'timing_only',
      closureGap: 'Setup WNS -0.31 ns',
      gates: [],
    },
    evidence: { index: 95, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    diagnoses: [],
    inflation: {
      iPlace: null,
      iRoute: null,
      iTotal: null,
      congestionSeverity: 0.3,
      compatibilityStatus: 'EXACT_COMPATIBLE',
    },
    power: { totalUw: null, budgetUw: null, sourceKind: null, corner: null },
    preRouteEarlyWarning: {
      triggered: true,
      severity: 'PRUNE',
      reasons: ['congestion 0.85 exceeds limit 0.80'],
      stdUtGuard: 0.7,
      congestionLimit: 0.8,
      setupWnsPeriodRatioGuard: 0.15,
      recommendedAction: 'Lower floorplan.core_util to 0.42',
      rerunFromStep: 'floorplan',
    },
    criticalPathAnatomy: {
      analysisType: 'hold',
      worstCorner: 'ss_125/RCworst',
      slackNs: -0.31,
      arrivalNs: 10.31,
      requiredNs: 10,
      startPoint: 'u_a/Q',
      endPoint: 'u_b/D',
      logicLevels: 15,
      bufferCount: 3,
      cellDelayNs: 6.2,
      netDelayNs: 3.8,
      totalDataDelayNs: 10,
      cellDelayPct: 0.9983,
      netDelayPct: 0.0017,
      isIoPath: false,
      bottleneckClass: 'interconnect_dominated',
    },
    prescriptions: [
      {
        priorityRank: 1,
        priorityTier: 1,
        rootCauseCode: 'setup.caused_by_congestion',
        title: 'Reduce placement congestion',
        summary: 'Lower floorplan utilization and enable routability opt.',
        rerunFromStep: 'floorplan',
        recommendedRecipe: 'congestion_9t',
        paramPatch: { 'floorplan.core_util': 0.42, 'cts.skew_bound': '0.05' },
        expectedImpact: '+0.28 ns setup WNS',
        guardrails: ['Check die area'],
        escalation: null,
        confidence: 'HIGH',
      },
    ],
    artifactIds: [],
  }
  const w = mount(AnalysisOverviewTab, {
    props: { ...overview(), snapshot: null, comparison },
  })
  expect(w.get('header .ea-pill[data-tone]').text()).toContain('Timing fail')
  expect(w.get('header .ea-pill[data-tone]').attributes('data-tone')).toBe('warn')
  expect(w.text()).toContain('Quality potential · 76.8')
  expect(w.text()).toContain('Closure gap · Setup WNS -0.31 ns')
  expect(w.text()).toContain('Pre-route early warning')
  expect(w.text()).toContain('Interconnect-dominated')
  expect(w.text()).toContain('QoR diagnostic clues')
  expect(w.text()).toContain('For reference only')
  expect(w.text()).toContain('Engineering Analysis → Tuning Advisor')
  expect(w.text()).not.toContain('Recommended actions')
  expect(w.text()).not.toContain('Lower floorplan.core_util to 0.42')
  expect(w.text()).toContain('This warning does not stop the run')
  expect(w.text()).toContain('Reduce placement congestion')
  expect(w.text()).toContain('floorplan.core_util=0.42')
  expect(w.text()).toContain('+0.28 ns setup WNS')
  expect(w.text()).toContain('Check die area')
  expect(w.text()).toContain('99.83% / 0.17%')
  expect(w.get('h3 .ea-pill').text()).toBe('Hold')
  await click(w, 'Adjust parameters')
  const dialog = w.get('dialog')
  expect(dialog.attributes('open')).toBeDefined()
  expect(dialog.text()).toContain('Check die area')
  expect(dialog.text()).toContain("--from 'pre_floorplan'")
  expect(dialog.text()).toContain('cts.skew_bound=0.05')
  expect(dialog.text()).toContain('floorplan.core_util=0.42')
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await click(w, 'Copy CLI command')
  await flushPromises()
  expect(write).toHaveBeenCalledWith(expect.stringContaining('ecc param apply'))
  await dialog.findAll('button.ea-link')[1].trigger('click')
  expect(w.emitted('open-params-step')).toEqual([['cts']])

  setLocale('zh-CN')
  await nextTick()
  expect(w.get('header .ea-pill[data-tone]').text()).toContain('时序未收敛')
  expect(w.text()).toContain('质量潜力分 · 76.8')
  expect(w.text()).toContain('QoR 诊断线索')
  expect(w.text()).toContain('仅供参考')
  expect(w.text()).toContain('工程分析 → 调参建议')
  expect(w.text()).toContain('此预警不会自动停止运行')
  expect(w.text()).toContain('调整参数')
  await click(w, '调参建议')
  expect(w.emitted('navigate-tab')).toEqual([['quality']])
  expect(w.emitted('open-params-step')).toEqual([['cts']])
})

it('never treats an incomplete DRC, LVS or antenna preview as a clean result', async () => {
  const { verification } = fixture()
  verification.drc.totalViolations = null
  verification.drc.violations = []
  verification.lvs.violationCount = null
  verification.antenna.violationCount = null
  verification.antenna.violations = []
  const view = mount(AnalysisVerificationTab, { props: { verification } })
  for (const gate of ['DRC', 'LVS', 'Antenna']) {
    await click(view, gate)
    expect(view.text()).not.toContain('Clean · 0 violations')
    expect(view.text()).toContain('Pending')
  }
})

it('filters the complete DRC preview before limiting rows, and explains unavailable data', async () => {
  const { verification } = fixture()
  const drc = verification.drc
  drc.totalViolations = 1185
  drc.rules = ['metal_short']
  drc.matrix = { metal_short: { MET1: 712, MET2: 473 } }
  drc.violations = Array.from({ length: 1185 }, (_, i) => ({
    ...drc.violations[0],
    rule: 'metal_short',
    layer: i < 712 ? 'MET1' : 'MET2',
    nets: ['net_' + i],
  }))
  const w = mount(AnalysisVerificationTab, { props: { verification } })
  await w.get('[aria-label="metal_short · MET2"]').trigger('click')
  expect(w.text()).toContain('Violation summary · 473')
  expect(w.text()).toContain('net_712')
  expect(w.text()).not.toContain('net_912')
  expect(w.findAll('tbody')[1].findAll('tr')).toHaveLength(200)
  await w.setProps({ verification: { ...verification, drc: { ...drc, violations: [] } } })
  await w.get('[aria-label="metal_short · MET2"]').trigger('click')
  expect(w.text()).toContain('Detail preview unavailable (1,185 total)')
  expect(w.text()).not.toContain('Violation summary · 0')
  expect(w.text()).not.toContain('No matching records')
})

it('shows power provenance, supply risks, and macro modeling caveats', () => {
  const { power } = fixture()
  power.power.groups.push({ ...power.power.groups[0], group: 'memory', totalUw: 0 })
  power.emir.supplyCoverage!.suppliesWithoutBothContacts = 52
  const w = mount(AnalysisPowerTab, {
    props: {
      power,
      macroCount: 2,
      qor: {
        power: {
          totalUw: 10,
          sourceKind: 'signoff',
          budgetUw: null,
          corner: null,
          normalizedUwPerMhzKgate: 1.23,
          advisoryBand: 'HIGH',
        },
        priorsSource: { releaseId: 'r1', matchLevel: 'compatible', active: true },
      },
    },
  })
  expect(w.text()).toContain('1.23 µW / (MHz·kCell) HIGH')
  expect(w.text()).toContain('r1 · compatible')
  expect(w.text()).toContain('Macro power model unverified')
  expect(w.text()).toContain('IR drop may be underestimated')
  expect(w.text()).toContain('Supplies missing contacts · 52')
  expect(
    mount(AnalysisPhysicalTab, { props: { physical: fixture().physical } }).text(),
  ).toContain('Q_A = Logic / (Core − Macro)')
})

it('exposes missing GDS master names as a single hard blocker', () => {
  const findings = [
    {
      id: 'quality.gds.macro_complete',
      category: 'quality_gate',
      step: 'filler',
      title: 'GDS',
      state: 'failed',
      blocked: true,
      summary: 'SRAM_X × 2',
    },
  ]
  const w = mount(AnalysisOverviewTab, {
    props: { ...overview(), snapshot: null, findings },
  })
  expect(w.text()).toContain('Signoff Gate · Blocked (1)')
  expect(w.text()).toContain('Not foundry tapeout GDS')
  expect(w.text()).toContain('SRAM_X × 2')
})

it('formats numbered PlaceOpt step directory labels cleanly and enables PlaceOpt CTS view', async () => {
  const { physical, timing } = fixture()
  physical.sourceStepId = '07_routing_placeopt'
  physical.fillerSnapshot = { stepId: '08_filler_ecc', area: physical.area }
  const phys = mount(AnalysisPhysicalTab, { props: { physical } })
  expect(phys.text()).toContain('Routing')
  expect(phys.text()).not.toContain('07_routing_placeopt')
  phys.unmount()

  timing.cts = {
    available: true,
    layoutAvailable: false,
    bufferNum: null,
    bufferArea: null,
    maxLevel: null,
    minBufferDepth: null,
    maxBufferDepth: null,
    totalClockWirelength: 1245.5,
    maxClockWirelength: null,
    worstSkewNs: null,
    worstLatencyNs: null,
    targetUnmetCount: null,
    clockCellCount: 42,
    clockCellArea: 185.5,
    setupWnsNs: -0.05,
    setupTnsNs: -0.18,
    holdWnsNs: 0.04,
    holdTnsNs: 0,
    clocks: [],
  }
  const tim = mount(AnalysisTimingTab, { props: { timing } })
  await click(tim, 'CTS clock tree')
  expect(tim.text()).toContain('Clock cells / area')
  expect(tim.text()).toContain('42')
  expect(tim.text()).toContain('-0.05 ns')
  expect(tim.text()).toContain('0.04 ns')
  expect(tim.text()).not.toContain('Clock convergence')
  // Metrics-only CTS keeps Open CTS disabled until geometry or DEF is available.
  const disabledBtn = tim.findAll('button').find((b) => b.text().includes('Open CTS'))
  expect(disabledBtn?.attributes('disabled')).toBeDefined()

  await tim.setProps({
    timing: { ...timing, cts: { ...timing.cts, layoutAvailable: true } },
  })
  await click(tim, 'CTS clock tree')
  const openBtn = tim.findAll('button').find((b) => b.text().includes('Open CTS'))
  expect(openBtn).toBeDefined()
  expect(openBtn?.attributes('disabled')).toBeUndefined()
  await openBtn!.trigger('click')
  expect(tim.emitted('open-layout')).toEqual([['cts']])

  // Mixed CTS artifacts (legacy buffer_num + PlaceOpt timing estimates) render both.
  await tim.setProps({
    timing: {
      ...timing,
      cts: {
        ...timing.cts,
        bufferNum: 17,
        setupWnsNs: -0.25,
        setupTnsNs: -2.5,
        holdWnsNs: -0.125,
        holdTnsNs: -1.25,
      },
    },
  })
  await click(tim, 'CTS clock tree')
  expect(tim.text()).toContain('17')
  expect(tim.text()).toContain('-0.25 ns')
  expect(tim.text()).toContain('-0.125 ns')
  tim.unmount()
})
