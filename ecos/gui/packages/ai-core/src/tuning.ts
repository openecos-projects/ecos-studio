import { isUnsupportedTuningKey } from './physicalEvidence.js'
import { redactCopilotText } from './playbook.js'
import type {
  StaPathAttribution,
  DesignSpecTargets,
  WorkspaceMetricsSummary,
  PpaInflationEstimate,
  PpaKnobTierSummary,
  PpaParetoSolution,
  PpaPreference,
  PpaPruneEvidence,
  PpaPreRouteWarning,
  PpaRtlAttributionRecommendation,
  PpaSearchMode,
} from './ppaSolver.js'

export const DISPLAY_PLOT_PARAM_KEYS = [
  'flow.skip_display_plots',
  'geometry.snapshot',
  'geometry.clock_tree',
  'replay.enabled',
] as const
export function isProtectedWorkspaceParameter(
  unqualifiedKey: string,
  valueLiteral: string,
): boolean {
  return (
    /(^|[._-])(pdk|mpc|paths?|root|filelist|scripts?|command|executable|netlist|sdc|tech_lef|liberty|lef|gds)([._-]|$)/i.test(
      unqualifiedKey,
    ) ||
    /(?:^|[\s="'[,])(?:[/\\]|[a-z]:[/\\])|(?:^|[\s="'[,/\\])\.\.(?:[/\\]|$)/i.test(
      valueLiteral,
    ) ||
    Array.from(valueLiteral).some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
}

export type TuningObjective = 'balanced' | 'timing' | 'area' | 'power'
export type TuningPlannerMode = 'auto' | 'managed_llm' | 'deterministic' | 'step_approval'
export type TuningPlannerUsed = 'managed_llm' | 'deterministic' | 'user_approved'
export type TuningSessionStatus =
  | 'queued'
  | 'planning'
  | 'running_round'
  | 'awaiting_approval'
  | 'succeeded'
  | 'stopped_budget'
  | 'stopped_stagnation'
  | 'cancelled'
  | 'failed'
export type TuningStopReason =
  | 'goal_satisfied'
  | 'max_rounds_reached'
  | 'stagnation_limit'
  | 'wall_budget_exceeded'
  | 'workspace_quota_reached'
  | 'daily_quota_reached'
  | 'user_cancelled'
  | 'planner_error'
  | 'no_new_candidates'
export type TuningCandidateStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'pruned'
  | 'cancelled'

export interface TuningTargetSpec extends DesignSpecTargets {
  objective: TuningObjective
  ppaPreference?: PpaPreference
  fromStep: string
  toStep: string
}
export interface TuningBudget {
  mode?: PpaSearchMode
  enableSynthesisScreen?: boolean
  enablePreRouteCongestionGate?: boolean
  maxRounds: number
  candidatesPerRound: number
  stagnationLimit: number
  enableStagePruning: boolean
  maxWallSec?: number | null
}
export const MAX_TUNING_ROUNDS = 5
export const MAX_TUNING_CANDIDATES_PER_ROUND = 4
export const MAX_TUNING_STAGNATION_LIMIT = 5
export const DEFAULT_TUNING_BUDGET: Readonly<TuningBudget> = Object.freeze({
  maxRounds: 3,
  candidatesPerRound: 2,
  stagnationLimit: 2,
  enableStagePruning: true,
})
export const DEFAULT_QUICK_TUNING_BUDGET: Readonly<TuningBudget> = Object.freeze({
  mode: 'quick_converge',
  maxRounds: 2,
  candidatesPerRound: 2,
  stagnationLimit: 2,
  enableStagePruning: true,
  enableSynthesisScreen: true,
  enablePreRouteCongestionGate: true,
})
export const DEFAULT_DEEP_PARETO_BUDGET: Readonly<TuningBudget> = Object.freeze({
  ...DEFAULT_QUICK_TUNING_BUDGET,
  mode: 'deep_pareto',
  maxRounds: 4,
  candidatesPerRound: 3,
})

type Metric = Exclude<keyof DesignSpecTargets, 'notes'>
type Params = Record<string, string | number | boolean>
export interface TuningConstraintCheck {
  metric: Metric
  target: number
  actual: number | null
  passed: boolean
  margin: number | null
}
export interface TuningGoalEvaluation {
  satisfied: boolean
  passedCount: number
  totalCount: number
  missingMetrics: string[]
  violationScore: number
  objectiveScore: number
  totalScore: number
  checks: TuningConstraintCheck[]
  summary: string
}
export interface TuningCandidateProposal {
  label: string
  rationale: string
  sets: string[]
  fromStep?: string | null
  parentWorkspaceId?: string | null
}
export interface TuningCandidateRecord extends TuningCandidateProposal {
  workspaceId: string
  effectiveParams?: Params | null
  toStep?: string | null
  jobId: string | null
  status: TuningCandidateStatus
  pruneReason?: string | null
  pruneDetails?: PpaPruneEvidence | null
  preRouteWarning?: PpaPreRouteWarning | null
  funnelStage?: 'synthesis_screen' | 'full_candidate' | 'incremental_refine'
  directionTag?: string | null
  cleanedUp?: boolean
  currentStep?: string | null
  completedSteps?: number | null
  totalSteps?: number | null
  wallSec?: number | null
  staAttribution?: StaPathAttribution[]
  failureSummary?: string | null
  metrics?: WorkspaceMetricsSummary | null
  goalCheck?: TuningGoalEvaluation | null
  score?: number | null
}
export interface TuningRoundRecord {
  roundIndex: number
  plannerUsed: TuningPlannerUsed
  fallbackReason?: string | null
  analysisSummary: string
  proposedCandidates: TuningCandidateRecord[]
  pendingProposals?: TuningCandidateProposal[] | null
  bestWorkspaceId?: string | null
  bestScore?: number | null
  improved: boolean
  createdAt: string
  finishedAt?: string | null
}
export interface TuningSessionRecord {
  id: string
  ownerId: string
  projectId: string
  sourceWorkspaceId: string
  threadId?: string | null
  label?: string | null
  status: TuningSessionStatus
  stopReason?: TuningStopReason | null
  plannerMode: TuningPlannerMode
  targets: TuningTargetSpec
  budget: TuningBudget
  currentRound: number
  stagnationCount: number
  knobTiers?: PpaKnobTierSummary | null
  paretoFrontier?: PpaParetoSolution[]
  rtlRecommendations?: PpaRtlAttributionRecommendation[]
  inflationEstimate?: PpaInflationEstimate | null
  baselineMetrics?: WorkspaceMetricsSummary | null
  bestCandidateWorkspaceId: string | null
  bestScore: number | null
  bestGoalSatisfied: boolean
  bestMetrics?: WorkspaceMetricsSummary | null
  bestEffectiveParams?: Params | null
  hardenJobId?: string | null
  rounds: TuningRoundRecord[]
  errorMessage?: string | null
  adoptRequiresConfirmation: true
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}
export interface TuningSessionReceipt {
  sessionId: string
  paretoFrontier?: PpaParetoSolution[]
  rtlRecommendations?: PpaRtlAttributionRecommendation[]
  projectId: string
  sourceWorkspaceId: string
  bestCandidateWorkspaceId: string | null
  baselineMetrics: WorkspaceMetricsSummary | null
  bestMetrics: WorkspaceMetricsSummary | null
  effectiveParams: Params | null
  roundsCount: number
  candidatesEvaluated: number
  wallSec: number
  goalCheck: TuningGoalEvaluation | null
  stopReason: TuningStopReason | null
  adoptRequiresConfirmation: true
}
export interface TuningLaunchProposal {
  id: string
  workspaceId: string
  label?: string | null
  plannerMode: TuningPlannerMode
  targets: TuningTargetSpec
  budget: TuningBudget
  summary: string
  warnings: string[]
}

export function isActiveTuningStatus(status: TuningSessionStatus): boolean {
  return ['queued', 'planning', 'running_round', 'awaiting_approval'].includes(status)
}

export function isTerminalTuningStatus(status: TuningSessionStatus): boolean {
  return !isActiveTuningStatus(status)
}

const metricFields = {
  targetFrequencyMhz: 'frequencyMaxMhz',
  minSetupWnsNs: 'setupWns',
  minHoldWnsNs: 'holdWns',
  maxDieAreaUm2: 'dieArea',
  maxDrcCount: 'drcCount',
  maxPowerMw: 'powerTotalUw',
  maxIrDropMv: 'irDropMv',
  maxTdrcCount: 'tdrcCount',
} as const satisfies Record<Metric, keyof WorkspaceMetricsSummary>
const metricKeys = Object.keys(metricFields) as Metric[]

export function mergeTuningTargets(
  projectTargets?: DesignSpecTargets | null,
  overrides?: Partial<TuningTargetSpec> | null,
): TuningTargetSpec {
  const targets: TuningTargetSpec = {
    ...projectTargets,
    ...Object.fromEntries(
      Object.entries(overrides ?? {}).filter(([, v]) => v !== undefined),
    ),
    objective: overrides?.objective ?? 'balanced',
    fromStep: overrides?.fromStep ?? 'synthesis',
    toStep: overrides?.toStep ?? 'sta',
  }
  if (!metricKeys.some((key) => Number.isFinite(targets[key]))) {
    Object.assign(targets, { minSetupWnsNs: 0, minHoldWnsNs: 0, maxDrcCount: 0 })
  }
  return targets
}

export function parseSetEntries(sets: readonly string[]): Params {
  const entries = new Map<string, string | number | boolean>()
  for (const entry of sets) {
    const separator = entry.indexOf('=')
    if (separator < 1) continue
    const key = entry.slice(0, separator).trim()
    if (!key) continue
    const raw = entry.slice(separator + 1).trim()
    let value: string | number | boolean = raw
    if (raw === 'true' || raw === 'false') value = raw === 'true'
    else if (
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) &&
      Number.isFinite(Number(raw))
    )
      value = Number(raw)
    else if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        value = JSON.parse(raw)
      } catch {
        /* Keep malformed literals as text. */
      }
    }
    entries.set(key, value)
  }
  return Object.fromEntries(entries)
}

