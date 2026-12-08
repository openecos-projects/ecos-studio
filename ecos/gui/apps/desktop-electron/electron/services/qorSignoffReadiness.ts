import type {
  QorGateStatus,
  ProjectQorWorkspaceInput,
  QorStepMetricInput,
  ProjectQorSignoffReadiness,
  ProjectQorSignoffComparisonContext,
  ProjectQorBlockingIssue,
  ProjectQorTimingConstraints,
} from './qorAnalysisTypes'
import { QOR_FLOW_STEPS, qorCornerContextValue } from './qorMetricRecords'
import { cornerContextIdentity } from './qorMetricComparisons'
import {
  qorSummaryStatus,
  qorGateStatusValue,
  normalizeQorDetailDescriptors,
} from './qorArtifactFacts'
import {
  uniqueStrings,
  parseJsonObject,
  isRecord,
  stringValue,
  relativeFeatureSourcePath,
} from './qorArtifactValues'
import {
  flowStepRegistry,
  type ProjectManifestFlowStep as FlowStep,
  type ProjectStepStatus,
} from '@ecos-studio/shared'

// Gate membership comes from the canonical step registry so workspace readiness
// cannot drift from the step metadata used by the rest of the UI.
export const PROJECT_GATE_STEPS: FlowStep[] = flowStepRegistry
  .filter((step) => step.gate === true)
  .map((step) => step.id)

function workspaceGateSteps(
  stepStatuses: ProjectQorWorkspaceInput['stepStatuses'],
): FlowStep[] {
  return PROJECT_GATE_STEPS.filter((step) => stepStatuses[step] !== undefined)
}

export function resolveWorkspaceGateStatus(
  stepStatuses: ProjectQorWorkspaceInput['stepStatuses'],
  summaryTexts: ProjectQorWorkspaceInput['stepSummaryTexts'],
  blockingIssues: ProjectQorBlockingIssue[],
): QorGateStatus {
  const knownStepStatuses = Object.values(stepStatuses).length > 0
  if (!knownStepStatuses) {
    return blockingIssues.length > 0 ? 'blocked' : 'unavailable'
  }
  if (blockingIssues.length > 0) return 'blocked'

  const gateSteps = workspaceGateSteps(stepStatuses)
  if (gateSteps.length === 0) return 'unavailable'

  for (const step of gateSteps) {
    if (!isCompletedStepStatus(stepStatuses[step])) return 'incomplete'
    const status = qorSummaryStatus(summaryTexts?.[step])
    if (status === 'blocked') return 'blocked'
    if (status !== 'pass') return 'incomplete'
  }
  return 'pass'
}

export function isCompletedStepStatus(status: ProjectStepStatus | undefined): boolean {
  return status === 'success' || status === 'warning' || status === 'reused'
}

export function combineGateStatus(
  baseStatus: QorGateStatus,
  signoffStatus: QorGateStatus,
): QorGateStatus {
  if (baseStatus === 'blocked' || signoffStatus === 'blocked') return 'blocked'
  if (baseStatus === 'incomplete' || signoffStatus === 'incomplete') return 'incomplete'
  if (baseStatus === 'unavailable' || signoffStatus === 'unavailable')
    return 'unavailable'
  return 'pass'
}

export function resolveWorkspaceSignoffReadiness(
  workspace: ProjectQorWorkspaceInput,
): ProjectQorSignoffReadiness {
  const entries = (['RCX', 'STA'] as const).flatMap((step) => {
    const record = parseJsonObject(workspace.stepSummaryTexts?.[step])
    if (record?.schema_version !== 4 || !Array.isArray(record.gates)) return []
    const groups = record.gates.flatMap((gate) => {
      if (!isRecord(gate)) return []
      const id = stringValue(gate.id)
      const state = stringValue(gate.state)
      if (!id || !state) return []
      const status =
        state === 'pass'
          ? 'pass'
          : state === 'failed'
            ? 'blocked'
            : state === 'unavailable'
              ? 'unavailable'
              : 'incomplete'
      return [{ step, id, status: status as QorGateStatus, gate: true }]
    })
    if (groups.length === 0) return []
    const status = qorGateStatusValue(record.quality_status) ?? 'incomplete'
    return [
      {
        step,
        status,
        groups,
        reasonCodes: groups
          .filter((group) => group.status !== 'pass')
          .map((group) => group.id),
      },
    ]
  })
  if (entries.length === 0) {
    return { status: 'unavailable', scoreEligible: false, reasonCodes: [], groups: [] }
  }
  const statuses = entries.map((entry) => entry.status)
  const status = statuses.includes('blocked')
    ? 'blocked'
    : statuses.includes('incomplete')
      ? 'incomplete'
      : entries.length === 2 && statuses.every((item) => item === 'pass')
        ? 'pass'
        : 'unavailable'
  return {
    status,
    scoreEligible: status === 'pass',
    reasonCodes: uniqueStrings(entries.flatMap((entry) => entry.reasonCodes)),
    groups: entries.flatMap((entry) => entry.groups),
  }
}

