import { effectScope, reactive, ref, type EffectScope, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  currentProject: null as Ref<{ path: string }> | null,
  getArtifact: vi.fn(),
  session: null as Record<string, any> | null,
}))

vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({ currentProject: testState.currentProject }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ backendWorkspace: { getArtifact: testState.getArtifact } }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => testState.session,
}))

import { notifyWorkspaceRerunPrepared } from './homeRunArtifacts'
import {
  clearHomeSnapshotCache,
  clearWorkspacePreviewCache,
  latestWorkspaceLayoutThumbnail,
  useHomeSnapshots,
} from './useHomeSnapshots'

function overview(revision = 9) {
  return {
    artifacts: {
      status: 'ready',
      issues: [],
      data: {
        items: [
          {
            artifactId: 'layout-place',
            availability: 'available',
            kind: 'layout_image',
            name: 'gcd_Place.png',
            stepId: 'Place',
          },
          {
            artifactId: 'geometry-place',
            availability: 'available',
            kind: 'layout_geometry',
            name: 'geometry.manifest',
            stepId: 'Place',
          },
        ],
      },
    },
    flow: {
      status: 'ready',
      issues: [],
      data: {
        steps: [{ name: 'Place', order: 0, state: 'succeeded', stepId: 'Place' }],
      },
    },
    revision: {
      status: 'ready',
      issues: [],
      data: { workspaceId: 'engineering-a', workspaceRevision: revision },
    },
  }
}

