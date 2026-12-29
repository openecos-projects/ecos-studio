import { redactCopilotText } from './playbook.js'
import type {
  DesignSpecTargets,
  WorkspaceMetricsSummary,
  PpaInflationEstimate,
  PpaKnobTierSummary,
  PpaParetoSolution,
  PpaRtlAttributionRecommendation,
  PpaSearchMode,
} from './ppaSolver.js'

export const AUTOPILOT_RTL_POLICIES = [
  'confirm_before_edit',
  'auto_fix_with_fastcheck',
  'never_edit',
] as const
export type AutopilotRtlPolicy = (typeof AUTOPILOT_RTL_POLICIES)[number]
export const DEFAULT_AUTOPILOT_RTL_POLICY: AutopilotRtlPolicy = 'confirm_before_edit'

export const AUTOPILOT_START_MODES = [
  'fresh',
  'resume_existing',
  'attach_active',
] as const
export type AutopilotStartMode = (typeof AUTOPILOT_START_MODES)[number]
export const DEFAULT_AUTOPILOT_START_MODE: AutopilotStartMode = 'fresh'

export const AUTOPILOT_GOAL_MODES = [
  'safe_pass',
  'balanced_ppa',
  'target_frequency',
  'min_area',
  'min_power',
] as const
export type AutopilotGoalMode = (typeof AUTOPILOT_GOAL_MODES)[number]

export const AUTOPILOT_STAGES = [
  'preflight',
  'scout',
  'first_pass',
  'repair',
  'harden',
  'delivery',
] as const
export type AutopilotStage = (typeof AUTOPILOT_STAGES)[number]

const activeStatuses = [
  'queued',
  'preflight',
  'scouting',
  'running_first_pass',
  'diagnosing',
  'repairing',
  'awaiting_decision',
  'awaiting_credentials',
  'hardening',
] as const
const terminalStatuses = ['succeeded', 'stopped_budget', 'cancelled', 'failed'] as const
export const AUTOPILOT_STATUSES = [...activeStatuses, ...terminalStatuses] as const
export type AutopilotStatus = (typeof AUTOPILOT_STATUSES)[number]

export type AutopilotStopReason =
  | 'signoff_passed'
  | 'max_repair_rounds'
  | 'wall_budget_exceeded'
  | 'quota_reached'
  | 'user_cancelled'
  | 'unrecoverable_failure'
  | 'rtl_policy_blocked'

export type AutopilotRepairCategory =
  | 'rtl_syntax_or_port'
  | 'setup_timing'
  | 'hold_timing'
  | 'drc_or_congestion'
  | 'lvs_or_antenna'
  | 'emir_ir_drop'
  | 'macro_placement'
  | 'rtl_hard_bottleneck'
  | 'flow_or_infra'

export interface AutopilotBudget {
  maxRepairRounds: number
  maxWallSec: number
}

export const DEFAULT_AUTOPILOT_BUDGET: Readonly<AutopilotBudget> = Object.freeze({
  maxRepairRounds: 3,
  maxWallSec: 3600,
})
export const MAX_AUTOPILOT_REPAIR_ROUNDS = 5

export interface AutopilotTimelineEntry {
  id: string
  timestamp: string
  stage: AutopilotStage
  level: 'info' | 'action' | 'warn' | 'success' | 'error'
  title: string
  detail: string
  metrics?: Record<string, string | number | boolean | null>
}

export interface AutopilotRtlPatchProposal {
  source?: 'deterministic' | 'llm'
  path: string
  baseSha256: string
  patchedContent: string
  unifiedDiff: string
  rationale: string
  fastcheckPassed: boolean
  fastcheckSummary: string
}

export interface AutopilotRtlBackupRecord {
  id: string
  originalRelPath: string
  backupRelPath: string
  originalSha256: string
  patchedSha256: string
  rationale: string
  appliedAutomatically: boolean
  revertedAt: string | null
  createdAt: string
}

