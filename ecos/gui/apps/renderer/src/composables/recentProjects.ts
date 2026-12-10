import { ref } from 'vue'
import type { DesignTool } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import type { Project } from '@/types'

export type SerializedProject = Omit<Project, 'lastOpened'> & { lastOpened: string }

export const recentProjects = ref<Project[]>([])

export function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized
}

export const workspaceNameFromPath = (path: string): string =>
  path.split('/').filter(Boolean).pop() || path

export function serializeProject(project: Project): SerializedProject {
  return {
    ...project,
    path: normalizePath(project.path),
    lastOpened: project.lastOpened.toISOString(),
  }
}

export async function addToRecent(project: Project): Promise<boolean> {
  try {
    const path = normalizePath(project.path)
    const filtered = recentProjects.value.filter(
      (item) => normalizePath(item.path) !== path,
    )
    recentProjects.value = [{ ...project, path }, ...filtered]
    const serialized = recentProjects.value.map(serializeProject)
    await getDesktopApi().settings.set('recent_projects', serialized)
    return true
  } catch (error) {
    console.error('Add to recent error:', error)
    return false
  }
}

export async function registerCreatedWorkspace(
  directory: string,
  designTool: DesignTool,
): Promise<Project> {
  const path = normalizePath(directory)
  const project = {
    id: path,
    name: workspaceNameFromPath(path),
    path,
    designTool,
    lastOpened: new Date(),
  }
  if (!(await addToRecent(project))) {
    throw new Error('Workspace creation did not finish application registration.')
  }
  return project
}
