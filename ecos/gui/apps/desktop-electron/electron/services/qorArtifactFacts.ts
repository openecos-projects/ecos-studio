import type {
  QorGateStatus,
  ProjectQorBlockingIssue,
  ProjectQorMissingMetric,
  ProjectQorHardGateFailure,
  ProjectQorFindingEvidence,
  ProjectQorHotspot,
  ProjectQorAnalysisIntegrityIssue,
  ProjectQorDetailDescriptor,
} from './qorAnalysisTypes'
import {
  uniqueStrings,
  parseJsonObject,
  isRecord,
  flexibleNumber,
  stringValue,
  relativeFeatureSourcePath,
  relativeQorEvidenceSource,
} from './qorArtifactValues'
import type { ProjectManifestFlowStep as FlowStep } from '@ecos-studio/shared'

export function hasCurrentQorMetricsText(text: string | null | undefined): boolean {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 3 || !Array.isArray(record.metrics)) return false
  const integrity = isRecord(record.integrity) ? record.integrity : null
  const status = stringValue(integrity?.status)
  return status === 'pass' || status === 'incomplete'
}

export function hasCurrentQorSummaryText(text: string | null | undefined): boolean {
  const record = parseJsonObject(text)
  return (
    record?.schema_version === 4 &&
    typeof record.analysis_status === 'string' &&
    typeof record.quality_status === 'string' &&
    Array.isArray(record.gates)
  )
}

export function qorSummaryStatus(text: string | null | undefined): QorGateStatus | null {
  const record = parseJsonObject(text)
  return qorGateStatusValue(record?.quality_status)
}

export function qorSummaryAnalysisStatus(
  text: string | null | undefined,
): 'valid' | 'incomplete' | null {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 4) return null
  return record.analysis_status === 'valid' || record.analysis_status === 'incomplete'
    ? record.analysis_status
    : null
}

export function qorGateStatusValue(value: unknown): QorGateStatus | null {
  const status = stringValue(value)
  return status === 'pass' ||
    status === 'blocked' ||
    status === 'incomplete' ||
    status === 'unavailable'
    ? status
    : null
}

export function hasCurrentQorHotspotText(text: string | null | undefined): boolean {
  const record = parseJsonObject(text)
  return record?.schema_version === 3 && Array.isArray(record.hotspots)
}

export function normalizeQorSummaryBlockingIssues(
  step: FlowStep,
  text: string | null | undefined,
): ProjectQorBlockingIssue[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 4 || !Array.isArray(record.gates)) {
    return []
  }

  return record.gates.flatMap((item) => {
    if (!isRecord(item) || item.state !== 'failed') return []
    const gateId = stringValue(item.id)
    if (!gateId) return []
    return [
      {
        step,
        metric: gateId,
        displayName: stringValue(item.title) ?? gateId,
        value: 'failed',
        reason: qorGateSummary(item),
        evidence: qorGateFindingEvidence(item),
      },
    ]
  })
}

export function normalizeQorSummaryMissingMetrics(
  step: FlowStep,
  text: string | null | undefined,
): ProjectQorMissingMetric[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 4 || !Array.isArray(record.missing_metrics)) {
    return []
  }

  const missingByMetric = new Map<string, ProjectQorMissingMetric>()
  for (const item of record.missing_metrics) {
    if (!isRecord(item)) continue
    const metricName = stringValue(item.metric_id)
    if (!metricName || missingByMetric.has(metricName)) continue
    missingByMetric.set(metricName, {
      step,
      metricName,
      reason: stringValue(item.reason) ?? 'The required metric is unavailable.',
      evidence: qorFindingEvidence(item.evidence),
    })
  }
  return [...missingByMetric.values()].sort((left, right) =>
    left.metricName.localeCompare(right.metricName),
  )
}

export function normalizeQorSummaryHardGateFailures(
  step: FlowStep,
  text: string | null | undefined,
): ProjectQorHardGateFailure[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 4 || !Array.isArray(record.gates)) return []

  const gatesById = new Map<string, ProjectQorHardGateFailure>()
  for (const item of record.gates) {
    if (!isRecord(item) || item.state === 'pass') continue
    const id = stringValue(item.id)
    const firstMetric =
      Array.isArray(item.metrics) && isRecord(item.metrics[0]) ? item.metrics[0] : null
    const metric = stringValue(firstMetric?.id)
    if (!id || !metric || gatesById.has(id)) continue
    gatesById.set(id, {
      step,
      id,
      kind: 'quality_gate',
      metric,
      threshold: qorSummaryIssueValue(firstMetric?.expected),
      actual: qorSummaryIssueValue(firstMetric?.actual),
      evidence: qorGateFindingEvidence(item),
    })
  }
  return [...gatesById.values()].sort((left, right) => left.id.localeCompare(right.id))
}