export interface AutopilotDecisionOption {
  id: string
  label: string
  description: string
  kind:
    | 'apply_rtl_patch'
    | 'relax_frequency'
    | 'continue_anyway'
    | 'switch_expert'
    | 'select_pareto'
    | 'provide_credentials'
    | 'fallback_offline'
  workspaceId?: string | null
  paretoLabel?: string | null
  proposedFrequencyMhz?: number | null
  rtlPatches?: AutopilotRtlPatchProposal[]
}

export interface AutopilotPendingDecision {
  id: string
  failedStep?: string | null
  diagnosticExcerpt?: string[]
  kind:
    | 'rtl_patch'
    | 'frequency_compromise'
    | 'preflight_fix'
    | 'macro_confirm'
    | 'pareto_choice'
    | 'credentials_needed'
  title: string
  summary: string
  reason: string
  recommendedOptionId: string
  options: AutopilotDecisionOption[]
  createdAt: string
}

export interface AutopilotScoutResult {
  mode?: 'fast_floorplan' | 'full_sta'
  workspaceId: string
  jobId: string | null
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  cellCount: number | null
  dieAreaUm2: number | null
  setupWnsNs: number | null
  clockPeriodNs: number | null
  estimatedFmaxMhz: number | null
  recommendedSafeMhz: number | null
  recommendedBalancedMhz: number | null
  appliedFrequencyMhz: number | null
  mpcAreaFit: 'fits' | 'tight' | 'exceeds' | 'not_applicable'
  summary: string
}

export interface AutopilotRepairAttempt {
  round: number
  category: AutopilotRepairCategory
  diagnosisSummary: string
  actionSummary: string
  fromStep: string
  appliedSets: string[]
  jobId: string | null
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  beforeMetrics?: WorkspaceMetricsSummary | null
  afterMetrics?: WorkspaceMetricsSummary | null
  createdAt: string
  finishedAt: string | null
}

export interface AutopilotDeliveryGate {
  id: 'syntax' | 'lec' | 'timing' | 'drc' | 'lvs' | 'emir'
  label: string
  status: 'pass' | 'fail' | 'warn' | 'na'
  detail: string
}

export interface AutopilotDeliverySummary {
  workspaceId: string
  readyForTapeout: boolean
  signoffGateStatus: 'pass' | 'fail' | 'unknown'
  gates: AutopilotDeliveryGate[]
  metrics: {
    frequencyMhz: number | null
    setupWnsNs: number | null
    holdWnsNs: number | null
    dieAreaUm2: number | null
    cellCount: number | null
    drcCount: number | null
    tdrcCount?: number | null
    stdCellUtilization?: number | null
    powerMw: number | null
    irDropMv: number | null
    irDropRatio?: number | null
    vddDropRatio?: number | null
    vssBounceRatio?: number | null
  }
  layoutPreviewArtifactId: string | null
  submissionId: string | null
  chipCardSlug: string | null
  nextSteps: string[]
}

export interface AutopilotConfigSnapshot {
  topModule: string | null
  rtlFiles: string[]
  excludedTestbenches: string[]
  clockPort: string | null
  noClock: boolean
  frequencyMhz: number | null
  useMpc66: boolean
}

export interface AutopilotLlmExfiltrationConsent {
  granted: true
  purpose: 'rtl_repair'
  provider: string
  subjectUserId: string
  fileSha256ByPath: Record<string, string>
  expiresAt: string
}

