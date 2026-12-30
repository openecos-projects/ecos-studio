import type { DesignTool } from '@ecos-studio/shared'
import { closeWorkspaceApi } from '@/api/workspace'
import { normalizePath } from './recentProjects'
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle'

export type PendingWorkspaceOpen = ReturnType<typeof beginWorkspaceOpen>
type HandleOwner = PendingWorkspaceOpen & { committed: boolean; owned: boolean }

const pendingWorkspaceOpens = new Set<PendingWorkspaceOpen>()
const pendingWorkspaceHandles = new Map<string, HandleOwner>()

export function beginWorkspaceOpen(path: string, designTool: DesignTool) {
  const pending = { path, designTool, handle: '', normalizedPath: normalizePath(path) }
  pendingWorkspaceOpens.add(pending)
  return pending
}

export function claimWorkspaceHandle(
  pending: PendingWorkspaceOpen,
  handle: string,
  owned: boolean,
) {
  pending.handle = handle
  const owner = pendingWorkspaceHandles.get(handle)
  if (owner) owner.owned ||= owned
  else pendingWorkspaceHandles.set(handle, { ...pending, owned, committed: false })
}

export async function releaseWorkspaceHandle(handle: string, designTool: DesignTool) {
  if (!handle) return
  try {
    await closeWorkspaceApi(handle, designTool)
  } catch (error) {
    console.warn('Failed to close design workspace session:', error)
  }
}

export async function finishWorkspaceOpen(
  pending: PendingWorkspaceOpen,
  committed = false,
) {
  pendingWorkspaceOpens.delete(pending)
  const current = pendingWorkspaceHandles.get(pending.handle)
  if (current && committed) current.committed = true
  const remaining = [...pendingWorkspaceOpens]
  const { session } = useWorkspaceLifecycle()
  const releases: Promise<void>[] = []
  for (const [handle, owner] of pendingWorkspaceHandles) {
    // Until its IPC reply arrives, a same-directory open may still claim this handle.
    const inUse = remaining.some((other) =>
      other.handle
        ? other.handle === handle
        : other.designTool === owner.designTool &&
          other.normalizedPath === owner.normalizedPath,
    )
    if (inUse) continue
    pendingWorkspaceHandles.delete(handle)
    if (owner.owned && !owner.committed && handle !== session.value.workspaceId)
      releases.push(releaseWorkspaceHandle(handle, owner.designTool))
  }
  await Promise.all(releases)
}
