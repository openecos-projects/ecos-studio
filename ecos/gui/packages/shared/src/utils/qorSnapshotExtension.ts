import type {
  EccQorSnapshotCriticalPathAnatomy,
  EccQorSnapshotExtension,
  EccQorSnapshotPreRouteEarlyWarning,
  EccQorSnapshotPrescription,
  EccQorSnapshotPriorsSource,
  EccQorSnapshotStageTrajectory,
} from '../contracts/eccRuntime.ts'
import {
  SUPPORTED_QOR_SCORING_ENGINES,
  type QorReport,
  type QorReportParamPatch,
  type QorScoringEngine,
} from '../contracts/qorReport.ts'

const SCALAR_STATUSES = ['GREEN', 'YELLOW', 'ORANGE', 'RED', 'FAIL', 'NOT_RATED']
const FEASIBILITY_STATUSES = ['PASS', 'PHYSICAL_FAIL', 'NOT_VERIFIED', 'UNKNOWN']
const FEASIBILITY_VERDICTS = [
  'PASS',
  'TIMING_FAIL',
  'PHYSICAL_FAIL',
  'NOT_VERIFIED',
  'UNKNOWN',
]
const FAILURE_DOMAINS = [
  'none',
  'timing_only',
  'physical_only',
  'physical_and_timing',
  'artifacts_only',
]
const PRIORS_MATCH_LEVELS = ['exact', 'compatible', 'mismatched', 'builtin']
const POWER_ADVISORY_BANDS = ['LOW', 'TYPICAL', 'ELEVATED', 'HIGH', 'UNKNOWN']
const POWER_REFERENCE_KINDS = ['user_budget', 'user_baseline', 'pdk_normalized', 'none']
const BOTTLENECK_CLASSES = [
  'logic_dominated',
  'interconnect_dominated',
  'balanced',
  'io_constrained',
]
const EARLY_WARNING_SEVERITIES = ['NONE', 'WATCH', 'PRUNE']

const MAX_TEXT = 512
const MAX_PRESCRIPTIONS = 32
const MAX_TRAJECTORY_POINTS = 64
const MAX_EARLY_WARNING_REASONS = 32
const MAX_GUARDRAILS = 16
const MAX_PARAM_PATCH_ENTRIES = 32

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function validQorSnapshotExtension(
  value: unknown,
): value is EccQorSnapshotExtension {
  if (!record(value)) return false
  const status = value.status
  const baseKeys = [
    'schemaVersion',
    'scoringEngine',
    'status',
    'score',
    'scalarStatus',
    'profile',
    'qphys',
    'feasibility',
    'evidence',
    'diagnoses',
    'inflation',
    'power',
    'artifactIds',
  ]
  const required = status === 'unavailable' ? [...baseKeys, 'reason'] : baseKeys
  const allowed =
    status === 'available'
      ? [
          ...required,
          'interimScore',
          'interimStatus',
          'qualityPotentialScore',
          'qualityPotentialStatus',
          'calibrationPreset',
          'priorsSource',
          'criticalPathAnatomy',
          'stageTrajectory',
          'preRouteEarlyWarning',
          'prescriptions',
        ]
      : required
  const keys = Object.keys(value)
  if (
    !required.every((key) => keys.includes(key)) ||
    !keys.every((key) => allowed.includes(key)) ||
    value.schemaVersion !== 1 ||
    !SUPPORTED_QOR_SCORING_ENGINES.includes(value.scoringEngine as QorScoringEngine) ||
    (status !== 'available' && status !== 'unavailable') ||
    !boundedNumber(value.score, 0, 100, true) ||
    !boundedText(value.scalarStatus, SCALAR_STATUSES) ||
    (value.interimScore !== undefined &&
      !boundedNumber(value.interimScore, 0, 100, true)) ||
    (value.interimStatus !== undefined &&
      !boundedText(value.interimStatus, SCALAR_STATUSES)) ||
    (value.qualityPotentialScore !== undefined &&
      !boundedNumber(value.qualityPotentialScore, 0, 100, true)) ||
    (value.qualityPotentialStatus !== undefined &&
      !boundedText(value.qualityPotentialStatus, SCALAR_STATUSES)) ||
    (value.calibrationPreset !== undefined && !boundedText(value.calibrationPreset)) ||
    (value.priorsSource !== undefined &&
      value.priorsSource !== null &&
      !validQorPriorsSource(value.priorsSource)) ||
    (value.criticalPathAnatomy !== undefined &&
      value.criticalPathAnatomy !== null &&
      !validQorCriticalPathAnatomy(value.criticalPathAnatomy)) ||
    (value.stageTrajectory !== undefined &&
      value.stageTrajectory !== null &&
      !validQorStageTrajectory(value.stageTrajectory)) ||
    (value.preRouteEarlyWarning !== undefined &&
      value.preRouteEarlyWarning !== null &&
      !validQorPreRouteEarlyWarning(value.preRouteEarlyWarning)) ||
    (value.prescriptions !== undefined &&
      (!Array.isArray(value.prescriptions) ||
        value.prescriptions.length > MAX_PRESCRIPTIONS ||
        !value.prescriptions.every(validQorPrescription))) ||
    !boundedText(value.profile, [
      'balanced',
      'timing_critical',
      'low_power',
      'area_optimized',
    ]) ||
    !validQorDimensions(value.qphys) ||
    !validQorFeasibility(value.feasibility) ||
    !validQorEvidence(value.evidence) ||
    !Array.isArray(value.diagnoses) ||
    value.diagnoses.length > 64 ||
    !value.diagnoses.every(validQorDiagnosis) ||
    !validQorInflation(value.inflation) ||
    !validQorPower(value.power) ||
    !Array.isArray(value.artifactIds) ||
    value.artifactIds.length > 512 ||
    !value.artifactIds.every((id) => boundedText(id))
  ) {
    return false
  }
  return status !== 'unavailable' || boundedText(value.reason)
}

