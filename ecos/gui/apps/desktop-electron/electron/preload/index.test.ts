import {
  desktopApiEventChannels,
  desktopApiIpcChannels,
  desktopMenuEventIds,
  type DesktopApi,
} from '@ecos-studio/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { contextBridgeExposeInMainWorld, ipcRenderer } = vi.hoisted(() => ({
  contextBridgeExposeInMainWorld: vi.fn(),
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn(),
  },
}))

vi.mock('electron', () => ({
  webUtils: { getPathForFile: (file: File) => '/rtl/' + file.name },
  contextBridge: {
    exposeInMainWorld: contextBridgeExposeInMainWorld,
  },
  ipcRenderer,
}))

async function loadDesktopBridge() {
  vi.resetModules()
  await import('./index')
  expect(contextBridgeExposeInMainWorld).toHaveBeenCalledWith(
    'ecosDesktop',
    expect.any(Object),
  )
  return contextBridgeExposeInMainWorld.mock.calls
    .filter(([key]) => key === 'ecosDesktop')
    .at(-1)?.[1] as {
    getPathForFile: NonNullable<DesktopApi['getPathForFile']>
    chipViewer: DesktopApi['chipViewer']
    gdsViewer: NonNullable<DesktopApi['gdsViewer']>
    studioMeta: NonNullable<DesktopApi['studioMeta']>
    studioSources: NonNullable<DesktopApi['studioSources']>
    studioStorage: NonNullable<DesktopApi['studioStorage']>
    app: {
      getVersions(): Promise<unknown>
      getEnvironmentDoctor(): Promise<unknown>
      getQuickStartResources(): Promise<unknown>
      prepareQuickStartProject(name: string, token?: string): Promise<string>
      finalizeQuickStartProject(root: string, token: string): Promise<void>
      cleanupQuickStartProject(root: string, token: string): Promise<boolean>
    }
    shutdown: {
      cancel(): Promise<void>
      completeCleanup(request: unknown): Promise<void>
      getStatus(): Promise<unknown>
      onCleanupRequested(listener: (event: unknown) => void): () => void
      onStatusChanged(listener: (event: unknown) => void): () => void
      reviewOptions(): Promise<void>
    }
    backendWorkspace: {
      readEngineeringAnalysis(request: unknown): Promise<unknown>
      getArtifact(request: unknown): Promise<unknown>
      getChecklistEvidence(request: unknown): Promise<unknown>
      getOverview(): Promise<unknown>
      getStepDetail(request: unknown): Promise<unknown>
      refreshOverview(): Promise<unknown>
      onInvalidated(listener: (event: unknown) => void): () => void
    }
    backendProjectComparison: {
      closeProject(request: unknown): Promise<void>
      selectProject(request: unknown): Promise<unknown>
      getComparison(request: unknown): Promise<unknown>
      getExecutionSnapshot(request: unknown): Promise<unknown>
      getStepFindings(request: unknown): Promise<unknown>
      refreshComparison(request: unknown): Promise<unknown>
      onInvalidated(listener: (event: unknown) => void): () => void
      onExecutionInvalidated(listener: (event: unknown) => void): () => void
    }
    ecc: {
      events: {
        onEvent(listener: (event: unknown) => void): () => void
      }
      runtime: {
        engineeringSnapshot(request: unknown): Promise<unknown>
        operationProjection(): Promise<unknown>
        operationLog(request: unknown): Promise<unknown>
        onOperationProjectionInvalidated(listener: (event: unknown) => void): () => void
        waitForOperation(request: unknown): Promise<unknown>
      }
    }
    agent: {
      acknowledgeOptimizationEpisodeNotification(request: unknown): Promise<void>
      controlOptimizationEpisode(request: unknown): Promise<void>
      getModelSettings(request: unknown): Promise<unknown>
      interrupt(request: unknown): Promise<void>
      onEvent(listener: (event: unknown) => void): () => void
      onOptimizationProjectionInvalidated(listener: (event: unknown) => void): () => void
      optimizationProjection(): Promise<unknown>
      registerOperationAssociation(request: unknown): Promise<void>
      sendMessage(request: unknown): Promise<unknown>
      setModelSettings(request: unknown): Promise<unknown>
      start(request: unknown): Promise<void>
      startSession(request: unknown): Promise<unknown>
      codex: {
        getStatus(): Promise<unknown>
        install(): Promise<unknown>
        login(): Promise<unknown>
        recheck(): Promise<unknown>
        setBinPath(request: unknown): Promise<unknown>
        onProgress(listener: (event: unknown) => void): () => void
      }
    }
    dialog: {
      saveFile(options: unknown): Promise<unknown>
    }
    menu: {
      setActionEnabled(action: string, enabled: boolean): Promise<void>
    }
    resources: {
      getMirrorPreference(): Promise<unknown>
      setMirrorPreference(mode: string): Promise<unknown>
      install(request: unknown): Promise<unknown>
      onChanged(listener: () => void): () => void
      onUpdatesDetected(listener: (event: unknown) => void): () => void
    }
    projectManagement: {
      watchWorkspaceFlows(request: unknown): Promise<unknown>
      onWorkspaceFlowsChanged(listener: () => void): () => void
      importWorkspace(projectRoot: string): Promise<unknown>
      checkConsistency(projectRoot: string): Promise<unknown>
      repairConsistency(projectRoot: string): Promise<unknown>
    }
    workspace: {
      resetLayoutEdits(request: unknown): Promise<unknown>
      readLayoutEditSummary(request: unknown): Promise<unknown>
      openWaveformExternal(path: string): Promise<void>
      readProjectTextFile(path: string): Promise<unknown>
      listProjectDirectory(path: string): Promise<unknown>
      prepareProjectDirectoryReplacement(path: string): Promise<unknown>
      restoreProjectDirectoryReplacement(replacementId: string): Promise<unknown>
      finalizeProjectDirectoryReplacement(replacementId: string): Promise<unknown>
      retainProjectDirectoryReplacement(replacementId: string): Promise<unknown>
    }
    diagnostics: import('@ecos-studio/shared').WorkspaceDiagnosticsApi
    workspaceCreationModel: {
      validate(request: unknown): Promise<unknown>
    }
  }
}