export interface AutopilotSessionRecord {
  id: string
  ownerId: string
  projectId: string
  workspaceId: string | null
  status: AutopilotStatus
  currentStage: AutopilotStage
  startMode?: AutopilotStartMode
  attachedFromManualJob?: boolean
  goalMode: AutopilotGoalMode
  searchMode?: PpaSearchMode
  hardTargets?: DesignSpecTargets | null
  inflationEstimate?: PpaInflationEstimate | null
  knobTiers?: PpaKnobTierSummary | null
  paretoSolutions?: PpaParetoSolution[]
  rtlRecommendations?: PpaRtlAttributionRecommendation[]
  tuningSessionId?: string | null
  rtlPolicy: AutopilotRtlPolicy
  llmExfiltrationConsent?: AutopilotLlmExfiltrationConsent | null
  targetFrequencyMhz: number | null
  config: AutopilotConfigSnapshot
  budget: AutopilotBudget
  repairRound: number
  activeJobId: string | null
  scout: AutopilotScoutResult | null
  repairHistory: AutopilotRepairAttempt[]
  pendingDecision: AutopilotPendingDecision | null
  rtlBackups: AutopilotRtlBackupRecord[]
  timeline: AutopilotTimelineEntry[]
  delivery: AutopilotDeliverySummary | null
  stopReason: AutopilotStopReason | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface AutopilotIntakeFinding {
  severity: 'error' | 'warning' | 'info'
  source: 'discovery' | 'fastcheck' | 'mpc66' | 'hygiene' | 'designability'
  file: string | null
  line: number | null
  message: string
  autoFixable: boolean
}

export interface AutopilotIntakeResponse {
  rtlFiles: string[]
  excludedTestbenches: string[]
  topCandidates: string[]
  recommendedTop: string | null
  clockCandidates: string[]
  recommendedClock: string | null
  noClock: boolean
  fastcheckPassed: boolean
  mpc66Checked: boolean
  mpc66Passed: boolean | null
  findings: AutopilotIntakeFinding[]
  suggestedFixes: AutopilotRtlPatchProposal[]
  readyForAutopilot: boolean
  readinessSummary: string
}

export interface WorkspaceRescueAction {
  id: string
  label: string
  description: string
  kind:
    | 'start_autopilot'
    | 'apply_params_and_resume'
    | 'relax_frequency_and_rerun'
    | 'open_macros'
    | 'open_sources'
  recommended?: boolean
  fromStep?: string | null
  sets?: string[]
  proposedFrequencyMhz?: number | null
  sourceFile?: string | null
  sourceLine?: number | null
}

export interface WorkspaceRescuePlan {
  knownCaseHint?: string | null
  diagnosisSource?: 'deterministic' | 'llm'
  workspaceId: string
  category: AutopilotRepairCategory
  headline: string
  plainExplanation: string
  failedStep: string | null
  actions: WorkspaceRescueAction[]
}

export function isActiveAutopilotStatus(status: AutopilotStatus): boolean {
  return (activeStatuses as readonly AutopilotStatus[]).includes(status)
}

export function isTerminalAutopilotStatus(status: AutopilotStatus): boolean {
  return (terminalStatuses as readonly AutopilotStatus[]).includes(status)
}

export function estimateScoutFrequency({
  clockPeriodNs,
  setupWnsNs,
  measuredFrequencyMaxMhz,
}: {
  clockPeriodNs: number | null
  setupWnsNs: number | null
  measuredFrequencyMaxMhz: number | null
}): {
  estimatedFmaxMhz: number | null
  recommendedSafeMhz: number | null
  recommendedBalancedMhz: number | null
} {
  let fmax = measuredFrequencyMaxMhz
  if (fmax === null || !Number.isFinite(fmax) || fmax <= 0) {
    if (
      clockPeriodNs === null ||
      !Number.isFinite(clockPeriodNs) ||
      clockPeriodNs <= 0 ||
      setupWnsNs === null ||
      !Number.isFinite(setupWnsNs)
    ) {
      return {
        estimatedFmaxMhz: null,
        recommendedSafeMhz: null,
        recommendedBalancedMhz: null,
      }
    }
    const effectivePeriod = Math.max(0.5, clockPeriodNs - setupWnsNs)
    fmax = 1000 / effectivePeriod
  }
  return {
    estimatedFmaxMhz: fmax,
    recommendedSafeMhz: Math.max(5, Math.min(1000, Math.floor(fmax * 0.85))),
    recommendedBalancedMhz: Math.max(5, Math.min(1000, Math.floor(fmax * 0.95))),
  }
}

const stageLabels: Record<AutopilotStage, string> = {
  preflight: '代码体检',
  scout: '综合摸底',
  first_pass: '布局布线',
  repair: '智能签核修复',
  harden: '终版出图与打包',
  delivery: '交付成绩单',
}

const statusLabels: Record<AutopilotStatus, string> = {
  queued: '排队中',
  preflight: '代码体检中',
  scouting: '综合摸底中',
  running_first_pass: '布局布线中',
  diagnosing: '诊断中',
  repairing: '修复中',
  awaiting_credentials: '等待模型凭据',
  awaiting_decision: '等待确认',
  hardening: '终版出图与打包中',
  succeeded: '签核通过',
  stopped_budget: '预算耗尽',
  cancelled: '已取消',
  failed: '失败',
}

const startModeLabels: Record<AutopilotStartMode, string> = {
  fresh: '全新托管',
  resume_existing: '从当前进度续接',
  attach_active: '接管当前运行',
}

export function autopilotStartModeLabel(mode?: AutopilotStartMode): string {
  return startModeLabels[mode ?? DEFAULT_AUTOPILOT_START_MODE]
}

export function autopilotStageIndex(stage: AutopilotStage): number {
  return AUTOPILOT_STAGES.indexOf(stage)
}

export function autopilotStageLabel(stage: AutopilotStage): string {
  return stageLabels[stage]
}

export function autopilotStatusLabel(status: AutopilotStatus): string {
  return statusLabels[status]
}

export const LOCAL_SERVER_AUTOPILOT_BUDGET: Readonly<AutopilotBudget> = Object.freeze({
  maxRepairRounds: 5,
  maxWallSec: 14400,
})

export function resolveDefaultAutopilotBudget(deployment: 'cloud' | 'local_server') {
  return deployment === 'local_server'
    ? LOCAL_SERVER_AUTOPILOT_BUDGET
    : DEFAULT_AUTOPILOT_BUDGET
}

export type AutopilotPersistenceMode =
  | 'cloud'
  | 'systemd_user'
  | 'detached_daemon'
  | 'window_bound'

export function describePersistenceMode(mode: AutopilotPersistenceMode) {
  return {
    cloud: {
      label: '云端托管',
      detail: '关闭页面后任务仍在云端运行。',
      survivesWindowClose: true,
    },
    systemd_user: {
      label: 'systemd --user 后台常驻',
      detail: '关闭窗口后，服务器上的用户服务会继续运行任务。',
      survivesWindowClose: true,
    },
    detached_daemon: {
      label: '独立守护进程（关窗不中断）',
      detail: '任务独立于窗口运行。服务器重启后请检查任务状态。',
      survivesWindowClose: true,
    },
    window_bound: {
      label: '窗口随动模式',
      detail: '关闭窗口会中断任务，请保持此窗口打开。',
      survivesWindowClose: false,
    },
  }[mode]
}

export function buildAutopilotDecisionCopilotPrompt(
  decision: AutopilotPendingDecision,
  sessionSummary?: string,
): string {
  if (decision.kind === 'credentials_needed')
    return '请比较在模型设置中重新提供凭据和切换离线模式的影响。无需提供密钥，请勿索取凭据。'
  return redactCopilotText(
    [
      '请根据以下信息比较各选项的收益、风险和验证步骤，说明推荐理由。仅提供建议，等待我确认。',
      sessionSummary,
      decision.title,
      decision.summary,
      decision.reason,
      decision.failedStep,
      ...(decision.diagnosticExcerpt ?? []),
      ...decision.options.map((option) =>
        [
          option.id === decision.recommendedOptionId ? '【推荐】' : '',
          option.label,
          option.description,
          option.proposedFrequencyMhz == null ? '' : option.proposedFrequencyMhz + ' MHz',
          ...(option.rtlPatches?.map((p) => p.path + ' ' + p.fastcheckSummary) ?? []),
        ]
          .filter(Boolean)
          .join(' '),
      ),
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

export interface AutopilotStageProgress {
  stage: AutopilotStage
  label: string
  status: 'done' | 'active' | 'waiting' | 'failed' | 'pending'
  stateLabel?: string
}

const stepAliases = new Map([
  ['synth', 'synthesis'],
  ['floor', 'floorplan'],
  ['place', 'placement'],
  ['route', 'routing'],
  ['timing_opt', 'timing_optimization'],
  ['legal', 'legalization'],
  ['antenna', 'antenna_check'],
  ['postlec', 'post_route_lec'],
  ['macro', 'macro_placement'],
  ['macroplace', 'macro_placement'],
])

export function normalizeAutopilotStepToken(step?: string | null): string {
  const token = (step ?? '')
    .trim()
    .replace(/^\d+[_ -]+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(
      /_(ecc|yosys|dreamplace|sizer|kepler_formal|opensta|magic|netgen|klayout|yosys_lec)$/,
      '',
    )
  return stepAliases.get(token) ?? token
}

const physicalSteps = new Set([
  'synthesis',
  'lec',
  'pre_floorplan',
  'init_floorplan',
  'floorplan',
  'macro_placement',
  'post_floorplan',
  'preplace',
  'placement',
  'global_placement',
  'detail_placement',
  'diff_opt',
  'diff_sizing',
  'cts',
  'legalization',
  'timing_optimization',
  'routing',
  'global_route',
  'detail_route',
  'pdn',
  'pre_route_sta',
  'filler',
])
const signoffSteps = new Set([
  'lvs',
  'drc',
  'antenna_check',
  'post_route_lec',
  'rcx',
  'sta',
  'power_analysis',
  'emir',
])
const hardenSteps = new Set([
  'harden',
  'chip_finish',
  'dummy_fill',
  'gds_drc',
  'density_check',
  'gds_antenna',
  'gds_lvs',
])

export function isFillerStep(step?: string | null): boolean {
  return normalizeAutopilotStepToken(step) === 'filler'
}

export function isPhysicalImplementationStep(step?: string | null): boolean {
  const token = normalizeAutopilotStepToken(step)
  return physicalSteps.has(token) || token.startsWith('lec@')
}

export function isPostFillerSignoffStep(step?: string | null): boolean {
  return signoffSteps.has(normalizeAutopilotStepToken(step))
}

export const isPostRouteSignoffStep = isPostFillerSignoffStep

export function isHardenStep(step?: string | null): boolean {
  return hardenSteps.has(normalizeAutopilotStepToken(step))
}

export function autopilotFlowStepState(state: string): AutopilotStageProgress['status'] {
  const value = state.trim().toLowerCase()
  if (['running', 'ongoing', 'active', 'in_progress'].includes(value)) return 'active'
  if (['success', 'succeeded', 'done', 'completed', 'warning'].includes(value))
    return 'done'
  if (['failed', 'blocked', 'error'].includes(value)) return 'failed'
  return 'pending'
}

export interface AutopilotDisplayOptions {
  activeStep?: string | null
  lastJobStep?: string | null
  lastJobSucceeded?: boolean
  flowSteps?: ReadonlyArray<{ stepId?: string; name?: string; state: string }>
}

type DisplaySession = Pick<AutopilotSessionRecord, 'status' | 'currentStage'> &
  Partial<Pick<AutopilotSessionRecord, 'repairRound' | 'repairHistory'>>

// One ECC job can span placement, signoff and packaging. Keep the runner's
// orchestration stage intact and advance only its presentation.
export function resolveAutopilotDisplayStage(
  session: DisplaySession,
  {
    activeStep,
    lastJobStep,
    lastJobSucceeded,
    flowSteps = [],
  }: AutopilotDisplayOptions = {},
): AutopilotStage {
  const { status, currentStage } = session
  if (status === 'succeeded') return 'delivery'
  if (currentStage !== 'first_pass' && currentStage !== 'repair') return currentStage

  if (
    status !== 'failed' &&
    (!isActiveAutopilotStatus(status) ||
      status === 'awaiting_decision' ||
      status === 'awaiting_credentials')
  )
    return currentStage

  const inRepairRound = status === 'repairing' || (session.repairRound ?? 0) > 0
  const physicalStage = inRepairRound ? 'repair' : 'first_pass'
  const steps = flowSteps
    .filter(({ state }) => state.trim().toLowerCase() !== 'skipped')
    .map(({ stepId, name, state }) => ({
      state: autopilotFlowStepState(state),
      is: (test: typeof isFillerStep) => test(stepId) || test(name),
    }))
  const fillers = steps.filter((step) => step.is(isFillerStep))
  const fillerIncomplete = fillers.some((step) => step.state !== 'done')
  const fillerCompleted = fillers.length > 0 && !fillerIncomplete

  if (status === 'failed') {
    // Later blocked steps are consequences of the first failure.
    const failed = steps.find((step) => step.state === 'failed')
    const failedAt = (test: typeof isFillerStep) =>
      failed ? failed.is(test) : test(lastJobStep)
    if (fillerIncomplete || failedAt(isPhysicalImplementationStep)) return physicalStage
    if (failedAt(isPostFillerSignoffStep)) return 'repair'
    if (failedAt(isHardenStep)) return 'harden'
    return currentStage
  }

  const matches = (state: AutopilotStageProgress['status'], test: typeof isFillerStep) =>
    steps.some((step) => step.state === state && step.is(test))
  const live = (test: typeof isFillerStep) => test(activeStep) || matches('active', test)
  if (
    fillerIncomplete ||
    matches('active', isPhysicalImplementationStep) ||
    (isPhysicalImplementationStep(activeStep) &&
      !(isFillerStep(activeStep) && fillerCompleted))
  )
    return physicalStage

  if (live(isHardenStep)) return 'harden'
  const physicalFlowFailed = matches('failed', isPhysicalImplementationStep)
  if (status === 'diagnosing') {
    if (
      physicalFlowFailed ||
      (isPhysicalImplementationStep(lastJobStep) && !fillerCompleted)
    )
      return physicalStage
    if ((lastJobSucceeded && isHardenStep(lastJobStep)) || matches('done', isHardenStep))
      return 'harden'
    if (
      isPostFillerSignoffStep(lastJobStep) ||
      matches('done', isPostFillerSignoffStep) ||
      matches('failed', isPostFillerSignoffStep) ||
      fillerCompleted
    )
      return 'repair'
  }
  if (live(isPostFillerSignoffStep)) return 'repair'
  // The worker can report the completed filler until the next check starts.
  if (
    fillerCompleted &&
    !physicalFlowFailed &&
    steps.some((step) => step.is(isPostFillerSignoffStep) || step.is(isHardenStep))
  )
    return 'repair'
  return currentStage
}

export function resolveAutopilotDisplayStatusLabel(
  session: DisplaySession,
  displayStage?: AutopilotStage,
  options?: AutopilotDisplayOptions,
): string {
  const stage = displayStage ?? resolveAutopilotDisplayStage(session, options)
  if (
    stage === 'harden' &&
    (session.status === 'running_first_pass' || session.status === 'repairing')
  )
    return autopilotStatusLabel('hardening')
  if (
    stage === 'repair' &&
    session.status === 'running_first_pass' &&
    (session.repairRound ?? 0) === 0
  )
    return '签核检查中'
  return autopilotStatusLabel(session.status)
}

export function computeAutopilotStageProgress(
  session: DisplaySession,
  options?: AutopilotDisplayOptions,
): AutopilotStageProgress[] {
  const current = autopilotStageIndex(resolveAutopilotDisplayStage(session, options))
  return AUTOPILOT_STAGES.map((stage, index) => {
    let status: AutopilotStageProgress['status'] = 'pending'
    if (session.status === 'succeeded' || index < current) status = 'done'
    else if (index === current) {
      if (session.status === 'failed') status = 'failed'
      else if (
        session.status === 'awaiting_decision' ||
        session.status === 'awaiting_credentials' ||
        isTerminalAutopilotStatus(session.status)
      )
        status = 'waiting'
      else status = 'active'
    }
    const item: AutopilotStageProgress = {
      stage,
      label: autopilotStageLabel(stage),
      status,
    }
    if (stage === 'repair' && (session.repairRound ?? 0) === 0) {
      if (status === 'active' && session.status === 'running_first_pass')
        item.stateLabel = resolveAutopilotDisplayStatusLabel(session, stage)
      if (status === 'done' && !session.repairHistory?.length)
        item.stateLabel = '签核通过'
    }
    return item
  })
}
