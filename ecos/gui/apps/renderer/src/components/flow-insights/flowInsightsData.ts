import { flowStepRegistry } from '@ecos-studio/shared'
/**
 * Flow Insights 数据层（纯函数）。
 *
 * 数据来源（全部由 workspace resource index 可寻址）：
 * - step 资源：WorkspaceStepResource（runtime/state/peak memory 从 flow.json 步骤信息读取）
 * - qor_metrics.json：step.resources.analysis.metrics
 * - step.db.json：step.resources.feature.db
 * - drc_statis.csv：step.resources.analysis.statis_csv
 * - STA corner：step.resources.report.sta（嵌套 corner 目录中的 qor_summary.json）
 */
export type FlowInsightTone = 'good' | 'warn' | 'bad' | 'neutral'
export type MetricDeltaState =
  | 'improvement'
  | 'regression'
  | 'neutral'
  | 'structural'
  | 'missing'
export type MetricPolarity =
  | 'higher_is_better'
  | 'lower_is_better'
  | 'target_range'
  | 'trend_only'

const SUCCESSFUL_STEP_STATES = new Set(['success', 'reused', 'skipped', 'completed'])

export function flowInsightStepTone(state: string): FlowInsightTone {
  const normalized = state.trim().toLowerCase()
  if (SUCCESSFUL_STEP_STATES.has(normalized)) return 'good'
  if (normalized === 'failed' || normalized === 'error') return 'bad'
  if (normalized === 'running' || normalized === 'ongoing') return 'warn'
  return 'neutral'
}

export function flowInsightStepStateIcon(tone: FlowInsightTone): string {
  if (tone === 'good') return '✓'
  if (tone === 'bad') return '✕'
  if (tone === 'warn') return '●'
  return '○'
}

export interface FlowInsightStep {
  /** 原始 step 名（flow.json name，如 "Synthesis"/"Timing optimization"） */
  name: string
  /** 规范化短名（"Synth"/"Sizer"…，用于与 FlowStep 对齐） */
  key: string
  tool: string
  state: string
  runtimeSeconds: number | null
  peakMemoryMb: number | null
  successful: boolean
  directory: string
}

export interface StepResourcesModel {
  steps: FlowInsightStep[]
  rows: Array<{
    id: 'runtime' | 'memory'
    label: string
    unit: string
    values: Array<number | null>
  }>
  totalRuntimeSeconds: number
  peakMemoryMb: number | null
  runtimeBottleneckIndex: number
  memoryBottleneckIndex: number
}

const FLOW_STEP_CANONICAL_KEYS: Array<[RegExp, string]> = [
  [/^synth/i, 'Synth'],
  [/^(?:(?:pre|post)_?)?floorplan/i, 'Floor'],
  [/^macro_?placement/i, 'Floor'],
  [/^place/i, 'Place'],
  [/^cts/i, 'CTS'],
  [/^legal/i, 'Legal'],
  [/^timing[ _]+optimization/i, 'Sizer'],
  [/^sizer/i, 'Sizer'],
  [/^rout(?:e|ing)/i, 'Route'],
  [/^drc/i, 'DRC'],
  [/^filler/i, 'Filler'],
  [/^rcx/i, 'RCX'],
  [/^sta$/i, 'STA'],
  [/^sta_/i, 'STA'],
  [/^harden/i, 'Harden'],
]

