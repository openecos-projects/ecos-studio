import type { EChartsOption } from 'echarts'
import type {
  DrcLayerTypeMatrix,
  StaCriticalPath,
} from '@/components/flow-insights/flowInsightsData'
import type { PowerSummaryModel } from '@/components/flow-insights/powerSummary'

const positive = (value: number | null | undefined) =>
  value != null && Number.isFinite(value) && value > 0 ? value : 0

export function buildDrcRuleLayerMatrix(model?: DrcLayerTypeMatrix | null) {
  const layers = (model?.layerColumns ?? [])
    .map((name, index) => ({ name, index }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const rows = (model?.types ?? [])
    .map(({ name, values, total }) => {
      const cells = layers.map(({ index }) => positive(values[index]))
      return {
        rule: name,
        cells,
        total: Math.max(
          positive(total),
          cells.reduce((sum, count) => sum + count, 0),
        ),
      }
    })
    .sort((a, b) => b.total - a.total || a.rule.localeCompare(b.rule))
  return {
    columns: layers.map(({ name }) => name),
    rows,
    maxCellCount: rows.reduce(
      (max, row) => row.cells.reduce((value, count) => Math.max(value, count), max),
      0,
    ),
  }
}

export function buildStageDelaySegments(path?: StaCriticalPath | null) {
  const total = (path?.stages ?? []).reduce(
    (sum, stage) => sum + positive(stage.delayNs),
    0,
  )
  return (path?.stages ?? []).flatMap(({ pin, cell, delayNs }, index) => {
    if (!total || !positive(delayNs) || delayNs === null) return []
    return [
      {
        index,
        label: pin || cell || String(index + 1),
        kind: cell.trim() ? ('cell' as const) : ('net' as const),
        delayNs,
        percent: (100 * delayNs) / total,
      },
    ]
  })
}
export function buildPowerBreakdown(summary?: PowerSummaryModel | null) {
  if (!summary) return null
  const values = {
    internal: positive(summary.internalUw),
    switching: positive(summary.switchingUw),
    leakage: positive(summary.leakageUw),
  }
  const totalUw = values.internal + values.switching + values.leakage
  return {
    totalUw,
    parts: (['internal', 'switching', 'leakage'] as const).map((id) => ({
      id,
      powerUw: values[id],
      percent: totalUw > 0 ? (100 * values[id]) / totalUw : 0,
    })),
  }
}
export type QorRadarData = Readonly<Record<string, number | null>>
export function buildQorRadarOption(
  current: QorRadarData,
  baseline: QorRadarData | null,
  isDark: boolean,
  presentation?: {
    accent: string
    secondary: string
    border: string
    current: string
    baseline: string
  },
): EChartsOption {
  const axes = Object.keys(current).filter(
    (name) =>
      current[name] != null &&
      Number.isFinite(current[name]) &&
      (!baseline || (baseline[name] != null && Number.isFinite(baseline[name]))),
  )
  const value = (data: QorRadarData) =>
    axes.map((name) => Math.max(0, Math.min(100, data[name] ?? 0)))
  const colors = presentation
    ? [presentation.accent, presentation.secondary]
    : isDark
      ? ['#38bdf8', '#94a3b8']
      : ['#0284c7', '#475569']
  return {
    animation: false,
    color: colors,
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, textStyle: { color: colors[1] } },
    radar: {
      indicator: axes.map((name) => ({ name, max: 100 })),
      center: ['50%', '42%'],
      radius: '54%',
      axisNameGap: 8,
      axisName: { color: colors[1] },
      splitLine: { lineStyle: { color: presentation?.border ?? colors[1] } },
      splitArea: { show: false },
    },
    series: [
      {
        type: 'radar',
        areaStyle: { opacity: 0.09 },
        data: [
          { name: presentation?.current ?? 'Current', value: value(current) },
          ...(baseline
            ? [{ name: presentation?.baseline ?? 'Baseline', value: value(baseline) }]
            : []),
        ],
      },
    ],
  }
}