function validQorDimensions(value: unknown): boolean {
  if (!record(value)) return false
  const keys = ['timing', 'interconnect', 'area', 'power', 'robustness']
  if (!Object.keys(value).every((key) => keys.includes(key))) return false
  return Object.values(value).every((dimension) => {
    if (!record(dimension)) return false
    return (
      exactKeys(dimension, ['value', 'state', 'featureIds']) &&
      boundedNumber(dimension.value, 0, 100, true) &&
      ['PASS', 'FAIL', 'WATCH', 'OVER_PROVISIONED', 'OPPORTUNITY', 'UNKNOWN'].includes(
        String(dimension.state),
      ) &&
      Array.isArray(dimension.featureIds) &&
      dimension.featureIds.length <= 32 &&
      dimension.featureIds.every((id) => boundedText(id))
    )
  })
}

function validQorFeasibility(value: unknown): boolean {
  if (
    !record(value) ||
    !hasAllowedKeys(
      value,
      ['status', 'gates'],
      ['verdict', 'failureDomain', 'closureGap'],
    ) ||
    !FEASIBILITY_STATUSES.includes(String(value.status)) ||
    (value.verdict !== undefined && !boundedText(value.verdict, FEASIBILITY_VERDICTS)) ||
    (value.failureDomain !== undefined &&
      !boundedText(value.failureDomain, FAILURE_DOMAINS)) ||
    (value.closureGap !== undefined &&
      value.closureGap !== null &&
      !boundedText(value.closureGap))
  ) {
    return false
  }
  return (
    Array.isArray(value.gates) &&
    value.gates.length <= 32 &&
    value.gates.every((gate) => {
      if (!record(gate)) return false
      return (
        exactKeys(gate, [
          'id',
          'stage',
          'state',
          'blocksTapeout',
          'metrics',
          'availability',
        ]) &&
        boundedText(gate.id) &&
        boundedText(gate.stage) &&
        ['passed', 'failed', 'unavailable'].includes(String(gate.state)) &&
        typeof gate.blocksTapeout === 'boolean' &&
        Array.isArray(gate.metrics) &&
        gate.metrics.length <= 32 &&
        gate.metrics.every((metric) => boundedText(metric)) &&
        (gate.availability === null || boundedText(gate.availability))
      )
    })
  )
}

function validQorEvidence(value: unknown): boolean {
  if (
    !record(value) ||
    !exactKeys(value, ['index', 'state', 'integrity', 'coverage', 'consistency']) ||
    !['HIGH', 'MODERATE', 'LIMITED', 'INSUFFICIENT', 'NOT_VERIFIED'].includes(
      String(value.state),
    )
  ) {
    return false
  }
  return (
    boundedNumber(value.index, 0, 100, true) &&
    boundedNumber(value.integrity, 0, 1, true) &&
    boundedNumber(value.coverage, 0, 1, true) &&
    boundedNumber(value.consistency, 0, 1, true)
  )
}