export function canonicalStepKey(stepName: string): string {
  const trimmed = stepName.trim().replace(/^\d+_/, '')
  for (const [pattern, key] of FLOW_STEP_CANONICAL_KEYS) {
    if (pattern.test(trimmed)) return key
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

export function buildStepResourcesModel(steps: FlowInsightStep[]): StepResourcesModel {
  const runtimeValues = steps.map((step) => step.runtimeSeconds)
  const memoryValues = steps.map((step) => step.peakMemoryMb)
  const totalRuntimeSeconds = runtimeValues.reduce<number>(
    (sum, value) => (value === null ? sum : sum + value),
    0,
  )
  const peakMemoryMb = memoryValues.reduce<number | null>(
    (best, value) => (value !== null && (best === null || value > best) ? value : best),
    null,
  )
  const bottleneckIndexOf = (values: Array<number | null>): number => {
    let bestIndex = -1
    let bestValue = -Infinity
    values.forEach((value, index) => {
      if (value !== null && value > bestValue) {
        bestValue = value
        bestIndex = index
      }
    })
    return bestIndex
  }
  return {
    steps,
    rows: [
      {
        id: 'runtime',
        label: 'Runtime',
        unit: 's',
        values: runtimeValues,
      },
      {
        id: 'memory',
        label: 'Peak memory',
        unit: 'MB',
        values: memoryValues,
      },
    ],
    totalRuntimeSeconds,
    peakMemoryMb,
    runtimeBottleneckIndex: bottleneckIndexOf(runtimeValues),
    memoryBottleneckIndex: bottleneckIndexOf(memoryValues),
  }
}

export interface RuntimeWaterfallModel {
  categories: string[]
  offsets: number[]
  durations: Array<number | null>
  runningIndex: number
  completedRuntimeSeconds: number
}

export function buildRuntimeWaterfallModel(
  steps: FlowInsightStep[],
): RuntimeWaterfallModel {
  let cursor = 0
  let runningIndex = -1
  const offsets: number[] = []
  const durations: Array<number | null> = []
  steps.forEach((step, index) => {
    const state = step.state.trim().toLowerCase()
    if (state === 'running' || state === 'ongoing') runningIndex = index
    offsets.push(cursor)
    if (step.runtimeSeconds === null) {
      durations.push(null)
      return
    }
    durations.push(step.runtimeSeconds)
    cursor += step.runtimeSeconds
  })
  return {
    categories: steps.map((step) => step.key),
    offsets,
    durations,
    runningIndex,
    completedRuntimeSeconds: cursor,
  }
}

/* ------------------------------------------------------------------ *
 * 模块②：step.db.json 指标 × step 二维矩阵 + delta
 * ------------------------------------------------------------------ */

export interface DbTrendMetricRow {
  id: string
  label: string
  unit: string
  group: string
  polarity: MetricPolarity
  values: Array<number | null>
  deltas: Array<number | null>
  deltaStates: MetricDeltaState[]
}

export interface DbTrendModel {
  steps: FlowInsightStep[]
  rows: DbTrendMetricRow[]
}

/** 增长超过该比例且发生在 filler/rcx/harden 的 step 视为结构性变化（filler 插入等）。 */
const STRUCTURAL_JUMP_RATIO = 0.5
const STRUCTURAL_STEP_KEYS: ReadonlySet<string> = new Set(
  flowStepRegistry.filter((step) => step.structural).map((step) => step.id),
)

export function isStructuralJump(key: string, previous: number, delta: number) {
  return (
    STRUCTURAL_STEP_KEYS.has(key) && delta > Math.abs(previous) * STRUCTURAL_JUMP_RATIO
  )
}

export interface InstanceCompositionSeries {
  id: string
  label: string
  values: Array<number | null>
}

export interface InstanceCompositionModel {
  field: 'num' | 'area'
  classes: InstanceCompositionSeries[]
}

/** 矩阵单元格背景热力值：行内 min-max 归一化（null → null）。 */
export function metricHeatLevel(
  values: Array<number | null>,
  value: number | null,
): number | null {
  const finite = values.filter((item): item is number => item !== null)
  if (value === null || finite.length < 2) return null
  const min = Math.min(...finite)
  const max = Math.max(...finite)
  if (max === min) return 0
  return (value - min) / (max - min)
}

/* ------------------------------------------------------------------ *
 * 模块④：DRC 统计（Type × Layer 矩阵）
 * ------------------------------------------------------------------ */

export interface DrcLayerTypeMatrix {
  headers: string[]
  layerColumns: string[]
  totalColumn: string
  types: Array<{
    name: string
    values: number[]
    total: number
    maxLayer: string | null
  }>
  totalByLayer: number[]
  totalCount: number | null
  reportedCount?: number
  truncated?: boolean
}

export interface DrcRelatedMetrics {
  drcCount: number | null
  routeDrViolations: number | null
  routeLaOverflow: number | null
  drcStepName: string | null
  routeStepName: string | null
}

export function buildDrcRelatedMetrics(
  source: {
    drcCount?: number | null
    routeDrViolations?: number | null
    routeLaOverflow?: number | null
    drcStepName?: string | null
    routeStepName?: string | null
  } = {},
): DrcRelatedMetrics {
  return {
    drcCount: source.drcCount ?? null,
    routeDrViolations: source.routeDrViolations ?? null,
    routeLaOverflow: source.routeLaOverflow ?? null,
    drcStepName: source.drcStepName ?? null,
    routeStepName: source.routeStepName ?? null,
  }
}

export function parseDrcStatisCsv(content: string | null): DrcLayerTypeMatrix | null {
  if (!content) return null
  const rows = content
    .split(/\r?\n/)
    .map((line) => line.split(',').map((cell) => cell.trim()))
    .filter((cells) => cells.some(Boolean))
  if (rows.length < 2) return null

  const headers = rows[0]
  const totalColumnIndex = Math.max(
    1,
    headers.findIndex((header) => header.toLowerCase() === 'total'),
  )
  const layerColumns = headers.slice(1, totalColumnIndex)

  const toCount = (cell: string): number => {
    const value = Number(cell)
    return Number.isFinite(value) && value > 0 ? value : 0
  }

  const totalRow = rows.find((cells) => (cells[0] ?? '').toLowerCase() === 'total')
  const typeRows = rows
    .slice(1)
    .filter((cells) => (cells[0] ?? '').toLowerCase() !== 'total')

  const types = typeRows.map((cells) => {
    const values = layerColumns.map((_, index) => toCount(cells[index + 1] ?? ''))
    const maxIndex = values.reduce(
      (best, value, index) => (value > values[best] ? index : best),
      0,
    )
    return {
      name: cells[0] || 'Unknown',
      values,
      total: toCount(cells[totalColumnIndex] ?? ''),
      maxLayer: values[maxIndex] > 0 ? layerColumns[maxIndex] : null,
    }
  })

  const totalByLayer = layerColumns.map((_, index) => {
    if (totalRow) return toCount(totalRow[index + 1] ?? '')
    return types.reduce((sum, type) => sum + type.values[index], 0)
  })

  const totalCount =
    totalRow !== undefined
      ? toCount(totalRow[totalColumnIndex] ?? '')
      : types.reduce((sum, type) => sum + type.total, 0)

  return {
    headers,
    layerColumns,
    totalColumn: headers[totalColumnIndex] ?? 'total',
    types,
    totalByLayer,
    totalCount,
  }
}

/* ------------------------------------------------------------------ *
 * 模块⑤：STA corner 一览
 * ------------------------------------------------------------------ */

export interface StaCornerCheck {
  wns: number | null
  tns: number | null
  nvp: number | null
  frequencyMhz: number | null
}

export interface StaCornerChecks {
  setup: StaCornerCheck | null
  hold: Omit<StaCornerCheck, 'frequencyMhz'> | null
}

export interface StaPathPreview {
  corner: string
  pathId: string
  analysisType: 'setup' | 'hold' | 'unknown'
  slackNs: number | null
  startPoint: string
  endPoint: string
  stageCount: number
  pathGroup: string
}

export interface StaCornerRowModel extends StaCornerChecks {
  /** "MAX_125/Cworst" 形式 */
  corner: string
  missing: boolean
  summary: StaCornerChecks
  groups: Record<string, StaCornerChecks>
  firstPath: StaPathPreview | null
}

export interface StaOverviewModel {
  corners: StaCornerRowModel[]
  pathGroups: string[]
  selectedPathGroup: string
  worstSetup: { corner: string; wns: number } | null
  worstHold: { corner: string; wns: number } | null
  frequencyMhz: number | null
  setupViolationCount: number | null
  holdViolationCount: number | null
  allCornersMet: boolean | null
}

function summarizeStaOverview(
  corners: StaCornerRowModel[],
  pathGroups: string[],
  selectedPathGroup: string,
): StaOverviewModel {
  const setupEntries = corners.flatMap((row) =>
    row.setup?.wns !== null && row.setup?.wns !== undefined
      ? [{ corner: row.corner, wns: row.setup.wns as number }]
      : [],
  )
  const holdEntries = corners.flatMap((row) =>
    row.hold?.wns !== null && row.hold?.wns !== undefined
      ? [{ corner: row.corner, wns: row.hold.wns as number }]
      : [],
  )
  const worstSetup = setupEntries.sort((left, right) => left.wns - right.wns)[0] ?? null
  const worstHold = holdEntries.sort((left, right) => left.wns - right.wns)[0] ?? null
  const frequencies = corners.flatMap((row) =>
    row.setup?.frequencyMhz != null ? [row.setup.frequencyMhz] : [],
  )
  const frequencyMhz = frequencies.length ? Math.min(...frequencies) : null
  const setupViolationCount = corners.every(
    (row) => !row.missing && row.setup?.nvp != null,
  )
    ? corners.reduce((sum, row) => sum + (row.setup?.nvp ?? 0), 0)
    : null
  const holdViolationCount = corners.every((row) => !row.missing && row.hold?.nvp != null)
    ? corners.reduce((sum, row) => sum + (row.hold?.nvp ?? 0), 0)
    : null
  const complete =
    corners.length > 0 &&
    corners.every(
      (row) => !row.missing && row.setup?.wns != null && row.hold?.wns != null,
    )
  const allCornersMet =
    complete && worstSetup !== null && worstHold !== null
      ? worstSetup.wns >= 0 && worstHold.wns >= 0
      : null

  return {
    corners,
    pathGroups,
    selectedPathGroup,
    worstSetup,
    worstHold,
    frequencyMhz,
    setupViolationCount,
    holdViolationCount,
    allCornersMet,
  }
}

export function selectStaPathGroup(
  model: StaOverviewModel,
  groupName: string,
): StaOverviewModel {
  const selected = groupName.trim() || 'summary'
  if (selected === model.selectedPathGroup) return model
  const corners = model.corners.map((row) => {
    if (selected === 'summary') {
      return {
        ...row,
        setup: row.summary.setup,
        hold: row.summary.hold,
        missing:
          row.summary.setup === null &&
          row.summary.hold === null &&
          !Object.keys(row.groups).length,
      }
    }
    const group = row.groups[selected]
    if (!group) {
      return {
        ...row,
        setup: null,
        hold: null,
        missing: true,
      }
    }
    return {
      ...row,
      setup: group.setup,
      hold: group.hold,
      missing: false,
    }
  })
  return summarizeStaOverview(corners, model.pathGroups, selected)
}

export function formatStaPathPreview(preview: StaPathPreview | null): string {
  if (!preview) return ''
  const slack =
    preview.slackNs === null
      ? 'slack —'
      : `slack ${preview.slackNs > 0 ? '+' : ''}${preview.slackNs.toFixed(3)} ns`
  const endpoints =
    preview.startPoint || preview.endPoint
      ? `${preview.startPoint || '—'} → ${preview.endPoint || '—'}`
      : ''
  return [
    `${preview.analysisType} ${preview.pathId}`,
    slack,
    endpoints,
    preview.stageCount ? `${preview.stageCount} stages` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export interface StaPathStage {
  pin: string
  cell: string
  arrivalNs: number | null
  delayNs: number | null
}

export interface StaCriticalPath {
  id: string
  corner: string
  analysisType: 'setup' | 'hold' | 'unknown'
  slackNs: number | null
  stageCount: number
  stages: StaPathStage[]
  startPoint?: string
  endPoint?: string
  pathGroup?: string
}

export interface StaCriticalPathsModel {
  setup: StaCriticalPath[]
  hold: StaCriticalPath[]
  /**
   * Total committed STA timing issues when the model is the bounded
   * timingPreview projection; undefined for lazily loaded full path data.
   */
  issueCount?: number | null
  /** True when setup/hold above are only the projection's top-N head. */
  issuesTruncated?: boolean
}

/** Worst setup/hold paths across all corners, or scoped to one corner when given. */
export function selectStaCriticalPaths(
  pathsByCorner: ReadonlyArray<{
    corner: string
    paths: readonly StaCriticalPath[]
  }>,
  corner: string | null,
  limit = 5,
): StaCriticalPathsModel {
  const paths = pathsByCorner
    .filter((group) => corner === null || group.corner === corner)
    .flatMap((group) => group.paths)
  const bySlack = (left: StaCriticalPath, right: StaCriticalPath): number => {
    const leftSlack = left.slackNs ?? Number.POSITIVE_INFINITY
    const rightSlack = right.slackNs ?? Number.POSITIVE_INFINITY
    return leftSlack - rightSlack
  }
  return {
    setup: paths
      .filter((path) => path.analysisType === 'setup')
      .sort(bySlack)
      .slice(0, limit),
    hold: paths
      .filter((path) => path.analysisType === 'hold')
      .sort(bySlack)
      .slice(0, limit),
  }
}
