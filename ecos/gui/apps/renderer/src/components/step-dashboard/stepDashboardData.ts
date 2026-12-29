/**
 * Step-dashboard QoR parsing. The report-file contract (qor_metrics.json /
 * qor_summary.json / qor_hotspots) is produced by ECC.
 */
import {
  checklistDisplayState,
  isChecklistItemBlocked,
  type ChecklistDisplayState,
} from '@ecos-studio/shared'
import type { DashboardPieSlice } from '@/components/home/dashboardData'
import {
  checklistPieSlices,
  checklistStatusSummary,
} from '@/components/home/dashboardData'
import type {
  StaCriticalPath,
  StaOverviewModel,
} from '@/components/flow-insights/flowInsightsData'

import { isPhaseResult, metricEvidence } from './qorMetricPresentation'
export { formatDashboardValue } from './qorMetricPresentation'

export type StepDashboardTone = 'good' | 'warn' | 'bad' | 'neutral'

export interface StepDashboardMetric {
  id: string
  label: string
  value: number
  unit: string
  tone?: StepDashboardTone
}

export interface StepDashboardBar {
  id: string
  label: string
  value: number
}

export interface StepDashboardDistribution {
  title: string
  unit: string
  bars: StepDashboardBar[]
}

export interface StepDashboardSynthesisValue {
  id: string
  label: string
  value: string
}

export interface StepDashboardTimingAnalysis {
  overview: StaOverviewModel
  /** Worst paths per corner; the dialog can scope them to one corner. */
  pathsByCorner: Array<{ corner: string; paths: StaCriticalPath[] }>
  /** Scalar run metadata from timing_paths.json (schema, corner, path limit…). */
  runInfo: StepDashboardSynthesisValue[]
}

export interface StepDashboardFloorplanSnapshot {
  id: string
  label: string
  total: number
  unit: 'count' | 'um2' | ''
  /**
   * How the snapshot should be drawn: a few named parts of one whole, or many
   * bins of one measure. Drives the data-summary dialog visuals.
   */
  kind: 'composition' | 'distribution'
  slices: DashboardPieSlice[]
}

export interface StepDashboardFloorplanInsights {
  metrics: StepDashboardSynthesisValue[]
  snapshots: StepDashboardFloorplanSnapshot[]
}

export interface StepDashboardHardenOutputArtifact {
  type: 'lef' | 'lib' | 'gds'
  path: string
  exists: boolean
}

export interface StepDashboardHardenInsights {
  artifacts: StepDashboardHardenOutputArtifact[]
}

export interface StepDashboardRcxElectricalCorner {
  corner: string
  netCount: number | null
  groundCapacitanceFf: number | null
  couplingCapacitanceFf: number | null
  totalCapacitanceFf: number | null
  totalResistanceOhm: number | null
}

export interface StepDashboardRcxSignoffCorner {
  corner: string
  availability: string
  totalCapacitanceFf: number | null
  couplingCapacitanceFf: number | null
  totalResistanceOhm: number | null
}

export interface StepDashboardRcxInsights {
  electricalMetrics: StepDashboardSynthesisValue[]
  electricalCorners: StepDashboardRcxElectricalCorner[]
  signoffMetrics: StepDashboardSynthesisValue[]
  signoffCorners: StepDashboardRcxSignoffCorner[]
}

export interface StepDashboardDrcTable {
  headers: string[]
  rows: Array<{ id: string; values: string[] }>
}

export interface StepDashboardDrcInsights {
  table: StepDashboardDrcTable
  snapshots: StepDashboardFloorplanSnapshot[]
}

export interface StepDashboardLvsEntity {
  id: string
  entity: string
  netlist: number | null
  def: number | null
  difference: number | null
}

export interface StepDashboardLvsConnectivity {
  id: string
  connectivity: string
  open: number | null
  short: number | null
  connected: number | null
  total: number | null
}

export interface StepDashboardLvsViolation {
  id: string
  type: string
  net: string
  instance: string
  terminals: string
  components: string
}

export interface StepDashboardLvsInsights {
  entities: StepDashboardLvsEntity[]
  connections: StepDashboardLvsConnectivity[]
  violations: StepDashboardLvsViolation[]
}

export type StepDashboardLecStatus = 'proven' | 'incomplete' | 'stale' | 'unavailable'

export interface StepDashboardLecInsights {
  status: StepDashboardLecStatus
  tone: StepDashboardTone
  metrics: StepDashboardSynthesisValue[]
}

export interface StepDashboardStaCorner {
  id: string
  staCorner: string
  metrics: StepDashboardSynthesisValue[]
  role: string
  process: string
  voltageV: number | null
  temperatureC: number | null
  rcCorner: string
  availability: string
}