function validQorDiagnosis(value: unknown): boolean {
  if (!record(value)) return false
  return (
    hasAllowedKeys(
      value,
      [
        'diagnosisId',
        'state',
        'severity',
        'confidence',
        'triggerFeatures',
        'affectedDimensions',
        'interventions',
        'interventionConfidence',
        'validationRequired',
      ],
      ['priorityTier', 'rootCauseCode'],
    ) &&
    boundedText(value.diagnosisId) &&
    boundedText(value.state) &&
    boundedNumber(value.severity, 0, 1, false) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(String(value.confidence)) &&
    Array.isArray(value.triggerFeatures) &&
    value.triggerFeatures.length <= 32 &&
    value.triggerFeatures.every((item) => boundedText(item)) &&
    Array.isArray(value.affectedDimensions) &&
    value.affectedDimensions.length <= 16 &&
    value.affectedDimensions.every((item) => boundedText(item)) &&
    Array.isArray(value.interventions) &&
    value.interventions.length <= 4 &&
    value.interventions.every(validQorIntervention) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(String(value.interventionConfidence)) &&
    (value.validationRequired === null || boundedText(value.validationRequired)) &&
    (value.priorityTier === undefined ||
      value.priorityTier === null ||
      (Number.isInteger(value.priorityTier) &&
        (value.priorityTier as number) >= 0 &&
        (value.priorityTier as number) <= 6)) &&
    (value.rootCauseCode === undefined ||
      value.rootCauseCode === null ||
      boundedText(value.rootCauseCode))
  )
}

function validQorIntervention(value: unknown): boolean {
  if (!record(value)) return false
  return (
    hasAllowedKeys(
      value,
      ['hypothesis', 'tier', 'confidence', 'parameterKnob', 'validationProcedure'],
      ['rerunFromStep', 'paramPatch'],
    ) &&
    boundedText(value.hypothesis) &&
    ['TIER_1_FEASIBILITY', 'TIER_2_BOTTLENECK', 'TIER_3_OPPORTUNITY'].includes(
      String(value.tier),
    ) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(String(value.confidence)) &&
    (value.parameterKnob === null || boundedText(value.parameterKnob)) &&
    (value.validationProcedure === null || boundedText(value.validationProcedure)) &&
    (value.rerunFromStep === undefined ||
      value.rerunFromStep === null ||
      boundedText(value.rerunFromStep)) &&
    (value.paramPatch === undefined ||
      value.paramPatch === null ||
      validParamPatch(value.paramPatch))
  )
}

function validQorInflation(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, [
      'iPlace',
      'iRoute',
      'iTotal',
      'congestionSeverity',
      'compatibilityStatus',
    ]) &&
    boundedNumber(value.iPlace, 0, null, true) &&
    boundedNumber(value.iRoute, 0, null, true) &&
    boundedNumber(value.iTotal, 0, null, true) &&
    boundedNumber(value.congestionSeverity, 0, null, true) &&
    ['EXACT_COMPATIBLE', 'MAPPED_COMPATIBLE', 'INCOMPATIBLE', 'UNAVAILABLE'].includes(
      String(value.compatibilityStatus),
    )
  )
}

function validQorPower(value: unknown): boolean {
  if (!record(value)) return false
  return (
    hasAllowedKeys(
      value,
      ['totalUw', 'budgetUw', 'sourceKind', 'corner'],
      ['normalizedUwPerMhzKgate', 'advisoryBand', 'referenceKind'],
    ) &&
    boundedNumber(value.totalUw, 0, null, true) &&
    boundedNumber(value.budgetUw, 0, null, true) &&
    (value.sourceKind === null ||
      value.sourceKind === 'signoff' ||
      value.sourceKind === 'synthesis') &&
    (value.corner === null || boundedText(value.corner)) &&
    (value.normalizedUwPerMhzKgate === undefined ||
      boundedNumber(value.normalizedUwPerMhzKgate, 0, null, true)) &&
    (value.advisoryBand === undefined ||
      boundedText(value.advisoryBand, POWER_ADVISORY_BANDS)) &&
    (value.referenceKind === undefined ||
      boundedText(value.referenceKind, POWER_REFERENCE_KINDS))
  )
}

