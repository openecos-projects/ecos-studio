import { computed, ref, type Ref } from 'vue'
import {
  normalizeLocalPath,
  type ProjectManifest,
  type ProjectStudioMeta,
} from '@ecos-studio/shared'
import { mutateProjectManifest } from '@/api/projectManifest'
import { useWorkspace } from '@/composables/useWorkspace'
import { useRoute, useRouter } from 'vue-router'

export function useWorkbenchProject(options: {
  manifest: Ref<ProjectManifest | null>
  metadata: Readonly<Ref<ProjectStudioMeta | undefined>>
  baselineId: Readonly<Ref<string | null | undefined>>
  workspaceId: Readonly<Ref<string | undefined>>
  workspacePath: Readonly<Ref<string | undefined>>
  refresh: () => Promise<void>
  report: (error: unknown) => void
}) {
  const { openProject, workspaceSession } = useWorkspace()
  const route = useRoute()
  const router = useRouter()
  const switching = ref(false)
  const settingBaseline = ref(false)
  const entries = computed(
    () =>
      options.manifest.value?.workspaces.filter((entry) => entry.status !== 'archived') ??
      [],
  )
  const activeEntry = computed(() =>
    entries.value.find(
      (entry) =>
        normalizeLocalPath(entry.workspace_path) ===
        normalizeLocalPath(options.workspacePath.value ?? ''),
    ),
  )
  const siblings = computed(() =>
    activeEntry.value
      ? entries.value.map((entry) => ({
          id: entry.workspace_id,
          name: [
            entry.workspace_id,
            options.manifest.value?.name,
            options.manifest.value?.design_name,
          ].includes(entry.name)
            ? undefined
            : entry.name,
          baseline: entry.workspace_id === options.baselineId.value,
          locked: Boolean(
            options.metadata.value?.workspaceAnnotations[entry.workspace_id]?.pinned,
          ),
        }))
      : [],
  )
  const isBaseline = computed(() =>
    Boolean(
      options.baselineId.value && options.baselineId.value === options.workspaceId.value,
    ),
  )
  const canSetBaseline = computed(() =>
    Boolean(activeEntry.value && !options.manifest.value?.project_migration),
  )

  async function switchWorkspace(id: string) {
    const project = options.manifest.value
    const entry = entries.value.find(({ workspace_id }) => workspace_id === id)
    if (
      !project ||
      !entry ||
      entry === activeEntry.value ||
      switching.value ||
      !activeEntry.value
    )
      return
    const origin = route.fullPath
    const sessionId = workspaceSession.value.sessionId
    const projectContext = { projectRoot: project.root_path, projectName: project.name }
    switching.value = true
    try {
      const opened = await openProject(
        {
          id: entry.workspace_path,
          name: entry.name || entry.workspace_id,
          path: entry.workspace_path,
          lastOpened: new Date(),
        },
        {
          designTool: project.project_type,
          projectContext,
          shouldActivate: () =>
            route.fullPath === origin && workspaceSession.value.sessionId === sessionId,
        },
      )
      if (
        opened &&
        route.fullPath === origin &&
        normalizeLocalPath(options.workspacePath.value ?? '') ===
          normalizeLocalPath(entry.workspace_path)
      ) {
        const {
          insight: _insight,
          analysisTab: _analysis,
          step: _step,
          workspacePath: _workspacePath,
          ...query
        } = route.query
        await router.replace({
          path: route.path,
          query: { ...query, ...projectContext, workspaceId: id, tab: 'flow' },
          hash: route.hash,
        })
      }
    } catch (error) {
      options.report(error)
    } finally {
      switching.value = false
    }
  }

  async function setBaseline() {
    const project = options.manifest.value
    const entry = activeEntry.value
    if (
      !project ||
      !entry ||
      !canSetBaseline.value ||
      isBaseline.value ||
      settingBaseline.value
    )
      return
    settingBaseline.value = true
    try {
      const manifest = await mutateProjectManifest(project.root_path, {
        type: 'select-qor-baseline',
        workspaceId: entry.workspace_id,
      })
      if (options.manifest.value?.root_path === project.root_path) {
        options.manifest.value = manifest
        await options.refresh()
      }
    } catch (error) {
      options.report(error)
    } finally {
      settingBaseline.value = false
    }
  }
  return {
    siblings,
    isBaseline,
    canSetBaseline,
    switching,
    settingBaseline,
    switchWorkspace,
    setBaseline,
  }
}