function qorGateSummary(gate: Record<string, unknown>): string {
  const metrics = Array.isArray(gate.metrics) ? gate.metrics : []
  const descriptions = metrics.flatMap((metric) => {
    if (!isRecord(metric)) return []
    const id = stringValue(metric.id)
    if (!id) return []
    return [
      `${id}=${String(metric.actual)} (required ${String(metric.operator)} ${String(metric.expected)})`,
    ]
  })
  return descriptions.join('; ') || 'QoR quality gate failed.'
}

function qorGateFindingEvidence(
  gate: Record<string, unknown>,
): ProjectQorFindingEvidence {
  const metrics = Array.isArray(gate.metrics) ? gate.metrics : []
  const metric = metrics.find(isRecord) ?? null
  const source = isRecord(metric?.source)
    ? metric.source
    : Array.isArray(gate.evidence)
      ? (gate.evidence.find(isRecord) ?? null)
      : null
  const location = relativeQorEvidenceSource(source)
  return {
    sourceFile: location?.path ?? null,
    sourceSelector: location?.selector ?? null,
    expectedOperator: stringValue(metric?.operator),
    expectedValue: qorSummaryIssueValue(metric?.expected),
    diagnosis: qorGateSummary(gate),
    availability: gate.state === 'unavailable' ? 'gate_unavailable' : null,
  }
}

function qorFindingEvidence(value: unknown): ProjectQorFindingEvidence {
  const evidence = isRecord(value) ? value : null
  const source = evidence && isRecord(evidence.source) ? evidence.source : null
  const expected = evidence && isRecord(evidence.expected) ? evidence.expected : null
  const location = relativeQorEvidenceSource(source)
  return {
    sourceFile: location?.path ?? null,
    sourceSelector: location?.selector ?? null,
    expectedOperator: stringValue(expected?.operator),
    expectedValue: qorSummaryIssueValue(expected?.value),
    diagnosis: stringValue(evidence?.diagnosis),
    availability: stringValue(evidence?.availability),
  }
}

export function normalizeQorAnalysisIntegrity(
  step: FlowStep,
  text: string | null | undefined,
): ProjectQorAnalysisIntegrityIssue[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 3 || !isRecord(record.integrity)) return []
  if (stringValue(record.integrity.status) !== 'incomplete') return []

  const invalidMetricSourceIds = uniqueStrings(
    Array.isArray(record.integrity.invalid_metric_source_ids)
      ? record.integrity.invalid_metric_source_ids.flatMap((value) => {
          const id = stringValue(value)
          return id ? [id] : []
        })
      : [],
  )
  const invalidDetailIds = uniqueStrings(
    Array.isArray(record.integrity.invalid_detail_ids)
      ? record.integrity.invalid_detail_ids.flatMap((value) => {
          const id = stringValue(value)
          return id ? [id] : []
        })
      : [],
  )
  if (invalidMetricSourceIds.length === 0 && invalidDetailIds.length === 0) return []

  return [{ step, invalidMetricSourceIds, invalidDetailIds }]
}

export function normalizeQorHotspots(
  step: FlowStep,
  text: string | null | undefined,
): ProjectQorHotspot[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 3 || !Array.isArray(record.hotspots)) {
    return []
  }

  return record.hotspots.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const hotspot = item as Record<string, unknown>
    const metric = stringValue(hotspot.metric_id)
    if (!metric) return []
    const sourceFile = relativeFeatureSourcePath(hotspot.source)
    if (!sourceFile) return []
    return [
      {
        step,
        kind: stringValue(hotspot.kind),
        severity: hotspotSeverity(hotspot.severity),
        metric,
        displayName: stringValue(hotspot.display_name) ?? metric,
        value: qorSummaryIssueValue(hotspot.value),
        sourceFile,
        description: stringValue(hotspot.description),
      },
    ]
  })
}

export function normalizeQorDetailDescriptors(
  text: string | null | undefined,
): ProjectQorDetailDescriptor[] {
  const record = parseJsonObject(text)
  if (record?.schema_version !== 3 || !Array.isArray(record.details)) return []

  return record.details.flatMap((item) => {
    if (!isRecord(item)) return []
    const id = stringValue(item.id)
    const presentation = stringValue(item.presentation)
    const summary = isRecord(item.summary) ? item.summary : null
    const source = relativeFeatureSourcePath(item.feature_source)
    const selector = isRecord(item.feature_source) ? item.feature_source.selector : null
    if (!id || !presentation || !summary || !source || typeof selector !== 'string') {
      return []
    }
    return [{ id, presentation, summary, sourceFile: source, selector }]
  })
}

function hotspotSeverity(value: unknown): ProjectQorHotspot['severity'] {
  return value === 'critical' || value === 'warning' || value === 'info' ? value : null
}

function qorSummaryIssueValue(value: unknown): number | string | null {
  const number = flexibleNumber(value)
  if (number !== null) return number
  return stringValue(value)
}
