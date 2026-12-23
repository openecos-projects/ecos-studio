/**
 * Contract for the workspace-level QoR report written by ECC at
 * ``home/qor_report.json`` (ECC-QoR draft 3 / V5 additive contract,
 * schema_version 3).
 *
 * ECC is the single scoring authority; ECOS Studio renders this report.
 * Physical design quality (the five Qphys coordinates), signoff
 * feasibility, and evidence completeness are distinct semantic domains
 * and are never merged into one number beyond the profile-dependent
 * scalar projection.
 */

export type QorScoringEngine = 'qor-v3' | 'qor-v4'
export const SUPPORTED_QOR_SCORING_ENGINES: readonly QorScoringEngine[] = [
  'qor-v3',
  'qor-v4',
]

export type QorReportDimensionKey =
  | 'timing'
  | 'interconnect'
  | 'area'
  | 'power'
  | 'robustness'

export type QorReportDimensionState =
  | 'PASS'
  | 'FAIL'
  | 'WATCH'
  | 'OVER_PROVISIONED'
  | 'OPPORTUNITY'
  | 'UNKNOWN'

export type QorReportFeasibilityStatus =
  | 'PASS'
  | 'PHYSICAL_FAIL'
  | 'NOT_VERIFIED'
  | 'UNKNOWN'

export type QorReportFeasibilityVerdict =
  | 'PASS'
  | 'TIMING_FAIL'
  | 'PHYSICAL_FAIL'
  | 'NOT_VERIFIED'
  | 'UNKNOWN'

export type QorReportFailureDomain =
  | 'none'
  | 'timing_only'
  | 'physical_only'
  | 'physical_and_timing'
  | 'artifacts_only'

export type QorReportPriorsMatchLevel = 'exact' | 'compatible' | 'mismatched' | 'builtin'

export type QorReportPowerAdvisoryBand =
  | 'LOW'
  | 'TYPICAL'
  | 'ELEVATED'
  | 'HIGH'
  | 'UNKNOWN'

export type QorReportPowerReferenceKind =
  | 'user_budget'
  | 'user_baseline'
  | 'pdk_normalized'
  | 'none'

export type QorReportBottleneckClass =
  | 'logic_dominated'
  | 'interconnect_dominated'
  | 'balanced'
  | 'io_constrained'

export type QorReportEarlyWarningSeverity = 'NONE' | 'WATCH' | 'PRUNE'

export type QorReportParamPatchValue = string | number | boolean | string[]
export type QorReportParamPatch = Record<string, QorReportParamPatchValue>

export interface QorReportFeatureSource {
  metric: string
  path: string
  selector: string
}

export interface QorReportFeatureCompatibility {
  status: 'EXACT_COMPATIBLE' | 'MAPPED_COMPATIBLE' | 'INCOMPATIBLE'
  assumptions?: string
  net_mapping?: Record<string, unknown>
}

export interface QorReportFeature {
  feature_id: string
  value: number | null
  unit: string
  formula: string
  classification: string
  semantic_class: string
  state: 'PASS' | 'FAIL' | 'WATCH' | 'OPPORTUNITY' | 'UNKNOWN' | 'NOT_APPLICABLE'
  input_metric_ids: string[]
  input_source_artifacts: QorReportFeatureSource[]
  interpretation?: string
  compatibility?: QorReportFeatureCompatibility
}

export interface QorReportDimension {
  key: QorReportDimensionKey
  value: number | null
  state: QorReportDimensionState
  features: QorReportFeature[]
}

export interface QorReportTimingSlack {
  ws_ns: number | null
  wns_ns: number | null
  tns_ns: number | null
  nvp: number | null
  worst_corner: string | null
}

export interface QorReportFeasibilityGate {
  id: string
  stage: string
  state: 'passed' | 'failed' | 'unavailable'
  predicate: string
  blocks_tapeout: boolean
  metrics: string[]
  /** Why an unavailable gate could not be evaluated. */
  availability: 'not_verified' | 'corrupt' | null
  timing_slack: QorReportTimingSlack | null
}

export interface QorReportFeasibility {
  status: QorReportFeasibilityStatus
  verdict?: QorReportFeasibilityVerdict
  failure_domain?: QorReportFailureDomain
  closure_gap?: string | null
  gates: QorReportFeasibilityGate[]
}

