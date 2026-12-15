import type {
  StudioMetaPatch,
  SweepBatchRecord,
  WorkspaceIterationSnapshot,
} from '@ecos-studio/shared'
import type {
  ProjectManagementProject,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import { createProjectHubFork } from './projectHubWorkspaces'
import type { SweepPlan } from './sweepPlanner'

export async function createProjectSweep(
  project: ProjectManagementProject,
  source: ProjectWorkspace,
  plan: SweepPlan,
  save: (patch: StudioMetaPatch) => Promise<void>,
) {
  const batch: SweepBatchRecord = {
    id: crypto.randomUUID(),
    prefix: plan.prefix,
    sourceWorkspaceId: source.id,
    fromStep: plan.fromStep,
    createdAt: new Date().toISOString(),
    workspaceIds: plan.variants.map(({ id }) => id),
    kind: plan.kind,
    summary: plan.summary,
  }
  const failures: string[] = []
  const iterations: WorkspaceIterationSnapshot[] = []
  await save({ sweepBatches: [batch] })
  for (const variant of plan.variants) {
    try {
      await createProjectHubFork(project, source, plan.fromStep, variant)
      iterations.push({
        id: crypto.randomUUID(),
        workspaceId: variant.id,
        createdAt: batch.createdAt,
        label: batch.prefix,
        sets: variant.sets,
        source: 'recipe',
      })
    } catch (error) {
      failures.push(
        `${variant.id}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (iterations.length) {
    try {
      await save({ iterations })
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  return { batch, failures, created: iterations.length }
}
