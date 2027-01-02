import {
  eccFlowStepKey,
  engineeringSnapshotMetricStep,
  flowStepDefinition,
  normalizeFlowState,
  parseProjectManifestFlowStep,
  type EccEngineeringAnalysisArtifactRef,
  type EccSnapshotChecklistProjection,
  type WorkspaceResultFreshness,
} from '@ecos-studio/shared'
import type { ProjectEngineeringSnapshotReadResult } from './projectManagementReadService'

type ValidSnapshot = Extract<ProjectEngineeringSnapshotReadResult, { ok: true }>
type SnapshotData = NonNullable<ProjectEngineeringSnapshotReadResult['staleSnapshot']>

export interface WorkspaceResultProjection {
  freshness: WorkspaceResultFreshness
  snapshot: ValidSnapshot
  staleArtifactIds: ReadonlySet<string>
}

const DISTINCT_SUBSTAGE_KEYS = new Set([
  'prefloorplan',
  'macroplacement',
  'postfloorplan',
  'floorplan',
  'preplace',
  'diffopt',
  'diffsizing',
])

// Preserve distinct ECC substage identities (floorplan substages and
// historical placement substages) while normalizing single-step aliases
// (e.g. Synth/Synthesis, Place/placement, Route/routing) to one shared key.
function stepIdentity(stepId: string): string {
  const key = eccFlowStepKey(stepId)
  if (DISTINCT_SUBSTAGE_KEYS.has(key)) return key
  const canonical = parseProjectManifestFlowStep(stepId)
  if (canonical !== null) {
    const def = flowStepDefinition(canonical)
    if (def.eccNames.length === 1) {
      return eccFlowStepKey(def.eccNames[0]!)
    }
  }
  return key
}

function metricStepIdentity(metric: Record<string, unknown>): string | null {
  const rawScope = typeof metric.scope === 'string' ? metric.scope.trim() : ''
  if (rawScope) {
    const scopeBase = rawScope.endsWith('_execution')
      ? rawScope.slice(0, -'_execution'.length)
      : rawScope
    const scopeKey = eccFlowStepKey(scopeBase)
    if (DISTINCT_SUBSTAGE_KEYS.has(scopeKey)) return scopeKey
  }
  const rawGroup =
    typeof metric.analysis_group === 'string' ? metric.analysis_group.trim() : ''
  if (rawGroup.endsWith('_metrics')) {
    const groupKey = eccFlowStepKey(rawGroup.slice(0, -'_metrics'.length))
    if (DISTINCT_SUBSTAGE_KEYS.has(groupKey)) return groupKey
  }
  const step = engineeringSnapshotMetricStep(metric)
  return step === null ? null : stepIdentity(step)
}

