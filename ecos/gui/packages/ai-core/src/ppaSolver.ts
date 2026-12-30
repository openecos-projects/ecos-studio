import { normalizeAutopilotStepToken } from './flowSteps.js'
import {
  estimatePhysicalImplementation,
  mappingUtilization,
  type PhysicalAreaEstimateInput,
} from './areaEstimator.js'
import {
  ICS55_DEFAULT_CORE_UTIL,
  isConfirmedCongestion,
  supportsTuningProposal,
  type RoutingEvidence,
} from './physicalEvidence.js'
import { DEFAULT_RESOLVED_AGENT_PRIORS, type ResolvedAgentPriors } from './agentPriors.js'

export interface DesignSpecTargets {
  targetFrequencyMhz?: number | null
  minSetupWnsNs?: number | null
  minHoldWnsNs?: number | null
  maxDieAreaUm2?: number | null
  maxDrcCount?: number | null
  maxTdrcCount?: number | null
  maxPowerMw?: number | null
  maxIrDropMv?: number | null
  notes?: string | null
}

export interface WorkspaceMetricsSummary extends RoutingEvidence {
  /** Resolved floorplan setting, never inferred from the measured layout. */
  plannedCoreUtil?: number | null
  stdCellUtilizationStage?: string | null
  setupWns: number | null
  holdWns: number | null
  drcCount: number | null
  lvsCount: number | null
  dieArea: number | null
  coreUtilization: number | null
  /** Measured standard cell utilization as a fraction, independent of the planned core utilization. */
  stdCellUtilization?: number | null
  congestionSeverity?: number | null
  /** Electrical transition, capacitance and fanout violations. */
  tdrcCount?: number | null
  powerTotalUw: number | null
  frequencyMaxMhz: number | null
  irDropMv?: number | null
}

export interface StaPathAttribution {
  suspectedRtlFiles?: string[]
  logicLevels: number | null
  cellDelayNs: number | null
  netDelayNs: number | null
  netDelayRatio: number | null
  maxFanout: number | null
  bottleneckCategory:
    | 'logic_dominated'
    | 'interconnect_dominated'
    | 'clock_skew'
    | 'hold_violation'
    | 'unknown'
  hint: string
}

export const PPA_PREFERENCES = [
  'safe_pass',
  'max_frequency',
  'min_area',
  'min_power',
  'balanced_pareto',
] as const
export type PpaPreference = (typeof PPA_PREFERENCES)[number]
export const PPA_SEARCH_MODES = ['quick_converge', 'deep_pareto'] as const
export type PpaSearchMode = (typeof PPA_SEARCH_MODES)[number]
export const PPA_SYMPTOM_KINDS = [
  'congestion_cliff',
  'physical_violations',
  'density_risk',
  'residual_hold',
  'tdrc_violations',
  'setup_shortfall',
  'area_over_target',
  'power_over_target',
  'timing_over_provisioned',
] as const
export type PpaSymptomKind = (typeof PPA_SYMPTOM_KINDS)[number]
export type PpaKnobTier = 'core' | 'ppa'

export interface PpaKnobTierSummary {
  coreKeys: string[]
  ppaKeys: string[]
  supportsSynthesisStrategy: boolean
  supportsHoldMargin: boolean
  supportsVtSuffixes: boolean
  supportsTimingObjectiveLane: boolean
  supportsQorProfile: boolean
  supportsPowerBudget: boolean
  summary: string
}

export interface PpaInflationEstimate {
  source?: 'measured' | 'estimated'
  plannedCoreUtil: number
  estimatedGrowthFactor: number
  predictedFinalStdUt: number
  recommendedCoreUtil: number
  riskLevel: 'safe' | 'watch' | 'cliff'
  shouldAdjust: boolean
  summary: string
}

export interface PpaPruneEvidence {
  reason:
    | 'pruned_pre_route_congestion'
    | 'die_area_exceeds_target'
    | 'target_already_met'
    | 'synthesis_screen_eliminated'
  stage: string
  stdCellUtilization: number | null
  congestionSeverity: number | null
  setupWnsNs: number | null
  thresholdDetail: string
  summary: string
}

export interface PpaPreRouteWarning extends Omit<PpaPruneEvidence, 'reason'> {
  reason: 'pre_route_risk'
  autoStop: false
}

export interface PpaSymptomDiagnosis {
  kind: PpaSymptomKind
  severity: 'critical' | 'major' | 'advisory'
  recommendedFromStep: string
  summary: string
  evidence: string[]
}

export interface PpaParetoSolution {
  workspaceId: string
  label: string
  tradeoffTag: 'min_area' | 'max_frequency' | 'min_power' | 'balanced'
  tradeoffLabel: string
  score: number | null
  goalSatisfied: boolean
  sets: string[]
  metrics: WorkspaceMetricsSummary
}

export interface PpaRtlAttributionRecommendation {
  id: string
  readOnly: true
  category:
    | 'pipeline_depth'
    | 'combinational_tree'
    | 'clock_gating_power'
    | 'memory_macro'
    | 'fanout_or_structure'
  title: string
  summary: string
  evidence: string[]
  suggestedAction: string
  studioPromptHint: string
}