function validQorPriorsSource(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, ['releaseId', 'matchLevel', 'active']) &&
    (value.releaseId === null || boundedText(value.releaseId)) &&
    boundedText(value.matchLevel, PRIORS_MATCH_LEVELS) &&
    typeof value.active === 'boolean'
  )
}

function validQorCriticalPathAnatomy(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, [
      'analysisType',
      'worstCorner',
      'slackNs',
      'arrivalNs',
      'requiredNs',
      'startPoint',
      'endPoint',
      'logicLevels',
      'bufferCount',
      'cellDelayNs',
      'netDelayNs',
      'totalDataDelayNs',
      'cellDelayPct',
      'netDelayPct',
      'isIoPath',
      'bottleneckClass',
    ]) &&
    boundedText(value.analysisType) &&
    (value.worstCorner === null || boundedText(value.worstCorner)) &&
    boundedNumber(value.slackNs, null, null, true) &&
    boundedNumber(value.arrivalNs, null, null, true) &&
    boundedNumber(value.requiredNs, null, null, true) &&
    typeof value.startPoint === 'string' &&
    value.startPoint.length <= MAX_TEXT &&
    typeof value.endPoint === 'string' &&
    value.endPoint.length <= MAX_TEXT &&
    Number.isInteger(value.logicLevels) &&
    (value.logicLevels as number) >= 0 &&
    Number.isInteger(value.bufferCount) &&
    (value.bufferCount as number) >= 0 &&
    boundedNumber(value.cellDelayNs, null, null, false) &&
    boundedNumber(value.netDelayNs, null, null, false) &&
    boundedNumber(value.totalDataDelayNs, null, null, false) &&
    boundedNumber(value.cellDelayPct, null, null, true) &&
    boundedNumber(value.netDelayPct, null, null, true) &&
    typeof value.isIoPath === 'boolean' &&
    boundedText(value.bottleneckClass, BOTTLENECK_CLASSES)
  )
}

function validQorStageTrajectory(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, [
      'points',
      'finalCellGrowth',
      'sharpestGrowthStep',
      'sharpestGrowthDelta',
    ]) &&
    Array.isArray(value.points) &&
    value.points.length <= MAX_TRAJECTORY_POINTS &&
    value.points.every((point) => {
      if (!record(point)) return false
      return (
        exactKeys(point, [
          'step',
          'cellCount',
          'cellGrowthVsSynth',
          'stdUt',
          'setupWnsNs',
          'holdWnsNs',
          'congestionSeverity',
        ]) &&
        boundedText(point.step) &&
        (point.cellCount === null ||
          (Number.isInteger(point.cellCount) && (point.cellCount as number) >= 0)) &&
        boundedNumber(point.cellGrowthVsSynth, null, null, true) &&
        boundedNumber(point.stdUt, null, null, true) &&
        boundedNumber(point.setupWnsNs, null, null, true) &&
        boundedNumber(point.holdWnsNs, null, null, true) &&
        boundedNumber(point.congestionSeverity, null, null, true)
      )
    }) &&
    boundedNumber(value.finalCellGrowth, null, null, true) &&
    (value.sharpestGrowthStep === null || boundedText(value.sharpestGrowthStep)) &&
    boundedNumber(value.sharpestGrowthDelta, null, null, true)
  )
}

function validQorPreRouteEarlyWarning(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, [
      'triggered',
      'severity',
      'reasons',
      'stdUtGuard',
      'congestionLimit',
      'setupWnsPeriodRatioGuard',
      'recommendedAction',
      'rerunFromStep',
    ]) &&
    typeof value.triggered === 'boolean' &&
    boundedText(value.severity, EARLY_WARNING_SEVERITIES) &&
    Array.isArray(value.reasons) &&
    value.reasons.length <= MAX_EARLY_WARNING_REASONS &&
    value.reasons.every((item) => boundedText(item)) &&
    boundedNumber(value.stdUtGuard, null, null, false) &&
    boundedNumber(value.congestionLimit, null, null, false) &&
    boundedNumber(value.setupWnsPeriodRatioGuard, null, null, false) &&
    (value.recommendedAction === null || boundedText(value.recommendedAction)) &&
    (value.rerunFromStep === null || boundedText(value.rerunFromStep))
  )
}

