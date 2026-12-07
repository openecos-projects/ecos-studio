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

const openingWorkspace = ref(false)

export function useShellWorkspaceNavigation() {
  const router = useRouter()
  const { currentProject, openProject } = useWorkspace()

  async function navigateToWorkspace(
    project: Project,
    step?: string,
    tab?: WorkbenchTab,
  ): Promise<void> {
    const active = currentProject.value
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
      if (origin !== target && !(await openProject(project))) return
      const active = currentProject.value
      if (active && normalizeLocalPath(active.path) !== target) return
      await navigateToWorkspace(
        active ?? project,
        options.debug ? active?.currentStep || project.currentStep : undefined,
        options.tab,
      )
    } finally {
      openingWorkspace.value = false
    }
  }

  return { openingWorkspace: readonly(openingWorkspace), openWorkspace }
}