export interface PpaObjectiveContract {
  preference: PpaPreference
  searchMode: PpaSearchMode
  qorProfile: 'balanced' | 'timing_critical' | 'low_power' | 'area_optimized'
  powerBudgetW: number | null
  hardTargets: DesignSpecTargets
}

function preferenceFor(goal?: string): PpaPreference {
  switch (goal) {
    case 'target_frequency':
    case 'max_frequency':
    case 'timing':
      return 'max_frequency'
    case 'min_area':
    case 'area':
      return 'min_area'
    case 'min_power':
    case 'power':
      return 'min_power'
    case 'balanced_ppa':
    case 'balanced_pareto':
    case 'balanced':
      return 'balanced_pareto'
    default:
      return 'safe_pass'
  }
}

const profiles: Record<PpaPreference, PpaObjectiveContract['qorProfile']> = {
  safe_pass: 'balanced',
  balanced_pareto: 'balanced',
  max_frequency: 'timing_critical',
  min_area: 'area_optimized',
  min_power: 'low_power',
}

export function buildPpaObjectiveContract(input: {
  preference?: PpaPreference
  goalMode?: string
  objective?: string
  searchMode?: PpaSearchMode
  hardTargets?: DesignSpecTargets | null
  baselinePowerUw?: number | null
  mpcSlotAreaUm2?: number | null
}): PpaObjectiveContract {
  const preference = input.preference ?? preferenceFor(input.goalMode ?? input.objective)
  const { searchMode = 'quick_converge', mpcSlotAreaUm2, baselinePowerUw } = input
  const hardTargets = { ...input.hardTargets }
  if (mpcSlotAreaUm2 != null && mpcSlotAreaUm2 > 0 && Number.isFinite(mpcSlotAreaUm2)) {
    hardTargets.maxDieAreaUm2 = Math.min(
      hardTargets.maxDieAreaUm2 ?? Infinity,
      mpcSlotAreaUm2,
    )
  }
  let powerBudgetW = null
  if (hardTargets.maxPowerMw != null) powerBudgetW = hardTargets.maxPowerMw / 1000
  else if (
    preference === 'min_power' &&
    baselinePowerUw != null &&
    baselinePowerUw > 0 &&
    Number.isFinite(baselinePowerUw)
  ) {
    powerBudgetW = (baselinePowerUw * 0.85) / 1e6
  }
  return {
    preference,
    searchMode,
    qorProfile: profiles[preference],
    powerBudgetW,
    hardTargets,
  }
}

const coreKnobs = new Set([
  'floorplan.core_util',
  'floorplan.aspect_ratio',
  'place.target_density',
  'place.stop_overflow',
  'place.cell_padding_sites',
  'place.routability_opt_flag',
  'cts.skew_bound',
  'cts.max_fanout',
  'cts.buffer_type',
  'route.top_layer',
  'route.bottom_layer',
])
const ppaKnobs = new Set([
  'synthesis.strategy',
  'place.timing_objective_lane',
  'place.timing_sizing_action',
  'qor.profile',
  'qor.power_budget_w',
])

export function classifyAvailablePpaKnobs(
  catalog: readonly Record<string, unknown>[],
): PpaKnobTierSummary {
  const core = new Set<string>()
  const ppa = new Set<string>()
  for (const row of catalog) {
    if (!supportsTuningProposal(row)) continue
    for (const value of [row.param, row.id, row.knob_id]) {
      if (typeof value !== 'string') continue
      const key = value.slice(value.lastIndexOf(':') + 1).trim()
      if (coreKnobs.has(key)) core.add(key)
      // Expose a margin or VT control only when an active tool catalogs it.
      if (
        ppaKnobs.has(key) ||
        /^(?:placeopt|place|cts|route|routing|timing_opt)\.(?:hold_margin|vt_suffixes)$/.test(
          key,
        )
      )
        ppa.add(key)
    }
  }
  const summary =
    `已探测 ${core.size} 项通用旋钮` +
    (ppa.size
      ? ` + ${ppa.size} 项高杠杆 PPA 旋钮`
      : '（当前 ECC 尚未开放高杠杆 PPA 旋钮）')
  return {
    coreKeys: [...core],
    ppaKeys: [...ppa],
    summary,
    supportsSynthesisStrategy: ppa.has('synthesis.strategy'),
    supportsHoldMargin: [...ppa].some((key) => key.endsWith('.hold_margin')),
    supportsVtSuffixes: [...ppa].some((key) => key.endsWith('.vt_suffixes')),
    supportsTimingObjectiveLane: ppa.has('place.timing_objective_lane'),
    supportsQorProfile: ppa.has('qor.profile'),
    supportsPowerBudget: ppa.has('qor.power_budget_w'),
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))
const percent = (value: number) => `${Number((value * 100).toFixed(2))}%`

