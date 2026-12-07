import type { ReadSection, WorkspaceOverviewCore } from '@ecos-studio/shared'
import { createPinia } from 'pinia'
import { effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import {
  clearHomeSnapshotCache,
  clearWorkspacePreviewCache,
  useHomeSnapshots,
} from '@/composables/useHomeSnapshots'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { readDashboardLiveSnapshot } from './dashboardLiveSnapshot'

const backendWorkspace = vi.hoisted(() => ({
  getArtifact: vi.fn(),
  getOverview: vi.fn(),
  onInvalidated: () => () => undefined,
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ backendWorkspace }) }))
const path = '/work/showcase/ws_base'
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject: ref({ path }) }),
}))

function ready<T>(data: T): ReadSection<T> {
  return { status: 'ready', issues: [], data }
}

it('reads committed KPIs and the retained layout preview after leaving the workspace', async () => {
  const unavailable = { status: 'unavailable' as const, issues: [] }
  const overview: WorkspaceOverviewCore = {
    identity: { workspaceName: 'ws_base' },
    configuration: unavailable,
    keyMetrics: unavailable,
    baselineComparison: unavailable,
    revision: ready({ workspaceId: 'gcd', workspaceRevision: 2 }),
    artifacts: ready({
      items: [
        {
          artifactId: 'layout',
          kind: 'layout_image',
          name: 'route.png',
          availability: 'available',
          stepId: 'route',
        },
      ],
    }),
    flow: ready({
      steps: [{ stepId: 'route', name: 'Route', order: 0, state: 'succeeded' }],
    }),
    qor: ready({
      score: { value: 87.452, scalarStatus: 'GREEN' },
      steps: [],
      metrics: [],
    }),
    flowInsights: ready({
      trends: [],
      composition: [],
      congestion: [],
      drc: { totalCount: 0, hotspots: [], reportedCount: 0, truncated: false },
      sta: {
        corners: [],
        criticalPaths: [],
        criticalPathIssueCount: null,
        criticalPathsTruncated: false,
        worstSetup: { corner: 'ss', wns: -0.15024 },
        worstHold: null,
        frequencyMhz: null,
        setupViolationCount: null,
        holdViolationCount: null,
        allCornersMet: false,
      },
    }),
    checklist: ready({
      findings: ['pass', 'failed'].map((state) => ({
        id: state,
        state,
        step: 'route',
        category: 'flow',
        blocked: state === 'failed',
        title: state,
        summary: state,
      })),
    }),
  }
  const context = { workspaceContextId: 'gcd-context', generation: 0 }
  backendWorkspace.getOverview.mockResolvedValue({ ...context, overview })
  backendWorkspace.getArtifact.mockResolvedValue({
    ...context,
    workspaceRevision: 2,
    artifact: ready({
      artifactId: 'layout',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'image/png',
    }),
  })

  const session = useBackendWorkspaceSession(createPinia())
  const scope = effectScope()
  try {
    await session.start(path)
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))
    const activeUrl = snapshots.layoutThumbnails.value[0]?.url
    session.projection.status = 'refreshing'
    expect(readDashboardLiveSnapshot(session, path, path)?.thumbnailUrl).toBe(activeUrl)

    session.dispose()
    scope.stop()
    clearHomeSnapshotCache()
    expect(session.projection.data).toBeNull()
    expect(session.workspacePath).toBeNull()

    const snapshot = readDashboardLiveSnapshot(session, '/work/other', path + '/')
    expect(snapshot).toEqual({
      qorScore: '87.5',
      setupWns: '-0.15 ns',
      drcCount: '0',
      checklist: '1/2',
      thumbnailUrl: expect.stringMatching(/^blob:/),
    })
    expect(snapshot?.thumbnailUrl).not.toBe(activeUrl)
    await expect(
      fetch(snapshot!.thumbnailUrl!).then((response) => response.ok),
    ).resolves.toBe(true)
    expect(readDashboardLiveSnapshot(session, undefined, '/work/other')).toBeNull()
    expect(backendWorkspace.getArtifact).toHaveBeenCalledOnce()
  } finally {
    session.dispose()
    scope.stop()
    clearHomeSnapshotCache()
    clearWorkspacePreviewCache(path)
  }
})
