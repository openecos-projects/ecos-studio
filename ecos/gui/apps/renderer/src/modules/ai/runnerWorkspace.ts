import { getActivePinia } from 'pinia'
import {
  isProjectManifestType,
  normalizeLocalPath,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import { useRouter } from 'vue-router'

// Resolve the runner's logical workspace ID through the manifest, including build/<id>.
export function useRunnerWorkspace() {
  const { currentProject, openProject } = useWorkspace()
  const router = useRouter()
  return async (
    projectRoot: string,
    id: string,
    query: Record<string, string>,
    target: boolean | 'tuning' = false,
  ) => {
    const origin = currentProject.value
    const route = router.currentRoute.value
    const manifest = await readProjectManagementManifest(projectRoot)
    const entry = manifest?.workspaces.find(
      (w) => w.workspace_id === id && w.status !== 'archived',
    )
    if (
      !manifest ||
      !entry ||
      normalizeLocalPath(manifest.root_path) !== normalizeLocalPath(projectRoot)
    )
      throw Error('未找到任务所属工作区。')
    const path = entry.workspace_path
    const projectContext = { projectRoot, projectName: manifest.name }
    if (currentProject.value !== origin || router.currentRoute.value !== route) return
    if (normalizeLocalPath(origin?.path ?? '') !== normalizeLocalPath(path)) {
      const opened = await openProject(
        { path, id: path, name: entry.name || id, lastOpened: new Date() },
        { projectContext, shouldActivate: () => router.currentRoute.value === route },
      )
      if (!opened) throw Error('无法打开任务所属工作区。')
    }
    const manifestRoot = normalizeLocalPath(manifest.root_path || projectRoot)
    try {
      await rememberProjectHistoryEntry({
        id: manifestRoot,
        path: manifestRoot,
        name: manifest.name || manifestRoot.split('/').at(-1) || id,
        lastOpened: new Date(),
        projectType: isProjectManifestType(manifest.project_type)
          ? manifest.project_type
          : 'backend',
        pdk: manifest.base_design?.pdk,
        topModule: manifest.base_design?.top_module,
      })
    } catch (error) {
      console.warn('Failed to remember runner project history entry.', error)
    }
    try {
      if (getActivePinia()) {
        useBackgroundOperationStore().rememberProject(manifestRoot)
      }
    } catch {
      // Ignore when Pinia or the background operation store is unavailable in tests.
    }
    if (router.currentRoute.value === route)
      await router.push({
        path:
          target === 'tuning'
            ? '/workspace/ai-tools'
            : target
              ? '/workspace/autopilot'
              : '/workspace/home',
        query: { ...projectContext, workspaceId: id, ...query },
      })
  }
}
export function activeEntry(manifest: ProjectManifest, path: string) {
  return manifest.workspaces.find(
    (w) =>
      w.status !== 'archived' &&
      normalizeLocalPath(w.workspace_path) === normalizeLocalPath(path),
  )
}