function isFallbackMetric(
  metric: Record<string, unknown>,
  fallbackSteps: ReadonlySet<string>,
): boolean {
  const key = metricStepIdentity(metric)
  if (key === null) return false
  if (fallbackSteps.has(key)) return true
  // ECC emits post_floorplan's primary metrics under scope "floorplan".
  return (
    key === 'floorplan' &&
    (fallbackSteps.has('postfloorplan') || fallbackSteps.has('floor'))
  )
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readyData<T>(section: { status: string; data?: T }): T | null {
  return section.status === 'ready' || section.status === 'partial'
    ? (section.data ?? null)
    : null
}

function staleQorSnapshotExtension(): ValidSnapshot['sections']['qorSnapshotExtension'] {
  return {
    status: 'unavailable',
    issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_STALE' }],
  }
}

// v6 metrics carry producer-assigned step attribution, so the stale merge
// inherits exactly the predecessor metrics owned by steps without a current
// result; a partially refreshed workspace keeps its own metrics for every
// other step. Metrics without derivable step ownership are never resurrected
// from the predecessor.
function mergeMetrics(
  current: SnapshotData,
  stale: SnapshotData,
  fallbackSteps: ReadonlySet<string>,
): ValidSnapshot['sections']['metrics'] {
  const currentMetrics = readyData(current.sections.metrics)
  const staleMetrics = readyData(stale.sections.metrics)
  if (!staleMetrics || fallbackSteps.size === 0) return current.sections.metrics
  const inherited = staleMetrics.filter((metric) =>
    isFallbackMetric(metric, fallbackSteps),
  )
  if (!currentMetrics) {
    return inherited.length
      ? { status: 'ready', data: inherited, issues: [] }
      : current.sections.metrics
  }
  const keptCurrent = currentMetrics.filter(
    (metric) => !isFallbackMetric(metric, fallbackSteps),
  )
  if (!inherited.length && keptCurrent.length === currentMetrics.length) {
    return current.sections.metrics
  }
  const section = current.sections.metrics
  const data = [...keptCurrent, ...inherited]
  if (section.status === 'ready') return { status: 'ready', data, issues: [] }
  if (section.status === 'partial') {
    return { status: 'partial', data, issues: section.issues }
  }
  return section
}

function mergeChecklist(
  current: SnapshotData,
  stale: SnapshotData,
  fallbackSteps: ReadonlySet<string>,
): ValidSnapshot['sections']['checklist'] {
  const currentItems = readyData(current.sections.checklist)?.items
  const staleItems = readyData(stale.sections.checklist)?.items
  if (!currentItems || !staleItems || fallbackSteps.size === 0) {
    return current.sections.checklist
  }
  const keptCurrent = currentItems.filter(
    (item) => !fallbackSteps.has(stepIdentity(item.step)),
  )
  const fallback = staleItems.filter((item) => fallbackSteps.has(stepIdentity(item.step)))
  const seen = new Set<string>()
  const items = [...keptCurrent, ...fallback].filter((item) => {
    const key = `${stepIdentity(item.step)}\0${item.id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const merged: EccSnapshotChecklistProjection = { items }
  return { status: 'ready', data: merged, issues: [] }
}

function mergeArtifacts(
  current: SnapshotData,
  stale: SnapshotData,
  fallbackSteps: ReadonlySet<string>,
): {
  section: ValidSnapshot['sections']['artifacts']
  staleArtifactIds: ReadonlySet<string>
} {
  const currentArtifacts = readyData(current.sections.artifacts)
  const staleArtifacts = readyData(stale.sections.artifacts)
  if (!staleArtifacts || fallbackSteps.size === 0) {
    return { section: current.sections.artifacts, staleArtifactIds: new Set() }
  }
  const fallback = staleArtifacts.filter((artifact) =>
    fallbackSteps.has(stepIdentity(artifact.stepId)),
  ) as EccEngineeringAnalysisArtifactRef[]
  if (!currentArtifacts) {
    return fallback.length
      ? {
          section: { status: 'ready', data: fallback, issues: [] },
          staleArtifactIds: new Set(fallback.map((artifact) => artifact.artifactId)),
        }
      : { section: current.sections.artifacts, staleArtifactIds: new Set() }
  }
  const fallbackIds = new Set(fallback.map((artifact) => artifact.artifactId))
  const keptCurrent = currentArtifacts.filter(
    (artifact) =>
      !fallbackIds.has(artifact.artifactId) &&
      !fallbackSteps.has(stepIdentity(artifact.stepId)),
  )
  return {
    section: { status: 'ready', data: [...keptCurrent, ...fallback], issues: [] },
    staleArtifactIds: fallbackIds,
  }
}

// A step has a current result when the committed flow reports it complete; the
// producer only projects metrics and previews from successful steps.
function currentResultStepIds(snapshot: SnapshotData): string[] {
  const flow = readyData(snapshot.sections.flow)
  const steps = record(flow)?.steps
  if (!Array.isArray(steps)) return []
  return [
    ...new Set(
      steps.flatMap((value) => {
        const step = record(value)
        const name = typeof step?.name === 'string' ? step.name : ''
        if (!name) return []
        const state = normalizeFlowState(String(step?.state ?? ''))
        return state === 'succeeded' || state === 'warning' || state === 'skipped'
          ? [name]
          : []
      }),
    ),
  ]
}

// Only invalidated steps explicitly reported as unstarted or running in the
// current flow may fall back to predecessor evidence. Failed/blocked/cancelled
// reruns and snapshots with unavailable/incomplete flow data preserve their
// current evidence so blocking findings are never masked by stale passes.
function fallbackEligibleSteps(snapshot: SnapshotData): Set<string> {
  const flow = readyData(snapshot.sections.flow)
  const steps = record(flow)?.steps
  if (!Array.isArray(steps)) return new Set()
  const eligible = new Set<string>()
  for (const value of steps) {
    const step = record(value)
    const name = typeof step?.name === 'string' ? step.name : ''
    if (!name) continue
    const state = normalizeFlowState(String(step?.state ?? ''))
    if (state === 'not-started' || state === 'running') {
      eligible.add(stepIdentity(name))
    }
  }
  return eligible
}

export function projectWorkspaceResults(
  current: ValidSnapshot,
): WorkspaceResultProjection {
  const predecessor = current.snapshot.stalePredecessor
  const stale = current.staleSnapshot
  if (!predecessor || !stale) {
    return {
      freshness: {
        status: 'current',
        currentRevision: current.snapshot.workspaceRevision,
        currentStepIds: [],
        staleStepIds: [],
      },
      snapshot: current,
      staleArtifactIds: new Set(),
    }
  }

  const currentStepIds = currentResultStepIds(current)
  const currentResultSteps = new Set(currentStepIds.map(stepIdentity))
  const staleStepIds = predecessor.invalidatedStepIds.filter(
    (stepId) => !currentResultSteps.has(stepIdentity(stepId)),
  )
  const staleSteps = new Set(staleStepIds.map(stepIdentity))
  if (staleSteps.size === 0) {
    return {
      freshness: {
        status: 'current',
        currentRevision: current.snapshot.workspaceRevision,
        currentStepIds,
        staleStepIds: [],
      },
      snapshot: current,
      staleArtifactIds: new Set(),
    }
  }

  const eligibleSteps = fallbackEligibleSteps(current)
  const fallbackSteps = new Set(
    [...staleSteps].filter((stepId) => eligibleSteps.has(stepId)),
  )
  const artifacts = mergeArtifacts(current, stale, fallbackSteps)
  return {
    freshness: {
      status: currentStepIds.length ? 'mixed' : 'stale',
      currentRevision: current.snapshot.workspaceRevision,
      staleRevision: stale.snapshot.workspaceRevision,
      currentStepIds,
      staleStepIds,
    },
    snapshot: {
      ...current,
      sections: {
        ...current.sections,
        artifacts: artifacts.section,
        checklist: mergeChecklist(current, stale, fallbackSteps),
        metrics: mergeMetrics(current, stale, fallbackSteps),
        qorSnapshotExtension: staleQorSnapshotExtension(),
      },
    },
    staleArtifactIds: artifacts.staleArtifactIds,
  }
}