describe('preload desktop bridge contract', () => {
  it('forwards manual layout history and reset to workspace IPC', async () => {
    const api = await loadDesktopBridge()
    const scope = { workspaceHandle: 'handle-1', step: 'routing' }
    ipcRenderer.invoke.mockResolvedValue(null)
    await api.workspace.readLayoutEditSummary(scope)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceReadLayoutEditSummary,
      scope,
    )
    const reset = { ...scope, commandId: 'reset', expectedWorkspaceRevision: 3 }
    await api.workspace.resetLayoutEdits(reset)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceResetLayoutEdits,
      reset,
    )
  })

  it('resolves a dropped file through Electron webUtils', async () => {
    expect((await loadDesktopBridge()).getPathForFile(new File([], 'top.v'))).toBe(
      '/rtl/top.v',
    )
  })
  it('exposes mirror preferences and forwards an install override', async () => {
    const api = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValue(undefined)
    await api.resources.getMirrorPreference()
    await api.resources.setMirrorPreference('github')
    const request = { resourceId: 'tool:ecc', mirrorMode: 'cnb' }
    await api.resources.install(request)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.resourcesGetMirrorPreference,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.resourcesSetMirrorPreference,
      'github',
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.resourcesInstall,
      request,
    )
  })

  it('forwards Studio storage through its dedicated channels', async () => {
    const bridge = await loadDesktopBridge()
    const roots = ['/work/demo']
    await bridge.studioStorage.inspect(roots)
    await bridge.studioStorage.openInFolder(roots[0]!)
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.studioStorageInspect, roots],
      [desktopApiIpcChannels.studioStorageOpenInFolder, roots[0]],
    ])
  })

  it('forwards source listing, editing, search, and comparison through dedicated channels', async () => {
    const { studioSources } = await loadDesktopBridge()
    const root = '/work/demo'
    const path = 'rtl/top.v'
    const workspace = '/work/demo/ws_01'
    const content = 'module test; endmodule'
    await studioSources.listFiles(root)
    await studioSources.readFile(root, path)
    await studioSources.writeFile(root, path, content)
    await studioSources.writeFile(root, path, content, 123)
    await studioSources.scaffoldTemplate(root, 'gcd')
    await studioSources.searchFiles(root, 'test')
    await studioSources.diffWorkspace(root, workspace)
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.studioSourcesListFiles, root],
      [desktopApiIpcChannels.studioSourcesReadFile, root, path],
      [desktopApiIpcChannels.studioSourcesWriteFile, root, path, content],
      [desktopApiIpcChannels.studioSourcesWriteFile, root, path, content, 123],
      [
        desktopApiIpcChannels.studioSourcesScaffoldTemplate,
        { targetDir: root, templateId: 'gcd' },
      ],
      [desktopApiIpcChannels.studioSourcesSearchFiles, root, 'test'],
      [desktopApiIpcChannels.studioSourcesDiffWorkspace, root, workspace],
    ])
  })

  it('forwards Studio metadata and project layout availability via the typed bridge', async () => {
    const bridge = await loadDesktopBridge()
    const root = '/work/demo'
    const patch = { specTargets: { maxDrcCount: 0 } }
    const pair = {
      workspacePath: '/work/demo/b',
      step: 'Route',
      projectComparison: {
        projectRoot: root,
        workspaceId: 'b',
        baselineWorkspaceId: 'a',
      },
    }
    await bridge.studioMeta.read(root)
    await bridge.studioMeta.update(root, patch)
    await bridge.chipViewer.canCompareProjectLayouts!(pair)
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.studioMetaRead, root],
      [desktopApiIpcChannels.studioMetaUpdate, root, patch],
      [desktopApiIpcChannels.chipViewerCanCompareProjectLayouts, pair],
    ])
  })

  it('exposes read-only Replay settings and launches through the viewer channel', async () => {
    const bridge = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValue({ enabled: true })
    await expect(bridge.chipViewer.replaySettings()).resolves.toEqual({ enabled: true })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.chipViewerReplaySettings,
    )
    const request = {
      projectPath: '/work/design/ws',
      step: 'replay',
      mode: 'replay',
    } as const
    await bridge.chipViewer.open(request)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.chipViewerOpen,
      request,
    )
  })
  it('forwards commands and removes viewer event subscriptions', async () => {
    const { chipViewer } = await loadDesktopBridge()
    const workspacePath = '/work/demo'
    const focus = {
      workspacePath,
      step: 'lvs',
      kind: 'lvs',
      name: 'clk',
      layer: 'M1',
    } as const
    const updating = { workspacePath, step: 'Route' }
    const reload = { workspacePath }
    const compare = { workspacePath, step: 'Route', baselineStep: 'Place' }
    await chipViewer.focusTarget(focus)
    await chipViewer.setTheme({ theme: 'light' })
    await chipViewer.notifySnapshotUpdating(updating)
    await chipViewer.reloadSnapshot(reload)
    await chipViewer.compareLayout(compare)
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.chipViewerFocusTarget, focus],
      [desktopApiIpcChannels.chipViewerSetTheme, { theme: 'light' }],
      [desktopApiIpcChannels.chipViewerNotifySnapshotUpdating, updating],
      [desktopApiIpcChannels.chipViewerReloadSnapshot, reload],
      [desktopApiIpcChannels.chipViewerCompareLayout, compare],
    ])

    for (const [subscribe, channel] of [
      [chipViewer.onStateChanged, desktopApiEventChannels.chipViewerStateChanged],
      [chipViewer.onSelectionChanged, desktopApiEventChannels.chipViewerSelectionChanged],
      [chipViewer.onResumeFlow!, desktopApiEventChannels.chipViewerResumeFlow],
    ] as const) {
      const listener = vi.fn()
      const unsubscribe = subscribe(listener)
      const [subscribedChannel, eventHandler] = ipcRenderer.on.mock.calls.at(-1)!
      expect(subscribedChannel).toBe(channel)
      const payload = { workspacePath, step: 'Route', mode: 'view' }
      eventHandler({ sender: 'private' }, payload)
      expect(listener).toHaveBeenCalledExactlyOnceWith(payload)
      unsubscribe()
      expect(ipcRenderer.removeListener).toHaveBeenCalledWith(channel, eventHandler)
    }
  })

  beforeEach(() => {
    contextBridgeExposeInMainWorld.mockReset()
    ipcRenderer.invoke.mockReset()
    ipcRenderer.on.mockReset()
    ipcRenderer.removeListener.mockReset()
    ipcRenderer.send.mockReset()
    delete process.env.ECOS_ELECTRON_SMOKE
  })

  it('exposes the Electron desktop bridge in the isolated renderer world', async () => {
    const bridge = await loadDesktopBridge()

    expect(bridge).toEqual(
      expect.objectContaining({
        app: expect.objectContaining({
          getVersions: expect.any(Function),
          getQuickStartResources: expect.any(Function),
        }),
        backendProjectComparison: expect.objectContaining({
          closeProject: expect.any(Function),
          selectProject: expect.any(Function),
          getComparison: expect.any(Function),
          getExecutionSnapshot: expect.any(Function),
          getStepFindings: expect.any(Function),
          refreshComparison: expect.any(Function),
        }),
        projectManagement: expect.objectContaining({
          readFrontendWorkspaceTexts: expect.any(Function),
        }),
        workspace: expect.objectContaining({
          readProjectTextFile: expect.any(Function),
        }),
      }),
    )
  })

  it('routes Project Comparison close through its typed IPC channel', async () => {
    const bridge = await loadDesktopBridge()
    const request = { projectComparisonContextId: 'context-1' }
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(
      bridge.backendProjectComparison.closeProject(request),
    ).resolves.toBeUndefined()
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.backendProjectComparisonCloseProject,
      request,
    )
  })

  it('forwards all diagnostic requests through the typed bridge', async () => {
    const { diagnostics } = await loadDesktopBridge()
    const projectPath = '/project'
    const request = {
      projectPath,
      workspacePath: '/project/ws',
      action: 'refresh_workspace',
    }
    for (const method of [
      'previewWorkspaceRepair',
      'applyWorkspaceRepair',
      'exportDiagnosticBundle',
    ] as const) {
      await diagnostics[method](request)
      expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
        desktopApiIpcChannels[method],
        request,
      )
    }
    await diagnostics.checkWorkspaceReadiness({
      projectPath,
      workspacePath: '/project/ws',
      mode: 'deep',
    })
    await diagnostics.inspectProjectDoctor({ projectPath })
    await diagnostics.repairProjectDoctor({ projectPath, action: 'fix' })
    expect(ipcRenderer.invoke.mock.calls.slice(-3)).toEqual([
      [
        desktopApiIpcChannels.checkWorkspaceReadiness,
        { projectPath, workspacePath: '/project/ws', mode: 'deep' },
      ],
      [desktopApiIpcChannels.inspectProjectDoctor, { projectPath }],
      [desktopApiIpcChannels.repairProjectDoctor, { projectPath, action: 'fix' }],
    ])
  })

  it('routes Workspace creation validation through its typed IPC channel', async () => {
    const bridge = await loadDesktopBridge()
    const request = {
      projectRoot: '/work/demo',
      targetDirectory: '/work/demo/ws_1',
      workspaceBindings: { inputs: {} },
      workspaceSpec: {},
    }
    const result = { availability: 'checked', issues: [] }
    ipcRenderer.invoke.mockResolvedValueOnce(result)

    await expect(bridge.workspaceCreationModel.validate(request)).resolves.toEqual(result)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceCreationValidate,
      request,
    )
  })

  it('routes visible workspace Flow reads and change subscriptions through scoped channels', async () => {
    const bridge = await loadDesktopBridge()
    const request = { projects: [{ projectRoot: '/project', workspaceIds: ['ws_1'] }] }
    ipcRenderer.invoke.mockResolvedValueOnce({})
    await bridge.projectManagement.watchWorkspaceFlows(request)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.projectManagementWatchWorkspaceFlows,
      request,
    )
    const unsubscribe = bridge.projectManagement.onWorkspaceFlowsChanged(vi.fn())
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.projectWorkspaceFlowsChanged,
      expect.any(Function),
    )
    unsubscribe()
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.projectWorkspaceFlowsChanged,
      expect.any(Function),
    )
  })

  it('routes Project execution queries and invalidation through typed channels', async () => {
    const bridge = await loadDesktopBridge()
    const request = { projectComparisonContextId: 'context-1' }
    const result = { data: { operations: [] }, generation: 0, ok: true }
    ipcRenderer.invoke.mockResolvedValueOnce(result)

    await expect(
      bridge.backendProjectComparison.getExecutionSnapshot(request),
    ).resolves.toEqual(result)
    const listener = vi.fn()
    const unsubscribe = bridge.backendProjectComparison.onExecutionInvalidated(listener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1]
    eventListener?.({}, { generation: 1, projectComparisonContextId: 'context-1' })
    unsubscribe()

    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.backendProjectComparisonGetExecutionSnapshot,
      request,
    )
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.backendProjectExecutionInvalidated,
      eventListener,
    )
    expect(listener).toHaveBeenCalledWith({
      generation: 1,
      projectComparisonContextId: 'context-1',
    })
  })

  it('routes the path-free Step Findings query through its typed channel', async () => {
    const bridge = await loadDesktopBridge()
    const request = {
      projectComparisonContextId: 'context-1',
      projectWorkspaceId: 'ws_1',
      step: 'Route',
    }
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, code: 'FINDINGS_READ_FAILED' })

    await bridge.backendProjectComparison.getStepFindings(request)

    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.backendProjectComparisonGetStepFindings,
      request,
    )
  })

  it('routes bridge calls through shared IPC channel constants', async () => {
    const bridge = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValueOnce({ gui: '0.1.0-test' })
    ipcRenderer.invoke.mockResolvedValueOnce({
      design: null,
      diagnostics: [],
      pdk: null,
    })
    ipcRenderer.invoke.mockResolvedValueOnce('module top; endmodule')
    ipcRenderer.invoke.mockResolvedValueOnce([
      { name: 'top.v', path: '/work/demo/origin/top.v', type: 'file' },
    ])
    ipcRenderer.invoke.mockResolvedValueOnce({
      id: 'replacement-demo-1',
      targetPath: '/work/demo',
      backupPath: '/work/.demo.replace-backup',
    })
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(bridge.app.getVersions()).resolves.toEqual({ gui: '0.1.0-test' })
    await expect(bridge.app.getQuickStartResources()).resolves.toEqual({
      design: null,
      diagnostics: [],
      pdk: null,
    })
    await expect(bridge.workspace.readProjectTextFile('rtl/top.sv')).resolves.toBe(
      'module top; endmodule',
    )
    await expect(
      bridge.workspace.listProjectDirectory('/work/demo/origin'),
    ).resolves.toEqual([{ name: 'top.v', path: '/work/demo/origin/top.v', type: 'file' }])
    const replacement = {
      id: 'replacement-demo-1',
      targetPath: '/work/demo',
      backupPath: '/work/.demo.replace-backup',
    }
    await expect(
      bridge.workspace.prepareProjectDirectoryReplacement('/work/demo'),
    ).resolves.toEqual(replacement)
    await expect(
      bridge.workspace.restoreProjectDirectoryReplacement(replacement.id),
    ).resolves.toBeUndefined()
    await expect(
      bridge.workspace.finalizeProjectDirectoryReplacement(replacement.id),
    ).resolves.toBeUndefined()
    await expect(
      bridge.workspace.retainProjectDirectoryReplacement(replacement.id),
    ).resolves.toBeUndefined()

    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      desktopApiIpcChannels.appGetVersions,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      desktopApiIpcChannels.appGetQuickStartResources,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      desktopApiIpcChannels.workspaceReadProjectTextFile,
      'rtl/top.sv',
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      4,
      desktopApiIpcChannels.workspaceListProjectDirectory,
      '/work/demo/origin',
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      5,
      desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement,
      '/work/demo',
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      6,
      desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
      replacement.id,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      7,
      desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
      replacement.id,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      8,
      desktopApiIpcChannels.workspaceRetainProjectDirectoryReplacement,
      replacement.id,
    )
  })

  it('routes ECC environment diagnostics through the shared channel', async () => {
    const bridge = await loadDesktopBridge()
    const result = {
      summary: {
        status: 'ok',
        checked: 1,
        failed: 0,
        attention: 0,
        detail: 'ecc 0.1.0a12',
        installedAt: null,
      },
      components: [],
      projectPath: null,
    }
    ipcRenderer.invoke.mockResolvedValueOnce(result)

    await expect(bridge.app.getEnvironmentDoctor()).resolves.toEqual(result)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.appGetEnvironmentDoctor,
    )
  })

  it('routes Backend Workspace queries and invalidation through typed channels', async () => {
    const bridge = await loadDesktopBridge()
    const overview = {
      generation: 0,
      overview: { identity: { workspaceName: 'Workspace A' } },
      workspaceContextId: 'workspace-context-1',
    }
    ipcRenderer.invoke.mockResolvedValue(overview)
    const detailRequest = {
      stepId: 'Place',
      workspaceContextId: 'workspace-context-1',
      workspaceRevision: 9,
    }

    await expect(bridge.backendWorkspace.getOverview()).resolves.toEqual(overview)
    await expect(bridge.backendWorkspace.getStepDetail(detailRequest)).resolves.toEqual(
      overview,
    )
    await expect(
      bridge.backendWorkspace.getArtifact({
        artifactId: 'layout-place',
        workspaceContextId: 'workspace-context-1',
        workspaceRevision: 9,
      }),
    ).resolves.toEqual(overview)
    await expect(
      bridge.backendWorkspace.getChecklistEvidence({
        findingId: 'place.drc',
        workspaceContextId: 'workspace-context-1',
        workspaceRevision: 9,
      }),
    ).resolves.toEqual(overview)
    await expect(bridge.backendWorkspace.refreshOverview()).resolves.toEqual(overview)
    const analysis = { workspacePath: '/project/ws-a', domain: 'physical' }
    await expect(
      bridge.backendWorkspace.readEngineeringAnalysis(analysis),
    ).resolves.toEqual(overview)
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      desktopApiIpcChannels.backendWorkspaceReadEngineeringAnalysis,
      analysis,
    )

    const listener = vi.fn()
    const unsubscribe = bridge.backendWorkspace.onInvalidated(listener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1]
    eventListener?.({}, { generation: 1, workspaceContextId: 'workspace-context-1' })
    unsubscribe()

    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      desktopApiIpcChannels.backendWorkspaceGetOverview,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      desktopApiIpcChannels.backendWorkspaceGetStepDetail,
      detailRequest,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      desktopApiIpcChannels.backendWorkspaceGetArtifact,
      {
        artifactId: 'layout-place',
        workspaceContextId: 'workspace-context-1',
        workspaceRevision: 9,
      },
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      4,
      desktopApiIpcChannels.backendWorkspaceGetChecklistEvidence,
      {
        findingId: 'place.drc',
        workspaceContextId: 'workspace-context-1',
        workspaceRevision: 9,
      },
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      5,
      desktopApiIpcChannels.backendWorkspaceRefreshOverview,
    )
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.backendWorkspaceInvalidated,
      eventListener,
    )
    expect(listener).toHaveBeenCalledWith({
      generation: 1,
      workspaceContextId: 'workspace-context-1',
    })
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.backendWorkspaceInvalidated,
      eventListener,
    )
  })

  it('routes project workspace imports through the narrow main-owned picker channel', async () => {
    const bridge = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValueOnce({ status: 'cancelled' })

    await expect(bridge.projectManagement.importWorkspace('/work/gcd')).resolves.toEqual({
      status: 'cancelled',
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.projectManagementImportWorkspace,
      '/work/gcd',
    )
  })

  it('routes project consistency check and repair through the project management channels', async () => {
    const bridge = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValueOnce({
      doctor: 'project',
      status: 'failed',
      projectRoot: '/work/gcd',
      checked: 2,
      inconsistent: 1,
      findings: [],
    })
    ipcRenderer.invoke.mockResolvedValueOnce({
      doctor: 'project',
      status: 'fixed',
      projectRoot: '/work/gcd',
      checked: 2,
      inconsistent: 1,
      fixed: 1,
      findings: [],
    })

    await expect(bridge.projectManagement.checkConsistency('/work/gcd')).resolves.toEqual(
      expect.objectContaining({ status: 'failed' }),
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.projectManagementCheckConsistency,
      '/work/gcd',
    )
    await expect(
      bridge.projectManagement.repairConsistency('/work/gcd'),
    ).resolves.toEqual(expect.objectContaining({ status: 'fixed' }))
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.projectManagementRepairConsistency,
      '/work/gcd',
    )
  })

  it('routes external waveform opens through the scoped workspace channel', async () => {
    const bridge = await loadDesktopBridge()
    const waveformPath = String.raw`C:\work\cpu\trace.vcd`
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(
      bridge.workspace.openWaveformExternal(waveformPath),
    ).resolves.toBeUndefined()
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceOpenWaveformExternal,
      waveformPath,
    )
  })

  it('forwards GDS viewer discovery and KLayout launch requests through IPC', async () => {
    const bridge = await loadDesktopBridge()
    const findReq = { workspacePath: '/work/ws', step: 'harden' }
    const openReq = { gdsPath: '/work/ws/21_harden_ecc/output/gcd_harden.gds' }
    ipcRenderer.invoke
      .mockResolvedValueOnce({ gdsPath: openReq.gdsPath, stepDirectory: '21_harden_ecc' })
      .mockResolvedValueOnce({ gdsPath: openReq.gdsPath, executable: '/usr/bin/klayout' })

    await expect(bridge.gdsViewer.findStepGds(findReq)).resolves.toMatchObject({
      gdsPath: openReq.gdsPath,
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.gdsViewerFindStepGds,
      findReq,
    )
    await expect(bridge.gdsViewer.open(openReq)).resolves.toMatchObject({
      executable: '/usr/bin/klayout',
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.gdsViewerOpen,
      openReq,
    )
  })

  it('routes runtime operation waits through the shared IPC channel constant', async () => {
    const bridge = await loadDesktopBridge()
    const request = { operationId: 'operation-1', workspaceHandle: 'workspace-handle-1' }
    ipcRenderer.invoke.mockResolvedValueOnce({
      operationId: 'operation-1',
      state: 'succeeded',
    })

    await expect(bridge.ecc.runtime.waitForOperation(request)).resolves.toMatchObject({
      operationId: 'operation-1',
      state: 'succeeded',
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.eccRuntimeWaitForOperation,
      request,
    )
  })

  it('exposes the authoritative background Operation projection', async () => {
    const bridge = await loadDesktopBridge()
    const listener = vi.fn()
    ipcRenderer.invoke.mockResolvedValueOnce({ generation: 3, operations: [] })

    await expect(bridge.ecc.runtime.operationProjection()).resolves.toEqual({
      generation: 3,
      operations: [],
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.eccRuntimeOperationProjection,
    )

    const logRequest = { operationId: 'operation-1', workspaceHandle: 'handle-1' }
    ipcRenderer.invoke.mockResolvedValueOnce({ content: 'log', truncated: false })
    await expect(bridge.ecc.runtime.operationLog(logRequest)).resolves.toEqual({
      content: 'log',
      truncated: false,
    })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.eccRuntimeOperationLog,
      logRequest,
    )

    const unsubscribe = bridge.ecc.runtime.onOperationProjectionInvalidated(listener)
    const eventListener = ipcRenderer.on.mock.calls.find(
      ([channel]) =>
        channel === desktopApiEventChannels.eccRuntimeOperationProjectionInvalidated,
    )?.[1]
    eventListener?.({}, { generation: 4 })
    expect(listener).toHaveBeenCalledWith({ generation: 4 })
    unsubscribe()
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.eccRuntimeOperationProjectionInvalidated,
      eventListener,
    )
  })

  it('routes shutdown status and Renderer cleanup through typed channels', async () => {
    const bridge = await loadDesktopBridge()
    const cleanupListener = vi.fn()
    ipcRenderer.invoke.mockResolvedValueOnce({ state: 'draining' })

    await expect(bridge.shutdown.getStatus()).resolves.toEqual({ state: 'draining' })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.shutdownGetStatus,
    )

    bridge.shutdown.onCleanupRequested(cleanupListener)
    const eventListener = ipcRenderer.on.mock.calls.find(
      ([channel]) => channel === desktopApiEventChannels.shutdownCleanupRequested,
    )?.[1]
    eventListener?.({}, { attemptId: 'attempt-1' })
    expect(cleanupListener).toHaveBeenCalledWith({ attemptId: 'attempt-1' })

    ipcRenderer.invoke.mockResolvedValueOnce(undefined)
    await bridge.shutdown.completeCleanup({ attemptId: 'attempt-1', ok: true })
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.shutdownCompleteCleanup,
      { attemptId: 'attempt-1', ok: true },
    )
  })

  it('routes agent requests and events through shared IPC channels', async () => {
    const bridge = await loadDesktopBridge()
    const session = {
      providerId: 'ecos_agent',
      sessionId: 'gui-session-1',
    }
    const listener = vi.fn()
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)
    ipcRenderer.invoke.mockResolvedValueOnce(session)
    ipcRenderer.invoke.mockResolvedValueOnce({
      messageId: 'message-1',
      sessionId: session.sessionId,
    })
    ipcRenderer.invoke.mockResolvedValueOnce({ model: 'gpt-test' })
    ipcRenderer.invoke.mockResolvedValueOnce({
      model: 'gpt-test',
      reasoningEffort: 'high',
    })
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(
      bridge.agent.start({ providerId: session.providerId }),
    ).resolves.toBeUndefined()
    await expect(bridge.agent.startSession(session)).resolves.toEqual(session)
    await expect(
      bridge.agent.sendMessage({ ...session, directory: '/work/demo', message: '1' }),
    ).resolves.toEqual({
      messageId: 'message-1',
      sessionId: session.sessionId,
    })
    await expect(bridge.agent.getModelSettings(session)).resolves.toEqual({
      model: 'gpt-test',
    })
    await expect(
      bridge.agent.setModelSettings({ ...session, reasoningEffort: 'high' }),
    ).resolves.toMatchObject({ reasoningEffort: 'high' })
    await expect(bridge.agent.interrupt(session)).resolves.toBeUndefined()
    const unsubscribe = bridge.agent.onEvent(listener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1]
    eventListener?.({}, { ...session, text: 'Select language', type: 'message' })
    unsubscribe()

    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      desktopApiIpcChannels.agentStart,
      { providerId: session.providerId },
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      desktopApiIpcChannels.agentStartSession,
      session,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      desktopApiIpcChannels.agentSendMessage,
      { ...session, directory: '/work/demo', message: '1' },
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      4,
      desktopApiIpcChannels.agentGetModelSettings,
      session,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      5,
      desktopApiIpcChannels.agentSetModelSettings,
      { ...session, reasoningEffort: 'high' },
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      6,
      desktopApiIpcChannels.agentInterrupt,
      session,
    )
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.agentEvent,
      expect.any(Function),
    )
    expect(listener).toHaveBeenCalledWith({
      ...session,
      text: 'Select language',
      type: 'message',
    })
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.agentEvent,
      eventListener,
    )
  })

  it('exposes the recoverable Agent Optimization Episode projection', async () => {
    const bridge = await loadDesktopBridge()
    const listener = vi.fn()
    const request = {
      action: 'pause',
      episodeId: 'episode-1',
      providerId: 'ecos_agent',
      sessionId: 'session-1',
    }
    ipcRenderer.invoke.mockResolvedValueOnce({ episodes: [], generation: 4 })
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(bridge.agent.optimizationProjection()).resolves.toEqual({
      episodes: [],
      generation: 4,
    })
    await expect(
      bridge.agent.controlOptimizationEpisode(request),
    ).resolves.toBeUndefined()
    await expect(
      bridge.agent.acknowledgeOptimizationEpisodeNotification({
        episodeId: 'episode-1',
        providerId: 'ecos_agent',
        sessionId: 'session-1',
        state: 'completed',
      }),
    ).resolves.toBeUndefined()
    const unsubscribe = bridge.agent.onOptimizationProjectionInvalidated(listener)
    const eventListener = ipcRenderer.on.mock.calls.find(
      ([channel]) =>
        channel === desktopApiEventChannels.agentOptimizationProjectionInvalidated,
    )?.[1]
    eventListener?.({}, { generation: 5 })
    unsubscribe()

    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      desktopApiIpcChannels.agentOptimizationProjection,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      desktopApiIpcChannels.agentOptimizationControl,
      request,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      desktopApiIpcChannels.agentOptimizationNotificationAck,
      expect.objectContaining({ episodeId: 'episode-1', state: 'completed' }),
    )
    expect(listener).toHaveBeenCalledWith({ generation: 5 })
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.agentOptimizationProjectionInvalidated,
      eventListener,
    )
  })

  it('routes agent operation association registration through its IPC channel', async () => {
    const bridge = await loadDesktopBridge()
    const request = {
      command: 'workspace.run',
      operationId: 'operation-1',
      providerId: 'ecos_agent',
      sessionId: 'gui-session-1',
    }
    ipcRenderer.invoke.mockResolvedValue(undefined)

    await expect(
      bridge.agent.registerOperationAssociation(request),
    ).resolves.toBeUndefined()
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.agentRegisterOperationAssociation,
      request,
    )
  })

  it('routes Codex dependency helpers through shared IPC channels', async () => {
    const bridge = await loadDesktopBridge()
    const status = {
      authState: 'unknown',
      platformSupportsInstall: true,
      state: 'missing',
    }
    const progressListener = vi.fn()
    ipcRenderer.invoke.mockResolvedValue(status)

    await expect(bridge.agent.codex.getStatus()).resolves.toEqual(status)
    await expect(bridge.agent.codex.install()).resolves.toEqual(status)
    await expect(bridge.agent.codex.recheck()).resolves.toEqual(status)
    await expect(bridge.agent.codex.setBinPath({ path: '/bin/codex' })).resolves.toEqual(
      status,
    )
    const unsubscribe = bridge.agent.codex.onProgress(progressListener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1]
    eventListener?.({}, { message: 'downloading', phase: 'downloading', progress: 0.2 })
    unsubscribe()

    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.agentCodexGetStatus,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.agentCodexInstall,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.agentCodexRecheck,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.agentCodexSetBinPath,
      { path: '/bin/codex' },
    )
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.agentCodexProgress,
      expect.any(Function),
    )
    expect(progressListener).toHaveBeenCalledWith({
      message: 'downloading',
      phase: 'downloading',
      progress: 0.2,
    })
  })

  it('routes resource registry change notifications through the shared event channel', async () => {
    const bridge = await loadDesktopBridge()
    const listener = vi.fn()

    const unsubscribe = bridge.resources.onChanged(listener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1] as
      | ((event: unknown) => void)
      | undefined
    eventListener?.({})
    unsubscribe()

    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.resourcesChanged,
      expect.any(Function),
    )
    expect(listener).toHaveBeenCalledTimes(1)
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.resourcesChanged,
      eventListener,
    )
  })

  it('routes resource updates-detected notifications through the shared event channel', async () => {
    const bridge = await loadDesktopBridge()
    const listener = vi.fn()
    const payload = {
      resources: [
        {
          resource_id: 'tool:yosys',
          display_name: 'Yosys',
          update_kind: 'version',
          installed_version: '0.61',
          latest_version: '0.62',
        },
      ],
    }

    const unsubscribe = bridge.resources.onUpdatesDetected(listener)
    const eventListener = ipcRenderer.on.mock.calls.at(-1)?.[1] as
      | ((event: unknown, payload: unknown) => void)
      | undefined
    eventListener?.({}, payload)
    unsubscribe()

    expect(ipcRenderer.on).toHaveBeenCalledWith(
      desktopApiEventChannels.resourcesUpdatesDetected,
      expect.any(Function),
    )
    expect(listener).toHaveBeenCalledWith(payload)
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      desktopApiEventChannels.resourcesUpdatesDetected,
      eventListener,
    )
  })

  it('routes Engineering Snapshot reads through the shared IPC channel constant', async () => {
    const bridge = await loadDesktopBridge()
    const request = { workspaceHandle: 'workspace-handle-1' }
    const result = { workspaceId: 'workspace-1', workspaceRevision: 7 }
    ipcRenderer.invoke.mockResolvedValueOnce(result)

    await expect(bridge.ecc.runtime.engineeringSnapshot(request)).resolves.toEqual(result)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.eccRuntimeEngineeringSnapshot,
      request,
    )
  })

  it('routes Save As and menu enabled-state calls through shared IPC channels', async () => {
    const bridge = await loadDesktopBridge()
    const options = {
      title: 'Export Signoff Package',
      defaultPath: '/exports/gcd_signoff_package.tar.gz',
      filters: [{ name: 'Tarball', extensions: ['tar.gz'] }],
    }
    ipcRenderer.invoke.mockResolvedValueOnce(options.defaultPath)
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(bridge.dialog.saveFile(options)).resolves.toBe(options.defaultPath)
    await expect(
      bridge.menu.setActionEnabled(desktopMenuEventIds.exportSignoffPackage, true),
    ).resolves.toBeUndefined()

    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      desktopApiIpcChannels.dialogSaveFile,
      options,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      desktopApiIpcChannels.menuSetActionEnabled,
      desktopMenuEventIds.exportSignoffPackage,
      true,
    )
  })

  it('only exposes the smoke-test bridge when smoke mode is enabled', async () => {
    await loadDesktopBridge()

    expect(contextBridgeExposeInMainWorld).not.toHaveBeenCalledWith(
      'electronSmoke',
      expect.any(Object),
    )

    contextBridgeExposeInMainWorld.mockReset()
    vi.resetModules()
    process.env.ECOS_ELECTRON_SMOKE = '1'

    await import('./index')
    const smokeBridge = contextBridgeExposeInMainWorld.mock.calls.find(
      ([name]) => name === 'electronSmoke',
    )?.[1] as {
      complete(): void
      failed(message: string): void
    }
    smokeBridge.complete()
    smokeBridge.failed('missing bridge')

    expect(ipcRenderer.send).toHaveBeenCalledWith('ecos-smoke:complete')
    expect(ipcRenderer.send).toHaveBeenCalledWith('ecos-smoke:failed', 'missing bridge')
  })
})

it('forwards the Quick Start allocation token to the three storage IPC handlers', async () => {
  const bridge = await loadDesktopBridge()
  await bridge.app.prepareQuickStartProject('gcd', 'token')
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
    desktopApiIpcChannels.appPrepareQuickStartProject,
    'gcd',
    'token',
  )
  await bridge.app.finalizeQuickStartProject('/runs/gcd', 'token')
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
    desktopApiIpcChannels.appFinalizeQuickStartProject,
    '/runs/gcd',
    'token',
  )
  await bridge.app.cleanupQuickStartProject('/runs/gcd', 'token')
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
    desktopApiIpcChannels.appCleanupQuickStartProject,
    '/runs/gcd',
    'token',
  )
})
