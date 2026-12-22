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
  'cts.max_fanout': '时钟最大扇出',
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

  // Adapt congestion recipe gently if current core_util is already below 0.35 without clamping low util upward
  const currentUtil = isFiniteNumber(params?.coreUtil) ? params.coreUtil : null
  const congestionUtil =
    currentUtil !== null && currentUtil <= 0.35
      ? currentUtil <= 0.25
        ? round2(clamp(currentUtil, 0.1, 0.25))
        : round2(clamp(currentUtil - 0.05, 0.2, 0.35))
      : 0.35
  const congestionDensity =
    currentUtil !== null && currentUtil <= 0.3
      ? round2(clamp(congestionUtil + 0.12, 0.25, 0.45))
      : 0.45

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
        '平衡核心利用率（0.45）、目标布局密度（0.55）与 CTS 扇出（8），适合绝大多数 ICS55 9T 设计首轮收敛。',
      tradeoff: '面积、时序与布线拥塞均衡，无明显偏科代价。',
      recommended: balancedRecommended,
      ...(balancedRecommended ? { recommendReason: 'ICS55 9T 黄金基线推荐配置' } : {}),
      fromStep: 'Floorplan',
      params: {
        'floorplan.core_util': 0.45,
        'placement:place.target_density': 0.55,
        'cts.max_fanout': 8,
        'placement:place.stop_overflow': 0.08,
      },
    }),
    makePreset({
      id: 'timing_9t',
      suffix: 'timing_9t',
      title: '9T 高频冲刺',
      badge: '专治 Setup',
      summary:
        '收紧 CTS 最大扇出（6）与布局溢出阈值（0.06），适度降低局部密度以压缩关键路径延迟。',
      tradeoff: '时钟树缓冲器略增，布局耗时与动态功耗可能小幅上升。',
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
        'floorplan.core_util': 0.42,
        'placement:place.target_density': 0.5,
        'cts.max_fanout': 6,
        'placement:place.stop_overflow': 0.06,
      },
    }),
    makePreset({
      id: 'congestion_9t',
      suffix: 'congestion_9t',
      title: '9T 拥塞与 DRC 保守',
      badge: '专治 DRC',
      summary: `适度放松核心利用率（${congestionUtil}）与目标密度（${congestionDensity}），开启布线拥塞感知并保留单元间距以清零 DRC 与热点。`,
      tradeoff: '芯片面积会适度增大，但布线成功率与 DRC 洁净度最高。',
      recommended: congestionRecommended,
      ...(hasDrcViolation
        ? { recommendReason: `检测到 ${metrics.drcCount} 项 DRC 违例` }
        : {}),
      fromStep: 'Floorplan',
      params: {
        'floorplan.core_util': congestionUtil,
        'placement:place.target_density': congestionDensity,
        'placement:place.cell_padding_sites': 1,
        'placement:place.routability_opt_flag': true,
        'cts.max_fanout': 12,
        'placement:place.stop_overflow': 0.12,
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
  if (isFiniteNumber(candidate.holdWnsNs) && candidate.holdWnsNs < 0) return false
  return true
}

function isDrcClean(candidate: ClosureCandidateInput): boolean {
  return isFiniteNumber(candidate.drcCount) && candidate.drcCount === 0
}

function isSignoffClean(candidate: ClosureCandidateInput): boolean {
  if (isFailedCandidate(candidate)) return false
  if (candidate.signoffPassed === true) return true
  if (candidate.signoffPassed === false) return false
  return (
    isTimingClean(candidate) &&
    isDrcClean(candidate) &&
    candidate.lvsClean === true &&
    candidate.antennaClean !== false &&
    candidate.lecPassed !== false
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
      reason: `全绿签核胜出 · DRC=0${setupText}`,
      ranked,
    }
  }

  if (
    !isFailedCandidate(winner) &&
    isDrcClean(winner) &&
    isFiniteNumber(winner.setupWnsNs)
  ) {
    return {
      winner,
      tier: 'drc_clean_timing_near',
      reason: `DRC=0 且时序最接近收敛（Setup WNS ${winner.setupWnsNs >= 0 ? '+' : ''}${winner.setupWnsNs.toFixed(2)} ns）`,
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