export function parsePlacementFailure(log: string) {
  const pct = log.match(/utilization\s+(\d+(?:\.\d+)?)%\s+is\s+larger\s+than/i)?.[1]
  return {
    areaInfeasible:
      pct !== undefined ||
      /(?:placement|placeopt)\.(?:area_or_density_infeasible|utilization_overflow)|(?:placeopt|dreamplace)[^\n]*(?:legalization|density|area)[ _.-]+(?:failed|infeasible|overflow)|ordinary\s+(?:legality|legalization|row-segment\s+repair)[^\n]*failed|Greedy\s+legalization[^\n]*failed/i.test(
        log,
      ),
    observedUtilizationRatio: pct === undefined ? undefined : Number(pct) / 100,
  }
}

export function estimateBackendInflationSafetyWindow(input: {
  physicalInput?: PhysicalAreaEstimateInput
  priors?: ResolvedAgentPriors
  cellCount?: number | null
  plannedCoreUtil?: number | null
  stdCellUtilization?: number | null
  fixedOutline?: boolean
  timingTight?: boolean
  holdMarginNs?: number | null
  cellPaddingSites?: number | null
  useMpc66?: boolean
}): PpaInflationEstimate {
  const physical =
    input.physicalInput &&
    estimatePhysicalImplementation({
      ...input.physicalInput,
      priors: input.priors ?? input.physicalInput.priors,
      holdMarginNs: input.holdMarginNs ?? input.physicalInput.holdMarginNs,
      cellPaddingSites: input.cellPaddingSites ?? input.physicalInput.cellPaddingSites,
    })
  const cells =
    input.physicalInput?.measurement.mappedStdCellCount ?? input.cellCount ?? 0
  const util = mappingUtilization(
    input.plannedCoreUtil ??
      input.physicalInput?.targetCoreUtilization ??
      input.physicalInput?.targetCoreUtil ??
      ICS55_DEFAULT_CORE_UTIL,
  )
  const plannedCoreUtil = util > 0 && util <= 1 ? util : ICS55_DEFAULT_CORE_UTIL
  const measured =
    input.stdCellUtilization != null &&
    Number.isFinite(input.stdCellUtilization) &&
    input.stdCellUtilization >= 0
      ? input.stdCellUtilization
      : null
  const model = (input.priors ?? DEFAULT_RESOLVED_AGENT_PRIORS).inflationModel
  const { modifierDeltas: deltas, mpc66Tiny: tiny } = model
  const matches = (b: (typeof model.scaleBuckets)[number]) =>
    b.minCells <= cells && (b.maxCells === null || cells <= b.maxCells)
  const bucket =
    model.scaleBuckets.find(matches) ??
    DEFAULT_RESOLVED_AGENT_PRIORS.inflationModel.scaleBuckets.find(matches)
  const growth =
    model.baseGrowthFactor +
    (bucket?.growthBonus ?? 0) +
    ((input.holdMarginNs ?? 0.1) >= deltas.holdMarginThresholdNs
      ? deltas.holdMarginGrowthBonus
      : 0) +
    ((input.cellPaddingSites ?? 1) >= deltas.cellPaddingThresholdSites
      ? deltas.cellPaddingGrowthBonus
      : 0) +
    (input.timingTight ? deltas.timingTightGrowthBonus : 0)
  // Preserve R09's separate hundredth rounding of the fixed MPC66 buffer cost.
  const tinyMpc66 =
    !physical?.scenarios && input.useMpc66 === true && cells > 0 && cells < tiny.maxCells
  const ioBuffer = tinyMpc66
    ? Math.round(
        (tiny.ioBufferCellEquivalent / Math.max(cells, tiny.minEffectiveCells)) * 100,
      ) / 100
    : 0
  const limits = tinyMpc66 ? tiny : model
  // For a measured mapping the canonical demand already includes boundary buffers.
  const estimatedGrowthFactor =
    measured != null
      ? measured / plannedCoreUtil
      : physical?.scenarios && physical.aProdSyn > 0
        ? physical.dEndUm2 / physical.aProdSyn
        : clamp(
            Math.round((growth + ioBuffer) * 10000) / 10000,
            model.minGrowthFactor,
            limits.maxGrowthFactor,
          )
  const predictedFinalStdUt =
    measured ?? Math.round(plannedCoreUtil * estimatedGrowthFactor * 10000) / 10000
  // The estimate is an advisory measurement. Only independent routing evidence
  // can authorize a one-step layout change in a candidate.
  const recommendedCoreUtil = plannedCoreUtil
  const riskLevel =
    predictedFinalStdUt >= (bucket?.cliffStdUt ?? model.cliffStdUt)
      ? 'cliff'
      : predictedFinalStdUt >= (bucket?.watchStdUt ?? model.watchStdUt)
        ? 'watch'
        : 'safe'
  const summary =
    measured != null
      ? `实测标准单元利用率 ${percent(measured)}，已包含当前阶段的后端增长。`
      : (tinyMpc66 ? '已计入 MPC66 固定 I/O 缓冲预留。' : '') +
        `预计后端面积增长至 ${estimatedGrowthFactor} 倍，终态标准单元利用率 ${percent(predictedFinalStdUt)}。`
  return {
    source: measured == null ? 'estimated' : 'measured',
    plannedCoreUtil,
    estimatedGrowthFactor,
    predictedFinalStdUt,
    recommendedCoreUtil,
    riskLevel,
    shouldAdjust: false,
    summary:
      summary +
      (input.fixedOutline ? '保留固定外形。' : '仅供风险评估，保持当前布图配置。'),
  }
}