export interface QorReportEvidence {
  index: number | null
  state: 'HIGH' | 'MODERATE' | 'LIMITED' | 'INSUFFICIENT' | 'NOT_VERIFIED'
  integrity: number | null
  coverage: number | null
  consistency: number | null
}

export interface QorReportSupportingMetric {
  name: string
  value: number | string | null
  unit: string
  source: string
}

export interface QorReportIntervention {
  hypothesis: string
  tier: 'TIER_1_FEASIBILITY' | 'TIER_2_BOTTLENECK' | 'TIER_3_OPPORTUNITY'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  parameter_knob: string | null
  validation_procedure: string | null
  rerun_from_step?: string | null
  param_patch?: QorReportParamPatch | null
}

export interface QorReportDiagnosis {
  diagnosis_id: string
  state: string
  severity: number
  diagnosis_confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  trigger_features: string[]
  supporting_metrics: QorReportSupportingMetric[]
  interpretation: string
  affected_dimensions: string[]
  interventions: QorReportIntervention[]
  intervention_confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  validation_required: string | null
  priority_tier?: number | null
  root_cause_code?: string | null
}

export interface QorReportScalarSummary {
  score: number | null
  status: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'FAIL' | 'NOT_RATED'
  profile: string
  weights: Record<string, number>
  coverage?: number | null
  band_provisional?: boolean
}

export interface QorReportInflation {
  i_place: number | null
  i_route: number | null
  i_total: number | null
  congestion_severity: number | null
  compatibility_status: 'EXACT_COMPATIBLE' | 'MAPPED_COMPATIBLE' | 'INCOMPATIBLE'
}

export interface QorReportPowerObservation {
  total_uw: number | null
  budget_uw: number | null
  source_path: string | null
  source_kind: 'signoff' | 'synthesis' | null
  corner: string | null
  normalized_uw_per_mhz_kgate?: number | null
  advisory_band?: QorReportPowerAdvisoryBand
  reference_kind?: QorReportPowerReferenceKind
}

export interface QorReportPriorsSource {
  path: string | null
  release_id: string | null
  match_level: QorReportPriorsMatchLevel
  active: boolean
}

export interface QorReportCriticalPathAnatomy {
  analysis_type: string
  worst_corner: string | null
  slack_ns: number | null
  arrival_ns: number | null
  required_ns: number | null
  start_point: string
  end_point: string
  logic_levels: number
  buffer_count: number
  cell_delay_ns: number
  net_delay_ns: number
  total_data_delay_ns: number
  cell_delay_pct: number | null
  net_delay_pct: number | null
  is_io_path: boolean
  bottleneck_class: QorReportBottleneckClass
}

export interface QorReportStageTrajectoryPoint {
  step: string
  cell_count: number | null
  cell_growth_vs_synth: number | null
  std_ut: number | null
  setup_wns_ns: number | null
  hold_wns_ns: number | null
  congestion_severity: number | null
}

export interface QorReportStageTrajectory {
  points: QorReportStageTrajectoryPoint[]
  final_cell_growth: number | null
  sharpest_growth_step: string | null
  sharpest_growth_delta: number | null
}

export interface QorReportPreRouteEarlyWarning {
  triggered: boolean
  automatic_stop?: false
  severity: QorReportEarlyWarningSeverity
  reasons: string[]
  std_ut_guard: number
  congestion_limit: number
  setup_wns_period_ratio_guard: number
  recommended_action: string | null
  rerun_from_step: string | null
}

export interface QorReportPrescription {
  priority_rank: number
  priority_tier: number
  root_cause_code: string
  title: string
  summary: string
  rerun_from_step: string | null
  recommended_recipe: string | null
  param_patch: QorReportParamPatch
  cli_command: string | null
  expected_impact: string | null
  guardrails: string[]
  escalation: string | null
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
}

export interface QorReportV3 {
  schema_version: 3
  scoring_engine: QorScoringEngine
  calibration_preset?: string
  interim_summary?: QorReportScalarSummary | null
  quality_potential_summary?: QorReportScalarSummary | null
  priors_source?: QorReportPriorsSource | null
  supplementary_features?: QorReportFeature[]
  design: string
  workspace: string
  timestamp: string
  profile: string
  tclk_ns: number | null
  feasibility: QorReportFeasibility
  evidence: QorReportEvidence
  qor_record: Record<QorReportDimensionKey, QorReportDimension>
  scalar_summary: QorReportScalarSummary
  diagnoses: QorReportDiagnosis[]
  prescriptions?: QorReportPrescription[]
  inflation: QorReportInflation
  /** Raw power observation; optional for reports written before this field. */
  power?: QorReportPowerObservation
  critical_path_anatomy?: QorReportCriticalPathAnatomy | null
  stage_trajectory?: QorReportStageTrajectory | null
  pre_route_early_warning?: QorReportPreRouteEarlyWarning | null
  /** Persisted flow-step state snapshot at report build time, keyed by
   * step name; compared against the live flow ledger for staleness. */
  flow_steps: Record<string, string>
  config_warnings: string[]
}

