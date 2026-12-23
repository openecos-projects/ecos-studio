import { basename, dirname, join } from 'node:path'
import {
  ECC_FLOW_STEPS,
  parseQorReport,
  persistedStepName,
  type WorkspaceMetricsSummary,
  type EccWorkspaceInspectSignoffResult,
} from '@ecos-studio/shared'
import { inspectStepFailureEvidence } from '@ecos/ai-core'
import { withSourceDirectory, missing, readSourceText } from '../studioSourcesJail'
import type { EccOutcome } from './eccExecutionAdapter'
import { desktopText } from '../errorEnvelope'
import { identifier } from './runnerValidation'

export async function readEvidence(path: string, max = 16 * 1024 * 1024) {
  try {
    const text = await withSourceDirectory(
      dirname(path),
      async (dir, verify) =>
        (await readSourceText(join(dir, basename(path)), max, verify)).content,
    )
    return JSON.parse(text)
  } catch (error) {
    if (!missing(error)) throw error
  }
}
export async function engineering(dir: string, id: string) {
  const snapshot = await readEvidence(
    join(dir, 'home', 'engineering-snapshot.json'),
    64 * 1024 * 1024,
  )
  if (snapshot && snapshot.workspaceId !== id) throw Error('Workspace identity mismatch')
  return snapshot
}
export async function readMetrics(dir: string, id: string) {
  const snap = await engineering(dir, id)
  const raw = await readEvidence(join(dir, 'home', 'qor_report.json'))
  const report = parseQorReport(JSON.stringify(raw))
  const readings: { id: string; value: number }[] = snap?.metrics ?? []
  const metric = (extreme: 'max' | 'min', ...ids: string[]) => {
    const values = readings
      .filter((m) => ids.includes(m.id) && Number.isFinite(m.value))
      .map((m) => m.value)
    return values.length ? Math[extreme](...values) : null
  }
  const max = (...ids: string[]) => metric('max', ...ids)
  const ratio = (value: number | null) => (value && value > 1.5 ? value / 100 : value)
  const dynamic = max('power_analysis_dynamic_uw') ?? max('synthesis_power_dynamic_uw')
  const leakage = max('power_analysis_leakage_uw') ?? max('synthesis_power_leakage_uw')
  const assessment: EccWorkspaceInspectSignoffResult | undefined = snap?.signoffAssessment
  const groups = Array.isArray(assessment?.groups) ? assessment.groups : []
  const risks = Array.isArray(assessment?.risks) ? assessment.risks : []
  const blocked =
    assessment?.status === 'blocked' ||
    groups.some((group) => group.status === 'blocked') ||
    risks.some(
      (risk) =>
        risk.severity === 'blocked' ||
        risk.details?.some(
          (detail) => detail.policy === 'block' && detail.state === 'failed',
        ),
    )
  const attentionNotes = [
    ...new Set(
      [
        ...risks
          .filter((risk) => risk.severity === 'warning')
          .map((risk) => risk.summary || risk.title),
        ...groups
          .filter((group) => group.status === 'attention')
          .map((group) => group.summary),
      ]
        .filter((note) => typeof note === 'string' && note.trim())
        .map(desktopText),
    ),
  ]
  const util = max('std_cell_utilization', 'final_std_util', 'final_utilization')
  const metrics: WorkspaceMetricsSummary = {
    setupWns: metric('min', 'sta_setup_wns', 'setup_wns'),
    holdWns: metric('min', 'sta_hold_wns', 'hold_wns'),
    drcCount: max('drc_count'),
    lvsCount: max('lvs_count'),
    tdrcCount: max('max_tdrc', 'tdrc_count'),
    coreUtilization: ratio(max('core_utilization')),
    stdCellUtilization: ratio(util),
    congestionSeverity:
      report?.inflation.congestion_severity ?? max('congestion_severity'),
    dieArea: max('die_area', 'die_area_um2'),
    frequencyMaxMhz: metric('min', 'frequency_max_mhz', 'sta_frequency_mhz'),
    powerTotalUw:
      report?.power?.total_uw ??
      max('power_total_uw') ??
      (dynamic != null && leakage != null ? dynamic + leakage : null),
    irDropMv: max('ir_drop_mv'),
  }
  const signoff = blocked ? 'PHYSICAL_FAIL' : report?.feasibility.status
  const feasibilityVerdict = blocked
    ? ('PHYSICAL_FAIL' as const)
    : (report?.feasibility.verdict ?? report?.feasibility.status)
  return {
    metrics,
    revision:
      Number.isSafeInteger(snap?.workspaceRevision) && snap.workspaceRevision > 0
        ? Number(snap.workspaceRevision)
        : undefined,
    irDropRatio: max('emir_ir_drop_ratio'),
    emViolations: max('emir_em_violation_count'),
    antennaViolations: max('antenna_violation_count'),
    cellArea: max('synthesis_cell_area', 'std_cell_area'),
    cellCount: max('cell_count', 'synthesis_cell_count', 'std_cell_count'),
    clockPeriodNs: report?.tclk_ns ?? null,
    signoffAssessmentStatus: assessment?.status,
    attentionNotes,
    signoff,
    ...(feasibilityVerdict !== undefined ? { feasibilityVerdict } : {}),
    ...(report?.feasibility.failure_domain !== undefined
      ? { failureDomain: report.feasibility.failure_domain }
      : {}),
    ...(report?.feasibility.closure_gap !== undefined
      ? { closureGap: report.feasibility.closure_gap }
      : {}),
    ...(report?.quality_potential_summary !== undefined
      ? { qualityPotentialScore: report.quality_potential_summary?.score ?? null }
      : {}),
    ...(report?.pre_route_early_warning !== undefined
      ? { preRouteEarlyWarning: report.pre_route_early_warning }
      : {}),
    ...(report?.critical_path_anatomy !== undefined
      ? { criticalPathAnatomy: report.critical_path_anatomy }
      : {}),
    ...(report?.prescriptions !== undefined
      ? { prescriptions: report.prescriptions }
      : {}),
  }
}
interface Step {
  name: string
  state?: string
  failure?: unknown
  checklist_status?: { blocked?: boolean; status?: string }
}
interface RunResult {
  run_id?: string
  workspace_id?: string
  state?: string
  error?: unknown
  through_step?: string
  [key: string]: unknown
}
export interface WorkspaceOutcome {
  state: 'idle_empty' | 'partial' | 'failed' | 'completed'
  outcome?: EccOutcome
}
const SUCCESS_STATE_RE = /^(success|succeeded|completed?|reused|warning)$/i
const FAILED_STATE_RE = /fail|error|interrupt|cancel|incomplete|invalid/i
const PENDING_STATE_RE = /running|ongoing|unstart|pending|not[-_]started/i
const UNSTART_STATE_RE = /^(?:unstart(?:ed)?|pending|not[-_]started)?$/i
const SKIPPED_STATE_RE = /^skipped$/i
function stateOf(step: Step) {
  return typeof step.state === 'string' ? step.state.trim() : ''
}
function stepSuccess(step: Step) {
  return SUCCESS_STATE_RE.test(stateOf(step))
}
function stepSkipped(step: Step) {
  return SKIPPED_STATE_RE.test(stateOf(step))
}
function skippedSteps(steps: Step[], configured: unknown): string[] {
  return [
    ...new Set(
      [
        ...(Array.isArray(configured)
          ? configured.filter((name) => typeof name === 'string')
          : []),
        ...steps.filter(stepSkipped).map((step) => step.name),
      ].map(persistedStepName),
    ),
  ]
}