// Mirror persisted ECC tool suffixes, display names and CLI aliases for calibrated gates.
const lecAnchors = [
  'synthesis',
  'pre_floorplan',
  'macro_placement',
  'post_floorplan',
  'preplace',
  'placement',
  'diff_opt',
  'diff_sizing',
  'cts',
  'legalization',
  'timing_optimization',
  'routing',
]
const stepAliases = new Map<string, string>([
  ['synth', 'synthesis'],
  ['floor', 'pre_floorplan'],
  ['floorplan', 'pre_floorplan'],
  ['macro', 'macro_placement'],
  ['macroplace', 'macro_placement'],
  ['place', 'placement'],
  ['legal', 'legalization'],
  ['timingopt', 'timing_optimization'],
  ['route', 'routing'],
  ['antenna', 'antenna_check'],
  ['postlec', 'post_route_lec'],
  ['gds', 'harden'],
  ['signoff', 'harden'],
])
for (const token of [
  ...lecAnchors,
  'lec',
  'filler',
  'lvs',
  'drc',
  'antenna_check',
  'post_route_lec',
  'rcx',
  'sta',
  'power_analysis',
  'emir',
  'harden',
]) {
  stepAliases.set(token.replaceAll('_', ''), token)
}

function canonicalPersistedStepToken(input: string): string {
  const name = normalizeAutopilotStepToken(input)
  const insertion = /^lec\s*@\s*([^@]+)$/.exec(name.trim())
  const token = stepAliases.get((insertion?.[1] ?? name).replace(/[\s_-]/g, ''))
  if (!token || (insertion && !lecAnchors.includes(token))) return name
  return insertion ? 'lec@' + token : token
}

export interface PreRouteReadings {
  priors?: ResolvedAgentPriors
  stdCellUtilization?: number | null
  coreUtilization?: number | null
  congestionSeverity?: number | null
  setupWnsNs?: number | null
  clockPeriodNs?: number | null
  completedSteps?: readonly string[]
  currentStep?: string | null
}

/** Legacy clients use a non-null return to cancel a live job. Risk signals alone cannot do that. */
export function evaluatePreRouteCongestionGate(
  input: PreRouteReadings,
): PpaPruneEvidence | null {
  void input
  return null
}

export function readPreRouteWarning(input: PreRouteReadings): PpaPreRouteWarning | null {
  const completed = new Set(input.completedSteps?.map(canonicalPersistedStepToken))
  const { stdUtGuard, congestionLimit, setupWnsPeriodRatioGuard, triggerStages } = (
    input.priors ?? DEFAULT_RESOLVED_AGENT_PRIORS
  ).preRoutePruneGates
  // Historical checkpoints are diagnostic inputs only.
  const checkpoints =
    completed.has('diff_sizing') ||
    completed.has('diff_opt') ||
    completed.has('preplace') ||
    completed.has('timing_optimization') ||
    completed.has('legalization')
      ? [
          'timing_optimization',
          'legalization',
          'cts',
          'diff_sizing',
          'diff_opt',
          'placement',
          'preplace',
        ]
      : triggerStages
  const lastStage = checkpoints
    .map(canonicalPersistedStepToken)
    .find((step) => completed.has(step))
  if (!lastStage || completed.has('routing') || completed.has('final_route')) return null

  const {
    stdCellUtilization = null,
    congestionSeverity = null,
    setupWnsNs = null,
    clockPeriodNs,
  } = input
  const reasons: string[] = []
  if (stdCellUtilization != null && stdCellUtilization > stdUtGuard)
    reasons.push(`stdUt ${stdCellUtilization} > ${stdUtGuard}`)
  if (congestionSeverity != null && congestionSeverity > congestionLimit) {
    reasons.push(`拥塞严重度 ${congestionSeverity} > ${congestionLimit}`)
  }
  if (
    setupWnsNs != null &&
    clockPeriodNs != null &&
    clockPeriodNs > 0 &&
    setupWnsNs < setupWnsPeriodRatioGuard * clockPeriodNs
  ) {
    reasons.push(
      `Setup WNS ${setupWnsNs} ns < ${setupWnsPeriodRatioGuard * clockPeriodNs} ns（周期的 ${percent(setupWnsPeriodRatioGuard)}）`,
    )
  }
  if (!reasons.length) return null
  const thresholdDetail = reasons.join('，')
  return {
    reason: 'pre_route_risk',
    autoStop: false,
    stage: lastStage,
    stdCellUtilization,
    congestionSeverity,
    setupWnsNs,
    thresholdDetail,
    summary: `布线前风险提示，${thresholdDetail}。继续运行并检查布线实测结果。`,
  }
}