export type QorReport = QorReportV3

const QPHYS_KEYS: readonly QorReportDimensionKey[] = [
  'timing',
  'interconnect',
  'area',
  'power',
  'robustness',
]

const FEASIBILITY_STATUSES: readonly QorReportFeasibilityStatus[] = [
  'PASS',
  'PHYSICAL_FAIL',
  'NOT_VERIFIED',
  'UNKNOWN',
]

const FEASIBILITY_VERDICTS: readonly QorReportFeasibilityVerdict[] = [
  'PASS',
  'TIMING_FAIL',
  'PHYSICAL_FAIL',
  'NOT_VERIFIED',
  'UNKNOWN',
]

const FAILURE_DOMAINS: readonly QorReportFailureDomain[] = [
  'none',
  'timing_only',
  'physical_only',
  'physical_and_timing',
  'artifacts_only',
]

const PRIORS_MATCH_LEVELS: readonly QorReportPriorsMatchLevel[] = [
  'exact',
  'compatible',
  'mismatched',
  'builtin',
]

const POWER_ADVISORY_BANDS: readonly QorReportPowerAdvisoryBand[] = [
  'LOW',
  'TYPICAL',
  'ELEVATED',
  'HIGH',
  'UNKNOWN',
]

const POWER_REFERENCE_KINDS: readonly QorReportPowerReferenceKind[] = [
  'user_budget',
  'user_baseline',
  'pdk_normalized',
  'none',
]

const BOTTLENECK_CLASSES: readonly QorReportBottleneckClass[] = [
  'logic_dominated',
  'interconnect_dominated',
  'balanced',
  'io_constrained',
]

const EARLY_WARNING_SEVERITIES: readonly QorReportEarlyWarningSeverity[] = [
  'NONE',
  'WATCH',
  'PRUNE',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNullableFinite(value: unknown): boolean {
  return value === null || isFiniteNumber(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0
}

function isPriorityTier(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 6
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isParamPatch(value: unknown): value is QorReportParamPatch {
  if (!isRecord(value)) return false
  return Object.values(value).every(
    (entry) =>
      typeof entry === 'string' ||
      typeof entry === 'boolean' ||
      isFiniteNumber(entry) ||
      isStringArray(entry),
  )
}

function isScalarSummary(value: unknown): value is QorReportScalarSummary {
  if (!isRecord(value)) return false
  const { score, status, profile, weights, coverage, band_provisional } = value
  return (
    (score === null || (isFiniteNumber(score) && score >= 0 && score <= 100)) &&
    ['GREEN', 'YELLOW', 'ORANGE', 'RED', 'FAIL', 'NOT_RATED'].includes(
      status as string,
    ) &&
    typeof profile === 'string' &&
    isRecord(weights) &&
    Object.values(weights).every(isFiniteNumber) &&
    (coverage === undefined ||
      coverage === null ||
      (isFiniteNumber(coverage) && coverage >= 0 && coverage <= 1)) &&
    (band_provisional === undefined || typeof band_provisional === 'boolean')
  )
}

function isFeatureSource(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.metric === 'string' &&
    typeof value.path === 'string' &&
    typeof value.selector === 'string'
  )
}

function isFeature(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    typeof value.feature_id === 'string' &&
    isNullableFinite(value.value) &&
    typeof value.unit === 'string' &&
    typeof value.formula === 'string' &&
    typeof value.classification === 'string' &&
    typeof value.semantic_class === 'string' &&
    ['PASS', 'FAIL', 'WATCH', 'OPPORTUNITY', 'UNKNOWN', 'NOT_APPLICABLE'].includes(
      value.state as string,
    ) &&
    isStringArray(value.input_metric_ids) &&
    Array.isArray(value.input_source_artifacts) &&
    value.input_source_artifacts.every(isFeatureSource) &&
    (value.interpretation === undefined || typeof value.interpretation === 'string')
  )
}

function isDimension(value: unknown): value is QorReportDimension {
  if (!isRecord(value)) return false
  return (
    typeof value.key === 'string' &&
    (value.value === null || isFiniteNumber(value.value)) &&
    ['PASS', 'FAIL', 'WATCH', 'OVER_PROVISIONED', 'OPPORTUNITY', 'UNKNOWN'].includes(
      value.state as string,
    ) &&
    Array.isArray(value.features) &&
    value.features.every(isFeature)
  )
}

function isTimingSlack(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    isNullableFinite(value.ws_ns) &&
    isNullableFinite(value.wns_ns) &&
    isNullableFinite(value.tns_ns) &&
    (value.nvp === null || isNonNegativeInteger(value.nvp)) &&
    (value.worst_corner === null || typeof value.worst_corner === 'string')
  )
}

