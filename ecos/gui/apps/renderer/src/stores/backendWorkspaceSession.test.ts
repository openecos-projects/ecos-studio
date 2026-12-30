import type {
  BackendWorkspaceInvalidatedEvent,
  BackendWorkspaceOverviewResult,
} from '@ecos-studio/shared'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

const backendWorkspace = vi.hoisted(() => ({
  getOverview: vi.fn(),
  onInvalidated: vi.fn(
    (_listener: (event: BackendWorkspaceInvalidatedEvent) => void) => () => undefined,
  ),
  refreshOverview: vi.fn(),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ backendWorkspace }),
}))

import { useBackendWorkspaceSession } from './backendWorkspaceSession'
import { finishRuntimeStepRender } from '@/composables/runtimeStepRenderSync'

function result(
  workspaceName: string,
  generation = 0,
  workspaceContextId = 'context-1',
): BackendWorkspaceOverviewResult {
  const unavailable = {
    issues: [{ code: 'BACKEND_SECTION_NOT_MIGRATED' }],
    status: 'unavailable' as const,
  }
  return {
    generation,
    overview: {
      baselineComparison: unavailable,
      checklist: unavailable,
      configuration: {
        data: {
          clock: 'clk',
          coreUtilization: null,
          design: 'gcd',
          dieArea: 100,
          frequencyMaxMhz: 200,
          maxFanout: 20,
          mpcConstraints: null,
          mpcDisplayName: null,
          pdk: 'ics55',
          topModule: 'gcd',
        },
        issues: [],
        status: 'ready',
      },
      flow: unavailable,
      identity: { workspaceName },
      keyMetrics: unavailable,
      qor: unavailable,
    },
    workspaceContextId,
  }
}

