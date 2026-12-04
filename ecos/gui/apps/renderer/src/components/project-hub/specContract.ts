import type {
  DesignSpecTargets,
  ProjectQorTrendWorkspaceSummary,
} from '@ecos-studio/shared'

export interface SpecActualMetrics {
  frequencyMhz?: number | null
  setupWnsNs?: number | null
  holdWnsNs?: number | null
  dieAreaUm2?: number | null
  drcCount?: number | null
  powerMw?: number | null
  irDropMv?: number | null
}

export type SpecActionKind =
  | 'timing_tune'
  | 'drc_inspect'
  | 'area_tune'
  | 'power_inspect'
  | 'clock_tune'

export const specCriteria = [
  {
    id: 'frequency',
    target: 'targetFrequencyMhz',
    metric: 'frequencyMhz',
    label: 'Frequency',
    unit: 'MHz',
    direction: 1,
    actionKind: 'clock_tune',
    advice: 'Review the clock period and critical setup paths.',
  },
  {
    id: 'setup',
    target: 'minSetupWnsNs',
    metric: 'setupWnsNs',
    label: 'Setup WNS',
    unit: 'ns',
    direction: 1,
    actionKind: 'timing_tune',
    advice: 'Inspect the critical setup paths and synthesis or placement settings.',
  },
  {
    id: 'hold',
    target: 'minHoldWnsNs',
    metric: 'holdWnsNs',
    label: 'Hold WNS',
    unit: 'ns',
    direction: 1,
    actionKind: 'timing_tune',
    advice: 'Inspect hold paths and clock-tree settings.',
  },
  {
    id: 'area',
    target: 'maxDieAreaUm2',
    metric: 'dieAreaUm2',
    label: 'Die area',
    unit: 'µm²',
    direction: -1,
    actionKind: 'area_tune',
    advice: 'Review die dimensions and core utilization.',
  },
  {
    id: 'drc',
    target: 'maxDrcCount',
    metric: 'drcCount',
    label: 'DRC violations',
    unit: '',
    direction: -1,
    actionKind: 'drc_inspect',
    advice: 'Inspect violations by rule and metal layer.',
  },
  {
    id: 'power',
    target: 'maxPowerMw',
    metric: 'powerMw',
    label: 'Total power',
    unit: 'mW',
    direction: -1,
    actionKind: 'power_inspect',
    advice: 'Review dynamic and leakage power.',
  },
  {
    id: 'ir-drop',
    target: 'maxIrDropMv',
    metric: 'irDropMv',
    label: 'IR drop',
    unit: 'mV',
    direction: -1,
    actionKind: 'power_inspect',
    advice: 'Inspect the EMIR voltage drop and power grid.',
  },
] as const

export function finiteMetric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function positiveDieArea(value: unknown): number | null {
  return finiteMetric(value) && value > 0 ? value : null
}

export function metricText(value: number, unit = ''): string {
  return `${Number(value.toPrecision(5))}${unit ? ` ${unit}` : ''}`
}

export function signedMetricText(value: number, unit = ''): string {
  return `${value > 0 ? '+' : ''}${metricText(value, unit)}`
}

export function evaluateDesignSpec(
  targets?: DesignSpecTargets | null,
  metrics?: SpecActualMetrics | null,
) {
  const items = specCriteria.flatMap(
    ({ id, target, metric, label, unit, direction, actionKind, advice }) => {
      const expected = targets?.[target]
      if (!finiteMetric(expected)) return []
      const candidate = metrics?.[metric]
      const actual =
        metric === 'dieAreaUm2'
          ? positiveDieArea(candidate)
          : finiteMetric(candidate)
            ? candidate
            : null
      const margin = actual === null ? null : (actual - expected) * direction
      const status = margin === null ? 'pending' : margin >= 0 ? 'pass' : 'fail'
      return [
        {
          id,
          label,
          actionKind,
          targetText: `${direction === 1 ? '≥' : '≤'} ${metricText(expected, unit)}`,
          actualText: actual === null ? '—' : metricText(actual, unit),
          deltaText: margin === null ? '' : signedMetricText(margin, unit),
          status,
          advice: status === 'fail' ? advice : undefined,
        } as const,
      ]
    },
  )
  const passed = items.filter(({ status }) => status === 'pass').length
  const failed = items.filter(({ status }) => status === 'fail').length
  const total = items.length
  const pending = total - passed - failed
  const overall = !total ? 'unset' : failed ? 'gap' : pending ? 'pending' : 'pass'
  return { overall, items, passed, failed, pending, total } as const
}

type ComparisonWorkspace = Pick<
  ProjectQorTrendWorkspaceSummary,
  'records' | 'comparisonRecords'
>

export function extractSpecMetricsFromComparison(
  workspace?: ComparisonWorkspace | null,
  configuredMhz?: number | null,
): SpecActualMetrics {
  const records = [...(workspace?.records ?? []), ...(workspace?.comparisonRecords ?? [])]
  function values(names: string[]) {
    return records.flatMap(({ metricName, value }) =>
      names.includes(metricName) && finiteMetric(value) ? [value] : [],
    )
  }
  function extreme(select: 'min' | 'max', ...names: string[]) {
    const available = values(names)
    return available.length ? Math[select](...available) : undefined
  }
  const setupWnsNs = extreme('min', 'sta_setup_wns', 'setup_wns')
  const nominalMhz = extreme('min', 'frequency_max_mhz', 'frequency_max') ?? configuredMhz
  const period =
    finiteMetric(nominalMhz) && nominalMhz > 0 && setupWnsNs !== undefined
      ? 1000 / nominalMhz - setupWnsNs
      : null
  const powerMw = extreme('max', 'power_total_mw')
  const powerUw = extreme('max', 'power_total_uw')
  return {
    frequencyMhz:
      period !== null && period > 0
        ? 1000 / period
        : extreme('min', 'achieved_frequency_mhz', 'fmax_mhz'),
    setupWnsNs,
    holdWnsNs: extreme('min', 'sta_hold_wns', 'hold_wns'),
    dieAreaUm2: positiveDieArea(values(['die_area']).find((value) => value > 0)),
    drcCount: extreme('max', 'drc_count'),
    powerMw: powerMw ?? (powerUw === undefined ? undefined : powerUw / 1000),
    irDropMv: extreme('max', 'emir_ir_drop', 'ir_drop_mv', 'emir_ir_drop_mv'),
  }
}