function isGate(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    typeof value.stage === 'string' &&
    ['passed', 'failed', 'unavailable'].includes(value.state as string) &&
    typeof value.predicate === 'string' &&
    typeof value.blocks_tapeout === 'boolean' &&
    isStringArray(value.metrics) &&
    (value.availability === null ||
      ['not_verified', 'corrupt'].includes(value.availability as string)) &&
    (value.timing_slack === null || isTimingSlack(value.timing_slack))
  )
}

function isIntervention(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    typeof value.hypothesis === 'string' &&
    ['TIER_1_FEASIBILITY', 'TIER_2_BOTTLENECK', 'TIER_3_OPPORTUNITY'].includes(
      value.tier as string,
    ) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(value.confidence as string) &&
    (value.parameter_knob === null || typeof value.parameter_knob === 'string') &&
    (value.validation_procedure === null ||
      typeof value.validation_procedure === 'string') &&
    (value.rerun_from_step === undefined ||
      value.rerun_from_step === null ||
      typeof value.rerun_from_step === 'string') &&
    (value.param_patch === undefined ||
      value.param_patch === null ||
      isParamPatch(value.param_patch))
  )
}

function isDiagnosis(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    typeof value.diagnosis_id === 'string' &&
    typeof value.state === 'string' &&
    isFiniteNumber(value.severity) &&
    value.severity >= 0 &&
    value.severity <= 1 &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(value.diagnosis_confidence as string) &&
    isStringArray(value.trigger_features) &&
    Array.isArray(value.supporting_metrics) &&
    value.supporting_metrics.every(
      (metric) =>
        isRecord(metric) &&
        typeof metric.name === 'string' &&
        (metric.value === null ||
          typeof metric.value === 'string' ||
          isFiniteNumber(metric.value)) &&
        typeof metric.unit === 'string' &&
        typeof metric.source === 'string',
    ) &&
    typeof value.interpretation === 'string' &&
    isStringArray(value.affected_dimensions) &&
    Array.isArray(value.interventions) &&
    value.interventions.every(isIntervention) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(value.intervention_confidence as string) &&
    (value.validation_required === null ||
      typeof value.validation_required === 'string') &&
    (value.priority_tier === undefined ||
      value.priority_tier === null ||
      isPriorityTier(value.priority_tier)) &&
    (value.root_cause_code === undefined ||
      value.root_cause_code === null ||
      typeof value.root_cause_code === 'string')
  )
}

function isPowerObservation(value: unknown): value is QorReportPowerObservation {
  if (!isRecord(value)) return false
  return (
    isNullableFinite(value.total_uw) &&
    isNullableFinite(value.budget_uw) &&
    (value.source_path === null || typeof value.source_path === 'string') &&
    (value.source_kind === null ||
      value.source_kind === 'signoff' ||
      value.source_kind === 'synthesis') &&
    (value.corner === null || typeof value.corner === 'string') &&
    (value.normalized_uw_per_mhz_kgate === undefined ||
      value.normalized_uw_per_mhz_kgate === null ||
      (isFiniteNumber(value.normalized_uw_per_mhz_kgate) &&
        value.normalized_uw_per_mhz_kgate >= 0)) &&
    (value.advisory_band === undefined ||
      POWER_ADVISORY_BANDS.includes(value.advisory_band as QorReportPowerAdvisoryBand)) &&
    (value.reference_kind === undefined ||
      POWER_REFERENCE_KINDS.includes(value.reference_kind as QorReportPowerReferenceKind))
  )
}

