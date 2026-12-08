import type {
  QorMetricCategory,
  QorPolarity,
  QorStepMetricInput,
  ProjectQorMetricRecord,
  ProjectQorCornerContext,
  ProjectQorMetricRating,
} from './qorAnalysisTypes'
import {
  parseJsonObject,
  isRecord,
  flexibleNumber,
  stringValue,
  relativeFeatureSourcePath,
} from './qorArtifactValues'
import {
  flowStepRegistry,
  type ProjectManifestFlowStep as FlowStep,
} from '@ecos-studio/shared'

type QorMetricConfidence = ProjectQorMetricRecord['confidence']
type QorMetricProjectRole = ProjectQorMetricRecord['projectRole']
type QorMetricStepRole = ProjectQorMetricRecord['stepRole']

// ECC's SCORED_STEP_VALUES consumes exactly these canonical steps. Filler is
// emitted as a trend metric by ECC but is not a scoring input; Timing Opt and
// Power Analysis publish QoR reports without contributing a score.
export const PROJECT_QOR_SCORED_STEPS: FlowStep[] = flowStepRegistry
  .filter((step) => step.qorScored)
  .map((step) => step.id)

export const QOR_FLOW_STEPS = PROJECT_QOR_SCORED_STEPS

const QOR_METRIC_CATEGORIES: QorMetricCategory[] = [
  'timing',
  'power_integrity',
  'routability_physical',
  'area_cost',
  'clock_robustness_dfm',
  'runtime',
]

const QOR_POLARITIES: QorPolarity[] = [
  'higher_is_better',
  'lower_is_better',
  'target_range',
  'trend_only',
]

const QOR_CONFIDENCES: QorMetricConfidence[] = ['high', 'medium', 'low']
const QOR_PROJECT_ROLES: QorMetricProjectRole[] = ['final', 'trend', 'gate', 'none']
const QOR_STEP_ROLES: QorMetricStepRole[] = ['primary', 'secondary', 'detail', 'hidden']

export function normalizeQorMetrics(input: QorStepMetricInput): ProjectQorMetricRecord[] {
  const record = parseJsonObject(input.text)
  if (record?.schema_version !== 3 || !Array.isArray(record.metrics)) return []

  return normalizeQorMetricRecords(input, record.metrics)
}

export function normalizeQorMetricRecords(
  input: Omit<QorStepMetricInput, 'text'>,
  metrics: unknown[],
): ProjectQorMetricRecord[] {
  return metrics.flatMap((rawMetric) => {
    if (!rawMetric || typeof rawMetric !== 'object' || Array.isArray(rawMetric)) {
      return []
    }

    const metric = rawMetric as Record<string, unknown>
    const metricName = stringValue(metric.id)
    const value = flexibleNumber(metric.value)
    const dimension = qorMetricCategoryValue(metric.category)
    const polarity = qorPolarityValue(metric.direction)
    const scope = stringValue(metric.scope)
    const projectRole = qorProjectRoleValue(metric.project_role)
    const stepRole = qorStepRoleValue(metric.step_role)
    const analysisGroup = stringValue(metric.analysis_group)
    const source = isRecord(metric.source) ? metric.source : null
    const sourceFile = relativeFeatureSourcePath(source)
    const corner = metric.corner === null ? null : stringValue(metric.corner)
    const cornerContext = qorCornerContextValue(metric.corner_context)
    if (
      !metricName ||
      value === null ||
      !dimension ||
      !polarity ||
      !scope ||
      !projectRole ||
      !stepRole ||
      !analysisGroup ||
      !sourceFile ||
      (metric.corner !== null && corner === null)
    ) {
      return []
    }

    const unit = stringValue(metric.unit)
    const rating = qorMetricRatingValue(metric.rating)
    if (!rating) return []

    return [
      {
        workspaceId: input.workspaceId,
        workspaceKey: input.workspaceKey,
        step: input.step,
        metricName,
        displayName:
          stringValue(metric.display_name) ?? displayNameFromMetricName(metricName),
        value,
        unit: unit || undefined,
        dimension,
        polarity,
        scope,
        corner,
        cornerContext,
        analysisGroup,
        rating,
        projectRole,
        stepRole,
        sourceFile,
        confidence: qorConfidenceValue(metric.confidence),
        verdict: metricVerdict(metricName, value),
      },
    ]
  })
}

function metricVerdict(
  metricName: string,
  value: number,
): NonNullable<ProjectQorMetricRecord['verdict']> {
  if (
    metricName.includes('drc') ||
    metricName.includes('lvs') ||
    metricName.includes('violation') ||
    metricName.includes('missing_corner') ||
    metricName.includes('parse_failure')
  ) {
    return value === 0 ? 'pass' : value <= 3 ? 'warning' : 'fail'
  }
  if (metricName.includes('wns') || metricName.includes('tns')) {
    return value >= 0 ? 'pass' : 'fail'
  }
  return 'pass'
}

function qorMetricRatingValue(value: unknown): ProjectQorMetricRating | null {
  if (
    isRecord(value) &&
    typeof value.gate === 'boolean' &&
    typeof value.score === 'boolean' &&
    typeof value.trend === 'boolean'
  ) {
    return { gate: value.gate, score: value.score, trend: value.trend }
  }
  return null
}

export function qorCornerContextValue(value: unknown): ProjectQorCornerContext | null {
  if (!isRecord(value)) return null
  const voltageV = flexibleNumber(value.voltage_v)
  const temperatureC = flexibleNumber(value.temperature_c)
  return {
    configuredRole: stringValue(value.configured_role),
    processCorner: stringValue(value.process_corner),
    voltageV,
    temperatureC,
    rcCorner: stringValue(value.rc_corner),
    label: stringValue(value.label),
  }
}

function qorMetricCategoryValue(value: unknown): QorMetricCategory | null {
  const category = stringValue(value)
  if (!category) return null
  return QOR_METRIC_CATEGORIES.includes(category as QorMetricCategory)
    ? (category as QorMetricCategory)
    : null
}

function qorPolarityValue(value: unknown): QorPolarity | null {
  const polarity = stringValue(value)
  if (!polarity) return null
  return QOR_POLARITIES.includes(polarity as QorPolarity)
    ? (polarity as QorPolarity)
    : null
}

function qorConfidenceValue(value: unknown): QorMetricConfidence {
  const confidence = stringValue(value)
  return QOR_CONFIDENCES.includes(confidence as QorMetricConfidence)
    ? (confidence as QorMetricConfidence)
    : 'high'
}

function qorProjectRoleValue(value: unknown): QorMetricProjectRole | null {
  const role = stringValue(value)
  return QOR_PROJECT_ROLES.includes(role as QorMetricProjectRole)
    ? (role as QorMetricProjectRole)
    : null
}

function qorStepRoleValue(value: unknown): QorMetricStepRole | null {
  const role = stringValue(value)
  return QOR_STEP_ROLES.includes(role as QorMetricStepRole)
    ? (role as QorMetricStepRole)
    : null
}

function displayNameFromMetricName(metricName: string): string {
  return metricName
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}
