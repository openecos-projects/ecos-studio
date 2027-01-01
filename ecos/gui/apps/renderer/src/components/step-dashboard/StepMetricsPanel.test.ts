// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import type { EccEngineeringMetric } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import StepMetricsPanel from './StepMetricsPanel.vue'
import {
  formatDashboardValue,
  measurementCount,
  stepMeasurements,
} from './qorMetricPresentation'

function metric(
  id: string,
  fields: Partial<EccEngineeringMetric> = {},
): EccEngineeringMetric {
  return {
    id,
    display_name: id,
    category: 'area_cost',
    unit: 'count',
    value: 0,
    step_role: 'primary',
    project_role: 'trend',
    direction: 'trend_only',
    scope: 'cts',
    corner: null,
    analysis_group: 'cts_phase_results',
    confidence: 'high',
    rating: { gate: false, score: false, trend: true },
    source: {},
    ...fields,
  }
}

it('finds the localized Clock buffers row by its CTS metric ID', async () => {
  const data = stepMeasurements({
    metrics: [
      metric('cts_buffer_count', { display_name: 'CTS Buffer Count' }),
      metric('cts_skew'),
    ],
  })
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'cts' } })
  await wrapper.get('input').setValue('cts_buffer_count')
  expect(wrapper.findAll('.metric-row')).toHaveLength(1)
  expect(wrapper.get('.metric-row').text()).toContain('Clock buffers')
  wrapper.unmount()
})

it('groups and localizes PlaceOpt CTS results and finds clock cells by ID', async () => {
  const { locale, setLocale } = useI18n()
  const saved = locale.value
  const data = stepMeasurements({
    metrics: [
      metric('clock_count', {
        display_name: 'Clock Cell Count',
        source: { path: 'feature/cts.db.json', selector: '/Instances/clock/num' },
      }),
      metric('clock_area', { unit: 'um2' }),
      metric('cts_added_instances'),
      metric('cts_changed_masters'),
      metric('cts_displacement_p95_um', { unit: 'um' }),
      metric('cts_unplaced_std_cells'),
      metric('placeopt_setup_wns_ns', {
        display_name: 'PlaceOpt Setup WNS',
        category: 'timing',
        unit: 'ns',
        confidence: 'medium',
        scope: 'placeopt_optimization',
        analysis_group: 'placeopt_optimization',
        step_role: 'secondary',
        source: {
          kind: 'feature',
          path: 'feature/cts.step.json',
          selector: '/placeopt/placeopt_setup_wns_ns',
        },
      }),
      metric('placeopt_gr_overflow', {
        display_name: 'PlaceOpt GR Overflow',
        category: 'routability_physical',
        confidence: 'medium',
        scope: 'placeopt_optimization',
        analysis_group: 'placeopt_optimization',
        step_role: 'secondary',
        source: {
          kind: 'feature',
          path: 'feature/cts.step.json',
          selector: '/placeopt/placeopt_gr_overflow',
        },
      }),
      metric('runtime_seconds', { category: 'runtime', unit: 's' }),
    ],
  })
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'cts' } })
  try {
    expect(wrapper.findAll('.group-header').map((btn) => btn.text())).toEqual([
      'Clock tree 4',
      'Optimization 2',
      'Area & design size 2',
      'Run resources 1',
    ])
    const search = wrapper.get('input')
    await search.setValue('clock_count')
    expect(wrapper.findAll('.metric-row')).toHaveLength(1)
    expect(wrapper.get('.metric-row').text()).toContain('Clock cells')
    expect(wrapper.text()).not.toContain('feature/')

    setLocale('zh-CN')
    await search.setValue('')
    const names = wrapper.findAll('.metric-name').map((el) => el.text())
    expect(names.slice(0, 6)).toEqual([
      '未放置标准单元数',
      '位移 P95',
      '更换主单元的实例数',
      '新增实例数',
      'PlaceOpt 建立时间 WNS',
      'PlaceOpt 全局布线溢出量',
    ])
  } finally {
    wrapper.unmount()
    setLocale(saved)
  }
})

