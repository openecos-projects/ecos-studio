import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import {
  createEmptyStudioMeta,
  normalizeLocalPath,
  type ProjectManifest,
  type ProjectStudioMeta,
  type StudioMetaPatch,
  type BackendProjectComparison,
} from '@ecos-studio/shared'
import type { LocationQuery } from 'vue-router'
import { readProjectHubRoute, type ProjectHubTab } from './projectHubRoute'
import { studioMetaApi } from '@/api/studioMeta'
import { listProjectManagementEntries } from '@/utils/projectManagementRead'
import type { ProjectManagementProject } from '@/utils/projectManagement'
import { extractSpecMetricsFromComparison } from './specContract'
import { buildWorkspaceLineage } from './workspaceLineage'
import { comparisonWorkspaces } from './workspaceCompare'
import {
  createProjectHubFork,
  frequencySetting,
  parseFrequency,
  sweepWorkspaceStatus,
  workspaceParameters,
} from './projectHubWorkspaces'
import { readWorkspaceDiskParameters } from './workspaceParamsToml'
import { earliestAffectedStep, uniqueWorkspaceId } from './sweepPlanner'

export function useProjectHub(options: {
  project: Ref<ProjectManagementProject>
  manifest: Ref<ProjectManifest | undefined>
  comparison: Ref<BackendProjectComparison | null>
  refresh: () => Promise<void>
  routeQuery?: () => LocationQuery
  reportError: (error: unknown) => void
}) {
  const { project, manifest, comparison, refresh, reportError } = options
  const tab = ref<ProjectHubTab>('overview')
  const paramDiffPair = ref<{ a: string; b: string } | null>(null)
  const byRoot = shallowRef<Record<string, ProjectStudioMeta>>({})
  const diskParamsByPath = shallowRef<Record<string, Record<string, unknown>>>({})
  const metadataFailed = ref(false)
  const ready = computed(() => Boolean(byRoot.value[project.value.path]))
  const currentMeta = computed(
    () => byRoot.value[project.value.path] ?? createEmptyStudioMeta(),
  )
  const saving = ref(false)
  const busy = ref(false)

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
  const projectFrequency = computed(() => frequencySetting(manifest.value?.base_design))

  const parametersById = computed(
    () =>
      new Map(
        workspaces.value.map((workspace) => [
          workspace.id,
          {
            ...diskParamsByPath.value[workspace.workspacePath],
            ...workspaceParameters(manifest.value, workspace.id),
          },
        ]),
      ),
  )

  const metricsById = computed(
    () =>
      new Map(
        workspaces.value.map((workspace) => {
          const parameters = parametersById.value.get(workspace.id) ?? {}
          const frequencyMhz =
            parseFrequency(
              parameters['design.frequency_mhz'] ?? parameters.frequency_max,
            ) ?? projectFrequency.value
          return [
            workspace.id,
            extractSpecMetricsFromComparison(qor.value.get(workspace.id), frequencyMhz),
          ]
        }),
      ),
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

  function cache(root: string, meta: ProjectStudioMeta) {
    byRoot.value = { ...byRoot.value, [root]: meta }
  }

  const pendingMeta = new Map<string, Promise<void>>()
  function loadMeta(root: string) {
    const pending = pendingMeta.get(root)
    if (pending) return pending
    const request = readMeta(root).finally(() => pendingMeta.delete(root))
    pendingMeta.set(root, request)
    return request
  }

  async function readMeta(root: string) {
    const previous = byRoot.value[root]
    const meta = await studioMetaApi.read(root)
    if (
      byRoot.value[root] === previous ||
      meta.updatedAt > (byRoot.value[root]?.updatedAt ?? '')
    )
      cache(root, meta)
  }

  watch(
    [() => project.value.path, paramDiffPair],
    async ([root, pair], _previous, onCleanup) => {
      if (!root || !pair) return
      let active = true
      onCleanup(() => {
        active = false
      })
      const targets = [pair.a, pair.b]
        .map((id) => workspaces.value.find((workspace) => workspace.id === id))
        .filter((workspace): workspace is NonNullable<typeof workspace> =>
          Boolean(workspace?.workspacePath),
        )
      if (!targets.length) return
      const loaded = await Promise.all(
        targets.map(async (workspace) => ({
          path: workspace.workspacePath,
          params: await readWorkspaceDiskParameters(workspace.workspacePath),
        })),
      )
      if (!active || project.value.path !== root) return
      const next = { ...diskParamsByPath.value }
      let changed = false
      for (const item of loaded) {
        if (item.params) {
          next[item.path] = item.params
          changed = true
        }
      }
      if (changed) diskParamsByPath.value = next
    },
    { immediate: true },
  )

  watch(
    () => project.value.path,
    async (root) => {
      paramDiffPair.value = null
      diskParamsByPath.value = {}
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

  watch(
    [() => project.value.path, () => options.routeQuery?.()],
    ([root, query]) => {
      const incoming = readProjectHubRoute(query ?? {})
      const matches =
        !incoming.projectRoot ||
        normalizeLocalPath(incoming.projectRoot) === normalizeLocalPath(root)
      tab.value =
        matches && (incoming.tab !== 'compare' || project.value.projectType === 'backend')
          ? incoming.tab
          : 'overview'
      paramDiffPair.value =
        matches && incoming.pair && incoming.pair.a !== incoming.pair.b
          ? incoming.pair
          : null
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

  function workspaceTags(root: string, workspaceId: string): readonly string[] {
    return byRoot.value[root]?.workspaceAnnotations[workspaceId]?.tags ?? []
  }

  function parametersFor(workspaceId: string): Record<string, unknown> {
    return parametersById.value.get(workspaceId) ?? {}
  }

  function openParamDiff(a: string, b: string) {
    if (!a || !b || a === b) return
    paramDiffPair.value = { a, b }
  }

  function swapParamDiff() {
    if (!paramDiffPair.value) return
    paramDiffPair.value = { a: paramDiffPair.value.b, b: paramDiffPair.value.a }
  }

  function closeParamDiff() {
    paramDiffPair.value = null
  }

  async function fork(id: string, sets: string[] = []) {
    const current = project.value
    const source = workspaces.value.find(
      (workspace) => workspace.id === id && workspace.status !== 'archived',
    )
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
      paramDiffPair.value = null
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
    qor,
    baselineId,
    paramDiffPair,
    metadataFailed,
    ready,
    currentMeta,
    saving,
    busy,
    byRoot,
    loadMeta,
    save,
    isPinned,
    workspaceTags,
    parametersFor,
    openParamDiff,
    swapParamDiff,
    closeParamDiff,
    metricsById,
    lineage,
    projectFrequency,
    fork,
  }
}
