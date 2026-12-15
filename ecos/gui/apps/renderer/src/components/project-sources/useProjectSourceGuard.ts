import { computed, reactive, ref, watch, type Ref } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import type {
  ProjectManagementProject,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import { readProjectHubRoute } from '../project-hub/projectHubRoute'

export function useProjectSourceGuard(options: {
  project: Ref<ProjectManagementProject>
  selectedWorkspace: Ref<ProjectWorkspace | null>
  route: Ref<ReturnType<typeof readProjectHubRoute>>
  disabled: Ref<boolean>
  normalizePath: (path: string) => string
  activeWorkspacePath: () => string
  onError: (error: unknown) => void
  onRefresh: () => Promise<void>
  confirmRefresh: () => Promise<boolean>
}) {
  const { project, selectedWorkspace, route, normalizePath } = options
  const updating = ref(false)
  const diffOpen = ref(false)
  const sourceVersions = reactive(new Map<string, number>())
  const refreshedVersions = reactive(new Map<string, number>())
  const routeMatches = computed(
    () =>
      !route.value.projectRoot ||
      normalizePath(route.value.projectRoot) === normalizePath(project.value.path),
  )
  const deepLink = computed(() => routeMatches.value && route.value.tab === 'sources')
  const returnWorkspace = computed(() => {
    const { returnId, returnPath } = route.value
    if (!routeMatches.value || (!returnId && !returnPath)) return undefined
    return project.value.workspaces.find((workspace) =>
      returnPath
        ? normalizePath(workspace.workspacePath) === normalizePath(returnPath)
        : workspace.id === returnId,
    )
  })
  const workspace = computed(() => returnWorkspace.value ?? selectedWorkspace.value)
  const workspaceKey = computed(() =>
    JSON.stringify([project.value.path, workspace.value?.workspacePath]),
  )
  const dirty = computed(() => {
    const version = sourceVersions.get(project.value.path) ?? 0
    const refreshed = refreshedVersions.get(workspaceKey.value)
    return (
      !!workspace.value &&
      (version > (refreshed ?? 0) || (!!returnWorkspace.value && refreshed === undefined))
    )
  })
  const busy = computed(() => updating.value || options.disabled.value)
  const refreshDisabled = computed(
    () =>
      busy.value ||
      project.value.projectType !== 'backend' ||
      !workspace.value ||
      workspace.value.status === 'archived' ||
      workspace.value.flowStatusHint.state === 'running',
  )

  watch(workspaceKey, () => {
    diffOpen.value = false
  })

  function markUpdated() {
    if (!workspace.value) return
    const root = project.value.path
    sourceVersions.set(root, (sourceVersions.get(root) ?? 0) + 1)
  }

  async function refresh() {
    const target = workspace.value
    if (!target || refreshDisabled.value) return
    const root = project.value.path
    const key = workspaceKey.value
    const version = sourceVersions.get(root) ?? 0
    if (
      !(await options.confirmRefresh()) ||
      refreshDisabled.value ||
      workspaceKey.value !== key
    )
      return
    const designTool = 'backend'
    updating.value = true
    try {
      const runtime = getDesktopApi().runtime.workspace
      const session = await runtime.open({ designTool, directory: target.workspacePath })
      try {
        const result = await runtime.refreshConfig({
          designTool,
          workspaceHandle: session.workspaceHandle,
          expectedWorkspaceRevision: session.workspaceRevision,
          force: true,
        })
        if (!result.refreshed) throw new Error('Workspace refresh did not complete')
        refreshedVersions.set(key, version)
        if (workspaceKey.value === key) diffOpen.value = false
      } finally {
        if (
          !session.reused &&
          normalizePath(options.activeWorkspacePath()) !==
            normalizePath(target.workspacePath)
        ) {
          await runtime.close({ designTool, workspaceHandle: session.workspaceHandle })
        }
      }
      if (project.value.path === root) await options.onRefresh()
    } catch (error) {
      options.onError(error)
    } finally {
      updating.value = false
    }
  }

  return {
    deepLink,
    returnWorkspace,
    workspace,
    dirty,
    busy,
    diffOpen,
    refreshDisabled,
    markUpdated,
    refresh,
  }
}