export function normalizeTuningSetsSignature(sets: readonly string[]): string {
  const params = parseSetEntries(sets)
  return JSON.stringify(
    Object.keys(params)
      .sort()
      .map((key) => [key, params[key]]),
  )
}

const forbiddenKeys = new Set([
  'design.frequency_mhz',
  'design.frequency_max',
  'frequency_max',
  'flow.no_clock',
  ...DISPLAY_PLOT_PARAM_KEYS,
])

export function isForbiddenTuningParam(rawKey: string): boolean {
  const key = rawKey
    .slice(rawKey.lastIndexOf(':') + 1)
    .trim()
    .toLowerCase()
  return (
    isUnsupportedTuningKey(key) ||
    forbiddenKeys.has(key) ||
    isProtectedWorkspaceParameter(key, '') ||
    /(^|[._-])(macros?|rtl|lib|files?)([._-]|$)/.test(key)
  )
}

function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function rounded(value: number): number {
  return Math.round(value * 10000) / 10000
}

// Map each physical quantity monotonically into [0, 1]. Missing evidence earns zero.
function utility(value: number | null | undefined, scale: number): number {
  const reading = finite(value)
  return reading === null ? 0 : 0.5 + Math.atan(reading / scale) / Math.PI
}

export function evaluateTuningGoal(
  metrics: WorkspaceMetricsSummary | null | undefined,
  targets: TuningTargetSpec,
): TuningGoalEvaluation {
  const checks: TuningConstraintCheck[] = []
  const mergedTargets = mergeTuningTargets(null, targets)
  let violation = 0
  for (const metric of metricKeys) {
    const target = finite(mergedTargets[metric])
    if (target === null) continue
    const reading = finite(metrics?.[metricFields[metric]])
    const actual = reading !== null && metric === 'maxPowerMw' ? reading / 1000 : reading
    const difference =
      actual === null
        ? null
        : metric.startsWith('max')
          ? target - actual
          : actual - target
    const margin =
      difference === null
        ? null
        : Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, difference))
    checks.push({
      metric,
      target,
      actual,
      margin,
      passed: margin !== null && margin >= 0,
    })
    // Normalize violations by the target magnitude. A missing reading incurs the full penalty.
    const shortfall =
      margin === null ? Infinity : Math.max(0, -margin) / Math.max(1, Math.abs(target))
    violation += (2 * Math.atan(shortfall)) / Math.PI
  }
  const passedCount = checks.filter((check) => check.passed).length
  const satisfied = passedCount === checks.length
  const missingMetrics = checks
    .filter((check) => check.actual === null)
    .map((check) => check.metric)
  const timing =
    (utility(metrics?.setupWns, 1) +
      utility(metrics?.holdWns, 1) +
      utility(metrics?.frequencyMaxMhz, 100)) /
    3
  const area = utility(metrics?.dieArea == null ? null : -metrics.dieArea, 10000)
  const power = utility(
    metrics?.powerTotalUw == null ? null : -metrics.powerTotalUw,
    1000,
  )
  const objectiveScore = { timing, area, power, balanced: (timing + area + power) / 3 }[
    mergedTargets.objective
  ]
  // Unsatisfied scores are at most 101. Satisfied scores are at least 200.
  const totalScore =
    (satisfied ? 200 : (100 * passedCount) / checks.length) - violation + objectiveScore
  return {
    satisfied,
    passedCount,
    totalCount: checks.length,
    missingMetrics,
    violationScore: rounded(violation),
    objectiveScore: rounded(objectiveScore),
    totalScore: rounded(totalScore),
    checks,
    summary: `${passedCount}/${checks.length} constraints passed`,
  }
}

