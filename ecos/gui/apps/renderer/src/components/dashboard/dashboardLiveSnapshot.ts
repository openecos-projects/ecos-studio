import { normalizeLocalPath, type ReadSection } from '@ecos-studio/shared'
import { checklistStatusSummary } from '@/components/home/dashboardData'
import {
  cachedHomeLayoutThumbnail,
  latestWorkspaceLayoutThumbnail,
} from '@/composables/useHomeSnapshots'
import type { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'

export interface DashboardLiveSnapshot {
  qorScore?: string | null
  setupWns?: string | null
  drcCount?: string | null
  checklist?: string | null
  thumbnailUrl?: string | null
}

function sectionData<T>(section: ReadSection<T> | undefined): T | undefined {
  return section?.status === 'ready' || section?.status === 'partial'
    ? section.data
    : undefined
}

export function readDashboardLiveSnapshot(
  session: ReturnType<typeof useBackendWorkspaceSession> | null,
  _currentPath?: string,
  focusPath?: string,
): DashboardLiveSnapshot | null {
  if (!session || !focusPath) return null
  const active =
    session.workspacePath &&
    normalizeLocalPath(session.workspacePath) === normalizeLocalPath(focusPath) &&
    (session.projection.status === 'ready' || session.projection.status === 'refreshing')
      ? session.projection.data
      : null
  const overview = active ?? session.committedOverview?.(focusPath)
  if (!overview) return null
  const qor = sectionData(overview.qor)?.score.value
  const insights = sectionData(overview.flowInsights)
  const wns = insights?.sta?.worstSetup?.wns
  const drc = insights?.drc.totalCount
  const findings = sectionData(overview.checklist)?.findings
  const checklist = findings && checklistStatusSummary(findings)
  const revision = sectionData(overview.revision)?.workspaceRevision
  const artifacts = sectionData(overview.artifacts)?.items
  const activeThumbnail =
    active && revision != null && artifacts && session.workspaceContextId
      ? cachedHomeLayoutThumbnail(
          session.workspaceContextId,
          session.generation,
          revision,
          artifacts,
        )
      : null

  const snapshot = {
    qorScore: qor != null ? String(Number(qor.toFixed(1))) : null,
    setupWns: wns != null ? `${Number(wns.toFixed(3))} ns` : null,
    drcCount: drc != null ? String(drc) : null,
    checklist: checklist?.total ? `${checklist.passed}/${checklist.total}` : null,
    thumbnailUrl: activeThumbnail ?? latestWorkspaceLayoutThumbnail(focusPath),
  }
  return Object.values(snapshot).some(Boolean) ? snapshot : null
}