it('keeps routing-specific terms and puts PlaceOpt before verification', async () => {
  const data = stepMeasurements({
    metrics: [
      metric('drc_count'),
      metric('placeopt_pre_dr_hold_tns_ns', {
        display_name: 'PlaceOpt Pre-DR Hold TNS',
        category: 'timing',
        unit: 'ns',
        confidence: 'medium',
        scope: 'placeopt_pre_dr',
        analysis_group: 'placeopt_optimization',
        step_role: 'secondary',
        source: {
          kind: 'feature',
          path: 'feature/routing.step.json',
          selector: '/placeopt/placeopt_pre_dr_hold_tns_ns',
        },
      }),
      metric('routing_added_instances'),
      metric('routing_active_nets_connected', { unit: 'boolean' }),
    ],
  })
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'routing' } })
  expect(wrapper.findAll('.group-header').map((btn) => btn.text())).toEqual([
    'Routing 2',
    'Optimization 1',
    'Verification & delivery 1',
  ])
  const search = wrapper.get('input')
  await search.setValue('活动网络全部连通')
  expect(wrapper.get('.metric-name').text()).toBe('routing_active_nets_connected')
  await search.setValue('新增实例数')
  expect(wrapper.get('.metric-name').text()).toBe('routing_added_instances')
  wrapper.unmount()
})

it('shows all visible results once and filters by localized name, ID and corner', async () => {
  const { locale, setLocale } = useI18n()
  const saved = locale.value
  const data = stepMeasurements({
    metrics: [
      metric('core_physical_occupancy', {
        unit: 'ratio',
        value: 0.459,
        analysis_group: 'cts_metrics',
        step_role: 'secondary',
      }),
      ...Array.from({ length: 15 }, (_, i) => metric('result_' + i)),
      metric('skew', { corner: 'TT', display_name: 'Clock skew', step_role: 'detail' }),
      metric('skew', {
        corner: 'SS',
        display_name: 'Clock skew',
        source: {
          path: 'feature/cts.step.json',
          selector: '/max',
          selection: 'legacy_max_iteration',
        },
      }),
      metric('hidden', { step_role: 'hidden' }),
      metric('invalid', { value: Number.NaN }),
      metric('gate', {
        rating: { gate: true, trend: false, score: false },
        analysis_group: 'cts_metrics',
      }),
    ],
  })
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'cts' } })
  try {
    expect(data.metrics[0]?.id).toBe('gate')
    expect(wrapper.findAll('.metric-row')).toHaveLength(19)
    const search = wrapper.get('input')
    await search.setValue('result_14')
    expect(wrapper.findAll('.metric-row')).toHaveLength(1)
    await search.setValue('clock skew')
    expect(wrapper.findAll('.metric-row')).toHaveLength(2)
    await search.setValue('ss')
    expect(wrapper.get('.metric-row').text()).toContain('SS')
    expect(wrapper.text()).not.toContain('feature/')
    expect(wrapper.text()).not.toContain('inferred')
    setLocale('zh-CN')
    await search.setValue('核心物理占用率')
    expect(wrapper.get('.metric-row').text()).toContain('45.90%')
    await search.setValue('missing')
    expect(wrapper.text()).toContain('没有匹配的指标')
  } finally {
    wrapper.unmount()
    setLocale(saved)
  }
})

it('keeps partial table-only results and their reported totals and boolean values without source paths', async () => {
  const data = stepMeasurements(
    {
      metrics: [],
      phaseTables: [
        {
          id: 'cts_clocks',
          total: 48,
          source: 'feature/cts.step.json#/clocks',
          rows: Array.from({ length: 32 }, (_, i) => ({
            clock: 'clk' + i,
            target_met: i === 0,
          })),
        },
      ],
    },
    'partial',
  )
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'cts' } })
  expect(measurementCount(data)).toBe('1 table')
  expect(wrapper.text()).toContain('Only part')
  expect(wrapper.get('.phase-table h5').text()).toContain('32 / 48')
  expect(wrapper.text()).not.toContain('feature/cts.step.json')
  expect(wrapper.findAll('tbody tr')).toHaveLength(32)
  expect(wrapper.get('tbody tr').text()).toContain('Yes')
  expect(wrapper.text()).toContain('No')
  await wrapper.get('input').setValue('CLK31')
  expect(wrapper.findAll('tbody tr')).toHaveLength(1)
  expect(wrapper.get('tbody tr').text()).toContain('clk31')
  await wrapper.setProps({ data: stepMeasurements({ metrics: [] }) })
  expect(wrapper.text()).toContain('No saved metrics')
  await wrapper.setProps({ data: { ...data, status: 'error' } })
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('retry')).toHaveLength(1)
  wrapper.unmount()
})

