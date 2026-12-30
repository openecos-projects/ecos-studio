import {
  desktopApiEventChannels,
  desktopApiIpcChannels,
  desktopMenuEventIds,
  type DesktopApi,
  type DesktopCopilotApi,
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
    timingEstimate: NonNullable<DesktopApi['timingEstimate']>
    areaEstimate: NonNullable<DesktopApi['areaEstimate']>
    aiRunner: NonNullable<DesktopApi['aiRunner']>
    copilot: DesktopCopilotApi
    ecosup: DesktopApi['ecosup']
    getPathForFile: NonNullable<DesktopApi['getPathForFile']>
    eccMcp: { getStatus(): Promise<unknown> }
    chipViewer: DesktopApi['chipViewer']
    gdsViewer: NonNullable<DesktopApi['gdsViewer']>
    studioMeta: NonNullable<DesktopApi['studioMeta']>
    aiWorkspace: NonNullable<DesktopApi['aiWorkspace']>
    studioSources: NonNullable<DesktopApi['studioSources']>
    studioStorage: NonNullable<DesktopApi['studioStorage']>
    runtime: {
      frontend: DesktopApi['runtime']['frontend']
      flow: { runStep(request: unknown): Promise<unknown> }
    }
    app: {
      getVersions(): Promise<unknown>
      getEnvironmentDoctor(): Promise<unknown>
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
      readQualityAnalysis(request: unknown): Promise<unknown>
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
      readManifest(projectRoot: string): Promise<unknown>
      watchWorkspaceFlows(request: unknown): Promise<unknown>
      onWorkspaceFlowsChanged(listener: () => void): () => void
      importWorkspace(projectRoot: string): Promise<unknown>
      checkConsistency(projectRoot: string): Promise<unknown>
      repairConsistency(projectRoot: string): Promise<unknown>
    }
    workspace: Pick<
      DesktopApi['workspace'],
      'previewSlim' | 'slimIntermediates' | 'experimentReadiness' | 'exportReceipt'
    > & {
      resetLayoutEdits(request: unknown): Promise<unknown>
      readLayoutEditSummary(request: unknown): Promise<unknown>
      openWaveformExternal(path: string): Promise<void>
      updateFrontendReview(update: unknown): Promise<void>
      readProjectTextFile(path: string): Promise<unknown>
      prepareProjectDirectoryReplacement(path: string): Promise<unknown>
      restoreProjectDirectoryReplacement(replacementId: string): Promise<unknown>
      finalizeProjectDirectoryReplacement(replacementId: string): Promise<unknown>
      retainProjectDirectoryReplacement(replacementId: string): Promise<unknown>
    }
    diagnostics: DesktopApi['diagnostics']
    workspaceResources: {
      resolveStepInfo(request: unknown): Promise<unknown>
    }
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

  it('forwards Review settings', async () => {
    const bridge = await loadDesktopBridge()
    const request = {
      root: '/work/demo',
      settings: {
        review_sdc: '/work/demo/home/review-412fd348-9543-4577-a6ce-8d9d60d5c152.sdc',
      },
      generatedSdc: {
        clock: 'clk',
        frequencyMHz: 100,
        inputDelayNs: 1,
        outputDelayNs: 1,
        inputs: ['en'],
      },
    }
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)
    await bridge.workspace.updateFrontendReview(request)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceUpdateFrontendReview,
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

  it('forwards Studio metadata via the typed bridge', async () => {
    const bridge = await loadDesktopBridge()
    const root = '/work/demo'
    const patch = { specTargets: { maxDrcCount: 0 } }
    await bridge.studioMeta.read(root)
    await bridge.studioMeta.update(root, patch)
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.studioMetaRead, root],
      [desktopApiIpcChannels.studioMetaUpdate, root, patch],
    ])
  })
  it('exposes the Copilot commands and strips the Electron event from subscriptions', async () => {
    const { copilot } = await loadDesktopBridge()
    const config = { mode: 'byok' } as const
    const message = { prompt: 'Inspect workspace' }
    await copilot.diagnoseAiProvider(config)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.copilotDiagnoseAiProvider,
      config,
    )
    await copilot.discoverLocalModels()
    await copilot.setSessionApiKey('temp', 'http://localhost')
    await copilot.selectThread('thread')
    await copilot.confirmProjectConfigProposal('p')
    await copilot.focusLayoutTarget({ kind: 'net', name: 'clk' })
    expect(ipcRenderer.invoke.mock.calls.slice(-5)).toEqual([
      [desktopApiIpcChannels.copilotDiscoverLocalModels],
      [
        desktopApiIpcChannels.copilotSetSessionApiKey,
        { key: 'temp', endpoint: 'http://localhost' },
      ],
      [desktopApiIpcChannels.copilotSelectThread, 'thread'],
      [desktopApiIpcChannels.copilotConfirmProjectConfigProposal, 'p'],
      [
        desktopApiIpcChannels.copilotFocusLayoutTarget,
        { target: { kind: 'net', name: 'clk' }, options: undefined },
      ],
    ])
    await copilot.applyRtlProposal('rtl')
    await copilot.runFastcheck('rtl')
    await copilot.applyMacroProposal('macro')
    await copilot.getStatus()
    await copilot.saveConfig(config)
    await copilot.clearApiKey()
    await copilot.sendMessage(message)
    await copilot.abort('run')
    await copilot.getHistory('/workspace')
    await copilot.clearHistory()
    expect(ipcRenderer.invoke.mock.calls.slice(-10)).toEqual([
      [desktopApiIpcChannels.applyRtlProposal, 'rtl'],
      [desktopApiIpcChannels.runFastcheck, 'rtl'],
      [desktopApiIpcChannels.applyMacroProposal, 'macro'],
      [desktopApiIpcChannels.copilotGetStatus],
      [desktopApiIpcChannels.copilotSaveConfig, config],
      [desktopApiIpcChannels.copilotClearApiKey],
      [desktopApiIpcChannels.copilotSendMessage, message],
      [desktopApiIpcChannels.copilotAbort, 'run'],
      [desktopApiIpcChannels.copilotGetHistory, '/workspace'],
      [desktopApiIpcChannels.copilotClearHistory, undefined],
    ])
    const listener = vi.fn()
    const unsubscribe = copilot.onEvent(listener)
    const [channel, handler] = ipcRenderer.on.mock.calls.at(-1)!
    const payload = { runId: 'run', type: 'text.delta', text: 'Result' }
    expect(channel).toBe(desktopApiEventChannels.copilotEvent)
    handler({ sender: 'private' }, payload)
    expect(listener).toHaveBeenCalledWith(payload)
    unsubscribe()
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(channel, handler)
  })

  it('preserves structured failures only on the matching bridge operations', async () => {
    const bridge = await loadDesktopBridge()
    const manifest = () => bridge.projectManagement.readManifest('/p')
    const failures = [
      ['ENOENT', manifest],
      ['ENOTDIR', manifest],
      [
        'STUDIO_SOURCE_WRITE_CONFLICT',
        () => bridge.studioSources.writeFile('/p', 'a.sdc', ''),
      ],
      [
        'ECC_TIMING_ESTIMATE_TIMEOUT',
        () => bridge.timingEstimate.run({ targetProfile: 'free', workspacePath: '/w' }),
      ],
    ] as const
    for (const [code, invoke] of failures) {
      const error = {
        name: 'Error',
        message: 'failed',
        code,
        diagnostic: { summary: 'failure' },
        details: { stage: 'post_synth_sta' },
      }
      ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, error })
      await expect(invoke()).rejects.toBe(error)
      ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, error })
      const other = bridge.app.getVersions()
      await expect(other).rejects.toBeInstanceOf(Error)
      await expect(other).rejects.toMatchObject(error)
    }
  })

  it('keeps diagnostic reports when a single Review check finds violations', async () => {
    const bridge = await loadDesktopBridge()
    const error = {
      name: 'EccRuntimeServiceError',
      code: 'command_failed',
      message: 'command_failed',
      details: { data: { selection: { target: 'clockcross', outcome: 'violations' } } },
    }
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, error })
    await expect(
      bridge.runtime.flow
        .runStep({ step: 'review.cdc' })
        .catch((e) => structuredClone(e)),
    ).resolves.toEqual(error)
  })

  it('preserves serializable flow resource warnings', async () => {
    const bridge = await loadDesktopBridge()
    const error = {
      name: 'Error',
      message: 'Update available',
      code: 'RESOURCE_UPDATE_AVAILABLE',
      details: { resources: [{ id: 'lib' }] },
    }
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, error })
    await expect(
      bridge.runtime.flow.runStep({ step: 'review' }).catch((e) => structuredClone(e)),
    ).resolves.toEqual(error)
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
    await chipViewer.focusTarget(focus)
    await chipViewer.setTheme({ theme: 'light' })
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [desktopApiIpcChannels.chipViewerFocusTarget, focus],
      [desktopApiIpcChannels.chipViewerSetTheme, { theme: 'light' }],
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

  it('routes visual Chip Viewer requests through their typed channels', async () => {
    const bridge = await loadDesktopBridge()
    const target = { projectPath: '/work/demo', step: 'Floorplan' }
    const overlay = { ...target, kind: 'rudy', focusPeak: true } as const
    const focus = { ...target, kind: 'lvs', target: 'group-1' } as const
    const capture = { ...target, outputPath: 'viewport.png', width: 640 }
    const result = { path: '/work/demo/viewport.png', width: 640, height: 480 }
    ipcRenderer.invoke
      .mockResolvedValueOnce({ active: true, kind: 'rudy' })
      .mockResolvedValueOnce({ focused: false, kind: 'lvs' })
      .mockResolvedValueOnce(result)

    await expect(bridge.chipViewer.setOverlay(overlay)).resolves.toEqual({
      active: true,
      kind: 'rudy',
    })
    await expect(bridge.chipViewer.visualFocusTarget(focus)).resolves.toEqual({
      focused: false,
      kind: 'lvs',
    })
    await expect(bridge.chipViewer.captureViewport(capture)).resolves.toEqual(result)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.chipViewerSetOverlay,
      overlay,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.chipViewerVisualFocusTarget,
      focus,
    )
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.chipViewerCaptureViewport,
      capture,
    )
  })

  it('exposes only the ECC MCP status check over its IPC channel', async () => {
    const bridge = await loadDesktopBridge()
    const status = { availability: 'ready', mcpSupported: true }
    ipcRenderer.invoke.mockResolvedValue(status)
    expect(Object.keys(bridge.eccMcp)).toEqual(['getStatus'])
    await expect(bridge.eccMcp.getStatus()).resolves.toEqual(status)
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith('ecc-mcp:get-status')
  })

  it('exposes the Electron desktop bridge in the isolated renderer world', async () => {
    const bridge = await loadDesktopBridge()

    expect(bridge).toEqual(
      expect.objectContaining({
        app: expect.objectContaining({
          getVersions: expect.any(Function),
        }),
        backendProjectComparison: expect.objectContaining({
          closeProject: expect.any(Function),
          selectProject: expect.any(Function),
          getComparison: expect.any(Function),
          getExecutionSnapshot: expect.any(Function),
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
    await diagnostics.copyText('summary')
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      desktopApiIpcChannels.copyDiagnosticText,
      'summary',
    )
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

  it('requests ECC-FE checks without accepting a command or workspace path', async () => {
    const bridge = await loadDesktopBridge()
    const request = { step: 'review', id: 'frontend_review_scope' }
    await bridge.workspaceResources.resolveStepInfo(request)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      desktopApiIpcChannels.workspaceResourcesResolveStepInfo,
      request,
    )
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

  it('routes bridge calls through shared IPC channel constants', async () => {
    const bridge = await loadDesktopBridge()
    ipcRenderer.invoke.mockResolvedValueOnce({ gui: '0.1.0-test' })
    ipcRenderer.invoke.mockResolvedValueOnce('module top; endmodule')
    ipcRenderer.invoke.mockResolvedValueOnce({
      id: 'replacement-demo-1',
      targetPath: '/work/demo',
      backupPath: '/work/.demo.replace-backup',
    })
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)
    ipcRenderer.invoke.mockResolvedValueOnce(undefined)

    await expect(bridge.app.getVersions()).resolves.toEqual({ gui: '0.1.0-test' })
    await expect(bridge.workspace.readProjectTextFile('rtl/top.sv')).resolves.toBe(
      'module top; endmodule',
    )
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
      desktopApiIpcChannels.workspaceReadProjectTextFile,
      'rtl/top.sv',
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement,
      '/work/demo',
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      4,
      desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
      replacement.id,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      5,
      desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
      replacement.id,
    )
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(
      6,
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
    const quality = {
      workspacePath: analysis.workspacePath,
      query: { expectedRevision: 9 },
    }
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, error: 'stale' })
    await expect(bridge.backendWorkspace.readQualityAnalysis(quality)).resolves.toEqual({
      ok: false,
      error: 'stale',
    })
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      desktopApiIpcChannels.backendWorkspaceReadQualityAnalysis,
      quality,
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
    const openReq = { gdsPath: '/work/ws/17_harden_ecc/output/gcd_harden.gds' }
    ipcRenderer.invoke
      .mockResolvedValueOnce({ gdsPath: openReq.gdsPath, stepDirectory: '17_harden_ecc' })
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

it('exposes only typed AI workspace methods and routes each request', async () => {
  const { aiWorkspace } = await loadDesktopBridge()
  ipcRenderer.invoke.mockClear()
  const channels = [
    desktopApiIpcChannels.aiWorkspacePickLocalRtl,
    desktopApiIpcChannels.aiWorkspaceInspectLocalRtl,
    desktopApiIpcChannels.aiWorkspaceCreateProjectFromIntake,
    desktopApiIpcChannels.aiWorkspaceCreateDemoProject,
    desktopApiIpcChannels.aiWorkspaceLoadProjectRtlContext,
    desktopApiIpcChannels.aiWorkspacePreviewDraft,
    desktopApiIpcChannels.aiWorkspaceGenerateDraft,
    desktopApiIpcChannels.aiWorkspaceSimulateDraft,
    desktopApiIpcChannels.aiWorkspaceApplyDraft,
    desktopApiIpcChannels.aiWorkspaceLaunchAutoClosure,
    desktopApiIpcChannels.aiWorkspaceAutoClosureStatus,
    desktopApiIpcChannels.aiWorkspaceSelectBaseline,
    desktopApiIpcChannels.aiWorkspaceOpenCandidate,
  ]
  expect(Object.keys(aiWorkspace)).toEqual([
    'pickLocalRtl',
    'inspectLocalRtl',
    'createProjectFromIntake',
    'createDemoProject',
    'loadProjectRtlContext',
    'previewDraft',
    'generateDraft',
    'simulateDraft',
    'applyDraft',
    'launchAutoClosure',
    'autoClosureStatus',
    'selectBaseline',
    'openCandidate',
  ])
  for (const invoke of Object.values(aiWorkspace)) await invoke({} as never)
  expect(ipcRenderer.invoke.mock.calls).toEqual(channels.map((channel) => [channel, {}]))
})

it('exposes typed runner requests and removes the exact event wrapper', async () => {
  const { aiRunner } = await loadDesktopBridge()
  const input = { projectRoot: '/project', sessionId: 's' }
  await aiRunner.getAutopilot(input)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.aiRunnerGetAutopilot,
    input,
  )
  const receive = vi.fn()
  const candidate = { ...input, workspaceId: 'winner' }
  await aiRunner.openLayout(candidate)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.aiRunnerOpenLayout,
    candidate,
  )
  const resume = { ...input, ephemeralKey: 'temporary' }
  await aiRunner.resumeWithCredentials(resume)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.aiRunnerResumeWithCredentials,
    resume,
  )
  const stop = aiRunner.onEvent(receive)
  const [channel, listener] = ipcRenderer.on.mock.calls.at(-1)!
  expect(channel).toBe(desktopApiEventChannels.aiRunnerEvent)
  listener({}, input)
  expect(receive).toHaveBeenCalledWith(input)
  stop()
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith(channel, listener)
})

it('only exposes typed local estimate operations', async () => {
  const { areaEstimate, timingEstimate } = await loadDesktopBridge()
  ipcRenderer.invoke.mockClear()
  const input = { targetProfile: 'free' as const, workspacePath: '/w' }
  await areaEstimate.run(input)
  const projection = { targetProfile: 'free' as const, snapshotId: 'id' }
  await areaEstimate.whatIf(projection)
  await areaEstimate.cancel()
  await areaEstimate.pickFiles()
  await areaEstimate.pickDirectory()
  const projectCoreUtil = { projectRoot: '/p', coreUtil: 0.55 }
  await areaEstimate.applyProjectCoreUtil?.(projectCoreUtil)
  await timingEstimate.run(input)
  await timingEstimate.whatIf(projection)
  await timingEstimate.cancel()
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    ['areaEstimate:run', input],
    ['areaEstimate:whatIf', projection],
    ['areaEstimate:cancel'],
    ['areaEstimate:pickFiles'],
    ['areaEstimate:pickDirectory'],
    ['areaEstimate:applyProjectCoreUtil', projectCoreUtil],
    ['timingEstimate:run', input],
    ['timingEstimate:whatIf', projection],
    ['timingEstimate:cancel'],
  ])
})

it('limits experiment IPC to a workspace handle', async () => {
  const api = await loadDesktopBridge()
  ipcRenderer.invoke.mockResolvedValue({ ok: true, value: {} })
  await api.workspace.previewSlim('ws', 'old')
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.workspacePreviewSlim,
    'ws',
    'old',
  )
  await api.workspace.slimIntermediates('ws', 'old', 'preview')
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.workspaceSlimIntermediates,
    'ws',
    'old',
    'preview',
  )
  await api.workspace.exportReceipt('ws')
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.workspaceExportReceipt,
    'ws',
  )
  await api.workspace.experimentReadiness('ws')
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.workspaceExperimentReadiness,
    'ws',
  )
})

it('exposes only typed ecosup requests and progress through the desktop bridge', async () => {
  const { ecosup } = await loadDesktopBridge()
  const request = { action: 'add', tier: 'extra' } as const
  const guided = { action: 'install', withAgent: true } as const
  await ecosup.run(guided)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(desktopApiIpcChannels.ecosup, guided)
  await ecosup.run(request)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(desktopApiIpcChannels.ecosup, request)
  const listener = vi.fn()
  const stop = ecosup.onProgress(listener)
  const callback = ipcRenderer.on.mock.calls.at(-1)![1]
  callback({}, { event: 'stage' })
  expect(listener).toHaveBeenCalledWith({ event: 'stage' })
  stop()
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
    desktopApiEventChannels.ecosupProgress,
    callback,
  )
})

it('passes frontend availability through the catalog bridge', async () => {
  const api = await loadDesktopBridge()
  const missing = { availability: 'unavailable', code: 'ecc_fe_missing' }
  ipcRenderer.invoke.mockResolvedValueOnce(missing)
  await expect(api.runtime.frontend.catalog()).resolves.toEqual(missing)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    desktopApiIpcChannels.designRuntimeFrontendCatalog,
  )
})
