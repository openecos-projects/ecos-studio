import { readonly, ref } from 'vue'
import { useRouter } from 'vue-router'
import { normalizeLocalPath } from '@ecos-studio/shared'
import type { WorkbenchTab } from '@/components/workbench-v2/workbenchNavigation'
import { useWorkspace } from '@/composables/useWorkspace'
import type { Project } from '@/types'
import {
  resolveProjectRouteContextForWorkspace,
  workspaceRouteQueryFromProjectContext,
} from '@/utils/projectManifestRegistration'
import { getLastActiveWorkspaceRoute } from '@/utils/workspaceNavigation'

const openingWorkspace = ref(false)

export function useShellWorkspaceNavigation() {
  const router = useRouter()
  const { currentProject, openProject, restoreActiveWorkspaceFileScope } = useWorkspace()

  async function navigateToWorkspace(
    project: Project,
    step?: string,
    tab?: WorkbenchTab,
    options: { restoreLastRoute?: boolean } = {},
  ): Promise<void> {
    const active = currentProject.value
    if (!step && !tab && options.restoreLastRoute) {
      const remembered = getLastActiveWorkspaceRoute(project.path)
      if (remembered) {
        await router.push(remembered)
        return
      }
    }
    const context = await resolveProjectRouteContextForWorkspace(project.path)
    if (currentProject.value !== active) return
    const query = workspaceRouteQueryFromProjectContext(project.path, context)
    if (step) await router.push({ name: ':step', params: { step }, query })
    else if (project.designTool === 'frontend' && !query.projectRoot)
      await router.push('/workspace')
    else
      await router.push({
        path: '/workspace/home',
        query: tab ? { ...query, tab } : query,
      })
  }

  async function openWorkspace(
    project: Project,
    options: { debug?: boolean; tab?: WorkbenchTab } = {},
  ): Promise<void> {
    if (openingWorkspace.value || project.workspaceRecognized === false) return
    openingWorkspace.value = true
    try {
      const origin = normalizeLocalPath(currentProject.value?.path ?? '')
      const target = normalizeLocalPath(project.path)
      const isSameWorkspace = Boolean(target) && origin === target
      if (!isSameWorkspace && !(await openProject(project))) return
      const active = currentProject.value
      if (active && normalizeLocalPath(active.path) !== target) return
      if (isSameWorkspace) {
        await restoreActiveWorkspaceFileScope?.()
        if (currentProject.value !== active) return
      }
      await navigateToWorkspace(
        active ?? project,
        options.debug ? active?.currentStep || project.currentStep : undefined,
        options.tab,
        { restoreLastRoute: isSameWorkspace },
      )
    } finally {
      openingWorkspace.value = false
    }
  }

  return { openingWorkspace: readonly(openingWorkspace), openWorkspace }
}
