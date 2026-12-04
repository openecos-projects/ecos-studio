import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import {
  createEmptyStudioMeta,
  type ProjectManifest,
  type ProjectStudioMeta,
  type StudioMetaPatch,
  type SweepBatchRecord,
  type WorkspaceIterationSnapshot,
  type BackendProjectComparison,
} from '@ecos-studio/shared'
import { studioMetaApi } from '@/api/studioMeta'
import { listProjectManagementEntries } from '@/utils/projectManagementRead'
import type { ProjectManagementProject } from '@/utils/projectManagement'
import { extractSpecMetricsFromComparison } from './specContract'
import { buildWorkspaceLineage } from './workspaceLineage'
import { comparisonWorkspaces, paretoWorkspaceIds } from './workspaceCompare'
import {
  createProjectHubFork,
  frequencySetting,
  parseFrequency,
  sweepWorkspaceStatus,
  workspaceParameters,
} from './projectHubWorkspaces'
import { earliestAffectedStep, uniqueWorkspaceId, type SweepPlan } from './sweepPlanner'

export function useProjectHub(options: {
  project: Ref<ProjectManagementProject>
  manifest: Ref<ProjectManifest | undefined>
  selectedId: Ref<string>
  comparison: Ref<BackendProjectComparison | null>
  refresh: () => Promise<void>
  reportError: (error: unknown) => void
}) {
  const { project, manifest, selectedId, comparison, refresh, reportError } = options
  const tab = ref<'overview' | 'details' | 'config'>('overview')
  const overview = ref<'lineage' | 'compare'>('lineage')
  const config = ref<'config' | 'sources'>('config')
  const pair = ref<{ a: string; b: string }>()
  const byRoot = shallowRef<Record<string, ProjectStudioMeta>>({})
  const metadataFailed = ref(false)
  const ready = computed(() => Boolean(byRoot.value[project.value.path]))
  const currentMeta = computed(
    () => byRoot.value[project.value.path] ?? createEmptyStudioMeta(),
  )
  const saving = ref(false)
  const busy = ref(false)
  const sweepOpen = ref(false)
  const sweepError = ref('')
  const occupiedIds = ref<string[]>([])
  const qor = computed(
    () =>
      new Map(
        comparisonWorkspaces(comparison.value).map((item) => [item.workspaceId, item]),
      ),
  )
  const baselineId = computed(
    () =>
      manifest.value?.qor_baseline?.workspace_id ??
      (comparison.value?.trend && 'data' in comparison.value.trend
        ? comparison.value.trend.data?.baselineWorkspaceId
        : null),
  )
  const workspaces = computed(() => project.value.workspaces)
  const sweepSources = computed(() =>
    workspaces.value.filter(({ status }) => status !== 'archived'),
  )
  const effectiveA = computed(
    () => pair.value?.a ?? baselineId.value ?? workspaces.value[0]?.id ?? '',
  )
  const effectiveB = computed(
    () => pair.value?.b ?? (selectedId.value || workspaces.value[0]?.id || ''),
  )
  const projectFrequency = computed(() => frequencySetting(manifest.value?.base_design))
  const compareWorkspaces = computed(() =>
    workspaces.value.map((workspace) => {
      const parameters = workspaceParameters(manifest.value, workspace.id)
      return {
        id: workspace.id,
        workspacePath: workspace.workspacePath,
        parameters,
        frequencyMhz:
          parseFrequency(
            parameters['design.frequency_mhz'] ?? parameters.frequency_max,
          ) ?? projectFrequency.value,
        layoutSteps: workspace.steps
          .filter(({ status }) => ['success', 'reused', 'warning'].includes(status))
          .map(({ step }) => step),
      }
    }),
  )
  const metricsById = computed(
    () =>
      new Map(
        compareWorkspaces.value.map(({ id, frequencyMhz }) => [
          id,
          extractSpecMetricsFromComparison(qor.value.get(id), frequencyMhz),
        ]),
      ),
  )
  const sweepWorkspaces = computed(() =>
    workspaces.value.map((workspace) => ({
      id: workspace.id,
      status: sweepWorkspaceStatus(workspace),
      qorScore: qor.value.get(workspace.id)?.overallScore,
    })),
  )
  const lineage = computed(() =>
    buildWorkspaceLineage(
      workspaces.value.map((workspace) => {
        const entry = manifest.value?.workspaces.find(
          ({ workspace_id }) => workspace_id === workspace.id,
        )
        return {
          id: workspace.id,
          name: workspace.name,
          branchFrom:
            entry?.branch_from ??
            (workspace.sourceWorkspaceId
              ? {
                  source_workspace_id: workspace.sourceWorkspaceId,
                  source_step: workspace.branchStep ?? '',
                }
              : null),
          status:
            workspace.status === 'archived'
              ? 'archived'
              : sweepWorkspaceStatus(workspace),
          qorScore: qor.value.get(workspace.id)?.overallScore,
          parameterOverrides: entry?.parameter_patch,
        }
      }),
      baselineId.value,
      currentMeta.value.workspaceAnnotations,
    ),
  )
  const paretoIds = computed(() =>
    paretoWorkspaceIds(
      sweepWorkspaces.value.flatMap(({ id, status }) => {
        const metrics = metricsById.value.get(id)
        return metrics && status === 'succeeded' ? [{ id, metrics }] : []
      }),
    ),
  )
  const protectedIds = computed(
    () =>
      new Set([
        baselineId.value ?? '',
        ...Object.entries(currentMeta.value.workspaceAnnotations)
          .filter(([, item]) => item.pinned)
          .map(([id]) => id),
        ...paretoIds.value,
      ]),
  )

  function cache(root: string, meta: ProjectStudioMeta) {
    byRoot.value = { ...byRoot.value, [root]: meta }
  }

  async function loadMeta(root: string) {
    const previous = byRoot.value[root]
    const meta = await studioMetaApi.read(root)
    if (
      byRoot.value[root] === previous ||
      meta.updatedAt > (byRoot.value[root]?.updatedAt ?? '')
    )
      cache(root, meta)
  }

  watch(
    () => project.value.path,
    async (root) => {
      tab.value = 'overview'
      overview.value = 'lineage'
      config.value = 'config'
      pair.value = undefined
      sweepOpen.value = false
      metadataFailed.value = false
      if (!root) return
      try {
        await loadMeta(root)
      } catch {
        if (project.value.path === root) metadataFailed.value = true
      }
    },
    { immediate: true },
  )

  async function save(patch: StudioMetaPatch) {
    const root = project.value.path
    if (saving.value || !root) return
    saving.value = true
    try {
      cache(root, await studioMetaApi.update(root, patch))
    } catch (error) {
      reportError(error)
    } finally {
      saving.value = false
    }
  }

  function isPinned(root: string, workspaceId: string): boolean {
    return byRoot.value[root]?.workspaceAnnotations[workspaceId]?.pinned === true
  }

  function compare(a: string, b: string) {
    pair.value = { a, b }
    tab.value = 'overview'
    overview.value = 'compare'
  }

  function navigate(target: 'config' | 'sources' | 'details') {
    if (target === 'details') {
      tab.value = 'details'
      return
    }
    tab.value = 'config'
    config.value = target
  }

  async function openSweep() {
    const root = project.value.path
    try {
      const entries = await listProjectManagementEntries(root)
      if (root !== project.value.path) return
      occupiedIds.value = [
        ...entries,
        ...workspaces.value.map(({ id }) => id),
        ...currentMeta.value.sweepBatches.flatMap(({ workspaceIds }) => workspaceIds),
      ]
      sweepError.value = ''
      sweepOpen.value = true
    } catch (error) {
      reportError(error)
    }
  }

  async function createSweep(plan: SweepPlan) {
    const current = project.value
    const source = sweepSources.value.find(({ id }) => id === plan.sourceWorkspaceId)
    if (!source || busy.value) return
    const root = current.path
    busy.value = true
    sweepError.value = ''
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
    try {
      cache(root, await studioMetaApi.update(root, { sweepBatches: [batch] }))
      for (const variant of plan.variants) {
        try {
          await createProjectHubFork(current, source, plan.fromStep, variant)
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
        cache(root, await studioMetaApi.update(root, { iterations }))
      }
      if (root === project.value.path) {
        sweepOpen.value = false
        tab.value = 'overview'
        overview.value = 'lineage'
      }
      if (failures.length) reportError(new Error(failures.join('\n')))
    } catch (error) {
      reportError(error)
    } finally {
      try {
        await refresh()
      } catch (error) {
        reportError(error)
      } finally {
        busy.value = false
      }
    }
  }

  async function fork(id: string, sets: string[] = []) {
    const current = project.value
    const source = sweepSources.value.find((workspace) => workspace.id === id)
    if (!source || busy.value) return
    busy.value = true
    try {
      const entries = await listProjectManagementEntries(current.path)
      const occupied = new Set(
        [...entries, ...current.workspaces.map((workspace) => workspace.id)].map((name) =>
          name.toLowerCase(),
        ),
      )
      const variant = {
        id: uniqueWorkspaceId(sets.length ? 'merged' : 'fork', occupied),
        sets,
      }
      const from = earliestAffectedStep(
        sets.map((set) => set.slice(0, set.indexOf('='))),
        source.startStep,
      )
      await createProjectHubFork(current, source, from, variant)
      if (sets.length) {
        cache(
          current.path,
          await studioMetaApi.update(current.path, {
            iterations: [
              {
                id: crypto.randomUUID(),
                workspaceId: variant.id,
                createdAt: new Date().toISOString(),
                label: variant.id,
                sets,
                source: 'manual',
              },
            ],
          }),
        )
      }
    } catch (error) {
      reportError(error)
    } finally {
      try {
        await refresh()
      } catch (error) {
        reportError(error)
      } finally {
        busy.value = false
      }
    }
  }

  return {
    tab,
    overview,
    config,
    metadataFailed,
    ready,
    currentMeta,
    saving,
    busy,
    byRoot,
    loadMeta,
    save,
    isPinned,
    compare,
    navigate,
    effectiveA,
    effectiveB,
    compareWorkspaces,
    metricsById,
    lineage,
    paretoIds,
    protectedIds,
    projectFrequency,
    sweepOpen,
    sweepError,
    occupiedIds,
    sweepSources,
    sweepWorkspaces,
    openSweep,
    createSweep,
    fork,
  }
}
