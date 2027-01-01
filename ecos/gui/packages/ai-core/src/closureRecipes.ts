import {
  ICS55_DEFAULT_CORE_UTIL,
  isConfirmedCongestion,
  nextCoreUtilForCongestion,
  type RoutingEvidence,
} from './physicalEvidence.js'
import type { AiToolPolicy } from './contracts.js'
import { mapAutoClosureWorkspacePrefix } from './proposalPolicy.js'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export type ClosureRecipe9TId =
  | 'balanced_9t'
  | 'timing_9t'
  | 'congestion_9t'
  | 'hold_closure_9t'

export interface ClosureRecipeCurrentParams {
  coreUtil?: number | null
  fixedOutline?: boolean
  holdMargin?: number | null
  targetDensity?: number | null
  ctsMaxFanout?: number | null
  stopOverflow?: number | null
}

export interface ClosureRecipeMetrics extends RoutingEvidence {
  plannedCoreUtil?: number | null
  stdCellUtilization?: number | null
  setupWnsNs?: number | null
  holdWnsNs?: number | null
  dieAreaUm2?: number | null
  coreUtilization?: number | null
}

export interface ClosureParamOverrideSummary {
  key: string
  label: string
  value: number | string | boolean
  setArg: string
}

export interface AutoClosurePreset9T {
  id: ClosureRecipe9TId
  suffix: ClosureRecipe9TId
  title: string
  badge: string
  summary: string
  tradeoff: string
  recommended: boolean
  recommendReason?: string
  fromStep: string
  params: Record<string, number | string | boolean>
  sets: string[]
  highlights: ClosureParamOverrideSummary[]
}

export interface AutoClosureSweepVariant {
  suffix: string
  sets: string[]
}

export interface AutoClosureSweepPayload {
  from: string
  to?: string
  prefix: string
  variants: AutoClosureSweepVariant[]
}

export interface ClosureCandidateInput {
  workspaceId: string
  label?: string | null
  recipeId?: ClosureRecipe9TId | string | null
  status?: string | null
  signoffPassed?: boolean | null
  setupWnsNs?: number | null
  holdWnsNs?: number | null
  drcCount?: number | null
  lvsClean?: boolean | null
  antennaClean?: boolean | null
  lecPassed?: boolean | null
  qorScore?: number | null
  dieAreaUm2?: number | null
}

export type ClosureCandidateTier =
  | 'signoff_clean'
  | 'drc_clean_timing_near'
  | 'qor_ranked'
  | 'incomplete'

export interface BestClosureCandidateResult<
  T extends ClosureCandidateInput = ClosureCandidateInput,
> {
  winner: T
  tier: ClosureCandidateTier
  reason: string
  ranked: readonly T[]
}