export function rankTuningCandidates(
  candidates: readonly TuningCandidateRecord[],
  targets: TuningTargetSpec,
): TuningCandidateRecord[] {
  const ranked = candidates
    .filter(
      (candidate) =>
        candidate.status === 'succeeded' && candidate.funnelStage !== 'synthesis_screen',
    )
    .map((candidate) => ({
      candidate,
      goal: evaluateTuningGoal(candidate.metrics, targets),
    }))
  ranked.sort(
    (a, b) =>
      Number(b.goal.satisfied) - Number(a.goal.satisfied) ||
      b.goal.totalScore - a.goal.totalScore ||
      (finite(b.candidate.metrics?.setupWns) ?? -Infinity) -
        (finite(a.candidate.metrics?.setupWns) ?? -Infinity) ||
      (finite(a.candidate.metrics?.drcCount) ?? Infinity) -
        (finite(b.candidate.metrics?.drcCount) ?? Infinity) ||
      (finite(a.candidate.metrics?.dieArea) ?? Infinity) -
        (finite(b.candidate.metrics?.dieArea) ?? Infinity) ||
      (a.candidate.workspaceId < b.candidate.workspaceId
        ? -1
        : a.candidate.workspaceId > b.candidate.workspaceId
          ? 1
          : 0),
  )
  return ranked.map(({ candidate }) => candidate)
}