function isPriorsSource(value: unknown): value is QorReportPriorsSource {
  if (!isRecord(value)) return false
  return (
    (value.path === null || typeof value.path === 'string') &&
    (value.release_id === null || typeof value.release_id === 'string') &&
    PRIORS_MATCH_LEVELS.includes(value.match_level as QorReportPriorsMatchLevel) &&
    typeof value.active === 'boolean'
  )
}

function isCriticalPathAnatomy(value: unknown): value is QorReportCriticalPathAnatomy {
  if (!isRecord(value)) return false
  return (
    typeof value.analysis_type === 'string' &&
    (value.worst_corner === null || typeof value.worst_corner === 'string') &&
    isNullableFinite(value.slack_ns) &&
    isNullableFinite(value.arrival_ns) &&
    isNullableFinite(value.required_ns) &&
    typeof value.start_point === 'string' &&
    typeof value.end_point === 'string' &&
    isNonNegativeInteger(value.logic_levels) &&
    isNonNegativeInteger(value.buffer_count) &&
    isFiniteNumber(value.cell_delay_ns) &&
    isFiniteNumber(value.net_delay_ns) &&
    isFiniteNumber(value.total_data_delay_ns) &&
    isNullableFinite(value.cell_delay_pct) &&
    isNullableFinite(value.net_delay_pct) &&
    typeof value.is_io_path === 'boolean' &&
    BOTTLENECK_CLASSES.includes(value.bottleneck_class as QorReportBottleneckClass)
  )
}

function isStageTrajectoryPoint(value: unknown): value is QorReportStageTrajectoryPoint {
  if (!isRecord(value)) return false
  return (
    typeof value.step === 'string' &&
    (value.cell_count === null || isNonNegativeInteger(value.cell_count)) &&
    isNullableFinite(value.cell_growth_vs_synth) &&
    isNullableFinite(value.std_ut) &&
    isNullableFinite(value.setup_wns_ns) &&
    isNullableFinite(value.hold_wns_ns) &&
    isNullableFinite(value.congestion_severity)
  )
}

function isStageTrajectory(value: unknown): value is QorReportStageTrajectory {
  if (!isRecord(value)) return false
  return (
    Array.isArray(value.points) &&
    value.points.every(isStageTrajectoryPoint) &&
    isNullableFinite(value.final_cell_growth) &&
    (value.sharpest_growth_step === null ||
      typeof value.sharpest_growth_step === 'string') &&
    isNullableFinite(value.sharpest_growth_delta)
  )
}

function isPreRouteEarlyWarning(value: unknown): value is QorReportPreRouteEarlyWarning {
  if (!isRecord(value)) return false
  return (
    typeof value.triggered === 'boolean' &&
    (value.automatic_stop === undefined || value.automatic_stop === false) &&
    EARLY_WARNING_SEVERITIES.includes(value.severity as QorReportEarlyWarningSeverity) &&
    isStringArray(value.reasons) &&
    isFiniteNumber(value.std_ut_guard) &&
    isFiniteNumber(value.congestion_limit) &&
    isFiniteNumber(value.setup_wns_period_ratio_guard) &&
    (value.recommended_action === null || typeof value.recommended_action === 'string') &&
    (value.rerun_from_step === null || typeof value.rerun_from_step === 'string')
  )
}

function isPrescription(value: unknown): value is QorReportPrescription {
  if (!isRecord(value)) return false
  return (
    isNonNegativeInteger(value.priority_rank) &&
    isPriorityTier(value.priority_tier) &&
    typeof value.root_cause_code === 'string' &&
    typeof value.title === 'string' &&
    typeof value.summary === 'string' &&
    (value.rerun_from_step === null || typeof value.rerun_from_step === 'string') &&
    (value.recommended_recipe === null || typeof value.recommended_recipe === 'string') &&
    isParamPatch(value.param_patch) &&
    (value.cli_command === null || typeof value.cli_command === 'string') &&
    (value.expected_impact === null || typeof value.expected_impact === 'string') &&
    isStringArray(value.guardrails) &&
    (value.escalation === null || typeof value.escalation === 'string') &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(value.confidence as string)
  )
}

/**
 * Parse and structurally validate report text. Returns null for missing,
 * malformed, or foreign-version payloads — callers treat null as "no
 * report" and must not fabricate a score.
 */