export function diagnosePpaSymptoms(input: {
  priors?: ResolvedAgentPriors
  metrics?: WorkspaceMetricsSummary | null
  targets?: DesignSpecTargets | null
  clockPeriodNs?: number | null
}): PpaSymptomDiagnosis[] {
  const { stdUtGuard, congestionLimit } = (input.priors ?? DEFAULT_RESOLVED_AGENT_PRIORS)
    .preRoutePruneGates
  const { metrics, clockPeriodNs } = input
  if (!metrics) return []
  const {
    minSetupWnsNs,
    minHoldWnsNs,
    maxDrcCount,
    maxTdrcCount,
    targetFrequencyMhz,
    maxDieAreaUm2,
    maxPowerMw,
  } = input.targets ?? {}
  const {
    stdCellUtilization,
    congestionSeverity,
    drcCount,
    lvsCount,
    setupWns,
    holdWns,
    frequencyMaxMhz,
    tdrcCount,
    dieArea,
    powerTotalUw,
  } = metrics

  // Emit critical diagnoses first, preserving the order of repair within each severity.
  const symptoms: PpaSymptomDiagnosis[] = []
  const confirmed = isConfirmedCongestion(metrics)
  const physical: string[] = []
  if (drcCount != null && drcCount > (maxDrcCount ?? 0))
    physical.push(`DRC ${drcCount} > ${maxDrcCount ?? 0}`)
  if (lvsCount != null && lvsCount > 0) physical.push(`LVS ${lvsCount} > 0`)
  if (confirmed) physical.push(`路由分层溢出 ${metrics.routeLaTotalOverflow}`)
  if (physical.length) {
    symptoms.push({
      kind: confirmed ? 'congestion_cliff' : 'physical_violations',
      severity: 'critical',
      recommendedFromStep:
        confirmed && !metrics.fixedOutline ? 'pre_floorplan' : 'routing',
      summary: confirmed
        ? '路由分层溢出且最终 DRC 有多项违例，检查热点与布线通道。'
        : '核对物理规则、连通性与违例位置，保留当前外形。',
      evidence: physical,
    })
  }
  if (holdWns != null && holdWns < (minHoldWnsNs ?? 0)) {
    symptoms.push({
      kind: 'residual_hold',
      severity: 'critical',
      recommendedFromStep: 'cts',
      summary: '保持时间余量不足，建议检查时钟偏斜与 Hold 裕量。',
      evidence: [`Hold WNS ${holdWns} ns < ${minHoldWnsNs ?? 0} ns`],
    })
  }
  const setup: string[] = []
  if (setupWns != null && setupWns < (minSetupWnsNs ?? 0)) {
    setup.push(`Setup WNS ${setupWns} ns < ${minSetupWnsNs ?? 0} ns`)
  }
  if (
    targetFrequencyMhz != null &&
    frequencyMaxMhz != null &&
    frequencyMaxMhz < targetFrequencyMhz
  ) {
    setup.push(`Fmax ${frequencyMaxMhz} MHz < ${targetFrequencyMhz} MHz`)
  }
  if (setup.length) {
    symptoms.push({
      kind: 'setup_shortfall',
      severity: 'critical',
      recommendedFromStep: 'synthesis',
      summary: '建立时间或主频未达标，建议尝试延迟优先的综合策略。',
      evidence: setup,
    })
  }
  if ((tdrcCount ?? 0) > (maxTdrcCount ?? 0)) {
    symptoms.push({
      kind: 'tdrc_violations',
      severity: 'major',
      recommendedFromStep: 'placement',
      summary: '电气违规超限，建议在布局时兼顾转换时间、电容和扇出。',
      evidence: [`TDRC ${tdrcCount} > ${maxTdrcCount ?? 0}`],
    })
  }
  if (maxDieAreaUm2 != null && dieArea != null && dieArea > maxDieAreaUm2) {
    symptoms.push({
      kind: 'area_over_target',
      severity: 'major',
      recommendedFromStep: 'synthesis',
      summary: '芯片面积超限，建议尝试面积优先的综合策略。',
      evidence: [`Die Area ${dieArea} µm² > ${maxDieAreaUm2} µm²`],
    })
  }
  if (maxPowerMw != null && powerTotalUw != null && powerTotalUw / 1000 > maxPowerMw) {
    symptoms.push({
      kind: 'power_over_target',
      severity: 'major',
      recommendedFromStep: 'synthesis',
      summary: '总功耗超出预算，建议检查阈值电压选择和时钟负载。',
      evidence: [`总功耗 ${powerTotalUw / 1000} mW > ${maxPowerMw} mW`],
    })
  }
  const warnings: string[] = []
  if (stdCellUtilization != null && stdCellUtilization >= stdUtGuard)
    warnings.push(`stdUt ${stdCellUtilization} ≥ ${stdUtGuard}`)
  if ((congestionSeverity ?? 0) > congestionLimit)
    warnings.push(`拥塞严重度 ${congestionSeverity} > ${congestionLimit}`)
  if (!confirmed && warnings.length)
    symptoms.push({
      kind: 'density_risk',
      severity: 'advisory',
      recommendedFromStep: 'routing',
      summary: '密度或拥塞风险仅供参考，请核对布线和 DRC 实测结果。',
      evidence: warnings,
    })
  if (
    setupWns != null &&
    clockPeriodNs != null &&
    clockPeriodNs > 0 &&
    setupWns / clockPeriodNs > 0.15 &&
    (holdWns ?? 0) >= 0
  ) {
    symptoms.push({
      kind: 'timing_over_provisioned',
      severity: 'advisory',
      recommendedFromStep: 'synthesis',
      summary: '建立时间余量充足，可尝试用时序余量换取更小面积或更低功耗。',
      evidence: [`Setup WNS ${setupWns} ns，占周期 ${percent(setupWns / clockPeriodNs)}`],
    })
  }
  return symptoms
}