export function buildTuningSessionReceipt(
  session: TuningSessionRecord,
): TuningSessionReceipt {
  const elapsedMs =
    Date.parse(session.finishedAt ?? session.updatedAt) - Date.parse(session.createdAt)
  const candidates = session.rounds.flatMap((round) => round.proposedCandidates)
  return {
    sessionId: session.id,
    projectId: session.projectId,
    sourceWorkspaceId: session.sourceWorkspaceId,
    ...(session.paretoFrontier && { paretoFrontier: session.paretoFrontier }),
    ...(session.rtlRecommendations && { rtlRecommendations: session.rtlRecommendations }),
    bestCandidateWorkspaceId: session.bestCandidateWorkspaceId,
    baselineMetrics: session.baselineMetrics ?? null,
    bestMetrics: session.bestMetrics ?? null,
    effectiveParams: session.bestEffectiveParams ?? null,
    roundsCount: session.rounds.length,
    candidatesEvaluated: candidates.filter((candidate) =>
      ['succeeded', 'failed', 'pruned'].includes(candidate.status),
    ).length,
    wallSec: Math.max(0, finite(elapsedMs) ?? 0) / 1000,
    goalCheck: session.bestMetrics
      ? evaluateTuningGoal(session.bestMetrics, session.targets)
      : null,
    stopReason: session.stopReason ?? null,
    adoptRequiresConfirmation: true,
  }
}

export function buildLocalServerTuningBudget(mode: PpaSearchMode): TuningBudget {
  return {
    ...(mode === 'deep_pareto'
      ? DEFAULT_DEEP_PARETO_BUDGET
      : DEFAULT_QUICK_TUNING_BUDGET),
    maxWallSec: 14400,
  }
}

export function buildTuningApprovalCopilotPrompt(
  session: TuningSessionRecord,
  proposals = session.rounds.at(-1)?.pendingProposals,
): string {
  return redactCopilotText(
    [
      '请比较下轮候选参数对时序、功耗和面积的影响，说明建议批准或修改的方案及风险。仅提供建议，等待我确认。',
      JSON.stringify({
        round: session.currentRound,
        targets: session.targets,
        bestMetrics: session.bestMetrics,
        analysis: session.rounds.at(-1)?.analysisSummary,
        proposals: proposals ?? [],
      }),
    ].join('\n'),
  )
}
