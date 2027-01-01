import {
  parseProjectManifestFlowStep,
  projectStepStatus,
  type EccRuntimeStepSnapshot,
  type BackendProjectActiveOperation,
  type BackendProjectComparison,
  type ProjectManifestFlowStep,
  type ProjectStepStatus,
} from '@ecos-studio/shared'
import type {
  ProjectWorkspaceFlowStateMap,
  ProjectWorkspaceFlowStatesById,
} from '../backendProjectManagement'

export function projectComparisonWorkspaceFlowStates(
  comparison: BackendProjectComparison | null,
  fallback: ProjectWorkspaceFlowStatesById,
): ProjectWorkspaceFlowStatesById {
  const snapshots = comparison?.workspaceSnapshots
  return snapshots?.status === 'ready' || snapshots?.status === 'partial'
    ? snapshots.data.flowStates
    : fallback
}

export function projectWorkspaceFlowStatesWithRuntime(
  committed: ProjectWorkspaceFlowStatesById,
  operations: readonly BackendProjectActiveOperation[],
): ProjectWorkspaceFlowStatesById {
  let projected = committed
  for (const operation of operations) {
    if (!operation.flow) continue
    const runtimeStates = runtimeProjectFlowStates(operation.flow.steps)
    if (Object.keys(runtimeStates).length === 0) continue
    if (projected === committed) projected = { ...committed }
    projected[operation.projectWorkspaceId] = {
      ...committed[operation.projectWorkspaceId],
      ...runtimeStates,
    }
  }
  return projected
}

function runtimeProjectFlowStates(
  steps: readonly EccRuntimeStepSnapshot[],
): ProjectWorkspaceFlowStateMap {
  const grouped = new Map<ProjectManifestFlowStep, ProjectStepStatus[]>()
  for (const step of steps) {
    const projectStep = parseProjectManifestFlowStep(step.name)
    if (!projectStep) continue
    const states = grouped.get(projectStep) ?? []
    states.push(projectStepStatus(step.state, step.failure) ?? 'unstart')
    grouped.set(projectStep, states)
  }
  return Object.fromEntries(
    [...grouped].map(([step, states]) => [step, aggregateRuntimeStepStatuses(states)]),
  )
}

function aggregateRuntimeStepStatuses(
  states: readonly ProjectStepStatus[],
): ProjectStepStatus {
  if (states.includes('cancelled')) return 'cancelled'
  if (states.includes('failed')) return 'failed'
  if (states.includes('running')) return 'running'
  if (states.includes('unstart')) return 'unstart'
  if (states.includes('warning')) return 'warning'
  if (states.includes('success')) return 'success'
  if (states.includes('reused')) return 'reused'
  return 'skipped'
}