export interface StepDashboardStaInsights {
  corners: StepDashboardStaCorner[]
}

export interface StepDashboardQor {
  status: 'pass' | 'blocked' | 'incomplete' | 'unavailable'
  metricCount: number
  gateCount: number
  hotspotCount: number
  slices: DashboardPieSlice[]
  total: number
  passed: number
  blocked: number
  warning: number
  unavailable: number
  gates: StepDashboardQorGate[]
  metrics: StepDashboardQorMetric[]
}

export interface StepDashboardQorGate {
  id: string
  title: string
  state: 'pass' | 'failed' | 'warning' | 'unavailable'
  blocking: boolean
  metricCount: number
}

export interface StepDashboardQorMetric extends StepDashboardMetric {
  expected: number | null
  operator: string | null
  tone: StepDashboardTone
  phaseResult?: boolean
  evidence?: string
  rating: StepDashboardQorMetricRating
}

export interface StepDashboardQorMetricRating {
  gate: boolean
  score: boolean
  trend: boolean
}

export interface StepDashboardChecklistItem {
  id: string
  title: string
  summary: string
  state: ChecklistDisplayState
  blocked: boolean
  category: string
  reconciled: { previousState: string; committedFlowState: string } | null
}

export interface StepDashboardChecklist {
  slices: DashboardPieSlice[]
  total: number
  passed: number
  blocked: number
  warning: number
  unavailable: number
  passingPercent: number | null
  items: StepDashboardChecklistItem[]
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function qorMetricRating(value: unknown): StepDashboardQorMetricRating {
  const rating = record(value)
  return {
    gate: rating?.gate === true,
    score: rating?.score === true,
    trend: rating?.trend === true,
  }
}

function qorGateState(value: unknown): StepDashboardQorGate['state'] {
  const state = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (state === 'pass' || state === 'failed' || state === 'warning') return state
  return 'unavailable'
}

function qorStatus(value: unknown): StepDashboardQor['status'] {
  const status = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (status === 'pass' || status === 'ready') return 'pass'
  if (status === 'blocked' || status === 'failed') return 'blocked'
  if (status === 'incomplete' || status === 'warning' || status === 'attention') {
    return 'incomplete'
  }
  return 'unavailable'
}

function toneForQorGateState(state: StepDashboardQorGate['state']): StepDashboardTone {
  if (state === 'pass') return 'good'
  if (state === 'failed') return 'bad'
  if (state === 'warning') return 'warn'
  return 'neutral'
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const source = record(value)
  if (!source) return null
  for (const key of ['value', 'num', 'number', 'count']) {
    const nested = source[key]
    if (typeof nested === 'number' && Number.isFinite(nested)) return nested
  }
  return null
}

function metric(
  id: string,
  label: string,
  value: unknown,
  unit = '',
  tone?: StepDashboardTone,
): StepDashboardMetric | null {
  const numeric = finiteNumber(value)
  return numeric === null ? null : { id, label, value: numeric, unit, tone }
}

function toneFromStatus(value: unknown): StepDashboardTone {
  const status = typeof value === 'string' ? value.toLowerCase() : ''
  if (status === 'success' || status === 'pass' || status === 'completed') return 'good'
  if (status === 'failed' || status === 'blocked' || status === 'invalid') return 'bad'
  if (status === 'running' || status === 'ongoing' || status === 'warning') return 'warn'
  return 'neutral'
}

export function runSummary(value: unknown): {
  state: string
  runtimeSeconds: number | null
  peakMemoryMb: number | null
  tone: StepDashboardTone
} {
  const run = record(record(value)?.run)
  const state = typeof run?.state === 'string' ? run.state : 'Unavailable'
  return {
    state,
    runtimeSeconds: finiteNumber(run?.runtime_seconds),
    peakMemoryMb: finiteNumber(run?.peak_memory_mb),
    tone: toneFromStatus(state),
  }
}

function textValue(value: unknown, fallback = '--'): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function formatByteSize(value: number): string {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${value} B`
}

const SHA256_HEX = /^[0-9a-f]{64}$/

function isNetlistSize(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value >= 0
}

/**
 * Parses the yosys_lec result JSON (`output/<design>_<step>_result.json`).
 * `backendStatus` is the Electron-computed ECC-equivalent status
 * (missing/incomplete/stale/proven, rehashed against the current netlists) and
 * wins over the recorded status whenever present.
 */
export function lecInsights(
  value: unknown,
  backendStatus?: string,
): StepDashboardLecInsights | null {
  const source = record(value)
  if (!source) return null
  const goldenVerilog = textValue(source.golden_verilog, '')
  const gateVerilog = textValue(source.gate_verilog, '')
  const goldenSha256 = textValue(source.golden_sha256, '')
  const gateSha256 = textValue(source.gate_sha256, '')
  const goldenSizeBytes = finiteNumber(source.golden_size_bytes)
  const gateSizeBytes = finiteNumber(source.gate_size_bytes)

  // ECC only treats a proven result as valid with complete netlist paths,
  // real SHA-256 digests, and non-negative integer sizes; a partial or
  // malformed payload must not render as a proof.
  const complete =
    Boolean(goldenVerilog && gateVerilog) &&
    SHA256_HEX.test(goldenSha256) &&
    SHA256_HEX.test(gateSha256) &&
    isNetlistSize(goldenSizeBytes) &&
    isNetlistSize(gateSizeBytes)
  const rawStatus =
    (backendStatus ?? '').trim().toLowerCase() ||
    textValue(source.status, '').trim().toLowerCase()
  const status: StepDashboardLecStatus =
    rawStatus === 'stale'
      ? 'stale'
      : rawStatus === 'proven' && complete
        ? 'proven'
        : rawStatus === 'incomplete'
          ? 'incomplete'
          : 'unavailable'
  const tone: StepDashboardTone =
    status === 'proven'
      ? 'good'
      : status === 'incomplete'
        ? 'bad'
        : status === 'stale'
          ? 'warn'
          : 'neutral'

  const metrics: StepDashboardSynthesisValue[] = []
  if (goldenVerilog)
    metrics.push({
      id: 'lec-golden-netlist',
      label: 'Golden netlist',
      value: goldenVerilog,
    })
  if (gateVerilog)
    metrics.push({ id: 'lec-gate-netlist', label: 'Gate netlist', value: gateVerilog })
  if (goldenSha256)
    metrics.push({
      id: 'lec-golden-sha256',
      label: 'Golden SHA-256',
      value: goldenSha256,
    })
  if (gateSha256)
    metrics.push({ id: 'lec-gate-sha256', label: 'Gate SHA-256', value: gateSha256 })
  if (goldenSizeBytes !== null)
    metrics.push({
      id: 'lec-golden-size',
      label: 'Golden size',
      value: formatByteSize(goldenSizeBytes),
    })
  if (gateSizeBytes !== null)
    metrics.push({
      id: 'lec-gate-size',
      label: 'Gate size',
      value: formatByteSize(gateSizeBytes),
    })
  return { status, tone, metrics }
}

export interface StepDesignStatisRow {
  id: string
  label: string
  value: string
}

export interface StepDesignStatisGroup {
  id: 'design-layout' | 'design-statis'
  label: string
  rows: StepDesignStatisRow[]
}

export interface StepDesignStatis {
  rowCount: number
  groups: StepDesignStatisGroup[]
}

export function qorSummary(
  summaryValue: unknown,
  metricsValue: unknown,
  hotspotsValue: unknown,
): StepDashboardQor {
  const summary = record(summaryValue)
  const hotspots = record(hotspotsValue)
  const status = qorStatus(summary?.quality_status ?? summary?.status)
  const rawGates = Array.isArray(summary?.gates) ? summary.gates : []
  const gates = rawGates.flatMap((value, index) => {
    const gate = record(value)
    if (!gate) return []
    const metrics = Array.isArray(gate.metrics) ? gate.metrics : []
    return [
      {
        id: typeof gate.id === 'string' ? gate.id : `gate-${index}`,
        title:
          typeof gate.title === 'string' && gate.title
            ? gate.title
            : `Quality gate ${index + 1}`,
        state: qorGateState(gate.state),
        blocking: gate.blocking === true,
        metricCount: metrics.length,
      },
    ]
  })
  const gateRuleByMetricId = new Map<
    string,
    { expected: number | null; operator: string | null; state: StepDashboardTone }
  >()
  for (const rawGate of rawGates) {
    const gate = record(rawGate)
    const gateTone = toneForQorGateState(qorGateState(gate?.state))
    const rules = Array.isArray(gate?.metrics) ? gate.metrics : []
    for (const rawRule of rules) {
      const rule = record(rawRule)
      const id = typeof rule?.id === 'string' ? rule.id : ''
      if (!id) continue
      gateRuleByMetricId.set(id, {
        expected: finiteNumber(rule?.expected),
        operator: typeof rule?.operator === 'string' ? rule.operator : null,
        state: gateTone,
      })
    }
  }
  const metricsPayload = record(metricsValue)
  const rawMetrics: unknown[] = Array.isArray(metricsPayload?.metrics)
    ? metricsPayload.metrics
    : []
  const metrics = rawMetrics.flatMap((value, index) => {
    const source = record(value)
    if (!source) return []
    const id = typeof source.id === 'string' ? source.id : `qor-${index}`
    const item = metric(
      id,
      typeof source.display_name === 'string'
        ? source.display_name
        : `Metric ${index + 1}`,
      source.value,
      typeof source.unit === 'string' ? source.unit : '',
    )
    if (!item) return []
    const rule = gateRuleByMetricId.get(id)
    const evidence = metricEvidence(record(source.source))
    const phaseResult = isPhaseResult(source.analysis_group)
    return [
      {
        ...item,
        expected: rule?.expected ?? null,
        operator: rule?.operator ?? null,
        tone: rule?.state ?? 'neutral',
        ...(evidence ? { evidence } : {}),
        ...(phaseResult ? { phaseResult } : {}),
        rating: qorMetricRating(source.rating),
      },
    ]
  })
  const gateStates = gates.length
    ? gates.map((gate) => gate.state)
    : [status === 'blocked' ? 'failed' : status === 'incomplete' ? 'warning' : status]
  const count = (state: StepDashboardQorGate['state']): number =>
    gateStates.filter((candidate) => candidate === state).length
  const slices: DashboardPieSlice[] = [
    { id: 'pass', label: 'Pass', value: count('pass'), tone: 'good' as const },
    {
      id: 'warning',
      label: 'Attention',
      value: count('warning'),
      tone: 'warn' as const,
    },
    { id: 'failed', label: 'Blocked', value: count('failed'), tone: 'bad' as const },
    {
      id: 'unavailable',
      label: 'Unavailable',
      value: count('unavailable'),
      tone: 'neutral' as const,
    },
  ].filter((slice) => slice.value > 0)
  const total = gateStates.length
  const passed = count('pass')
  return {
    status,
    metricCount: finiteNumber(summary?.metric_count) ?? metrics.length,
    gateCount: gates.length,
    hotspotCount: Array.isArray(hotspots?.hotspots)
      ? (hotspots.hotspots as unknown[]).length
      : 0,
    slices,
    total,
    passed,
    blocked: count('failed'),
    warning: count('warning'),
    unavailable: count('unavailable'),
    gates,
    metrics,
  }
}

export function checklistSummary(value: unknown): StepDashboardChecklist {
  // Input is the bounded Snapshot checklist projection: display fields only.
  // owner/policy/source/evidence stay in checklist.json behind the artifact
  // channel and are never assumed here.
  const checklist = record(value)?.checklist
  const items = Array.isArray(checklist)
    ? checklist.flatMap((value, index) => {
        const item = record(value)
        if (!item) return []
        const reconciled = record(item.reconciled)
        const state = typeof item.state === 'string' ? item.state : ''
        const blocked = isChecklistItemBlocked({ state, blocked: item.blocked === true })
        return [
          {
            id: typeof item.id === 'string' ? item.id : `check-${index}`,
            title:
              typeof item.title === 'string' && item.title
                ? item.title
                : `Checklist item ${index + 1}`,
            summary: typeof item.summary === 'string' ? item.summary : '',
            state: checklistDisplayState(state, blocked),
            blocked,
            category: typeof item.category === 'string' ? item.category : '',
            reconciled:
              reconciled &&
              typeof reconciled.previousState === 'string' &&
              typeof reconciled.committedFlowState === 'string'
                ? {
                    previousState: reconciled.previousState,
                    committedFlowState: reconciled.committedFlowState,
                  }
                : null,
          },
        ]
      })
    : []
  const summary = checklistStatusSummary(items)
  return {
    slices: checklistPieSlices(items),
    total: summary.total,
    passed: summary.passed,
    blocked: summary.blocked,
    warning: summary.warning,
    unavailable: summary.unavailable,
    passingPercent: summary.passingPercent,
    items,
  }
}

export function formatRuntime(seconds: number | null): string {
  if (seconds === null) return '--'
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${Math.round(seconds % 60)}s`
}

export function statusLabel(status: StepDashboardQor['status']): string {
  switch (status) {
    case 'pass':
      return 'Pass'
    case 'blocked':
      return 'Blocked'
    case 'incomplete':
      return 'Attention'
    default:
      return 'Unavailable'
  }
}

export function statusTone(status: StepDashboardQor['status']): StepDashboardTone {
  if (status === 'pass') return 'good'
  if (status === 'blocked') return 'bad'
  if (status === 'incomplete') return 'warn'
  return 'neutral'
}