describe('backendWorkspaceSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    backendWorkspace.getOverview.mockReset()
    backendWorkspace.refreshOverview.mockReset()
    backendWorkspace.onInvalidated.mockClear()
  })

  it('does not leave a committed overview refreshing after a failed silent poll', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('A'))
    let finish!: (value: BackendWorkspaceOverviewResult) => void
    backendWorkspace.refreshOverview
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      .mockRejectedValueOnce(Error('offline'))
    const session = useBackendWorkspaceSession()
    await session.start('/a')
    const explicit = session.refresh()
    const poll = session.refresh({ silent: true })
    finish(result('A', 1))
    await Promise.all([explicit, poll])
    expect(session.projection.status).toBe('ready')
    session.$dispose()
  })

  it.each(['switch', 'clear'])(
    'isolates pending silent polls across %s and releases listeners',
    async (action) => {
      const unsubscribe = vi.fn()
      backendWorkspace.onInvalidated.mockReturnValue(unsubscribe)
      backendWorkspace.getOverview
        .mockResolvedValueOnce(result('A'))
        .mockResolvedValueOnce(result('B'))
      let finish!: (value: BackendWorkspaceOverviewResult) => void
      backendWorkspace.refreshOverview
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finish = resolve
          }),
        )
        .mockResolvedValueOnce(result('B', 2))
      const session = useBackendWorkspaceSession()
      await session.start('/a')
      const old = session.refresh({ silent: true })
      if (action === 'clear') {
        session.clear()
        expect(unsubscribe).toHaveBeenCalledOnce()
      }
      await session.start('/b')
      const fresh = session.refresh({ silent: true })
      finish(result('A', 3))
      await Promise.all([old, fresh])
      expect(session.generation).toBe(2)
      expect(session.projection.data?.identity.workspaceName).toBe('B')
      session.$dispose()
      expect(unsubscribe).toHaveBeenCalledTimes(action === 'clear' ? 2 : 1)
    },
  )

  it('loads the current Workspace through the Backend query', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('Workspace A'))
    const session = useBackendWorkspaceSession()

    const loading = session.load()
    expect(session.projection).toEqual({ data: null, status: 'loading' })
    await loading

    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A' } },
      status: 'ready',
    })
  })

  it('keeps committed data visible while the same Context refreshes', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('Workspace A'))
    let resolveRefresh!: (value: BackendWorkspaceOverviewResult) => void
    backendWorkspace.refreshOverview.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve
      }),
    )
    const session = useBackendWorkspaceSession()
    await session.load()

    const refreshing = session.refresh()
    await nextTick()
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A' } },
      status: 'refreshing',
    })

    resolveRefresh(result('Workspace A', 1))
    await refreshing
    expect(session.projection).toMatchObject({ status: 'ready' })
  })

  it('follows a second Context rotation while the first refresh is pending', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('Workspace A', 0, 'context-a'))
    let resolveFirstRefresh!: (value: BackendWorkspaceOverviewResult) => void
    backendWorkspace.refreshOverview
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstRefresh = resolve
        }),
      )
      .mockResolvedValueOnce(result('Workspace C', 0, 'context-c'))
    const session = useBackendWorkspaceSession()
    await session.start('/work/a')
    const invalidate = backendWorkspace.onInvalidated.mock.calls[0]![0]

    invalidate({ generation: 1, workspaceContextId: 'context-a' })
    await vi.waitFor(() =>
      expect(backendWorkspace.refreshOverview).toHaveBeenCalledOnce(),
    )
    invalidate({ generation: 1, workspaceContextId: 'context-b' })

    await vi.waitFor(() =>
      expect(backendWorkspace.refreshOverview).toHaveBeenCalledTimes(2),
    )
    resolveFirstRefresh(result('Workspace B', 0, 'context-b'))
    await vi.waitFor(() => expect(session.workspaceContextId).toBe('context-c'))
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace C' } },
      status: 'ready',
    })
    session.dispose()
  })

  it('refreshes for the GUI render gate without propagating section failure', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('Workspace A'))
    backendWorkspace.refreshOverview.mockRejectedValue(new Error('checklist damaged'))
    const session = useBackendWorkspaceSession()
    await session.start()

    await expect(
      finishRuntimeStepRender({
        eventId: 'event-1',
        operationId: 'operation-1',
        step: 'Place',
        stepCommitId: 'commit-1',
      }),
    ).resolves.toBeUndefined()

    expect(backendWorkspace.refreshOverview).toHaveBeenCalledTimes(1)
    expect(session.projection.status).toBe('stale')
    session.dispose()
  })

  it('restores the committed overview immediately when switching A to B to A', async () => {
    backendWorkspace.getOverview
      .mockResolvedValueOnce(result('Workspace A'))
      .mockResolvedValueOnce(result('Workspace B'))
    let finishARefresh!: (value: BackendWorkspaceOverviewResult) => void
    backendWorkspace.getOverview.mockReturnValueOnce(
      new Promise((resolve) => (finishARefresh = resolve)),
    )
    const session = useBackendWorkspaceSession()
    await session.start('/work/a')
    session.clear()
    await session.start('/work/b')
    session.clear()

    const refreshing = session.start('/work/a')
    await nextTick()
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A' } },
      status: 'refreshing',
    })
    expect(session.workspaceContextId).toBeNull()

    finishARefresh(result('Workspace A refreshed', 1))
    await refreshing
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A refreshed' } },
      status: 'ready',
    })
  })

  it('refreshes the query service when the same path starts a new session', async () => {
    backendWorkspace.getOverview
      .mockResolvedValueOnce(result('Workspace A'))
      .mockResolvedValueOnce(result('Workspace A'))
    backendWorkspace.refreshOverview.mockResolvedValueOnce(result('Workspace A fresh', 1))
    const session = useBackendWorkspaceSession()

    await session.start('/work/a')
    session.clear()
    await session.start('/work/a', { forceRefresh: true })

    expect(backendWorkspace.refreshOverview).toHaveBeenCalledOnce()
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A fresh' } },
      status: 'ready',
    })
  })

  it('refreshes silently without flickering status or degrading committed data on transient errors', async () => {
    backendWorkspace.getOverview.mockResolvedValue(result('Workspace A', 0))
    let resolveSilent!: (value: BackendWorkspaceOverviewResult) => void
    backendWorkspace.refreshOverview
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSilent = resolve
        }),
      )
      .mockRejectedValueOnce(new Error('transient NFS read'))
    const session = useBackendWorkspaceSession()
    await session.start('/work/a')

    const silentRun = session.refresh({ silent: true })
    await nextTick()
    expect(session.projection.status).toBe('ready')
    resolveSilent(result('Workspace A v2', 1))
    await silentRun
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A v2' } },
      status: 'ready',
    })

    await session.refresh({ silent: true })
    expect(session.projection).toMatchObject({
      data: { identity: { workspaceName: 'Workspace A v2' } },
      status: 'ready',
    })
  })
})
