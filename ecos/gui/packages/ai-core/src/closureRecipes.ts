import type { AiToolPolicy } from './contracts.js'
import { mapAutoClosureWorkspacePrefix } from './proposalPolicy.js'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export type ClosureRecipe9TId = 'balanced_9t' | 'timing_9t' | 'congestion_9t'

export interface ClosureRecipeCurrentParams {
  coreUtil?: number | null
  targetDensity?: number | null
  ctsMaxFanout?: number | null
  stopOverflow?: number | null
}

export interface ClosureRecipeMetrics {
  setupWnsNs?: number | null
  holdWnsNs?: number | null
  drcCount?: number | null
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
  'qor.profile': 'QoR 评分偏好',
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
 * Build deterministic 3-recipe ICS55 9T auto-closure presets mapped cleanly to ECC CLI `--set` keys.
 */
export function buildIcs55_9tClosureRecipes(
  params?: ClosureRecipeCurrentParams | null,
  metrics?: ClosureRecipeMetrics | null,
): AutoClosurePreset9T[] {
  const hasTimingViolation =
    (isFiniteNumber(metrics?.setupWnsNs) && metrics.setupWnsNs < 0) ||
    (isFiniteNumber(metrics?.holdWnsNs) && metrics.holdWnsNs < 0)
  const hasDrcViolation = isFiniteNumber(metrics?.drcCount) && metrics.drcCount > 0

  // Adapt congestion recipe gently if current core_util is already <= 0.42 without clamping tiny MPC66 util upward
  const currentUtil = isFiniteNumber(params?.coreUtil) ? params.coreUtil : null
  const congestionUtil =
    currentUtil !== null && currentUtil <= 0.42
      ? currentUtil <= 0.25
        ? round2(clamp(currentUtil, 0.1, 0.25))
        : round2(clamp(currentUtil - 0.05, 0.2, 0.42))
      : 0.42
  const congestionDensity =
    currentUtil !== null && currentUtil <= 0.42
      ? round2(clamp(congestionUtil + 0.1, 0.25, 0.52))
      : 0.52

  const balancedRecommended = !hasTimingViolation && !hasDrcViolation
  const timingRecommended = hasTimingViolation
  const congestionRecommended = hasDrcViolation && !hasTimingViolation

  return [
    makePreset({
      id: 'balanced_9t',
      suffix: 'balanced_9t',
      title: '9T 均衡稳健',
      badge: '默认推荐',
      summary:
        '平衡核心利用率（0.55）、目标布局密度（0.65）与 CTS 扇出（16），实测兼顾芯片面积、功耗与主频，适合绝大多数 ICS55 9T 设计首轮收敛。',
      tradeoff:
        '面积、功耗与时序均衡，避免过低利用率造成的面积浪费或过高利用率触发拥塞悬崖。',
      recommended: balancedRecommended,
      ...(balancedRecommended
        ? { recommendReason: 'ICS55 9T 实测校准黄金基线配置' }
        : {}),
      fromStep: 'Floorplan',
      params: {
        'floorplan.core_util': 0.55,
        'placement:place.target_density': 0.65,
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.08,
        'qor.profile': 'balanced',
      },
    }),
    makePreset({
      id: 'timing_9t',
      suffix: 'timing_9t',
      title: '9T 高频冲刺',
      badge: '专治 Setup',
      summary:
        '采用实测最优利用率（0.55）与 Hold 裕量（0.05 ns），收紧 CTS 偏斜上限（0.06 ns）以释放 Setup 余量并减少缓冲器膨胀。',
      tradeoff:
        '将 Hold 裕量校准至 0.05 ns 以换取更高主频与更小缓冲器开销，若出现残余 Hold 违例再针对性抬升。',
      recommended: timingRecommended,
      ...(timingRecommended
        ? {
            recommendReason:
              isFiniteNumber(metrics?.setupWnsNs) && metrics.setupWnsNs < 0
                ? `检测到 Setup WNS ${metrics.setupWnsNs.toFixed(2)} ns < 0`
                : '检测到时序未闭合',
          }
        : {}),
      fromStep: 'Floorplan',
      params: {
        'floorplan.core_util': 0.55,
        'placement:place.target_density': 0.65,
        'timing_opt.hold_margin': 0.05,
        'cts.skew_bound': '0.06',
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.08,
        'qor.profile': 'timing_critical',
      },
    }),
    makePreset({
      id: 'congestion_9t',
      suffix: 'congestion_9t',
      title: '9T 拥塞与 DRC 保守',
      badge: '专治 DRC',
      summary: `适度放松核心利用率（${congestionUtil}）与目标密度（${congestionDensity}），开启布线拥塞感知并结合单元间距与 slew/cap 联合优化以清零 DRC 与热点。`,
      tradeoff:
        '芯片面积会适度增大，但布线成功率、电气洁净度（TDRC）与 DRC 清零表现最优。',
      recommended: congestionRecommended,
      ...(hasDrcViolation
        ? { recommendReason: `检测到 ${metrics.drcCount} 项 DRC 违例` }
        : {}),
      fromStep: 'Floorplan',
      params: {
        'floorplan.core_util': congestionUtil,
        'placement:place.target_density': congestionDensity,
        'placement:place.cell_padding_sites': 1,
        'placement:place.routability_opt_flag': 1,
        'placement:place.timing_objective_lane': 'timing_slew_cap',
        'cts.max_fanout': 16,
        'placement:place.stop_overflow': 0.1,
      },
    }),
  ]
}

/**
 * Convert selected ICS55 9T closure presets directly into the `WorkspaceSweepRequest` payload shape.
 */
export function buildIcs55_9tSweepRequest(
  presets: readonly AutoClosurePreset9T[],
  options?: { from?: string; to?: string; prefix?: string; policy?: AiToolPolicy },
  policy: AiToolPolicy | undefined = options?.policy,
): AutoClosureSweepPayload {
  const from = options?.from?.trim() || presets[0]?.fromStep || 'Floorplan'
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

const FAILED_STATUSES = new Set(['failed', 'cancelled', 'oom_killed', 'timeout'])

function isFailedCandidate(candidate: ClosureCandidateInput): boolean {
  return typeof candidate.status === 'string' && FAILED_STATUSES.has(candidate.status)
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
  if (isFailedCandidate(candidate)) return false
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
  // 1. Non-failed candidates before failed candidates
  const aFailed = isFailedCandidate(a) ? 1 : 0
  const bFailed = isFailedCandidate(b) ? 1 : 0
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
 * Pure ranking function for 3-recipe auto-closure candidates:
 * Full green signoff first -> DRC=0 & timing closest to 0 -> highest QoR score.
 */
export function pickBestClosureCandidate<T extends ClosureCandidateInput>(
  candidates: readonly T[],
): BestClosureCandidateResult<T> | null {
  if (candidates.length === 0) return null

  const ranked = [...candidates].sort(compareCandidates)
  const winner = ranked[0]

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
    !isFailedCandidate(winner) &&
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

  if (!isFailedCandidate(winner) && isFiniteNumber(winner.qorScore)) {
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
