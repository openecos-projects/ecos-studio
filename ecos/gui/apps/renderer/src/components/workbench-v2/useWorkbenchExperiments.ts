import { ref, shallowRef, watch, type Ref } from 'vue'
import type { ProjectManifest, WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { buildProjectManagementProject } from '@/utils/projectManagement'
import {
  listProjectManagementEntries,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { createProjectSweep } from '@/components/project-hub/projectSweep'
import { createProjectHubFork } from '@/components/project-hub/projectHubWorkspaces'
import {
  earliestAffectedStep,
  uniqueWorkspaceId,
  type SweepPlan,
} from '@/components/project-hub/sweepPlanner'
import type { useWorkbenchStudioMeta } from './useWorkbenchStudioMeta'
import type { PpaRecipe } from './ppaRecipes'

export function useWorkbenchExperiments(options: {
  studio: ReturnType<typeof useWorkbenchStudioMeta>
  manifest: Readonly<Ref<ProjectManifest | null>>
  busy: Readonly<Ref<boolean>>
  report: (error: unknown) => void
  refresh: () => Promise<void>
}) {
  const { studio, report } = options
  const pending = ref(false)
  const sweep = shallowRef<PpaRecipe | 'frequency'>()
  const occupiedIds = ref<string[]>([])
  const completion = shallowRef<{ batchId: string; created: number; total: number }>()
  const sweepError = ref('')
  watch([studio.context, studio.workspaceId], () => {
    sweep.value = undefined
    completion.value = undefined
    sweepError.value = ''
  })

  async function workspace() {
    const root = studio.context.value?.projectRoot
    const id = studio.workspaceId.value
    if (!root || !id) return
    const manifest =
      options.manifest.value?.root_path === root
        ? options.manifest.value
        : await readProjectManagementManifest(root)
    const project = buildProjectManagementProject(null, manifest)
    const source = project.workspaces.find(
      (item) => item.id === id && item.status !== 'archived',
    )
    if (
      !source ||
      root !== studio.context.value?.projectRoot ||
      id !== studio.workspaceId.value
    )
      return
    const current = () =>
      root === studio.context.value?.projectRoot && id === studio.workspaceId.value
    return { root, project, source, current }
  }

  async function openSweep(option: PpaRecipe | 'frequency') {
    if (
      pending.value ||
      options.busy.value ||
      (option !== 'frequency' && !option.changes.length)
    )
      return
    pending.value = true
    try {
      const active = await workspace()
      if (!active) return
      const entries = await listProjectManagementEntries(active.root)
      if (!active.current()) return
      occupiedIds.value = [
        ...entries,
        ...active.project.workspaces.map(({ id }) => id),
        ...(studio.metadata.value?.sweepBatches ?? []).flatMap(
          ({ workspaceIds }) => workspaceIds,
        ),
      ]
      sweepError.value = ''
      sweep.value = option
    } catch (error) {
      report(error)
    } finally {
      pending.value = false
    }
  }

  async function launchSweep(plan: SweepPlan) {
    if (!sweep.value || pending.value || options.busy.value) return
    pending.value = true
    sweepError.value = ''
    try {
      const active = await workspace()
      if (!active || active.source.id !== plan.sourceWorkspaceId) return
      const result = await createProjectSweep(
        active.project,
        active.source,
        plan,
        (patch) => studio.update(active.root, patch),
      )
      if (active.current()) {
        sweep.value = undefined
        completion.value = {
          batchId: result.batch.id,
          created: result.created,
          total: plan.variants.length,
        }
        await options.refresh()
      }
      if (result.failures.length) report(new Error(result.failures.join('\n')))
    } catch (error) {
      if (sweep.value)
        sweepError.value = error instanceof Error ? error.message : String(error)
      report(error)
    } finally {
      pending.value = false
    }
  }

  async function forkSnapshot(
    snapshot: WorkspaceIterationSnapshot,
  ): Promise<string | undefined> {
    if (pending.value || options.busy.value) return undefined
    pending.value = true
    try {
      const active = await workspace()
      if (!active || snapshot.workspaceId !== active.source.id) return undefined
      const entries = await listProjectManagementEntries(active.root)
      if (!active.current()) return undefined
      const occupied = new Set(
        [...entries, ...active.project.workspaces.map(({ id }) => id)].map((id) =>
          id.toLowerCase(),
        ),
      )
      const variant = { id: uniqueWorkspaceId('snapshot', occupied), sets: snapshot.sets }
      const from = earliestAffectedStep(
        snapshot.sets.map((set) => set.slice(0, set.indexOf('=')).split(':').pop()!),
      )
      await createProjectHubFork(active.project, active.source, from, variant)
      await studio.update(active.root, {
        iterations: [
          {
            ...snapshot,
            id: crypto.randomUUID(),
            workspaceId: variant.id,
            createdAt: new Date().toISOString(),
            source: 'restore',
          },
        ],
      })
      if (active.current()) await options.refresh()
      return active.current() ? variant.id : undefined
    } catch (error) {
      report(error)
      return undefined
    } finally {
      pending.value = false
    }
  }

  return {
    pending,
    sweep,
    occupiedIds,
    completion,
    sweepError,
    openSweep,
    launchSweep,
    forkSnapshot,
  }
}
