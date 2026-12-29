import { watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { useWorkspace } from './useWorkspace'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'

export function useWorkspaceDeepLink(ready: Readonly<Ref<boolean>>) {
  const route = useRoute()
  const { currentProject, openProject } = useWorkspace()

  watch(
    () =>
      [
        ready.value,
        route.path,
        route.query.projectRoot,
        route.query.workspaceId,
        route.query.workspacePath,
        route.query.openWorkspace,
      ] as const,
    async ([available, routePath, root, id, workspacePath, launch], _, onCleanup) => {
      if (
        !available ||
        launch ||
        !['/workspace/home', '/workspace/autopilot'].includes(routePath)
      )
        return
      const rootPath = typeof root === 'string' ? normalizeLocalPath(root) : ''
      const path =
        typeof workspacePath === 'string' ? normalizeLocalPath(workspacePath) : ''
      if (!path && !(rootPath && typeof id === 'string' && id)) return

      let current = true
      onCleanup(() => {
        current = false
      })
      try {
        if (!rootPath) {
          if (normalizeLocalPath(currentProject.value?.path ?? '') !== path)
            await openProject(
              {
                id: path,
                path,
                name: path.split('/').at(-1) || path,
                lastOpened: new Date(),
              },
              { shouldActivate: () => current },
            )
          return
        }

        const manifest = await readProjectManagementManifest(rootPath)
        if (!current || !manifest || manifest.project_type === 'frontend') return
        const entry = manifest.workspaces.find(
          (workspace) =>
            workspace.status !== 'archived' &&
            (typeof id !== 'string' || !id || workspace.workspace_id === id) &&
            (!path || normalizeLocalPath(workspace.workspace_path) === path),
        )
        if (
          !entry ||
          normalizeLocalPath(currentProject.value?.path ?? '') ===
            normalizeLocalPath(entry.workspace_path)
        )
          return

        await openProject(
          {
            id: entry.workspace_path,
            path: entry.workspace_path,
            name: entry.name || entry.workspace_id,
            lastOpened: new Date(),
          },
          {
            projectContext: {
              projectRoot: manifest.root_path,
              projectName: manifest.name,
            },
            shouldActivate: () => current,
          },
        )
      } catch (error) {
        if (current) console.warn('Failed to open the workspace from the route.', error)
      }
    },
    { immediate: true },
  )
}