const PARAM_LABELS: Readonly<Record<string, string>> = {
  'floorplan.core_util': '核心区利用率',
  'placement:place.target_density': '目标布局密度',
  'placement:place.stop_overflow': '布局溢出阈值',
  'placement:place.cell_padding_sites': '单元水平间距 (Sites)',
  'placement:place.routability_opt_flag': '布线拥塞感知优化',
  'placement:place.timing_objective_lane': '布局时序优化模式',
  'timing_opt.hold_margin': '保持时间裕量 (ns)',
  'cts.max_fanout': '时钟最大扇出',
  'cts.skew_bound': '时钟偏斜上限 (ns)',
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function formatSetLiteral(key: string, value: number | string | boolean): string {
  return `${key}=${String(value)}`
}

function makePreset(
  spec: Omit<AutoClosurePreset9T, 'sets' | 'highlights'>,
): AutoClosurePreset9T {
  const highlights: ClosureParamOverrideSummary[] = Object.entries(spec.params).map(
    ([key, value]) => ({
      key,
      label: PARAM_LABELS[key] ?? key,
      value,
      setArg: formatSetLiteral(key, value),
    }),
  )
  return {
    ...spec,
    sets: highlights.map((item) => item.setArg),
    highlights,
  }
}

/**
 * Build deterministic ICS55 9T auto-closure presets mapped cleanly to ECC CLI `--set` keys.
 */
export function buildIcs55_9tClosureRecipes(
  params?: ClosureRecipeCurrentParams | null,
  metrics?: ClosureRecipeMetrics | null,
): AutoClosurePreset9T[] {
  const setupWnsNs = metrics?.setupWnsNs
  const hasSetupViolation = isFiniteNumber(setupWnsNs) && setupWnsNs < 0
  const hasHoldViolation = isFiniteNumber(metrics?.holdWnsNs) && metrics.holdWnsNs < 0
  const hasDrcViolation = isFiniteNumber(metrics?.drcCount) && metrics.drcCount > 0
  const holdRecommended = !hasSetupViolation && hasHoldViolation
  const currentHoldMargin = isFiniteNumber(params?.holdMargin) ? params.holdMargin : 0.05
  const holdOnly = holdRecommended && !hasDrcViolation
  const fixedOutline = params?.fixedOutline || metrics?.fixedOutline
  const configured = params?.coreUtil ?? metrics?.plannedCoreUtil
  const current =
    isFiniteNumber(configured) && configured > 0 && configured <= 1 ? configured : null
  // A partial report can retain timing even if the floorplan rows were lost.
  // A measured slack (including zero) precludes an automatic initial ratio.
  const hasExistingMeasurements = [
    metrics?.setupWnsNs,
    metrics?.holdWnsNs,
    metrics?.coreUtilization,
    metrics?.stdCellUtilization,
    metrics?.dieAreaUm2,
    metrics?.drcCount,
    metrics?.routeLaTotalOverflow,
    metrics?.routeDrTotalViolationCount,
  ].some(isFiniteNumber)
  const initial =
    configured == null && !fixedOutline && !hasExistingMeasurements
      ? ICS55_DEFAULT_CORE_UTIL
      : null
  const adjusted = nextCoreUtilForCongestion(current, metrics, fixedOutline)
  const util = (target: number | null): Record<string, number> =>
    target == null ? {} : { 'floorplan.core_util': target }
  const congestionUtil = adjusted ?? initial
  const congestionDensity = round2(
    clamp((adjusted ?? current ?? ICS55_DEFAULT_CORE_UTIL) + 0.1, 0.25, 1),
  )
  const balancedRecommended =
    !hasSetupViolation &&
    !hasHoldViolation &&
    !(
      params?.targetDensity === 0.65 &&
      params.ctsMaxFanout === 16 &&
      params.stopOverflow === 0.08 &&
      initial == null
    ) &&
    metrics?.drcCount === 0 &&
    isFiniteNumber(metrics.setupWnsNs) &&
    isFiniteNumber(metrics.holdWnsNs)
  const congestionRecommended =
    isConfirmedCongestion(metrics) && !hasSetupViolation && !hasHoldViolation
  const fromStep = initial == null ? 'placement' : 'Floorplan'

  const recipes = [
    makePreset({
      id: 'balanced_9t',
      suffix: 'balanced_9t',
      title: '9T 均衡稳健',
      badge: '均衡参考',
      summary: holdOnly
        ? '保持核心利用率和布局密度，对照 CTS 扇出及布局溢出阈值。'
        : '沿用已有布图配置，比较目标布局密度、CTS 扇出与布局溢出阈值对时序及功耗的影响。',
      tradeoff:
        '面积、功耗与时序均衡，避免过低利用率造成的面积浪费或过高利用率触发拥塞悬崖。',
      recommended: balancedRecommended,
      ...(balancedRecommended
        ? { recommendReason: '当前 Setup、Hold 和 DRC 未见违例，可对照均衡配置。' }
        : {}),
      fromStep,
      params: {
        ...util(initial),
        ...(holdOnly ? {} : { 'placement:place.target_density': 0.65 }),
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.08,
      },
    }),
    makePreset({
      id: 'timing_9t',
      suffix: 'timing_9t',
      title: '9T 高频冲刺',
      badge: '专治 Setup',
      summary: '调整 CTS 偏斜上限与扇出，比较收敛后的 Setup 和 Hold。',
      tradeoff: '时钟树调整可能影响短路径，请复核所有时序角。',
      recommended: hasSetupViolation,
      ...(hasSetupViolation
        ? {
            recommendReason: `检测到 Setup WNS ${setupWnsNs.toFixed(3)} ns < 0`,
          }
        : {}),
      fromStep,
      params: {
        ...util(initial),
        ...(holdOnly ? {} : { 'placement:place.target_density': 0.65 }),
        ...(hasHoldViolation ? {} : { 'timing_opt.hold_margin': 0.05 }),
        'cts.skew_bound': '0.06',
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.08,
      },
    }),
    makePreset({
      id: 'congestion_9t',
      suffix: 'congestion_9t',
      title: '9T 拥塞与 DRC 保守',
      badge: '布线对照',
      summary:
        adjusted == null
          ? '保持已有外形与核心利用率，检查布线热点并对照拥塞感知布局。'
          : `布线实测与 DRC 均提示拥塞，试调核心利用率至 ${adjusted}，复查热点与时序。`,
      tradeoff: '核对版图面积、布线长度与签核结果，单次预警不能证明需要扩大面积。',
      recommended: congestionRecommended,
      ...(congestionRecommended
        ? { recommendReason: `路由分层阶段存在溢出，最终 DRC 共 ${metrics?.drcCount} 项` }
        : {}),
      fromStep: congestionUtil == null ? 'placement' : 'Floorplan',
      params: {
        ...util(congestionUtil),
        'placement:place.target_density': congestionDensity,
        'placement:place.cell_padding_sites': 1,
        'placement:place.routability_opt_flag': 1,
        'placement:place.timing_objective_lane': 'timing_slew_cap',
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.1,
      },
    }),
  ]
  // The no-argument call supplies the full catalogue for desktop ID validation.
  // A workspace sweep accepts at most three variants, selected by default.
  if (hasHoldViolation || (params === undefined && metrics === undefined)) {
    recipes.push(
      makePreset({
        id: 'hold_closure_9t',
        suffix: 'hold_closure_9t',
        title: '9T Hold 收敛',
        badge: '专治 Hold',
        summary: '从布局开始重跑，提高保持时间裕量并收紧 CTS 偏斜上限。',
        tradeoff: '禁止降低 floorplan.core_util 修 Hold。插入缓冲后请复查 Setup 和功耗。',
        recommended: holdRecommended,
        ...(holdRecommended
          ? { recommendReason: `Hold WNS ${metrics?.holdWnsNs} ns < 0` }
          : {}),
        fromStep: 'placement',
        params: {
          'timing_opt.hold_margin': Math.max(0.14, round2(currentHoldMargin + 0.08)),
          'cts.skew_bound': '0.05',
        },
      }),
    )
  }
  if (!hasSetupViolation && !hasHoldViolation) return recipes
  const omit = hasDrcViolation ? 'balanced_9t' : 'congestion_9t'
  return recipes
    .filter((recipe) => !hasHoldViolation || recipe.id !== omit)
    .sort((a, b) => Number(b.recommended) - Number(a.recommended))
}

/**
 * Convert selected ICS55 9T closure presets directly into the `WorkspaceSweepRequest` payload shape.
 */
export function buildIcs55_9tSweepRequest(
  presets: readonly AutoClosurePreset9T[],
  options?: { from?: string; to?: string; prefix?: string; policy?: AiToolPolicy },
  policy: AiToolPolicy | undefined = options?.policy,
): AutoClosureSweepPayload {
  const from =
    options?.from?.trim() ||
    presets.find((preset) => preset.fromStep === 'Floorplan')?.fromStep ||
    presets.find((preset) => preset.fromStep === 'placement')?.fromStep ||
    presets[0]?.fromStep ||
    'Floorplan'
  const prefix = options?.prefix?.trim() || 'closure_9t'
  return {
    from,
    ...(options?.to ? { to: options.to } : {}),
    prefix: policy ? mapAutoClosureWorkspacePrefix(prefix, policy) : prefix,
    variants: presets.map((preset) => ({
      suffix: preset.suffix,
      sets: [...preset.sets],
    })),
  }
}

const EXCLUDED_STATUSES = new Set([
  'fail',
  'failed',
  'cancelled',
  'canceled',
  'oom_killed',
  'timeout',
  'blocked',
  'pruned',
  'error',
  'archived',
  'queued',
  'pending',
  'running',
  'not_started',
  'not-started',
  'in_progress',
  'in-progress',
  'unstart',
  'cancelling',
])

export function isExcludedClosureCandidate(candidate: ClosureCandidateInput): boolean {
  return (
    typeof candidate.status === 'string' &&
    EXCLUDED_STATUSES.has(candidate.status.trim().toLowerCase())
  )
}

function isTimingClean(candidate: ClosureCandidateInput): boolean {
  if (!isFiniteNumber(candidate.setupWnsNs)) return false
  if (candidate.setupWnsNs < 0) return false
  return isFiniteNumber(candidate.holdWnsNs) && candidate.holdWnsNs >= 0
}

function isDrcClean(candidate: ClosureCandidateInput): boolean {
  return isFiniteNumber(candidate.drcCount) && candidate.drcCount === 0
}

function isSignoffClean(candidate: ClosureCandidateInput): boolean {
  if (isExcludedClosureCandidate(candidate)) return false
  // A signed result may be the only evidence on a project card. Explicit
  // violations must never be hidden by an older summary on the same card.
  if (candidate.signoffPassed === true) {
    return (
      (candidate.drcCount == null || isDrcClean(candidate)) &&
      [candidate.setupWnsNs, candidate.holdWnsNs].every(
        (value) => value == null || (isFiniteNumber(value) && value >= 0),
      ) &&
      candidate.lvsClean !== false &&
      candidate.antennaClean !== false &&
      candidate.lecPassed !== false
    )
  }
  if (candidate.signoffPassed === false) return false
  return (
    isTimingClean(candidate) &&
    isDrcClean(candidate) &&
    candidate.lvsClean === true &&
    candidate.antennaClean === true &&
    candidate.lecPassed === true
  )
}

/**
 * Negative violation magnitude (0 when timing is met, negative when violating; closer to 0 is better).
 * Returns -Infinity when setup timing has not been measured yet.
 */
function timingViolationSlack(candidate: ClosureCandidateInput): number {
  if (!isFiniteNumber(candidate.setupWnsNs)) return Number.NEGATIVE_INFINITY
  const setupDeficit = Math.min(0, candidate.setupWnsNs)
  const holdDeficit = isFiniteNumber(candidate.holdWnsNs)
    ? Math.min(0, candidate.holdWnsNs)
    : 0
  return setupDeficit + holdDeficit
}

function compareCandidates(a: ClosureCandidateInput, b: ClosureCandidateInput): number {
  // 1. Keep unfinished and failed trials visible without selecting inherited results.
  const aFailed = isExcludedClosureCandidate(a) ? 1 : 0
  const bFailed = isExcludedClosureCandidate(b) ? 1 : 0
  if (aFailed !== bFailed) return aFailed - bFailed

  // 2. Full green signoff priority
  const aSignoff = isSignoffClean(a) ? 1 : 0
  const bSignoff = isSignoffClean(b) ? 1 : 0
  if (aSignoff !== bSignoff) return bSignoff - aSignoff

  // 3. DRC = 0 priority
  const aDrcClean = isDrcClean(a) ? 1 : 0
  const bDrcClean = isDrcClean(b) ? 1 : 0
  if (aDrcClean !== bDrcClean) return bDrcClean - aDrcClean

  // 4. Timing closest to 0 (clean timing first, then smallest negative deficit)
  const aTimingClean = isTimingClean(a) ? 1 : 0
  const bTimingClean = isTimingClean(b) ? 1 : 0
  if (aTimingClean !== bTimingClean) return bTimingClean - aTimingClean

  const aSlack = timingViolationSlack(a)
  const bSlack = timingViolationSlack(b)
  if (aSlack !== bSlack) return bSlack - aSlack

  // 5. Higher QoR score wins
  const aQor = isFiniteNumber(a.qorScore) ? a.qorScore : Number.NEGATIVE_INFINITY
  const bQor = isFiniteNumber(b.qorScore) ? b.qorScore : Number.NEGATIVE_INFINITY
  if (aQor !== bQor) return bQor - aQor

  // 6. Fewer DRC violations if neither is DRC-clean
  const aDrc = isFiniteNumber(a.drcCount) ? a.drcCount : Number.POSITIVE_INFINITY
  const bDrc = isFiniteNumber(b.drcCount) ? b.drcCount : Number.POSITIVE_INFINITY
  if (aDrc !== bDrc) return aDrc - bDrc

  // 7. Smaller die area tie-breaker
  const aArea = isFiniteNumber(a.dieAreaUm2) ? a.dieAreaUm2 : Number.POSITIVE_INFINITY
  const bArea = isFiniteNumber(b.dieAreaUm2) ? b.dieAreaUm2 : Number.POSITIVE_INFINITY
  if (aArea !== bArea) return aArea - bArea

  return a.workspaceId.localeCompare(b.workspaceId)
}

/**
 * Pure ranking function for auto-closure candidates:
 * Full green signoff first -> DRC=0 & timing closest to 0 -> highest QoR score.
 */
export function pickBestClosureCandidate<T extends ClosureCandidateInput>(
  candidates: readonly T[],
): BestClosureCandidateResult<T> | null {
  if (candidates.length === 0) return null

  const ranked = [...candidates].sort(compareCandidates)
  const winner = ranked[0]
  if (isExcludedClosureCandidate(winner)) return null

  if (isSignoffClean(winner)) {
    const setupText = isFiniteNumber(winner.setupWnsNs)
      ? ` · Setup WNS ${winner.setupWnsNs >= 0 ? '+' : ''}${winner.setupWnsNs.toFixed(2)} ns`
      : ''
    return {
      winner,
      tier: 'signoff_clean',
      reason: `全绿签核胜出${isDrcClean(winner) ? ' · DRC=0' : ''}${setupText}`,
      ranked,
    }
  }

  if (
    !isExcludedClosureCandidate(winner) &&
    isDrcClean(winner) &&
    isFiniteNumber(winner.setupWnsNs)
  ) {
    const setup = winner.setupWnsNs.toFixed(3)
    const hold = isFiniteNumber(winner.holdWnsNs)
      ? `Hold WS ${winner.holdWnsNs.toFixed(3)} ns`
      : 'Hold 未测'
    return {
      winner,
      tier: 'drc_clean_timing_near',
      reason: `DRC=0 · Setup WS ${setup} ns · ${hold} · 签核尚未确认`,
      ranked,
    }
  }

  if (!isExcludedClosureCandidate(winner) && isFiniteNumber(winner.qorScore)) {
    return {
      winner,
      tier: 'qor_ranked',
      reason: `综合 QoR 评分最高（${winner.qorScore.toFixed(1)}）`,
      ranked,
    }
  }

  return {
    winner,
    tier: 'incomplete',
    reason: '候选尚未全部收敛，当前展示综合表现最佳工作区。',
    ranked,
  }
}