it('keeps boolean flags, percentage points, ratios and engineering units distinct', () => {
  expect(formatDashboardValue(1, 'boolean', true)).toBe('是')
  expect(formatDashboardValue(0, 'bool')).toBe('No')
  expect(formatDashboardValue(0.25, 'ratio')).toBe('25.00%')
  expect(formatDashboardValue(0.25, '%')).toBe('0.25 %')
  for (const unit of ['s', 'MB', 'MHz', 'fF'])
    expect(formatDashboardValue(5, unit)).toBe('5 ' + unit)
  expect(formatDashboardValue(0.25, 'percent')).toBe('0.25 %')
  expect(formatDashboardValue(2000, 'um')).toBe('2,000 µm')
  expect(formatDashboardValue(3, 'ohm')).toBe('3 Ω')
  expect(formatDashboardValue(0.00001, 'ns')).toBe('0.00001 ns')
  expect(formatDashboardValue(0.00001, 'pF')).toBe('0.00001 pF')
})

it('leads with step results, clusters utilization, and keeps runtime last', async () => {
  const data = stepMeasurements({
    metrics: [
      'peak_memory_mb',
      'instance_count',
      'die_area',
      'die_physical_occupancy',
      'core_physical_occupancy',
      'die_utilization',
      'effective_std_cell_utilization',
      'core_utilization',
      'runtime_seconds',
      'macro_count',
      'clock_area',
      'filler_short_gaps',
      'filler_inserted_count',
    ].map((id) =>
      metric(id, {
        category:
          id === 'peak_memory_mb' || id === 'runtime_seconds' ? 'runtime' : 'area_cost',
      }),
    ),
  })
  const wrapper = mount(StepMetricsPanel, { props: { data, step: 'filler' } })
  expect(wrapper.findAll('.group-header').map((btn) => btn.text())).toEqual([
    'Floorplan & fill 2',
    'Area & design size 9',
    'Run resources 2',
  ])
  expect(wrapper.findAll('.metric-row')).toHaveLength(2)
  await wrapper.get('.metrics-tools button').trigger('click')
  expect(wrapper.findAll('.metric-row')).toHaveLength(13)
  const names = wrapper.findAll('.metric-name').map((el) => el.text())
  expect(names.slice(2, 7)).toEqual([
    'Core Utilization',
    'Effective cell density',
    'Die utilization',
    'Core physical occupancy',
    'Die physical occupancy',
  ])
  expect(names.slice(-2)).toEqual(['Runtime', 'Peak memory'])
  await wrapper.get('.metrics-tools button').trigger('click')
  expect(wrapper.findAll('.metric-row')).toHaveLength(0)
  await wrapper.get('input').setValue('面积与设计规模')
  expect(wrapper.findAll('.metric-row')).toHaveLength(9)
  wrapper.unmount()
})

it('merges verified aliases only when their source, value and corner match', () => {
  const source = {
    path: 'feature/cts.step.json',
    selector: '/cts/timing_quality/target_unmet_count',
  }
  const data = stepMeasurements({
    metrics: [
      metric('cts_target_unmet_count', { source }),
      metric('cts_skew_target_unmet_count', { source }),
      metric('cts_target_unmet_count', { source, corner: 'TT' }),
      metric('cts_target_unmet_count', { source, value: 2 }),
      metric('cts_target_unmet_count', { source: { ...source, selector: '/other' } }),
    ],
  })
  expect(data.metrics).toHaveLength(4)
  expect(data.metrics.filter((m) => m.corner === 'TT')).toHaveLength(1)
})