type ParetoCandidate = Omit<PpaParetoSolution, 'tradeoffTag' | 'tradeoffLabel'>
const tradeoffLabels = {
  max_frequency: '最高主频',
  min_area: '最省面积',
  min_power: '最低功耗',
  balanced: '综合均衡',
}

function feasible({ goalSatisfied, metrics }: ParetoCandidate): boolean {
  return (
    goalSatisfied ||
    (metrics.drcCount === 0 &&
      metrics.lvsCount === 0 &&
      (metrics.holdWns ?? -Infinity) >= 0 &&
      (metrics.setupWns ?? -Infinity) >= 0)
  )
}

// A measured Fmax takes precedence. Among candidates without it, compare slack in ns.
function dominates(a: WorkspaceMetricsSummary, b: WorkspaceMetricsSummary): boolean {
  const useSlack = a.frequencyMaxMhz == null && b.frequencyMaxMhz == null
  const speedA = (useSlack ? a.setupWns : a.frequencyMaxMhz) ?? -Infinity
  const speedB = (useSlack ? b.setupWns : b.frequencyMaxMhz) ?? -Infinity
  const areaA = a.dieArea ?? Infinity
  const areaB = b.dieArea ?? Infinity
  const powerA = a.powerTotalUw ?? Infinity
  const powerB = b.powerTotalUw ?? Infinity
  return (
    speedA >= speedB &&
    areaA <= areaB &&
    powerA <= powerB &&
    (speedA > speedB || areaA < areaB || powerA < powerB)
  )
}

export function selectParetoFrontier(
  candidates: readonly (Omit<ParetoCandidate, 'metrics'> & {
    metrics: WorkspaceMetricsSummary | null | undefined
  })[],
  maxSolutions = 3,
): PpaParetoSolution[] {
  const valid = candidates.filter((item): item is ParetoCandidate => {
    const { metrics } = item
    return (
      metrics != null &&
      [
        metrics.setupWns,
        metrics.frequencyMaxMhz,
        metrics.dieArea,
        metrics.powerTotalUw,
      ].some(Number.isFinite)
    )
  })
  const passing = valid.filter(feasible)
  const pool = passing.length ? passing : valid
  const frontier = pool.filter(
    (item) => !pool.some((other) => dominates(other.metrics, item.metrics)),
  )
  // Scores break ties and pick a balanced representative, never override dominance.
  frontier.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
  const chosen: PpaParetoSolution[] = []
  const selected = new Set<string>()
  function pick(item: ParetoCandidate, tradeoffTag: PpaParetoSolution['tradeoffTag']) {
    const { workspaceId, label, score, goalSatisfied, sets, metrics } = item
    if (selected.has(workspaceId) || chosen.length >= Math.floor(maxSolutions)) return
    selected.add(workspaceId)
    chosen.push({
      workspaceId,
      label,
      score,
      goalSatisfied,
      sets,
      metrics,
      tradeoffTag,
      tradeoffLabel: tradeoffLabels[tradeoffTag],
    })
  }
  function extreme(
    tag: PpaParetoSolution['tradeoffTag'],
    value: (metrics: WorkspaceMetricsSummary) => number,
  ) {
    const best = Math.max(...frontier.map((item) => value(item.metrics)))
    if (best === -Infinity) return
    const winner = frontier.find(
      (item) => value(item.metrics) === best && !selected.has(item.workspaceId),
    )
    if (winner) pick(winner, tag)
  }
  const useFrequency = frontier.some((item) => item.metrics.frequencyMaxMhz != null)
  extreme(
    'max_frequency',
    (m) => (useFrequency ? m.frequencyMaxMhz : m.setupWns) ?? -Infinity,
  )
  extreme('min_area', (m) => -(m.dieArea ?? Infinity))
  extreme('min_power', (m) => -(m.powerTotalUw ?? Infinity))
  for (const item of frontier) pick(item, 'balanced')
  return chosen
}

interface RtlPath {
  analysisType?: string
  slackNs?: number
  startpoint?: string
  endpoint?: string
  attribution?: {
    logicLevels?: number | null
    netDelayRatio?: number | null
    maxFanout?: number | null
    bottleneckCategory?: string
  }
}

