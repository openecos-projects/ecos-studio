import { normalizeLocalPath, type ProjectManifest } from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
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