function validQorPrescription(value: unknown): boolean {
  if (!record(value)) return false
  return (
    exactKeys(value, [
      'priorityRank',
      'priorityTier',
      'rootCauseCode',
      'title',
      'summary',
      'rerunFromStep',
      'recommendedRecipe',
      'paramPatch',
      'expectedImpact',
      'guardrails',
      'escalation',
      'confidence',
    ]) &&
    Number.isInteger(value.priorityRank) &&
    (value.priorityRank as number) >= 0 &&
    Number.isInteger(value.priorityTier) &&
    (value.priorityTier as number) >= 0 &&
    (value.priorityTier as number) <= 6 &&
    boundedText(value.rootCauseCode) &&
    boundedText(value.title) &&
    boundedText(value.summary) &&
    (value.rerunFromStep === null || boundedText(value.rerunFromStep)) &&
    (value.recommendedRecipe === null || boundedText(value.recommendedRecipe)) &&
    validParamPatch(value.paramPatch) &&
    (value.expectedImpact === null || boundedText(value.expectedImpact)) &&
    Array.isArray(value.guardrails) &&
    value.guardrails.length <= MAX_GUARDRAILS &&
    value.guardrails.every((item) => boundedText(item)) &&
    (value.escalation === null || boundedText(value.escalation)) &&
    ['HIGH', 'MEDIUM', 'LOW'].includes(String(value.confidence))
  )
}

function validParamPatch(value: unknown): value is QorReportParamPatch {
  if (!record(value)) return false
  const entries = Object.entries(value)
  if (entries.length > MAX_PARAM_PATCH_ENTRIES) return false
  return entries.every(
    ([key, item]) =>
      boundedText(key) &&
      (typeof item === 'boolean' ||
        (typeof item === 'number' && Number.isFinite(item)) ||
        (typeof item === 'string' && item.length <= MAX_TEXT) ||
        (Array.isArray(item) &&
          item.length <= 16 &&
          item.every((entry) => typeof entry === 'string' && entry.length <= MAX_TEXT))),
  )
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => actual.includes(key))
}

function hasAllowedKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const actual = Object.keys(value)
  return (
    required.every((key) => actual.includes(key)) &&
    actual.every((key) => required.includes(key) || optional.includes(key))
  )
}

function boundedText(value: unknown, values?: readonly string[]): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TEXT &&
    (values === undefined || values.includes(value))
  )
}

function boundedNumber(
  value: unknown,
  low: number | null,
  high: number | null,
  nullable: boolean,
): value is number | null {
  if (value === null) return nullable
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (low === null || value >= low) &&
    (high === null || value <= high)
  )
}

function clipText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, MAX_TEXT) : null
}

function clipPatch(patch: QorReportParamPatch | null | undefined): QorReportParamPatch {
  if (!patch) return {}
  const entries: Array<[string, QorReportParamPatch[string]]> = []
  for (const [key, value] of Object.entries(patch).slice(0, MAX_PARAM_PATCH_ENTRIES)) {
    const cleanKey = clipText(key)
    if (!cleanKey) continue
    if (typeof value === 'string') {
      entries.push([cleanKey, value.slice(0, MAX_TEXT)])
    } else if (Array.isArray(value)) {
      entries.push([cleanKey, value.slice(0, 16).map((item) => item.slice(0, MAX_TEXT))])
    } else {
      entries.push([cleanKey, value])
    }
  }
  return Object.fromEntries(entries)
}

/**
 * Project additive ECC-QoR V5 report fields onto an already validated
 * bounded, path-free `EccQorSnapshotExtension` without overwriting fields
 * already emitted by the snapshot producer.
 */