function pathEvidence(path: RtlPath): string[] {
  const { logicLevels, netDelayRatio, maxFanout, bottleneckCategory } =
    path.attribution ?? {}
  const evidence: string[] = []
  if (path.startpoint || path.endpoint)
    evidence.push(`${path.startpoint ?? '未知起点'} → ${path.endpoint ?? '未知终点'}`)
  if (path.slackNs != null) evidence.push(`Slack ${path.slackNs} ns`)
  if (logicLevels != null) evidence.push(`逻辑深度 ${logicLevels} 级`)
  if (netDelayRatio != null) evidence.push(`互连延迟占比 ${percent(netDelayRatio)}`)
  if (maxFanout != null) evidence.push(`最大扇出 ${maxFanout}`)
  if (bottleneckCategory) evidence.push(bottleneckCategory)
  return evidence
}

export function buildReadOnlyRtlRecommendations(input: {
  metrics?: WorkspaceMetricsSummary | null
  staPaths?: readonly RtlPath[]
  targets?: DesignSpecTargets | null
  stagnationCount?: number
  repairRound?: number
  cellCount?: number | null
}): PpaRtlAttributionRecommendation[] {
  const { staPaths = [], cellCount, metrics, targets } = input
  const recommendations: PpaRtlAttributionRecommendation[] = []
  function add(
    category: PpaRtlAttributionRecommendation['category'],
    title: string,
    summary: string,
    evidence: string[],
    suggestedAction: string,
  ) {
    recommendations.push({
      id: `rtl-${category}`,
      readOnly: true,
      category,
      title,
      summary,
      evidence,
      suggestedAction,
      studioPromptHint: `请依据「${evidence.join('，')}」评估以下方案及验证方法，保持接口行为一致。\n${suggestedAction}`,
    })
  }

  const symptoms = diagnosePpaSymptoms(input)
  const setup = symptoms.find((item) => item.kind === 'setup_shortfall')
  const logicPath = staPaths.find((path) => {
    const attr = path.attribution
    if (
      !attr ||
      path.analysisType?.toLowerCase() === 'hold' ||
      attr.bottleneckCategory === 'hold_violation'
    )
      return false
    const shortfall =
      setup || (path.slackNs != null && path.slackNs < (targets?.minSetupWnsNs ?? 0))
    return (
      shortfall &&
      (attr.bottleneckCategory === 'logic_dominated' ||
        (attr.netDelayRatio ?? 1) <= 0.45 ||
        (attr.logicLevels ?? 0) >= 10)
    )
  })
  if (logicPath) {
    add(
      'pipeline_depth',
      '缩短关键路径的组合逻辑',
      '建立时间未达标，关键路径存在较深的组合逻辑或较高的单元延迟占比。',
      [...(setup?.evidence ?? []), ...pathEvidence(logicPath)],
      '评估在关键路径中间插入流水级或进行寄存器重定时，检查数据和有效信号的周期对齐。',
    )
  }
  const fanoutPath = staPaths.find(
    ({ attribution: attr }) =>
      (attr?.maxFanout ?? 0) >= 32 ||
      (attr?.bottleneckCategory === 'interconnect_dominated' &&
        (attr.logicLevels ?? 0) >= 10),
  )
  if (fanoutPath) {
    add(
      'fanout_or_structure',
      '分散控制信号负载',
      '高扇出或深层互连可能限制时序收敛。',
      pathEvidence(fanoutPath),
      '按负载分组复制驱动寄存器，平衡控制树并复核复位与使能语义。',
    )
  }

  // Path attribution can stand on its own. Resource totals alone need evidence of a tuning plateau.
  if ((input.stagnationCount ?? 0) >= 2 || (input.repairRound ?? 0) >= 2) {
    const power = symptoms.find((item) => item.kind === 'power_over_target')
    const area = symptoms.find((item) => item.kind === 'area_over_target')
    const large = cellCount != null && cellCount >= 20000
    const cells = cellCount == null ? [] : [`综合单元数 ${cellCount}`]
    const powerUw = metrics?.powerTotalUw
    if (
      power ||
      (large && powerUw != null && powerUw >= 2000 && targets?.maxPowerMw == null)
    ) {
      add(
        'clock_gating_power',
        '减少空闲翻转',
        '建议核查空闲周期中依然切换的寄存器组和运算单元。',
        [...(power?.evidence ?? [`总功耗 ${powerUw} µW`]), ...cells],
        '对具有共同使能的寄存器组评估时钟门控，对空闲数据通路评估操作数隔离，并比较切换活动。',
      )
    }
    if (large || area) {
      add(
        'memory_macro',
        '评估片上存储宏',
        '检查大容量寄存器数组是否占用过多标准单元面积。',
        [...(area?.evidence ?? []), ...cells],
        '评估将大型寄存器数组映射到 ICS55 9T SRAM 宏，核对端口数量、读写延迟和复位要求。',
      )
    }
  }
  return recommendations.slice(0, 3)
}