export function resolveWorkspaceSignoffComparisonContext(
  workspace: ProjectQorWorkspaceInput,
): ProjectQorSignoffComparisonContext {
  const rcxDetail = normalizeQorDetailDescriptors(workspace.stepMetricTexts.RCX).find(
    (detail) => detail.presentation === 'rcx_spef_corner_table',
  )
  const rcxCornerFingerprint = rcxDetail
    ? stableDetailRowFingerprint(rcxDetail.summary.rc_corners, 'rc_corner')
    : null

  const staDetail = normalizeQorDetailDescriptors(workspace.stepMetricTexts.STA).find(
    (detail) => detail.presentation === 'path_group_table',
  )
  const staPvtRcFingerprint = staDetail
    ? stableStaPvtRcFingerprint(staDetail.summary.records)
    : null

  return { rcxCornerFingerprint, staPvtRcFingerprint }
}

function stableDetailRowFingerprint(value: unknown, field: string): string | null {
  if (!Array.isArray(value)) return null
  const values = value.flatMap((item) => {
    if (!isRecord(item)) return []
    const itemValue = stringValue(item[field])
    return itemValue ? [itemValue] : []
  })
  return values.length === value.length && values.length > 0
    ? Array.from(new Set(values)).sort().join('\u0000')
    : null
}

function stableStaPvtRcFingerprint(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  const values = value.flatMap((item) => {
    if (!isRecord(item)) return []
    const pathGroup = stringValue(item.path_group)
    const context = isRecord(item.corner_context)
      ? qorCornerContextValue(item.corner_context)
      : null
    if (!pathGroup || !context) return []
    const identity = cornerContextIdentity(context)
    return identity ? [`${pathGroup}\u0000${identity}`] : []
  })
  return values.length === value.length && values.length > 0
    ? Array.from(new Set(values)).sort().join('\u0001')
    : null
}

export function resolveWorkspaceTimingConstraints(
  workspace: ProjectQorWorkspaceInput,
): ProjectQorTimingConstraints {
  const entries = QOR_FLOW_STEPS.flatMap((step) => {
    const context = normalizeTimingConstraintContext({
      workspaceId: workspace.workspaceId,
      workspaceKey: workspace.workspaceKey,
      step,
      text: workspace.stepMetricTexts[step],
    })
    return context ? [{ ...context, step }] : []
  })
  if (entries.length === 0) {
    return {
      status: 'unavailable',
      fingerprint: null,
      sourceFile: null,
      step: null,
    }
  }

  const fingerprints = new Set(entries.map((entry) => entry.fingerprint))
  const latest = entries[entries.length - 1]!
  if (fingerprints.size !== 1) {
    return {
      status: 'changed_during_run',
      fingerprint: null,
      sourceFile: latest.sourceFile,
      step: latest.step,
    }
  }
  return {
    status: 'consistent',
    fingerprint: latest.fingerprint,
    sourceFile: latest.sourceFile,
    step: latest.step,
  }
}

function normalizeTimingConstraintContext(
  input: QorStepMetricInput,
): { fingerprint: string; sourceFile: string } | null {
  const record = parseJsonObject(input.text)
  if (record?.schema_version !== 3 || !isRecord(record.context)) return null

  const constraints = record.context.timing_constraints
  if (!isRecord(constraints)) return null
  const fingerprint = stringValue(constraints.sdc_sha256)
  const source = isRecord(constraints.source) ? constraints.source : null
  const sourceFile = relativeFeatureSourcePath(source)
  if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) || !sourceFile) {
    return null
  }
  return { fingerprint, sourceFile }
}
