import type {
  StudioProjectStorageItem,
  StudioStorageSnapshot,
  StudioWorkspaceStorageItem,
} from '@ecos-studio/shared'

export { formatBytes } from '@/utils/formatBytes'

export function storageShare(bytes: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, 100 * (bytes / total))) : 0
}

export function storageBreakdown(snapshot: StudioStorageSnapshot) {
  return {
    projects: storageShare(snapshot.totalProjectBytes, snapshot.totalBytes),
    resources: storageShare(snapshot.resourceCacheBytes ?? 0, snapshot.totalBytes),
  }
}

export function isCleanableWorkspace(workspace: StudioWorkspaceStorageItem): boolean {
  return workspace.exists && !workspace.pinned && !workspace.isBaseline
}

export function sortStorageProjects(projects: readonly StudioProjectStorageItem[]) {
  return [...projects]
    .sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name))
    .map((project) => ({
      ...project,
      workspaces: [...project.workspaces].sort(
        (a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name),
      ),
    }))
}
