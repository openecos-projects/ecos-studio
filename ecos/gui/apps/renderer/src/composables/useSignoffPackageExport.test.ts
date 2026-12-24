import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope, type Ref } from 'vue'
import type {
  DesktopApi,
  EccEngineeringSnapshot,
  EccWorkspaceInspectSignoffResult,
} from '@ecos-studio/shared'

const testState = vi.hoisted(() => ({
  api: null as DesktopApi | null,
  unmountCallbacks: [] as Array<() => void>,
}))

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue')
  return {
    ...actual,
    onUnmounted: (callback: () => void) => {
      testState.unmountCallbacks.push(callback)
    },
  }
})

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => testState.api,
}))

import { useSignoffPackageExport } from './useSignoffPackageExport'

type ProjectRef = Ref<{ path: string } | null>
type WorkspaceSessionRef = Ref<{
  sessionId?: string
  state: string
  workspaceId: string
  workspaceRevision?: number
}>

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, reject, resolve }
}

function readyReview() {
  return {
    groups: [
      {
        available: 3,
        expected: 3,
        id: 'initial' as const,
        label: 'Initial',
        status: 'ready' as const,
        summary: '3 of 3 resources ready',
      },
    ],
    risks: [],
    status: 'ready' as const,
  }
}

function blockedReview() {
  return {
    groups: [
      {
        available: 0,
        expected: 1,
        id: 'harden' as const,
        label: 'Harden',
        status: 'blocked' as const,
        summary: '1 required resource missing',
      },
    ],
    risks: [
      {
        details: [
          {
            kind: 'artifact' as const,
            label: 'Harden GDS',
            location: 'Harden_ecc/output/gcd_Harden.gds',
            reason: 'Required file is missing or empty',
            owner: 'checklist' as const,
            policy: 'block' as const,
            state: 'failed' as const,
            evidence: [
              {
                kind: 'file',
                path: 'Harden_ecc/output/gcd_Harden.gds',
              },
            ],
          },
        ],
        severity: 'blocked' as const,
        summary: '1 required resource missing',
        title: 'Harden resources missing',
      },
    ],
    status: 'blocked' as const,
  }
}

function engineeringSnapshot(
  signoffAssessment: EccWorkspaceInspectSignoffResult = readyReview(),
  overrides: Partial<EccEngineeringSnapshot> = {},
): EccEngineeringSnapshot {
  return {
    artifacts: [],
    cause: 'workspace.created',
    checklist: { items: [] },
    flow: { steps: [] },
    hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
    metrics: [],
    parameters: {},
    schemaVersion: 6,
    signoffAssessment,
    timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
    workspaceId: 'workspace-1',
    workspaceRevision: 7,
    ...overrides,
  }
}

async function openReviewAndConfirm(
  mounted: ReturnType<typeof mountComposable>,
): Promise<void> {
  await mounted.result.exportSignoffPackage()
  await mounted.result.confirmSignoffPackageExport()
}

function createApi() {
  const readFlow = vi.fn().mockResolvedValue({ steps: [] })
  const readParameters = vi.fn().mockResolvedValue({ Design: 'chip_top' })
  const getVersions = vi.fn().mockResolvedValue({})
  const writeProjectTextFile = vi.fn().mockResolvedValue(undefined)
  const readEngineeringSnapshot = vi.fn().mockResolvedValue(engineeringSnapshot())
  const runtimeSnapshot = vi.fn(async () => ({
    engineeringSnapshot: engineeringSnapshot(),
    parameters: await readParameters(),
    flow: await readFlow(),
  }))
  const saveFile = vi.fn().mockResolvedValue('/exports/chip_top_signoff_package.tar.gz')
  const exportSignoff = vi.fn(async (request: { outputPath: string }) => ({
    outputPath: request.outputPath,
  }))
  testState.api = {
    app: { getVersions },
    workspace: { writeProjectTextFile },
    workspaceResources: { readFlow, readParameters },
    dialog: { saveFile },
    ecc: {
      runtime: {
        engineeringSnapshot: readEngineeringSnapshot,
        snapshot: runtimeSnapshot,
      },
    },
    productCommands: {
      execute: (request: { payload: { outputPath: string } }) =>
        exportSignoff(request.payload),
    },
  } as unknown as DesktopApi

  return {
    exportSignoff,
    getVersions,
    readEngineeringSnapshot,
    readFlow,
    readParameters,
    runtimeSnapshot,
    saveFile,
    writeProjectTextFile,
  }
}