export function parseQorReport(text: string | null | undefined): QorReportV3 | null {
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (
    parsed.schema_version !== 3 ||
    !SUPPORTED_QOR_SCORING_ENGINES.includes(parsed.scoring_engine as QorScoringEngine)
  )
    return null
  if (
    typeof parsed.design !== 'string' ||
    typeof parsed.workspace !== 'string' ||
    typeof parsed.timestamp !== 'string' ||
    typeof parsed.profile !== 'string' ||
    !isNullableFinite(parsed.tclk_ns)
  )
    return null
  if (!isRecord(parsed.feasibility) || !isRecord(parsed.evidence)) return null
  if (!isRecord(parsed.qor_record) || !isScalarSummary(parsed.scalar_summary)) return null
  for (const key of QPHYS_KEYS) {
    if (!isDimension(parsed.qor_record[key]) || parsed.qor_record[key].key !== key)
      return null
  }
  if (
    !FEASIBILITY_STATUSES.includes(
      parsed.feasibility.status as QorReportFeasibilityStatus,
    ) ||
    (parsed.feasibility.verdict !== undefined &&
      !FEASIBILITY_VERDICTS.includes(
        parsed.feasibility.verdict as QorReportFeasibilityVerdict,
      )) ||
    (parsed.feasibility.failure_domain !== undefined &&
      !FAILURE_DOMAINS.includes(
        parsed.feasibility.failure_domain as QorReportFailureDomain,
      )) ||
    (parsed.feasibility.closure_gap !== undefined &&
      parsed.feasibility.closure_gap !== null &&
      typeof parsed.feasibility.closure_gap !== 'string') ||
    !Array.isArray(parsed.feasibility.gates) ||
    !parsed.feasibility.gates.every(isGate) ||
    !['HIGH', 'MODERATE', 'LIMITED', 'INSUFFICIENT', 'NOT_VERIFIED'].includes(
      parsed.evidence.state as string,
    )
  ) {
    return null
  }
  if (
    !isNullableFinite(parsed.evidence.index) ||
    !isNullableFinite(parsed.evidence.integrity) ||
    !isNullableFinite(parsed.evidence.coverage) ||
    !isNullableFinite(parsed.evidence.consistency) ||
    (parsed.calibration_preset !== undefined &&
      (typeof parsed.calibration_preset !== 'string' ||
        !parsed.calibration_preset.trim())) ||
    (parsed.interim_summary != null && !isScalarSummary(parsed.interim_summary)) ||
    (parsed.quality_potential_summary != null &&
      !isScalarSummary(parsed.quality_potential_summary)) ||
    (parsed.priors_source != null && !isPriorsSource(parsed.priors_source)) ||
    (parsed.supplementary_features !== undefined &&
      (!Array.isArray(parsed.supplementary_features) ||
        !parsed.supplementary_features.every(isFeature))) ||
    !Array.isArray(parsed.diagnoses) ||
    !parsed.diagnoses.every(isDiagnosis) ||
    (parsed.prescriptions !== undefined &&
      (!Array.isArray(parsed.prescriptions) ||
        !parsed.prescriptions.every(isPrescription))) ||
    (parsed.critical_path_anatomy != null &&
      !isCriticalPathAnatomy(parsed.critical_path_anatomy)) ||
    (parsed.stage_trajectory != null && !isStageTrajectory(parsed.stage_trajectory)) ||
    (parsed.pre_route_early_warning != null &&
      !isPreRouteEarlyWarning(parsed.pre_route_early_warning))
  ) {
    return null
  }
  if (!isRecord(parsed.inflation) || !isRecord(parsed.flow_steps)) return null
  if (parsed.power !== undefined && !isPowerObservation(parsed.power)) return null
  if (
    !isNullableFinite(parsed.inflation.i_place) ||
    !isNullableFinite(parsed.inflation.i_route) ||
    !isNullableFinite(parsed.inflation.i_total) ||
    !isNullableFinite(parsed.inflation.congestion_severity) ||
    !['EXACT_COMPATIBLE', 'MAPPED_COMPATIBLE', 'INCOMPATIBLE'].includes(
      parsed.inflation.compatibility_status as string,
    ) ||
    !Object.values(parsed.flow_steps).every((value) => typeof value === 'string') ||
    !isStringArray(parsed.config_warnings)
  )
    return null
  return parsed as unknown as QorReportV3
}