export async function resolveTargetStep(
  dir: string,
  preferred: string,
  configured: unknown,
) {
  const flow = await readEvidence(join(dir, 'home', 'flow.json'))
  const steps: Step[] = Array.isArray(flow?.steps) ? flow.steps : []
  const skipped = skippedSteps(steps, configured)
  const catalog = ECC_FLOW_STEPS.map(persistedStepName)
  const target = persistedStepName(preferred)
  const available = steps.length
    ? steps.map((step) => persistedStepName(step.name))
    : catalog
  const end = available.indexOf(target)
  // A scout can stop before macro placement when post-floorplan is unavailable.
  const candidates =
    target === 'post_floorplan'
      ? ['post_floorplan', 'pre_floorplan', 'synthesis']
      : (end >= 0
          ? available.slice(0, end + 1)
          : catalog.slice(0, catalog.indexOf(target) + 1)
        ).reverse()
  const resolved = candidates.find(
    (step) =>
      catalog.includes(step) && available.includes(step) && !skipped.includes(step),
  )
  if (!resolved) throw Error('flow_range_invalid')
  return resolved
}

function stepFailed(step: Step) {
  return (
    FAILED_STATE_RE.test(stateOf(step)) ||
    Boolean(step.checklist_status?.blocked) ||
    step.checklist_status?.status === 'blocked'
  )
}
function flowRunEnd(steps: Step[], result?: RunResult) {
  const through =
    result && typeof result.through_step === 'string'
      ? persistedStepName(result.through_step)
      : null
  if (through) {
    const index = steps.findIndex((s) => persistedStepName(s.name) === through)
    if (index >= 0) return index
  }
  for (let i = steps.length - 1; i >= 0; i--)
    if (!stepSkipped(steps[i]) && !UNSTART_STATE_RE.test(stateOf(steps[i]))) return i
  return -1
}
async function buildOutcome(
  dir: string,
  workspaceId: string,
  toStep: string,
  selected: Step[],
  failed: Step | undefined,
  result?: RunResult,
): Promise<EccOutcome> {
  const known = ECC_FLOW_STEPS.map(persistedStepName)
  const completed = selected
    .filter(stepSuccess)
    .map((s) => persistedStepName(s.name))
    .filter(
      (name) =>
        known.includes(name) ||
        (name.startsWith('lec@') && known.includes(name.slice(4))),
    )
  const ok =
    (!result || result.state === 'succeeded') &&
    !failed &&
    selected.some((s) => persistedStepName(s.name) === toStep) &&
    completed.includes(toStep) &&
    selected.every((s) => stepSuccess(s) || stepSkipped(s))
  const details = await readMetrics(dir, workspaceId)
  const step = failed ? persistedStepName(failed.name) : toStep
  // Prefer structured DiagnosticRecord v2 / failure.code over free-text EDA log regexes.
  const structuredCode = extractStructuredDiagnosticCode(failed?.failure ?? result?.error)
  const category = structuredCode
    ? mapDiagnosticCodeToCategory(structuredCode)
    : (() => {
        const evidence = JSON.stringify(failed?.failure ?? result?.error ?? {}).slice(
          0,
          4096,
        )
        const diagnosis = inspectStepFailureEvidence(step, evidence)
        if (diagnosis?.kind === 'sources') return 'rtl_syntax_or_port' as const
        return undefined
      })()
  return {
    ...details,
    ok,
    completed,
    failedStep: ok ? undefined : step.replace(/[^a-zA-Z_@]/g, '').slice(0, 64),
    category,
  }
}
export async function flowOutcome(
  dir: string,
  runId: string,
  toStep: string,
  workspaceId = basename(dir),
  configuredSkips?: string[],
): Promise<EccOutcome | undefined> {
  identifier(runId)
  const result: RunResult | undefined = await readEvidence(
    join(dir, 'log', runId + '.run.json'),
    65536,
  )
  const flow = await readEvidence(join(dir, 'home', 'flow.json'))
  if (result && (result.run_id !== runId || result.workspace_id !== workspaceId))
    throw Error('ECC result identity mismatch')
  if (!result && flow?.run_id !== runId) return
  const steps: Step[] = Array.isArray(flow?.steps) ? flow.steps : []
  const end = steps.findIndex((s) => persistedStepName(s.name) === toStep)
  // A terminal run receipt is authoritative even when the manual run targeted a
  // wider range than the autopilot step, so evaluate the steps it actually ran.
  const limit = result ? Math.max(end, flowRunEnd(steps, result)) : end
  const selected = steps.slice(0, limit + 1)
  const failed = selected.find(stepFailed)
  if (!result && !failed && (end < 0 || PENDING_STATE_RE.test(stateOf(steps[end]))))
    return
  return {
    ...(await buildOutcome(dir, workspaceId, toStep, selected, failed, result)),
    skippedSteps: skippedSteps(steps, configuredSkips),
  }
}
export async function workspaceOutcome(
  dir: string,
  workspaceId: string,
  toStep: string,
  configuredSkips?: string[],
): Promise<WorkspaceOutcome> {
  const flow = await readEvidence(join(dir, 'home', 'flow.json'))
  const steps: Step[] = Array.isArray(flow?.steps) ? flow.steps : []
  if (
    !steps.length ||
    steps.every((s) => stepSkipped(s) || UNSTART_STATE_RE.test(stateOf(s)))
  )
    return { state: 'idle_empty' }
  const end = steps.findIndex((s) => persistedStepName(s.name) === toStep)
  const selected = steps.slice(0, Math.max(end, flowRunEnd(steps)) + 1)
  const failed = selected.find(stepFailed)
  const outcome = {
    ...(await buildOutcome(dir, workspaceId, toStep, selected, failed)),
    skippedSteps: skippedSteps(steps, configuredSkips),
  }
  if (failed) return { state: 'failed', outcome }
  if (outcome.ok) return { state: 'completed', outcome }
  return {
    state: 'partial',
    outcome: { ...outcome, signoff: undefined, failedStep: undefined },
  }
}

function extractStructuredDiagnosticCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = payload as Record<string, unknown>
  if (typeof record.code === 'string' && record.code.trim()) return record.code.trim()
  if (
    record.primary_diagnostic &&
    typeof record.primary_diagnostic === 'object' &&
    !Array.isArray(record.primary_diagnostic)
  ) {
    const code = (record.primary_diagnostic as Record<string, unknown>).code
    if (typeof code === 'string' && code.trim()) return code.trim()
  }
  return null
}

function mapDiagnosticCodeToCategory(
  code: string,
):
  | 'rtl_syntax_or_port'
  | 'hold_timing'
  | 'setup_timing'
  | 'drc_or_congestion'
  | undefined {
  const normalized = code.toLowerCase()
  if (
    normalized.startsWith('synth.rtl_') ||
    normalized.startsWith('rtl.') ||
    normalized.includes('syntax') ||
    normalized.includes('port_mismatch')
  ) {
    return 'rtl_syntax_or_port'
  }
  if (normalized.includes('hold')) return 'hold_timing'
  if (normalized.includes('setup') || normalized.includes('timing')) return 'setup_timing'
  if (
    normalized.includes('drc') ||
    normalized.includes('congestion') ||
    normalized.startsWith('route.') ||
    normalized.startsWith('place.')
  ) {
    return 'drc_or_congestion'
  }
  return undefined
}