describe('useHomeSnapshots', () => {
  let scope: EffectScope
  const createObjectURL = vi.fn(
    (): string => `blob:layout-${createObjectURL.mock.calls.length}`,
  )
  const revokeObjectURL = vi.fn()

  beforeEach(() => {
    clearHomeSnapshotCache()
    createObjectURL.mockClear()
    revokeObjectURL.mockClear()
    scope = effectScope()
    testState.currentProject = ref({ path: '/project/ws-a' })
    testState.session = reactive({
      generation: 0,
      projection: { data: overview() },
      workspaceContextId: 'context-a',
      workspacePath: '/project/ws-a',
    })
    testState.getArtifact.mockReset()
    testState.getArtifact.mockResolvedValue({
      artifact: {
        status: 'ready',
        issues: [],
        data: {
          artifactId: 'layout-place',
          bytes: new Uint8Array([1, 2, 3]),
          kind: 'layout_image',
          mimeType: 'image/png',
          name: 'gcd_Place.png',
        },
      },
      generation: 0,
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL
        static revokeObjectURL = revokeObjectURL
      },
    )
  })

  afterEach(() => {
    scope.stop()
    clearHomeSnapshotCache()
    for (const name of ['ws-a', 'ws-b', 'ws-c', 'ws-d', 'ws-e']) {
      clearWorkspacePreviewCache(`/project/${name}`)
    }
    vi.unstubAllGlobals()
  })

  it('ignores headless markers without a saved layout', async () => {
    const items = testState.session!.projection.data.artifacts.data.items
    items.shift()
    Object.assign(items[0], { name: 'headless.json', materializable: true })
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))
    expect(snapshots.layoutThumbnails.value).toEqual([])
    expect(testState.getArtifact).not.toHaveBeenCalled()
  })

  it('shares one pending artifact and one live URL between concurrent readers', async () => {
    const first = scope.run(useHomeSnapshots)!
    const second = scope.run(useHomeSnapshots)!
    await vi.waitFor(() => expect(second.layoutThumbnails.value).toHaveLength(1))
    expect(testState.getArtifact).toHaveBeenCalledOnce()
    expect(first.layoutThumbnails.value[0]?.url).toBe(
      second.layoutThumbnails.value[0]?.url,
    )
    expect(createObjectURL).toHaveBeenCalledTimes(2) // One layout and one retained preview.
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('loads declared layout bytes by artifact identity and reuses the Blob URL', async () => {
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))

    expect(testState.getArtifact).toHaveBeenCalledWith({
      artifactId: 'layout-place',
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    expect(snapshots.layoutThumbnails.value[0]).toMatchObject({
      hasGeometry: true,
      step: 'Place',
      url: 'blob:layout-1',
    })
    expect(JSON.stringify(snapshots.layoutThumbnails.value)).not.toContain('/project/')

    await snapshots.refresh()
    expect(testState.getArtifact).toHaveBeenCalledTimes(1)
    expect(createObjectURL).toHaveBeenCalledTimes(2)
  })

  it('keeps a separate preview after route cleanup and revokes it on rerun', async () => {
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))
    const preview = latestWorkspaceLayoutThumbnail('\\project\\ws-a\\\\')
    expect(preview).toBe('blob:layout-2')

    scope.stop()
    clearHomeSnapshotCache()
    expect(revokeObjectURL.mock.calls).toEqual([['blob:layout-1']])
    expect(latestWorkspaceLayoutThumbnail('/project/ws-a')).toBe(preview)

    notifyWorkspaceRerunPrepared({
      projectPath: '/project/ws-a/',
      affectedSteps: ['Place'],
      scope: 'step',
      targetStep: 'Place',
    })
    expect(latestWorkspaceLayoutThumbnail('/project/ws-a')).toBeNull()
    expect(revokeObjectURL).toHaveBeenLastCalledWith(preview)
  })

  it('evicts the least recently used workspace preview at four entries', async () => {
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))
    for (const name of ['ws-b', 'ws-c', 'ws-d', 'ws-e']) {
      const path = `/project/${name}`
      testState.session!.workspacePath = path
      testState.currentProject!.value = { path }
      await vi.waitFor(() => expect(latestWorkspaceLayoutThumbnail(path)).toBeTruthy())
      if (name === 'ws-d')
        expect(latestWorkspaceLayoutThumbnail('/project/ws-a')).toBeTruthy()
    }

    expect(latestWorkspaceLayoutThumbnail('/project/ws-a')).toBeTruthy()
    expect(latestWorkspaceLayoutThumbnail('/project/ws-b')).toBeNull()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:layout-3')
  })

  it('exposes every step with saved geometry, including checkers beyond the 16th card without PNGs', async () => {
    const names = [
      'preFloorplan',
      'macroPlacement',
      'postFloorplan',
      'preplace',
      'place',
      'diff_sizing',
      'CTS',
      'legalization',
      'Timing optimization',
      'route',
      'filler',
      'lvs',
      'drc',
      'antennaCheck',
      'postRouteLec',
      'RCX',
      'sta',
      'powerAnalysis',
      'emir',
      'Harden',
    ]
    testState.session!.projection.data.artifacts.data.items = names.map((step) => ({
      artifactId: `geometry-${step}`,
      availability: 'available',
      kind: 'layout_geometry',
      stepId: step,
    }))
    testState.session!.projection.data.flow.data.steps = names.map((step, order) => ({
      name: step,
      order,
      state: 'succeeded',
      stepId: step,
    }))
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() =>
      expect(snapshots.layoutThumbnails.value).toHaveLength(names.length),
    )
    expect(snapshots.layoutThumbnails.value.map((item) => item.step)).toEqual(names)
    expect(
      snapshots.layoutThumbnails.value.every(
        (item) => item.hasGeometry && item.url === null,
      ),
    ).toBe(true)
    expect(testState.getArtifact).not.toHaveBeenCalled()
  })

  it.each([
    ['available', 'available', 'named-image'],
    ['missing', 'available', 'thumbnail'],
    ['missing', 'missing', null],
  ] as const)(
    'projects EccDB geometry with %s named image and %s thumbnail',
    async (imageAvailability, thumbnailAvailability, expectedImage) => {
      const stepId = 'diff_sizing'
      const projection = testState.session!.projection.data
      projection.flow.data.steps = [{ stepId, state: 'succeeded' }]
      projection.artifacts.data.items = [
        {
          artifactId: 'thumbnail',
          availability: thumbnailAvailability,
          kind: 'layout_thumbnail',
          name: 'thumbnail.png',
          stepId,
        },
        {
          artifactId: 'named-image',
          availability: imageAvailability,
          kind: 'layout_image',
          name: 'gcd_diff_sizing.png',
          stepId,
        },
        {
          artifactId: 'geometry',
          availability: 'available',
          kind: 'layout_geometry',
          name: 'design.edb',
          stepId,
        },
      ]
      testState.getArtifact.mockImplementation(async ({ artifactId }) => ({
        artifact: {
          status: 'ready',
          data: { artifactId, bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' },
        },
        workspaceContextId: 'context-a',
        workspaceRevision: 9,
      }))

      const snapshots = scope.run(() => useHomeSnapshots())!
      await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))
      expect(snapshots.layoutThumbnails.value[0]).toMatchObject({
        id: expectedImage ?? 'geometry',
        step: stepId,
        hasGeometry: true,
        availability: 'available',
        url: expectedImage ? 'blob:layout-1' : null,
      })
      expect(
        testState.getArtifact.mock.calls.map(([request]) => request.artifactId),
      ).toEqual(expectedImage ? [expectedImage] : [])
    },
  )

  it('reads stale layout bytes using the artifact source Revision', async () => {
    testState.session!.projection.data.artifacts.data.items[0].sourceRevision = 8
    testState.session!.projection.data.flow.data.steps[0].state = 'not-started'
    testState.getArtifact.mockResolvedValue({
      artifact: {
        status: 'ready',
        issues: [],
        data: {
          artifactId: 'layout-place',
          bytes: new Uint8Array([1, 2, 3]),
          kind: 'layout_image',
          mimeType: 'image/png',
          name: 'gcd_Place.png',
        },
      },
      generation: 0,
      workspaceContextId: 'context-a',
      workspaceRevision: 8,
    })
    const snapshots = scope.run(() => useHomeSnapshots())!

    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))

    expect(testState.getArtifact).toHaveBeenCalledWith({
      artifactId: 'layout-place',
      workspaceContextId: 'context-a',
      workspaceRevision: 8,
    })
  })

  it('retains existing thumbnails while the revision is temporarily unavailable', async () => {
    const snapshots = scope.run(() => useHomeSnapshots())!
    await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))

    testState.session!.projection.data.revision = {
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_SNAPSHOT_READ_FAILED' }],
    }

    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))
    expect(snapshots.layoutThumbnails.value).toHaveLength(1)
    expect(snapshots.error.value).toBe('WORKSPACE_REVISION_UNAVAILABLE')
  })

  it.each(['preFloorplan', 'macroPlacement', 'postFloorplan'])(
    'includes %s layout artifacts in Home snapshots',
    async (step) => {
      testState.session!.projection.data.artifacts.data.items = [
        {
          artifactId: `layout-${step}`,
          availability: 'available',
          kind: 'layout_image',
          name: `gcd_${step}.png`,
          stepId: step,
        },
      ]
      testState.session!.projection.data.flow.data.steps = [
        { name: step, order: 0, state: 'succeeded', stepId: step },
      ]
      testState.getArtifact.mockResolvedValue({
        artifact: {
          status: 'ready',
          issues: [],
          data: {
            artifactId: `layout-${step}`,
            bytes: new Uint8Array([1, 2, 3]),
            kind: 'layout_image',
            mimeType: 'image/png',
            name: `gcd_${step}.png`,
          },
        },
        generation: 0,
        workspaceContextId: 'context-a',
        workspaceRevision: 9,
      })

      const snapshots = scope.run(() => useHomeSnapshots())!

      await vi.waitFor(() => expect(snapshots.layoutThumbnails.value).toHaveLength(1))
      expect(snapshots.layoutThumbnails.value[0]).toMatchObject({
        step,
        url: 'blob:layout-1',
      })
    },
  )

  it('does not count a missing stale layout reference as a layout', async () => {
    testState.session!.projection.data.artifacts.data.items[0].availability = 'missing'
    testState.session!.projection.data.artifacts.data.items[1].availability = 'missing'
    testState.session!.projection.data.artifacts.data.items[0].sourceRevision = 8
    testState.session!.projection.data.flow.data.steps[0].state = 'not-started'
    const snapshots = scope.run(() => useHomeSnapshots())!

    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))

    expect(snapshots.layoutThumbnails.value).toEqual([])
    expect(testState.getArtifact).not.toHaveBeenCalled()
  })

  it('does not display an Artifact response from another revision', async () => {
    testState.getArtifact.mockResolvedValue({
      artifact: { status: 'ready', issues: [], data: {} },
      generation: 0,
      workspaceContextId: 'context-a',
      workspaceRevision: 8,
    })
    const snapshots = scope.run(() => useHomeSnapshots())!

    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))

    expect(snapshots.layoutThumbnails.value).toEqual([])
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('keeps a stale declared preview visible without requesting its bytes', async () => {
    testState.session!.projection.data.artifacts.data.items.pop()
    testState.session!.projection.data.artifacts.data.items[0].availability = 'stale'
    const snapshots = scope.run(() => useHomeSnapshots())!

    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))

    expect(snapshots.layoutThumbnails.value).toEqual([
      expect.objectContaining({
        availability: 'stale',
        step: 'Place',
        url: null,
      }),
    ])
    expect(testState.getArtifact).not.toHaveBeenCalled()
  })

  it.each(['stale', 'unreadable', 'rejected'])(
    'uses matching geometry for a %s preview',
    async (mode) => {
      const items = testState.session!.projection.data.artifacts.data.items
      items[1].stepId = ' Place '
      if (mode === 'stale') items[0].availability = 'stale'
      if (mode === 'rejected')
        testState.getArtifact.mockRejectedValue(new Error('missing PNG'))
      if (mode === 'unreadable')
        testState.getArtifact.mockResolvedValue({
          artifact: { status: 'unavailable', issues: [] },
          workspaceContextId: 'context-a',
          workspaceRevision: 9,
        })
      const snapshots = scope.run(() => useHomeSnapshots())!
      await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))
      expect(snapshots.layoutThumbnails.value).toEqual([
        expect.objectContaining({
          id: 'geometry-place',
          availability: 'available',
          step: 'Place',
          url: null,
          hasGeometry: true,
        }),
      ])
    },
  )

  it('marks a preview stale when its declared bytes cannot be read', async () => {
    testState.session!.projection.data.artifacts.data.items.pop()
    testState.getArtifact.mockResolvedValue({
      artifact: {
        status: 'unavailable',
        issues: [{ code: 'ARTIFACT_READ_FAILED' }],
      },
      generation: 0,
      workspaceContextId: 'context-a',
      workspaceRevision: 9,
    })
    const snapshots = scope.run(() => useHomeSnapshots())!

    await vi.waitFor(() => expect(snapshots.loading.value).toBe(false))

    expect(snapshots.layoutThumbnails.value).toEqual([
      expect.objectContaining({
        availability: 'stale',
        reason: 'ARTIFACT_READ_FAILED',
        url: null,
      }),
    ])
  })
})