function mountComposable(
  currentProject: ProjectRef = ref({ path: '/workspaces/chip' }),
  workspaceSession: WorkspaceSessionRef = ref({
    state: 'active',
    workspaceId: 'workspace-handle-1',
    workspaceRevision: 7,
  }),
) {
  const scope = effectScope()
  const showToast = vi.fn()
  const result = scope.run(() =>
    useSignoffPackageExport({
      currentProject,
      showToast,
      workspaceSession,
    }),
  )!
  return {
    currentProject,
    result,
    scope,
    showToast,
    workspaceSession,
  }
}

describe('useSignoffPackageExport export action', () => {
  let scope: EffectScope | undefined

  beforeEach(() => {
    testState.unmountCallbacks = []
  })

  afterEach(() => {
    vi.useRealTimers()
    scope?.stop()
    scope = undefined
  })

  it('warns when export is requested without an active workspace', async () => {
    const api = createApi()
    const mounted = mountComposable(ref(null))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(api.readFlow).not.toHaveBeenCalled()
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'warn',
        detail: expect.stringContaining('Open an eligible workspace'),
      }),
    )
  })

  it('opens review before Save As and exports after a ready review is confirmed', async () => {
    const api = createApi()
    const mounted = mountComposable()
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(api.readEngineeringSnapshot).toHaveBeenCalledWith({
      workspaceHandle: 'workspace-handle-1',
    })
    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      result: readyReview(),
      visible: true,
    })
    expect(api.saveFile).not.toHaveBeenCalled()

    await mounted.result.confirmSignoffPackageExport()

    expect(api.saveFile).toHaveBeenCalledTimes(1)
    expect(api.exportSignoff).toHaveBeenCalledTimes(1)
  })

  it('reviews a newer AI Runner snapshot and exports only the reviewed revision', async () => {
    const api = createApi()
    const mounted = mountComposable()
    scope = mounted.scope
    const snapshot = engineeringSnapshot(
      { ...readyReview(), status: 'attention' },
      { workspaceRevision: 9 },
    )
    api.readEngineeringSnapshot.mockResolvedValueOnce(snapshot)
    api.runtimeSnapshot.mockResolvedValueOnce({
      engineeringSnapshot: snapshot,
      flow: snapshot.flow,
      parameters: { Design: 'chip_top' },
    })

    await mounted.result.exportSignoffPackage()

    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      loading: false,
      result: { status: 'attention' },
    })
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(true)
    await mounted.result.confirmSignoffPackageExport()
    expect(api.exportSignoff).toHaveBeenCalledWith(
      expect.objectContaining({ expectedWorkspaceRevision: 9 }),
    )
  })

  it('shows a newer blocked assessment without enabling export', async () => {
    const api = createApi()
    api.readEngineeringSnapshot.mockResolvedValueOnce(
      engineeringSnapshot(blockedReview(), { workspaceRevision: 8 }),
    )
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      loading: false,
      result: blockedReview(),
    })
    expect(api.saveFile).not.toHaveBeenCalled()
  })

  it('rejects an older snapshot with a retryable error', async () => {
    const api = createApi()
    api.readEngineeringSnapshot.mockResolvedValueOnce(
      engineeringSnapshot(readyReview(), { workspaceRevision: 6 }),
    )
    const mounted = mountComposable()
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      loading: false,
      error: expect.stringMatching(/older/i),
    })
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(false)
    await mounted.result.refreshSignoffPackageReview()
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(true)
  })

  it('allows retry after timeout and ignores the late result from the first review', async () => {
    vi.useFakeTimers()
    const api = createApi()
    const pending = deferred<EccEngineeringSnapshot>()
    api.readEngineeringSnapshot.mockReturnValueOnce(pending.promise)
    const mounted = mountComposable()
    scope = mounted.scope

    const review = mounted.result.exportSignoffPackage()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      loading: false,
      error: expect.stringMatching(/timed out/i),
    })
    await review
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(false)
    await mounted.result.refreshSignoffPackageReview()
    pending.resolve(engineeringSnapshot(blockedReview()))
    await nextTick()
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(true)
  })

  it('requires a new review if the workspace changes before Save As', async () => {
    const api = createApi()
    const mounted = mountComposable()
    scope = mounted.scope
    api.runtimeSnapshot.mockResolvedValueOnce({
      engineeringSnapshot: engineeringSnapshot(readyReview(), { workspaceRevision: 8 }),
      flow: { steps: [] },
      parameters: { Design: 'chip_top' },
    })

    await openReviewAndConfirm(mounted)

    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.stringMatching(/review/i) }),
    )
  })

  it.each([
    [
      Object.assign(new Error('Changed'), { code: 'revision_conflict' }),
      /changed after review/i,
    ],
    [
      new Error(
        '[error]\n  revision_conflict\n  expected revision: 7\n  actual revision: 8',
      ),
      /changed after review/i,
    ],
    [
      new Error(
        '[error]\n  workspace_busy\n  hint: Wait for the active workspace operation to finish.',
      ),
      /busy.*review/i,
    ],
  ])('asks for a new review when ECC refuses export (%s)', async (error, message) => {
    const api = createApi()
    api.exportSignoff.mockRejectedValueOnce(error)
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        detail: expect.stringMatching(message),
      }),
    )
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(false)
  })

  it('ignores a reply from a previous session of the same workspace', async () => {
    const api = createApi()
    const pending = deferred<EccEngineeringSnapshot>()
    api.readEngineeringSnapshot.mockReturnValueOnce(pending.promise)
    const mounted = mountComposable()
    scope = mounted.scope
    const review = mounted.result.exportSignoffPackage()

    mounted.workspaceSession.value = {
      ...mounted.workspaceSession.value,
      sessionId: 'reopened',
    }
    await nextTick()
    expect(mounted.result.signoffPackageReview.value.loading).toBe(false)
    await mounted.result.exportSignoffPackage()
    pending.resolve(engineeringSnapshot(blockedReview()))
    await review

    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(true)
  })

  it('keeps Save As closed when the review is blocked', async () => {
    const api = createApi()
    api.readEngineeringSnapshot.mockResolvedValueOnce(
      engineeringSnapshot(blockedReview()),
    )
    const mounted = mountComposable()
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(false)
    await mounted.result.confirmSignoffPackageExport()
    expect(api.saveFile).not.toHaveBeenCalled()
  })

  it('keeps the review open after an inspection error and allows a refresh', async () => {
    const api = createApi()
    api.readEngineeringSnapshot
      .mockRejectedValueOnce(new Error('inspection service unavailable'))
      .mockResolvedValueOnce(engineeringSnapshot())
    const mounted = mountComposable()
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      error: 'inspection service unavailable',
      result: null,
      visible: true,
    })
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(false)
    await mounted.result.confirmSignoffPackageExport()
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(mounted.showToast).not.toHaveBeenCalled()

    await mounted.result.refreshSignoffPackageReview()

    expect(mounted.result.signoffPackageReview.value).toMatchObject({
      error: '',
      result: readyReview(),
      visible: true,
    })
    expect(mounted.result.canConfirmSignoffPackageExport.value).toBe(true)
    expect(api.readEngineeringSnapshot).toHaveBeenCalledTimes(2)
  })

  it('closes the review and ignores a stale inspection after switching workspaces', async () => {
    const api = createApi()
    const inspection = deferred<EccEngineeringSnapshot>()
    api.readEngineeringSnapshot.mockImplementationOnce(() => inspection.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    const exportPromise = mounted.result.exportSignoffPackage()
    await vi.waitFor(() => expect(api.readEngineeringSnapshot).toHaveBeenCalledTimes(1))
    mounted.currentProject.value = { path: '/workspaces/b' }
    await nextTick()
    inspection.resolve(engineeringSnapshot())
    await exportPromise

    expect(mounted.result.signoffPackageReview.value.visible).toBe(false)
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
  })

  it('closes the review and ignores a stale snapshot after the revision changes', async () => {
    const api = createApi()
    const inspection = deferred<EccEngineeringSnapshot>()
    api.readEngineeringSnapshot.mockImplementationOnce(() => inspection.promise)
    const mounted = mountComposable()
    scope = mounted.scope

    const exportPromise = mounted.result.exportSignoffPackage()
    await vi.waitFor(() => expect(api.readEngineeringSnapshot).toHaveBeenCalledTimes(1))
    mounted.workspaceSession.value = {
      ...mounted.workspaceSession.value,
      workspaceRevision: 8,
    }
    await nextTick()
    inspection.resolve(engineeringSnapshot())
    await exportPromise

    expect(mounted.result.signoffPackageReview.value.visible).toBe(false)
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
  })

  it('opens review without requiring a successful Harden step', async () => {
    const api = createApi()
    api.readFlow.mockResolvedValueOnce({ steps: [{ name: 'Harden', state: 'Running' }] })
    const mounted = mountComposable()
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()

    expect(api.readEngineeringSnapshot).toHaveBeenCalledTimes(1)
    expect(api.readFlow).not.toHaveBeenCalled()
    expect(api.saveFile).not.toHaveBeenCalled()
  })

  it('does nothing after the save dialog is cancelled', async () => {
    const api = createApi()
    api.saveFile.mockResolvedValueOnce(null)
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(api.exportSignoff).not.toHaveBeenCalled()
    expect(mounted.showToast).not.toHaveBeenCalled()
  })

  it('opens Save As in the workspace project signoff directory using Design for the filename', async () => {
    const api = createApi()
    api.readParameters.mockResolvedValueOnce({ Design: 'rocket_core' })
    api.saveFile.mockResolvedValueOnce('/tmp/rocket package.tar.gz')
    const mounted = mountComposable(ref({ path: '/workspaces/active path' }))
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(api.saveFile).toHaveBeenCalledWith({
      title: 'Export Signoff Package',
      defaultPath: '/workspaces/signoff/rocket_core_signoff_package.tar.gz',
      ensureDirectory: true,
      filters: [{ name: 'Signoff Package', extensions: ['tar.gz'] }],
    })
    expect(api.exportSignoff).toHaveBeenCalledWith({
      additionalFiles: expect.arrayContaining([
        expect.objectContaining({
          archivePath: 'design_summaries/rocket_core_design_summary.tex',
          content: expect.stringContaining('\\begin{table}'),
        }),
        expect.objectContaining({
          archivePath: 'design_summaries/rocket_core_design_summary.md',
          content: expect.stringContaining('# Design Summary Report: rocket_core'),
        }),
        expect.objectContaining({
          archivePath: 'design_summaries/rocket_core_design_summary.typ',
          content: expect.stringContaining('#figure('),
        }),
        expect.objectContaining({
          archivePath: 'design_summaries/rocket_core_design_summary.csv',
          content: expect.stringContaining('Category,Metric,Value'),
        }),
        expect.objectContaining({
          archivePath: 'design_summaries/rocket_core_design_summary.txt',
          content: expect.stringContaining('ECOS STUDIO — DESIGN SUMMARY'),
        }),
      ]),
      outputPath: '/tmp/rocket package.tar.gz',
      expectedWorkspaceRevision: 7,
      workspaceHandle: 'workspace-handle-1',
    })
    expect(
      (api.exportSignoff.mock.calls[0]![0] as Record<string, unknown>).additionalFiles,
    ).toHaveLength(5)
    expect(api.writeProjectTextFile).not.toHaveBeenCalled()
    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'success',
        detail: expect.stringContaining('/tmp/rocket package.tar.gz'),
      }),
    )
  })

  it('uses the canonical TOML design key for the default archive name', async () => {
    const api = createApi()
    api.readParameters.mockResolvedValueOnce({ design: 'rocket_core' })
    const mounted = mountComposable(ref({ path: '/workspaces/active path' }))
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(api.saveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: '/workspaces/signoff/rocket_core_signoff_package.tar.gz',
      }),
    )
  })

  it('falls back to the workspace leaf for the default name', async () => {
    const api = createApi()
    api.readParameters.mockResolvedValueOnce({ Design: '   ' })
    const mounted = mountComposable(ref({ path: 'C:\\projects\\fallback_chip\\' }))
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(api.saveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'C:\\projects\\signoff\\fallback_chip_signoff_package.tar.gz',
        ensureDirectory: true,
      }),
    )
  })

  it('shows ECC RPC failure details', async () => {
    const api = createApi()
    api.exportSignoff.mockRejectedValueOnce(new Error('archive failed\ndisk full'))
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        detail: expect.stringContaining('archive failed'),
      }),
    )
    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.stringContaining('disk full') }),
    )
  })

  it('uses fallback details when the ECC RPC failure has no message', async () => {
    const api = createApi()
    api.exportSignoff.mockRejectedValueOnce(new Error(''))
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        detail: 'Export failed.',
      }),
    )
  })

  it('converts a non-Error rejection into useful error details', async () => {
    const api = createApi()
    api.saveFile.mockRejectedValueOnce('dialog bridge unavailable')
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        detail: 'dialog bridge unavailable',
      }),
    )
  })

  it.each([
    ['parameters read', 'readParameters'],
    ['save dialog', 'saveFile'],
    ['ECC RPC execution', 'exportSignoff'],
  ] as const)('shows an error toast when %s throws', async (_label, method) => {
    const api = createApi()
    const mounted = mountComposable()
    scope = mounted.scope
    api[method].mockRejectedValueOnce(new Error(`${method} exploded`))

    await mounted.result.exportSignoffPackage()
    await mounted.result.confirmSignoffPackageExport()

    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        detail: expect.stringContaining(`${method} exploded`),
      }),
    )
  })

  it('does not open the dialog when the workspace switches during parameter loading', async () => {
    const api = createApi()
    const parametersRead = deferred<Record<string, unknown> | null>()
    api.readParameters.mockImplementationOnce(() => parametersRead.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()
    const exportPromise = mounted.result.confirmSignoffPackageExport()
    await vi.waitFor(() => expect(api.readParameters).toHaveBeenCalledTimes(1))
    mounted.currentProject.value = { path: '/workspaces/b' }
    parametersRead.resolve({ Design: 'workspace_a' })
    await exportPromise

    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
  })

  it('suppresses a rejected parameter read after the workspace switches', async () => {
    const api = createApi()
    const parametersRead = deferred<Record<string, unknown> | null>()
    api.readParameters.mockImplementationOnce(() => parametersRead.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()
    const exportPromise = mounted.result.confirmSignoffPackageExport()
    await vi.waitFor(() => expect(api.readParameters).toHaveBeenCalledTimes(1))
    mounted.currentProject.value = { path: '/workspaces/b' }
    parametersRead.reject(new Error('stale workspace read failed'))
    await exportPromise

    expect(mounted.showToast).not.toHaveBeenCalled()
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(api.exportSignoff).not.toHaveBeenCalled()
  })

  it('does not execute when the workspace switches while the dialog is open', async () => {
    const api = createApi()
    const dialogResult = deferred<string | null>()
    api.saveFile.mockImplementationOnce(() => dialogResult.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()
    const exportPromise = mounted.result.confirmSignoffPackageExport()
    await vi.waitFor(() => expect(api.saveFile).toHaveBeenCalledTimes(1))
    mounted.currentProject.value = { path: '/workspaces/b' }
    dialogResult.resolve('/tmp/a.tar.gz')
    await exportPromise

    expect(api.exportSignoff).not.toHaveBeenCalled()
  })

  it('suppresses a successful RPC result after the workspace switches', async () => {
    const api = createApi()
    const rpcResult = deferred<{ outputPath: string }>()
    api.exportSignoff.mockImplementationOnce(() => rpcResult.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()
    const exportPromise = mounted.result.confirmSignoffPackageExport()
    await vi.waitFor(() => expect(api.exportSignoff).toHaveBeenCalledTimes(1))
    mounted.currentProject.value = { path: '/workspaces/b' }
    rpcResult.resolve({ outputPath: '/tmp/a.tar.gz' })
    await exportPromise

    expect(mounted.showToast).not.toHaveBeenCalled()
  })

  it('suppresses a rejected RPC result after the workspace switches', async () => {
    const api = createApi()
    const rpcResult = deferred<{ outputPath: string }>()
    api.exportSignoff.mockImplementationOnce(() => rpcResult.promise)
    const mounted = mountComposable(ref({ path: '/workspaces/a' }))
    scope = mounted.scope

    await mounted.result.exportSignoffPackage()
    const exportPromise = mounted.result.confirmSignoffPackageExport()
    await vi.waitFor(() => expect(api.exportSignoff).toHaveBeenCalledTimes(1))
    mounted.workspaceSession.value = {
      state: 'active',
      workspaceId: 'workspace-handle-2',
    }
    rpcResult.reject(new Error('stale export failed'))
    await exportPromise

    expect(mounted.showToast).not.toHaveBeenCalled()
  })

  it('propagates archive append failure and shows error toast when exportSignoff rejects with additionalFiles', async () => {
    const api = createApi()
    api.exportSignoff.mockRejectedValueOnce(
      new Error('Failed to append files to archive: permission denied'),
    )
    const mounted = mountComposable()
    scope = mounted.scope

    await openReviewAndConfirm(mounted)

    expect(api.exportSignoff).toHaveBeenCalledWith(
      expect.objectContaining({
        additionalFiles: expect.any(Array),
      }),
    )
    expect(mounted.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        summary: 'Failed to Export Signoff Package',
        detail: expect.stringContaining(
          'Failed to append files to archive: permission denied',
        ),
      }),
    )
  })
})