export interface R09DiagnosticTarget {
  design: string
  group: 'congestion' | 'hold' | 'tdrc' | 'ppa'
  cells: number
  r09Baseline: Readonly<WorkspaceMetricsSummary>
  expectedSymptom: PpaSymptomKind
}

// ICS55 9T, 100 MHz, campaign ics55-20261212-pdkv2-7f78461f, final attempt per design.
// Synthesis cells, planned core_util and max_tdrc from diagnostics, LVS from engineering snapshots,
// stdUt and congestion from QoR reports (rounded to five decimal places).
export const R09_DIAGNOSTIC_TARGETS: readonly R09DiagnosticTarget[] = [
  {
    design: 'arm9',
    group: 'congestion',
    cells: 18628,
    expectedSymptom: 'physical_violations',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.9298,
      congestionSeverity: 0.5,
      setupWns: -0.395,
      holdWns: 0.055,
      drcCount: 5310,
      lvsCount: 3840,
      tdrcCount: 3,
      frequencyMaxMhz: 96,
      dieArea: 86259.68,
      powerTotalUw: 1174.7559,
    },
  },
  {
    design: 'blake2s',
    group: 'congestion',
    cells: 19662,
    expectedSymptom: 'physical_violations',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.90347,
      congestionSeverity: 0.5,
      setupWns: 1.001,
      holdWns: 0.032,
      drcCount: 7658,
      lvsCount: 5562,
      tdrcCount: 0,
      frequencyMaxMhz: 111,
      dieArea: 94802.32,
      powerTotalUw: 2284.2076,
    },
  },
  {
    design: 'double_fpu',
    group: 'congestion',
    cells: 48622,
    expectedSymptom: 'physical_violations',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.87705,
      congestionSeverity: 0.5,
      setupWns: 1.337,
      holdWns: 0.06,
      drcCount: 1818,
      lvsCount: 1379,
      tdrcCount: 1095,
      frequencyMaxMhz: 115,
      dieArea: 225910,
      powerTotalUw: 7134.7525,
    },
  },
  {
    design: 'fft',
    group: 'hold',
    cells: 19167,
    expectedSymptom: 'residual_hold',
    r09Baseline: {
      coreUtilization: 0.4,
      plannedCoreUtil: 0.4,
      stdCellUtilization: 0.51285,
      congestionSeverity: 0.00182,
      setupWns: 2.145,
      holdWns: -0.034,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 0,
      frequencyMaxMhz: 127,
      dieArea: 166790.2,
      powerTotalUw: 3217.9859,
    },
  },
  {
    design: 'eth_top',
    group: 'hold',
    cells: 25897,
    expectedSymptom: 'residual_hold',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.81376,
      congestionSeverity: 0.15,
      setupWns: 2.15,
      holdWns: -0.025,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 0,
      frequencyMaxMhz: 127,
      dieArea: 202860.16,
      powerTotalUw: 3397.0883,
    },
  },
  {
    design: 'stage_b_ysyx_24110017',
    group: 'hold',
    cells: 8254,
    expectedSymptom: 'residual_hold',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.89974,
      congestionSeverity: 0.15,
      setupWns: 1.879,
      holdWns: -0.028,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 0,
      frequencyMaxMhz: 123,
      dieArea: 46053.16,
      powerTotalUw: 709.4592,
    },
  },
  {
    design: 'BM64',
    group: 'tdrc',
    cells: 13417,
    expectedSymptom: 'tdrc_violations',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.89586,
      congestionSeverity: 0.15,
      setupWns: 1.794,
      holdWns: 0.01,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 90,
      frequencyMaxMhz: 122,
      dieArea: 60860.8,
      powerTotalUw: 2549.1237,
    },
  },
  {
    design: 'salsa20',
    group: 'tdrc',
    cells: 27483,
    expectedSymptom: 'tdrc_violations',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.92889,
      congestionSeverity: 0.15,
      setupWns: 1.623,
      holdWns: 0.098,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 5,
      frequencyMaxMhz: 119,
      dieArea: 132350.4,
      powerTotalUw: 5583.3449,
    },
  },
  {
    design: 'picorv32a',
    group: 'ppa',
    cells: 13868,
    expectedSymptom: 'timing_over_provisioned',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.83596,
      congestionSeverity: 0.15,
      setupWns: 1.999,
      holdWns: 0.021,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 0,
      frequencyMaxMhz: 125,
      dieArea: 70013,
      powerTotalUw: 1139.1204,
    },
  },
  {
    design: 'aes',
    group: 'ppa',
    cells: 11825,
    expectedSymptom: 'timing_over_provisioned',
    r09Baseline: {
      coreUtilization: 0.7,
      plannedCoreUtil: 0.7,
      stdCellUtilization: 0.76519,
      congestionSeverity: 0.15,
      setupWns: 2.617,
      holdWns: 0.01,
      drcCount: 0,
      lvsCount: 0,
      tdrcCount: 0,
      frequencyMaxMhz: 135,
      dieArea: 50760.08,
      powerTotalUw: 1901.7569,
    },
  },
]