export function enrichQorSnapshotExtensionWithReport(
  extension: EccQorSnapshotExtension,
  report: QorReport,
): EccQorSnapshotExtension {
  if (extension.status !== 'available') return extension

  const feasibilityAligned = report.feasibility.status === extension.feasibility.status
  const feasibility: EccQorSnapshotExtension['feasibility'] = {
    ...extension.feasibility,
    ...(feasibilityAligned &&
    extension.feasibility.verdict === undefined &&
    report.feasibility.verdict !== undefined
      ? { verdict: report.feasibility.verdict }
      : {}),
    ...(feasibilityAligned &&
    extension.feasibility.failureDomain === undefined &&
    report.feasibility.failure_domain !== undefined
      ? { failureDomain: report.feasibility.failure_domain }
      : {}),
    ...(feasibilityAligned &&
    extension.feasibility.closureGap === undefined &&
    report.feasibility.closure_gap !== undefined
      ? { closureGap: clipText(report.feasibility.closure_gap) }
      : {}),
  }

  const power: EccQorSnapshotExtension['power'] = {
    ...extension.power,
    ...(extension.power.normalizedUwPerMhzKgate === undefined &&
    report.power?.normalized_uw_per_mhz_kgate !== undefined
      ? { normalizedUwPerMhzKgate: report.power.normalized_uw_per_mhz_kgate }
      : {}),
    ...(extension.power.advisoryBand === undefined &&
    report.power?.advisory_band !== undefined
      ? { advisoryBand: report.power.advisory_band }
      : {}),
    ...(extension.power.referenceKind === undefined &&
    report.power?.reference_kind !== undefined
      ? { referenceKind: report.power.reference_kind }
      : {}),
  }

  const reportDiagnosesById = new Map(
    report.diagnoses.map((diagnosis) => [diagnosis.diagnosis_id, diagnosis]),
  )
  const diagnoses = extension.diagnoses.map((diagnosis) => {
    const matched = reportDiagnosesById.get(diagnosis.diagnosisId)
    if (!matched) return diagnosis
    return {
      ...diagnosis,
      ...(diagnosis.priorityTier === undefined && matched.priority_tier !== undefined
        ? { priorityTier: matched.priority_tier }
        : {}),
      ...(diagnosis.rootCauseCode === undefined && matched.root_cause_code !== undefined
        ? { rootCauseCode: clipText(matched.root_cause_code) }
        : {}),
      interventions: diagnosis.interventions.map((intervention, index) => {
        const matchedIntervention =
          matched.interventions.find(
            (candidate) => candidate.hypothesis === intervention.hypothesis,
          ) ?? matched.interventions[index]
        if (!matchedIntervention) return intervention
        return {
          ...intervention,
          ...(intervention.rerunFromStep === undefined &&
          matchedIntervention.rerun_from_step !== undefined
            ? { rerunFromStep: clipText(matchedIntervention.rerun_from_step) }
            : {}),
          ...(intervention.paramPatch === undefined &&
          matchedIntervention.param_patch !== undefined
            ? {
                paramPatch:
                  matchedIntervention.param_patch === null
                    ? null
                    : clipPatch(matchedIntervention.param_patch),
              }
            : {}),
        }
      }),
    }
  })

  const priorsSource: EccQorSnapshotPriorsSource | null | undefined =
    extension.priorsSource !== undefined
      ? extension.priorsSource
      : report.priors_source === undefined
        ? undefined
        : report.priors_source === null
          ? null
          : {
              releaseId: clipText(report.priors_source.release_id),
              matchLevel: report.priors_source.match_level,
              active: report.priors_source.active,
            }

  const criticalPathAnatomy: EccQorSnapshotCriticalPathAnatomy | null | undefined =
    extension.criticalPathAnatomy !== undefined
      ? extension.criticalPathAnatomy
      : report.critical_path_anatomy === undefined
        ? undefined
        : report.critical_path_anatomy === null
          ? null
          : {
              analysisType:
                clipText(report.critical_path_anatomy.analysis_type) ?? 'setup',
              worstCorner: clipText(report.critical_path_anatomy.worst_corner),
              slackNs: report.critical_path_anatomy.slack_ns,
              arrivalNs: report.critical_path_anatomy.arrival_ns,
              requiredNs: report.critical_path_anatomy.required_ns,
              startPoint: report.critical_path_anatomy.start_point.slice(0, MAX_TEXT),
              endPoint: report.critical_path_anatomy.end_point.slice(0, MAX_TEXT),
              logicLevels: report.critical_path_anatomy.logic_levels,
              bufferCount: report.critical_path_anatomy.buffer_count,
              cellDelayNs: report.critical_path_anatomy.cell_delay_ns,
              netDelayNs: report.critical_path_anatomy.net_delay_ns,
              totalDataDelayNs: report.critical_path_anatomy.total_data_delay_ns,
              cellDelayPct: report.critical_path_anatomy.cell_delay_pct,
              netDelayPct: report.critical_path_anatomy.net_delay_pct,
              isIoPath: report.critical_path_anatomy.is_io_path,
              bottleneckClass: report.critical_path_anatomy.bottleneck_class,
            }

  const stageTrajectory: EccQorSnapshotStageTrajectory | null | undefined =
    extension.stageTrajectory !== undefined
      ? extension.stageTrajectory
      : report.stage_trajectory === undefined
        ? undefined
        : report.stage_trajectory === null
          ? null
          : {
              points: report.stage_trajectory.points
                .slice(0, MAX_TRAJECTORY_POINTS)
                .map((point) => ({
                  step: clipText(point.step) ?? point.step.slice(0, MAX_TEXT),
                  cellCount: point.cell_count,
                  cellGrowthVsSynth: point.cell_growth_vs_synth,
                  stdUt: point.std_ut,
                  setupWnsNs: point.setup_wns_ns,
                  holdWnsNs: point.hold_wns_ns,
                  congestionSeverity: point.congestion_severity,
                })),
              finalCellGrowth: report.stage_trajectory.final_cell_growth,
              sharpestGrowthStep: clipText(report.stage_trajectory.sharpest_growth_step),
              sharpestGrowthDelta: report.stage_trajectory.sharpest_growth_delta,
            }

  const preRouteEarlyWarning: EccQorSnapshotPreRouteEarlyWarning | null | undefined =
    extension.preRouteEarlyWarning !== undefined
      ? extension.preRouteEarlyWarning
      : report.pre_route_early_warning === undefined
        ? undefined
        : report.pre_route_early_warning === null
          ? null
          : {
              triggered: report.pre_route_early_warning.triggered,
              severity: report.pre_route_early_warning.severity,
              reasons: report.pre_route_early_warning.reasons
                .slice(0, MAX_EARLY_WARNING_REASONS)
                .flatMap((reason) => {
                  const text = clipText(reason)
                  return text ? [text] : []
                }),
              stdUtGuard: report.pre_route_early_warning.std_ut_guard,
              congestionLimit: report.pre_route_early_warning.congestion_limit,
              setupWnsPeriodRatioGuard:
                report.pre_route_early_warning.setup_wns_period_ratio_guard,
              recommendedAction: clipText(
                report.pre_route_early_warning.recommended_action,
              ),
              rerunFromStep: clipText(report.pre_route_early_warning.rerun_from_step),
            }

  const prescriptions: EccQorSnapshotPrescription[] | undefined =
    extension.prescriptions !== undefined
      ? extension.prescriptions
      : report.prescriptions === undefined
        ? undefined
        : report.prescriptions.slice(0, MAX_PRESCRIPTIONS).flatMap((item) => {
            const rootCauseCode = clipText(item.root_cause_code)
            const title = clipText(item.title)
            const summary = clipText(item.summary)
            if (!rootCauseCode || !title || !summary) return []
            return [
              {
                priorityRank: item.priority_rank,
                priorityTier: item.priority_tier,
                rootCauseCode,
                title,
                summary,
                rerunFromStep: clipText(item.rerun_from_step),
                recommendedRecipe: clipText(item.recommended_recipe),
                paramPatch: clipPatch(item.param_patch),
                expectedImpact: clipText(item.expected_impact),
                guardrails: item.guardrails.slice(0, MAX_GUARDRAILS).flatMap((entry) => {
                  const text = clipText(entry)
                  return text ? [text] : []
                }),
                escalation: clipText(item.escalation),
                confidence: item.confidence,
              },
            ]
          })

  const qualityPotentialScore =
    extension.qualityPotentialScore !== undefined
      ? extension.qualityPotentialScore
      : feasibilityAligned && report.quality_potential_summary !== undefined
        ? (report.quality_potential_summary?.score ?? null)
        : undefined
  const qualityPotentialStatus =
    extension.qualityPotentialStatus !== undefined
      ? extension.qualityPotentialStatus
      : feasibilityAligned && report.quality_potential_summary
        ? report.quality_potential_summary.status
        : undefined

  return {
    ...extension,
    ...(qualityPotentialScore !== undefined ? { qualityPotentialScore } : {}),
    ...(qualityPotentialStatus !== undefined ? { qualityPotentialStatus } : {}),
    ...(priorsSource !== undefined ? { priorsSource } : {}),
    feasibility,
    diagnoses,
    ...(prescriptions !== undefined ? { prescriptions } : {}),
    power,
    ...(criticalPathAnatomy !== undefined ? { criticalPathAnatomy } : {}),
    ...(stageTrajectory !== undefined ? { stageTrajectory } : {}),
    ...(preRouteEarlyWarning !== undefined ? { preRouteEarlyWarning } : {}),
  }
}
