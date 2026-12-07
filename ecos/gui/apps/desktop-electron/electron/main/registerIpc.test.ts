import { EventEmitter } from 'node:events'
import {
  access,
  realpath,
  lstat,
  mkdtemp,
  writeFile,
  rm,
  symlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  desktopApiEventChannels,
  desktopApiIpcChannels,
  desktopMenuEventIds,
  type ChipViewerOpenStatus,
  type ChipViewerStateEvent,
  type ChipViewerSelectionEvent,
  type EccRuntimeEvent,
  type EccBackgroundOperationProjection,
  type DesktopShutdownStatus,
  type EccWorkspaceCreateRequest,
} from '@ecos-studio/shared'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

interface MockBrowserWindow {
  isDestroyed(): boolean
  webContents: {
    id?: number
    isDestroyed?(): boolean
    send(...args: unknown[]): void
  }
}

const {
  fromWebContents,
  getAllWindows,
  openExternal,
  openPath,
  showMessageBox,
  showItemInFolder,
  showOpenDialog,
  showSaveDialog,
  mkdirMock,
  realpathMock,
  renameMock,
  statMock,
} = vi.hoisted(() => ({
  fromWebContents: vi.fn(),
  getAllWindows: vi.fn<() => MockBrowserWindow[]>(() => []),
  mkdirMock: vi.fn(),
  openExternal: vi.fn(),
  openPath: vi.fn(),
  realpathMock: vi.fn<typeof import('node:fs/promises').realpath>(),
  renameMock: vi.fn<typeof import('node:fs/promises').rename>(),
  showMessageBox: vi.fn(),
  showItemInFolder: vi.fn(),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  statMock: vi.fn(),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    mkdir: mkdirMock,
    realpath: realpathMock.mockImplementation(actual.realpath),
    rename: renameMock.mockImplementation(actual.rename),
    stat: statMock,
  }
})

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents,
    getAllWindows,
  },
  dialog: {
    showMessageBox,
    showOpenDialog,
    showSaveDialog,
  },
  ipcMain: {
    handle: vi.fn(),
  },
  shell: {
    openExternal,
    openPath,
    showItemInFolder,
  },
}))

const electronLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  status: vi.fn(),
  warn: vi.fn(),
}))

vi.mock('../services/logger', () => ({
  electronLogger,
}))

const setMenuActionEnabled = vi.hoisted(() => vi.fn())

vi.mock('../services/menuService', () => ({
  setMenuActionEnabled,
}))

const { executeWorkspaceRerunMock, prepareWorkspaceRerunMock } = vi.hoisted(() => ({
  executeWorkspaceRerunMock: vi.fn(),
  prepareWorkspaceRerunMock: vi.fn(),
}))

vi.mock('../services/workspaceRerun', () => ({
  executeWorkspaceRerun: executeWorkspaceRerunMock,
  prepareWorkspaceRerun: prepareWorkspaceRerunMock,
}))

import { registerIpc, type DesktopBridgeServices } from './registerIpc'
import { workspaceWindowRegistry } from '../services/workspaceWindowRegistry'
import { ProjectScopeService } from '../services/projectScopeService'
import { runWithWindowScope } from '../services/windowScopeContext'
import { getAgentOperationAssociation } from '../services/agent/agentOperationAssociations'

type RegisteredHandler = (event: { sender: unknown }, ...args: unknown[]) => unknown

function registerHandlers(
  agentRuntimeService?: DesktopBridgeServices['agentRuntimeService'],
  agentQuickRunRoot?: string,
) {
  const handlers = new Map<string, RegisteredHandler>()
  const services = {
    agentRuntimeService,
    agentQuickRunRoot,
    getAuthorizedWorkspaceRoot: vi.fn<(windowId: number) => string | undefined>(),
    eccMcpDiscoveryService: { getStatus: vi.fn() },
    settingsStore: {
      delete: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
    },
    projectManifestService: {
      mutate: vi.fn(),
    },
    workspaceDiagnostics: {
      previewWorkspaceRepair: vi.fn(),
      applyWorkspaceRepair: vi.fn(),
      exportDiagnosticBundle: vi.fn(),
      checkWorkspaceReadiness: vi.fn(),
      inspectProjectDoctor: vi.fn(),
      repairProjectDoctor: vi.fn(),
    },
    projectDoctorService: {
      check: vi.fn(),
      repair: vi.fn(),
    },
    projectManagementReadService: {
      discoverProject: vi.fn().mockResolvedValue(null),
      readManifest: vi.fn(),
      listProjectEntries: vi.fn(),
      readWorkspaceStepConfiguration: vi.fn(),
    },
    projectWorkspaceFlowService: {
      watch: vi.fn().mockResolvedValue({}),
      onChanged: vi.fn(),
    },
    backendWorkspaceService: {
      readEngineeringAnalysis: vi.fn(),
      clearWindow: vi.fn(),
      getArtifact: vi.fn(),
      getChecklistEvidence: vi.fn(),
      getOverview: vi.fn(),
      getStepDetail: vi.fn(),
      invalidateWindow: vi.fn(),
      onInvalidated: vi.fn(),
      refreshOverview: vi.fn(),
    },
    backendProjectComparisonService: {
      closeProject: vi.fn(),
      disposeWindow: vi.fn(),
      getComparison: vi.fn(),
      getExecutionSnapshot: vi.fn(),
      getStepFindings: vi.fn(),
      invalidateExecution: vi.fn(),
      refreshComparison: vi.fn(),
      selectProject: vi.fn(),
      invalidateProject: vi.fn(),
      invalidateWorkspace: vi.fn(),
      onInvalidated: vi.fn(),
      onExecutionInvalidated: vi.fn(),
    },
    projectWorkspaceImportService: {
      importWorkspace: vi.fn(),
    },
    workspaceService: {
      approvePendingExternalReadRoots: vi.fn(),
      clearProjectRoot: vi.fn(),
      getProjectRoot: vi.fn().mockResolvedValue('/work/demo'),
      isProjectDirectory: vi.fn(),
      listPendingExternalReadRoots: vi.fn(),
      readProjectBinaryFile: vi.fn(),
      readOptionalProjectTextFile: vi.fn(),
      readOptionalProjectTextFileChunk: vi.fn(),
      readOptionalProjectTextFileTail: vi.fn(),
      readProjectTextFile: vi.fn(),
      readProjectTextFileTail: vi.fn(),
      registerProjectManagementReadRoot: vi.fn(),
      authorizeProjectManagementReadRoot: vi.fn(),
      registerProjectReadRoot: vi.fn(),
      registerProjectRoot: vi.fn(),
      listProjectDirectory: vi.fn(),
      pathExists: vi.fn(),
      discardFailedWorkspaceCreate: vi.fn(),
      deleteEngineeringSnapshot: vi.fn(),
      requestProjectPathAccess: vi.fn(async (path: string) => path),
      scanPdkDirectory: vi.fn(),
      scanRtlDirectory: vi.fn(),
      discoverHdlModules: vi.fn(),
      listDesignFiles: vi.fn(),
      addDesignFiles: vi.fn(),
      removeDesignFile: vi.fn(),
      prepareProjectDirectoryReplacement: vi.fn(),
      restoreProjectDirectoryReplacement: vi.fn(),
      finalizeProjectDirectoryReplacement: vi.fn(),
      getProjectDirectoryReplacement: vi.fn(() => ({
        id: 'replacement-1',
        targetPath: '/work/demo',
        backupPath: '/work/.demo.backup',
        projectRoot: '/work',
      })),
      retainProjectDirectoryReplacement: vi.fn(),
      writeProjectTextFile: vi.fn(),
      importMacroLocationFile: vi.fn(),
    },
    workspaceResourceService: {
      getIndex: vi.fn(),
      readFlow: vi.fn(),
      readParameters: vi.fn(),
      resolveStepInfo: vi.fn(),
    },
    resourceManagerService: {
      getMirrorPreference: vi.fn(async () => 'auto' as const),
      setMirrorPreference: vi.fn<
        DesktopBridgeServices['resourceManagerService']['setMirrorPreference']
      >(async (mode) => mode),
      cancelResource: vi.fn(),
      getResource: vi.fn(),
      readMpcSpec: vi.fn(),
      importLocalPath: vi.fn(),
      importPdkPath: vi.fn(),
      installResource: vi.fn(),
      listResources: vi.fn(),
      listCachedResources: vi.fn(),
      refreshRegistry: vi.fn(),
      checkResourceUpdates: vi.fn(),
      removePdkReference: vi.fn(),
      uninstallResource: vi.fn(),
      updateResource: vi.fn(),
      validatePdk: vi.fn(),
      validatePdkRootForWorkspace: vi.fn(),
      onRegistryChanged: vi.fn(),
    },
    pdkInventoryService: {
      bindInstallation: vi.fn(),
      importInstallation: vi.fn(),
      listInstallations: vi.fn(),
      listBindings: vi.fn(),
      locateInstallation: vi.fn(),
      previewWorkspaceInstallation: vi.fn(),
      removeInstallation: vi.fn(),
      resolveBinding: vi.fn(),
      validateWorkspace: vi.fn(),
    },
    projectEccConfigService: {
      read: vi.fn(),
      write: vi.fn(),
    },
    surferProtocolService: {
      authorizeWaveform: vi.fn(),
      resolveWaveformPath: vi.fn(),
    },
    appInfoService: {
      getVersions: vi.fn(),
    },
    environmentDoctorService: {
      run: vi.fn(),
    },
    createWindow: vi.fn(),
    eccRuntimeService: {
      cancelOperation: vi.fn(),
      candidateCapabilities: vi.fn(),
      candidateRerun: vi.fn(),
      candidateResume: vi.fn(),
      cancelOperationLegacy: vi.fn(),
      closeWorkspace: vi.fn(),
      createWorkspace: vi.fn(),
      discoverProject: vi.fn(),
      describeWorkspaceSpec: vi.fn(),
      deriveWorkspace: vi.fn(),
      engineeringSnapshot: vi.fn(),
      exportSignoff: vi.fn(),
      onEvent: vi.fn((_listener: (event: EccRuntimeEvent) => void) => () => undefined),
      onOperationProjectionInvalidated: vi.fn(
        (_listener: (generation: number) => void) => () => undefined,
      ),
      onWorkspaceReleased: vi.fn(
        (_listener: (workspaceHandle: string) => void) => () => undefined,
      ),
      operationProjection: vi.fn(
        (): EccBackgroundOperationProjection => ({
          creations: [],
          finalizations: [],
          generation: 0,
          operations: [],
          outcomes: [],
        }),
      ),
      operationLog: vi.fn(),
      operationStatus: vi.fn(),
      waitForOperation: vi.fn(),
      openWorkspace: vi.fn(),
      readWorkspaceBindingRequirement: vi.fn().mockResolvedValue({}),
      readWorkspaceConfiguration: vi.fn().mockResolvedValue({}),
      refreshConfig: vi.fn(),
      releaseWorkspace: vi.fn().mockResolvedValue({ ok: true }),
      resetLayoutWireEdits: vi.fn(),
      retryFinalSnapshot: vi.fn(),
      resetFlow: vi.fn(),
      runFlow: vi.fn(),
      runStep: vi.fn(),
      startFlowOperation: vi.fn(),
      startStepOperation: vi.fn(),
      readWorkspaceStepConfiguration: vi.fn(),
      readWorkspaceStepConfigurationForDirectory: vi.fn(),
      workspaceStepOutputs: vi.fn(),
      updateWorkspaceConfiguration: vi.fn(),
      updateWorkspaceStepConfiguration: vi.fn(),
      updateWorkspace: vi.fn(),
      validateWorkspaceCreate: vi.fn(),
      workspaceInfo: vi.fn(),
      workspaceSnapshot: vi.fn(),
      workspaceSession: vi.fn(),
    },
    workspaceCreationJournal: {
      abandon: vi.fn(),
      allowsRegistration: vi.fn().mockResolvedValue(false),
      begin: vi.fn(
        async (_ownerWindowId: number, request: EccWorkspaceCreateRequest) => ({
          creationId: 'creation-1',
          targetDirectory: request.targetDirectory,
        }),
      ),
      complete: vi.fn().mockResolvedValue(undefined),
      continueInitialization: vi.fn(),
      entriesForWindow: vi.fn().mockResolvedValue([]),
      generation: 0,
      markUnfinished: vi.fn().mockResolvedValue(undefined),
      markWorkspaceCreated: vi.fn().mockResolvedValue(undefined),
      onInvalidated: vi.fn(() => () => undefined),
      registerWorkspace: vi.fn().mockResolvedValue(undefined),
    },
    shutdownCoordinator: {
      beginAcceptedWork: vi.fn(() => vi.fn()),
      cancelShutdown: vi.fn(),
      completeRendererCleanup: vi.fn(),
      isMutationBlocked: vi.fn(() => false),
      onStatusChanged: vi.fn(() => () => undefined),
      reviewShutdownOptions: vi.fn(),
      statusForWindow: vi.fn(
        (): DesktopShutdownStatus => ({
          activeFlows: 0,
          attemptId: null,
          finalizations: 0,
          forceEligible: false,
          pendingCreations: 0,
          scope: null,
          snapshotFailures: 0,
          state: 'idle',
        }),
      ),
      trackWorkspaceHandle: vi.fn(),
      untrackWorkspaceHandle: vi.fn(),
    },
    frontendRpcRuntimeService: {
      cancelOperationLegacy: vi.fn(),
      catalogList: vi.fn(),
      closeWorkspace: vi.fn(),
      createWorkspace: vi.fn(),
      onEvent: vi.fn((_listener: (event: EccRuntimeEvent) => void) => () => undefined),
      openWorkspace: vi.fn(),
      refreshConfig: vi.fn(),
      resetFlow: vi.fn(),
      rpcHello: vi.fn(),
      rpcPing: vi.fn(),
      rpcShutdown: vi.fn(),
      runFlow: vi.fn(),
      runStep: vi.fn(),
      validateConfig: vi.fn(),
      workspaceInfo: vi.fn(),
    },
    shellService: {
      createSession: vi.fn(),
      kill: vi.fn(),
      resize: vi.fn(),
      write: vi.fn(),
    },
    chipViewerService: {
      focusTarget: vi.fn(),
      setTheme: vi.fn(),
      notifySnapshotUpdating: vi.fn(),
      reloadSnapshot: vi.fn(),
      onStateChanged: undefined as ((event: ChipViewerStateEvent) => void) | undefined,
      onSelectionChanged: undefined as
        | ((event: ChipViewerSelectionEvent) => void)
        | undefined,
      onResumeFlow:
        undefined as DesktopBridgeServices['chipViewerService']['onResumeFlow'],
      isLayoutEditActive: vi.fn<(workspacePath: string) => boolean>(),
      isWorkspaceMutationBusy: vi.fn<(workspaceHandle: string) => boolean>(),
      beginWorkspaceRun: vi.fn<
        DesktopBridgeServices['chipViewerService']['beginWorkspaceRun']
      >(async (_request, guard) => {
        guard()
        return async () => undefined
      }),
      isOpen: vi.fn<DesktopBridgeServices['chipViewerService']['isOpen']>(),
      onWorkspaceRevisionChanged:
        undefined as DesktopBridgeServices['chipViewerService']['onWorkspaceRevisionChanged'],
      open: vi.fn(),
    },
  }

  registerIpc(
    {
      handle: (channel, listener) => {
        handlers.set(channel, listener as RegisteredHandler)
      },
    },
    services,
  )

  return {
    handlers,
    services,
  }
}

function openBackendWorkspace(
  handlers: Map<string, RegisteredHandler>,
  event: { sender: unknown },
  request: { directory: string },
) {
  return handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(event, {
    ...request,
    designTool: 'backend',
  })
}

function closeBackendWorkspace(
  handlers: Map<string, RegisteredHandler>,
  event: { sender: unknown },
  request: { workspaceHandle: string },
) {
  return handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceClose)?.(event, {
    ...request,
    designTool: 'backend',
  })
}

function mockAgentWorkspaceContext(
  services: ReturnType<typeof registerHandlers>['services'],
  revision = 1,
) {
  const directories = new Map<string, string>()
  services.eccRuntimeService.openWorkspace.mockImplementation(
    async (request: { directory: string }) => {
      directories.set('workspace-1', request.directory)
      return { directory: request.directory, workspaceHandle: 'workspace-1' }
    },
  )
  services.eccRuntimeService.workspaceSnapshot.mockImplementation(
    async (request: { workspaceHandle: string }) => ({
      configuration: {
        workspaceSpec: { design: { name: 'gcd' }, parameters: {} },
      },
      directory: directories.get(request.workspaceHandle),
      engineeringSnapshot: { workspaceRevision: revision },
    }),
  )
  services.eccRuntimeService.readWorkspaceStepConfiguration.mockResolvedValue({
    reason: 'step_configuration_unavailable',
    status: 'unavailable',
    step: 'place',
  })
}

function workspaceCreateRequest(
  request: Partial<EccWorkspaceCreateRequest>,
): EccWorkspaceCreateRequest {
  return {
    commandId: 'workspace-create',
    targetDirectory: '/tmp/workspace',
    workspaceBindings: { inputs: {}, pdk: {} },
    workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    ...request,
  }
}

function createWindowDouble(isMaximized = false) {
  return {
    focus: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn(() => isMaximized),
    maximize: vi.fn(),
    minimize: vi.fn(),
    setTitle: vi.fn(),
    webContents: {
      setZoomFactor: vi.fn(),
    },
    unmaximize: vi.fn(),
  }
}

describe('registerIpc', () => {
  beforeEach(() => {
    workspaceWindowRegistry.clearAll()
    fromWebContents.mockReset()
    getAllWindows.mockReset()
    getAllWindows.mockReturnValue([])
    electronLogger.warn.mockReset()
    openExternal.mockReset()
    openPath.mockReset()
    executeWorkspaceRerunMock.mockReset()
    prepareWorkspaceRerunMock.mockReset()
    showOpenDialog.mockReset()
    showMessageBox.mockReset()
    showSaveDialog.mockReset()
    mkdirMock.mockReset()
    setMenuActionEnabled.mockReset()
    statMock.mockReset()
    statMock.mockImplementation(async (path: string) => {
      if (path === '/tmp/project') {
        return { isDirectory: () => true, isFile: () => false }
      }
      if (path === '/tmp/rtl-dir') {
        return { isDirectory: () => true, isFile: () => false }
      }
      if (path === '/tmp/a.v' || path === '/tmp/b.sv') {
        return { isDirectory: () => false, isFile: () => true }
      }
      throw Object.assign(
        new Error(`ENOENT: no such file or directory, stat '${path}'`),
        { code: 'ENOENT', path },
      )
    })
  })

  it('registers a handler for every desktop bridge channel', () => {
    const { handlers } = registerHandlers()

    expect(Array.from(handlers.keys()).sort()).toEqual(
      Object.values(desktopApiIpcChannels).sort(),
    )
  })

  it('scans Studio storage and scopes folder access to the inspecting window', async () => {
    const { handlers } = registerHandlers()
    const root = await mkdtemp(join(tmpdir(), 'ecos-studio-storage-ipc-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        project_id: 'storage-project',
        name: 'Storage Project',
        workspaces: [],
      }),
    )
    openPath.mockResolvedValue('')
    const sender = { id: 7 }
    const inspect = handlers.get(desktopApiIpcChannels.studioStorageInspect)!
    const openFolder = handlers.get(desktopApiIpcChannels.studioStorageOpenInFolder)!
    await expect(inspect({ sender }, root)).resolves.toMatchObject({ ok: false })
    await expect(openFolder({ sender }, root)).resolves.toBe(false)
    await expect(inspect({ sender }, [root])).resolves.toMatchObject({
      projects: [{ projectRoot: root, name: 'Storage Project' }],
    })
    await expect(openFolder({ sender: { id: 8 } }, root)).resolves.toBe(false)
    await expect(openFolder({ sender }, root)).resolves.toBe(true)
    expect(openPath).toHaveBeenCalledExactlyOnceWith(root)
    const manifest = join(root, 'project.json')
    await expect(openFolder({ sender }, manifest)).resolves.toBe(true)
    expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(manifest)
  })

  it('jails Studio source handlers to an existing project', async () => {
    const { handlers } = registerHandlers()
    const root = await mkdtemp(join(tmpdir(), 'ecos-studio-sources-ipc-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const sender = { id: 7 }
    const list = handlers.get(desktopApiIpcChannels.studioSourcesListFiles)!
    const read = handlers.get(desktopApiIpcChannels.studioSourcesReadFile)!
    const write = handlers.get(desktopApiIpcChannels.studioSourcesWriteFile)!
    const search = handlers.get(desktopApiIpcChannels.studioSourcesSearchFiles)!
    await expect(list({ sender }, root)).resolves.toMatchObject({ ok: false })
    await writeFile(join(root, 'project.json'), '{"project_id":"demo","workspaces":[]}')
    await writeFile(join(root, 'top.v'), 'module demo; endmodule')
    await expect(list({ sender }, root)).resolves.toMatchObject({
      files: expect.arrayContaining([expect.objectContaining({ relativePath: 'top.v' })]),
    })
    await expect(read({ sender }, root, '../top.v')).resolves.toMatchObject({ ok: false })
    await expect(write({ sender }, root, 'project.json', '{}')).resolves.toMatchObject({
      ok: false,
    })
    await expect(
      write({ sender }, root, 'top.v', 'module changed; endmodule'),
    ).resolves.toMatchObject({ relativePath: 'top.v' })
    await expect(search({ sender }, root, 'changed')).resolves.toMatchObject({
      hits: [
        {
          relativePath: 'top.v',
          line: 1,
          column: 8,
          preview: 'module changed; endmodule',
        },
      ],
    })
  })

  it('scaffolds a built-in template before the project manifest exists', async () => {
    const { handlers, services } = registerHandlers()
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const root = await fs.realpath(await mkdtemp(join(tmpdir(), 'ecos-template-ipc-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    mkdirMock.mockImplementation(fs.mkdir)
    const scaffold = handlers.get(desktopApiIpcChannels.studioSourcesScaffoldTemplate)!
    const sender = { id: 7 }
    await expect(scaffold({ sender }, null)).resolves.toMatchObject({ ok: false })
    services.shutdownCoordinator.isMutationBlocked.mockReturnValueOnce(true)
    await expect(
      scaffold({ sender }, { targetDir: root, templateId: 'gcd' }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
    })
    await expect(
      scaffold({ sender }, { targetDir: root, templateId: 'gcd' }),
    ).resolves.toMatchObject({
      targetDir: root,
      templateId: 'gcd',
      rtlFiles: [join(root, 'rtl', 'gcd.v')],
      sdcFile: join(root, 'constraints', 'design.sdc'),
    })
  })

  it('reads and writes Studio metadata only for existing projects', async () => {
    const { handlers, services } = registerHandlers()
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const root = await fs.mkdtemp(join(tmpdir(), 'ecos-studio-meta-ipc-'))
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
    statMock.mockImplementation(fs.stat)
    mkdirMock.mockImplementation(fs.mkdir)
    const sender = { id: 7 }
    const read = handlers.get(desktopApiIpcChannels.studioMetaRead)!
    const update = handlers.get(desktopApiIpcChannels.studioMetaUpdate)!
    services.projectManagementReadService.readManifest.mockResolvedValueOnce(null)
    await expect(read({ sender }, root)).resolves.toMatchObject({ ok: false })
    services.projectManagementReadService.readManifest.mockResolvedValue({
      project_id: 'demo',
    })
    const patch = {
      workspaceAnnotations: { a: { pinned: true, tags: ['fast'], note: '' } },
    }
    await expect(update({ sender }, root, patch)).resolves.toMatchObject(patch)
    await expect(read({ sender }, root)).resolves.toMatchObject(patch)
    expect((await lstat(join(root, '.ecos', 'studio_meta.json'))).isFile()).toBe(true)
  })

  it('validates diagnostic IPC and gates repair during shutdown', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } },
      projectPath = '/project'
    const invoke = (key: keyof typeof services.workspaceDiagnostics, input: unknown) =>
      handlers.get(desktopApiIpcChannels[key])!(event, input)
    const request = {
      projectPath,
      workspacePath: '/project/ws',
      action: 'refresh_workspace',
    }
    for (const method of ['previewWorkspaceRepair', 'exportDiagnosticBundle'] as const) {
      await invoke(method, request)
      expect(services.workspaceDiagnostics[method]).toHaveBeenCalledOnce()
    }
    await expect(
      invoke('applyWorkspaceRepair', { ...request, targetWorkspace: '../other' }),
    ).resolves.toMatchObject({ ok: false })
    expect(services.workspaceDiagnostics.applyWorkspaceRepair).not.toHaveBeenCalled()
    services.workspaceDiagnostics.applyWorkspaceRepair.mockResolvedValue({
      availability: 'available',
      status: 'applied',
    })
    await invoke('applyWorkspaceRepair', request)
    expect(services.workspaceDiagnostics.applyWorkspaceRepair).toHaveBeenCalledOnce()
    await invoke('checkWorkspaceReadiness', {
      projectPath,
      workspacePath: '/project/ws',
      mode: 'deep',
    })
    expect(services.workspaceDiagnostics.checkWorkspaceReadiness).toHaveBeenCalledOnce()
    await expect(
      invoke('checkWorkspaceReadiness', {
        projectPath,
        workspacePath: 'ws',
        mode: 'other',
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Invalid workspace check request.' },
    })
    await invoke('inspectProjectDoctor', { projectPath })
    expect(services.workspaceDiagnostics.inspectProjectDoctor).toHaveBeenCalledWith({
      projectPath,
    })
    await expect(
      invoke('repairProjectDoctor', { projectPath, action: 'other' }),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Invalid project repair request.' },
    })
    await invoke('repairProjectDoctor', { projectPath, action: 'reconcile' })
    services.shutdownCoordinator.isMutationBlocked.mockReturnValue(true)
    await expect(
      invoke('repairProjectDoctor', { projectPath, action: 'fix' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'SHUTDOWN_IN_PROGRESS' } })
    expect(services.workspaceDiagnostics.repairProjectDoctor).toHaveBeenCalledTimes(1)
  })

  it('validates Workspace creation without binding the PDK or registering the root', async () => {
    const { handlers, services } = registerHandlers()
    const result = { availability: 'checked', issues: [] }
    services.pdkInventoryService.previewWorkspaceInstallation.mockResolvedValue({
      id: 'pdk:ics55:1',
      root: '/pdks/ics55',
    })
    services.eccRuntimeService.validateWorkspaceCreate.mockResolvedValue(result)
    const { commandId: _commandId, ...request } = workspaceCreateRequest({
      pdkInstallationId: 'pdk:ics55:1',
      pdkRequirement: { familyId: 'ics55', manualConfig: null, version: null },
      projectId: 'proj_demo',
      projectMode: 'select',
      projectRoot: '/tmp',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceCreationValidate)?.(
        { sender: { id: 7 } },
        request,
      ),
    ).resolves.toEqual(result)
    expect(services.eccRuntimeService.validateWorkspaceCreate).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectMode: 'select',
      projectRoot: '/tmp',
      targetDirectory: '/tmp/workspace',
      workspaceBindings: { inputs: {}, pdk: { root: '/pdks/ics55' } },
      workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    })
    expect(services.pdkInventoryService.bindInstallation).not.toHaveBeenCalled()
    expect(services.pdkInventoryService.resolveBinding).not.toHaveBeenCalled()
    expect(services.workspaceService.registerProjectRoot).not.toHaveBeenCalled()
    expect(services.workspaceCreationJournal.begin).not.toHaveBeenCalled()
  })

  it('rejects new backend mutations while the owning scope is draining', async () => {
    const { handlers, services } = registerHandlers()
    services.shutdownCoordinator.isMutationBlocked.mockReturnValue(true)

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(
        { sender: { id: 7 } },
        {
          command: 'workspace.create',
          payload: workspaceCreateRequest({ commandId: 'blocked-create' }),
        },
      ),
    ).resolves.toEqual({
      error: {
        code: 'SHUTDOWN_IN_PROGRESS',
        message: 'Shutdown is in progress.',
        name: 'Error',
      },
      ok: false,
    })
    expect(services.eccRuntimeService.createWorkspace).not.toHaveBeenCalled()

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(
        { sender: { id: 7 } },
        {
          command: 'workspace.continueCreation',
          payload: { creationId: 'creation-1' },
        },
      ),
    ).resolves.toMatchObject({
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
      ok: false,
    })
    expect(
      services.workspaceCreationJournal.continueInitialization,
    ).not.toHaveBeenCalled()

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceWriteProjectTextFile)?.(
        { sender: { id: 7 } },
        '/projects/demo/home/parameters.json',
        '{}',
      ),
    ).resolves.toMatchObject({
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
      ok: false,
    })
    expect(services.workspaceService.writeProjectTextFile).not.toHaveBeenCalled()

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceDiscardFailedWorkspaceCreate)?.(
        { sender: { id: 7 } },
        '/projects/demo/ws_1',
      ),
    ).resolves.toMatchObject({
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
      ok: false,
    })
    expect(services.workspaceService.discardFailedWorkspaceCreate).not.toHaveBeenCalled()

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot)?.(
        { sender: { id: 7 } },
        '/projects/demo/ws_1',
      ),
    ).resolves.toMatchObject({
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
      ok: false,
    })
    expect(services.workspaceService.deleteEngineeringSnapshot).not.toHaveBeenCalled()
  })

  it('delegates engineering snapshot deletion to the workspace service', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.deleteEngineeringSnapshot.mockResolvedValue(true)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot)?.(
        { sender: { id: 7 } },
        '/projects/demo/ws_1',
      ),
    ).resolves.toBe(true)
    expect(services.workspaceService.deleteEngineeringSnapshot).toHaveBeenCalledWith(
      '/projects/demo/ws_1',
    )
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/projects/demo/ws_1')

    services.workspaceService.deleteEngineeringSnapshot.mockResolvedValue(false)
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot)?.(
        { sender: { id: 7 } },
        '/projects/demo/ws_1',
      ),
    ).resolves.toBe(false)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot)?.(
        { sender: { id: 7 } },
        42,
      ),
    ).resolves.toMatchObject({ error: { message: 'Workspace path must be a string' } })
  })

  it('tracks an accepted mutating command until its handler settles', async () => {
    const { handlers, services } = registerHandlers()
    const finish = vi.fn()
    services.shutdownCoordinator.beginAcceptedWork.mockReturnValueOnce(finish)

    await handlers.get(desktopApiIpcChannels.workspaceWriteProjectTextFile)?.(
      { sender: { id: 7 } },
      'notes.txt',
      'ready',
    )

    expect(services.shutdownCoordinator.beginAcceptedWork).toHaveBeenCalledWith(7)
    expect(finish).toHaveBeenCalledOnce()
  })

  it('imports macro location files through the workspace service', async () => {
    const { handlers, services } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.workspaceImportMacroLocationFile)?.(
      { sender: { id: 7 } },
      '/tmp/custom-placement.tcl',
    )

    expect(services.workspaceService.importMacroLocationFile).toHaveBeenCalledWith(
      '/tmp/custom-placement.tcl',
    )
    expect(services.workspaceService.getProjectRoot).toHaveBeenCalled()
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/work/demo')
  })

  it('allows only the exact active creation registration while draining', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } }
    const request = {
      mutation: {
        input: {
          projectRoot: '/projects/demo',
          workspacePath: '/projects/demo/ws_1',
        },
        type: 'register-workspace',
      },
      projectRoot: '/projects/demo',
    }
    services.shutdownCoordinator.isMutationBlocked.mockReturnValue(true)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManifestMutate)?.(event, request),
    ).resolves.toMatchObject({
      error: { code: 'SHUTDOWN_IN_PROGRESS' },
      ok: false,
    })

    services.workspaceCreationJournal.allowsRegistration.mockResolvedValueOnce(true)
    await handlers.get(desktopApiIpcChannels.projectManifestMutate)?.(event, request)
    expect(services.projectManifestService.mutate).toHaveBeenCalledWith(request)
    expect(services.workspaceCreationJournal.allowsRegistration).toHaveBeenCalledWith(
      7,
      '/projects/demo',
      '/projects/demo/ws_1',
    )
  })

  it('rejects Parent manifest deletion while an Optimization Episode guards the window Workspace', async () => {
    const agentRuntimeService = {
      isOptimizationParentDirectoryGuarded: vi.fn(() => true),
      onEvent: vi.fn(() => () => undefined),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const sender = { id: 7, isDestroyed: vi.fn(() => false), once: vi.fn() }
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register('/runs/parent', window)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManifestMutate)?.(
        { sender },
        {
          mutation: { type: 'delete-workspace', workspaceId: 'workspace-1' },
          projectRoot: '/runs/parent',
        },
      ),
    ).resolves.toMatchObject({
      error: {
        code: 'OPTIMIZATION_PARENT_GUARDED',
      },
      ok: false,
    })
    expect(services.projectManifestService.mutate).not.toHaveBeenCalled()
  })

  it('matches Renderer cleanup acknowledgements to the sending window', async () => {
    const { handlers, services } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.shutdownCompleteCleanup)?.(
      { sender: { id: 7 } },
      { attemptId: 'attempt-1', ok: true },
    )

    expect(services.shutdownCoordinator.completeRendererCleanup).toHaveBeenCalledWith(
      'attempt-1',
      7,
      true,
      undefined,
    )
  })

  it('closes only the sending window Project Comparison context', async () => {
    const { handlers, services } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.backendProjectComparisonCloseProject)?.(
      { sender: { id: 7 } },
      { projectComparisonContextId: 'context-1' },
    )

    expect(services.backendProjectComparisonService.closeProject).toHaveBeenCalledWith(
      7,
      'context-1',
    )
  })

  it('grants a read root for Project Comparison without replacing the active root', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.getProjectRoot.mockResolvedValue('/work/demo/ws_0001')
    services.workspaceService.registerProjectReadRoot.mockResolvedValue(
      '/projects/canonical',
    )
    services.backendProjectComparisonService.selectProject.mockResolvedValue({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonSelectProject)?.(
        { sender: { id: 7 } },
        { projectRootLocator: '/projects/requested' },
      ),
    ).resolves.toEqual({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })
    expect(services.workspaceService.registerProjectRoot).not.toHaveBeenCalled()
    expect(services.workspaceService.registerProjectReadRoot).toHaveBeenCalledWith(
      '/projects/requested',
    )
    expect(services.backendProjectComparisonService.selectProject).toHaveBeenCalledWith(
      7,
      { projectRootLocator: '/projects/canonical' },
    )
  })

  it('registers the active root when Project Comparison selects without one', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.getProjectRoot.mockRejectedValue(
      Object.assign(new Error('Project root is not registered'), {
        code: 'PROJECT_ROOT_NOT_REGISTERED',
      }),
    )
    services.workspaceService.registerProjectRoot.mockResolvedValue('/projects/canonical')
    services.backendProjectComparisonService.selectProject.mockResolvedValue({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonSelectProject)?.(
        { sender: { id: 7 } },
        { projectRootLocator: '/projects/requested' },
      ),
    ).resolves.toEqual({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })
    expect(services.workspaceService.registerProjectRoot).toHaveBeenCalledWith(
      '/projects/requested',
    )
    expect(services.workspaceService.registerProjectReadRoot).not.toHaveBeenCalled()
    expect(services.backendProjectComparisonService.selectProject).toHaveBeenCalledWith(
      7,
      { projectRootLocator: '/projects/canonical' },
    )
  })

  it('falls back to a Project Management read scope for unrelated projects', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.getProjectRoot.mockResolvedValue('/work/demo/ws_0001')
    services.workspaceService.registerProjectReadRoot.mockRejectedValue(
      new Error('Project read root manifest does not declare the active workspace'),
    )
    services.workspaceService.registerProjectManagementReadRoot.mockResolvedValue(
      '/projects/canonical',
    )
    services.backendProjectComparisonService.selectProject.mockResolvedValue({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonSelectProject)?.(
        { sender: { id: 7 } },
        { projectRootLocator: '/projects/requested' },
      ),
    ).resolves.toEqual({
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    })
    expect(services.workspaceService.registerProjectReadRoot).toHaveBeenCalledWith(
      '/projects/requested',
    )
    expect(
      services.workspaceService.registerProjectManagementReadRoot,
    ).toHaveBeenCalledWith('/projects/requested')
    expect(services.backendProjectComparisonService.selectProject).toHaveBeenCalledWith(
      7,
      { projectRootLocator: '/projects/canonical' },
    )
  })

  it('returns a structured result when no Project read scope can be granted', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.registerProjectReadRoot.mockRejectedValue(
      new Error('Project read root manifest does not declare the active workspace'),
    )
    services.workspaceService.registerProjectManagementReadRoot.mockRejectedValue(
      new Error('Project read root must have a valid project.json: missing manifest'),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonSelectProject)?.(
        { sender: { id: 7 } },
        { projectRootLocator: '/projects/unrelated' },
      ),
    ).resolves.toEqual({
      ok: false,
      code: 'invalid-project',
      detail: 'Project read root must have a valid project.json: missing manifest',
    })
    expect(services.backendProjectComparisonService.selectProject).not.toHaveBeenCalled()
    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('queries Project execution state for only the sending window context', async () => {
    const { handlers, services } = registerHandlers()
    const result = {
      data: { operations: [] },
      generation: 0,
      ok: true,
      projectComparisonContextId: 'context-1',
    }
    services.backendProjectComparisonService.getExecutionSnapshot.mockResolvedValue(
      result,
    )

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonGetExecutionSnapshot)?.(
        { sender: { id: 7 } },
        { projectComparisonContextId: 'context-1' },
      ),
    ).resolves.toEqual(result)
    expect(
      services.backendProjectComparisonService.getExecutionSnapshot,
    ).toHaveBeenCalledWith(7, 'context-1')
  })

  it('scopes visible Workspace Flow reads and notifications to their sending window', async () => {
    const { handlers, services } = registerHandlers()
    const request = { projects: [{ projectRoot: '/project', workspaceIds: ['ws_1'] }] }
    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementWatchWorkspaceFlows)?.(
        { sender: { id: 7 } },
        request,
      ),
    ).resolves.toEqual({})
    expect(services.projectWorkspaceFlowService.watch).toHaveBeenCalledWith(7, request)
    expect(services.projectWorkspaceFlowService.onChanged).toHaveBeenCalledWith(
      expect.any(Function),
    )
  })

  it('queries Step Findings without accepting a Renderer path', async () => {
    const { handlers, services } = registerHandlers()
    const request = {
      projectComparisonContextId: 'context-1',
      projectWorkspaceId: 'ws_1',
      step: 'Route',
    }
    const result = { ok: false, code: 'ARTIFACT_REFERENCE_MISSING' }
    services.backendProjectComparisonService.getStepFindings.mockResolvedValue(result)

    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonGetStepFindings)?.(
        { sender: { id: 7 } },
        request,
      ),
    ).resolves.toEqual(result)
    expect(services.backendProjectComparisonService.getStepFindings).toHaveBeenCalledWith(
      7,
      request,
    )
    await expect(
      handlers.get(desktopApiIpcChannels.backendProjectComparisonGetStepFindings)?.(
        { sender: { id: 7 } },
        { ...request, projectWorkspaceId: undefined, workspacePath: '/work/ws_1' },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Backend project Findings query is invalid.' },
    })
  })

  it('imports only the workspace selected by the main-process directory picker', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: {} }
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/external-workspace'],
    })
    statMock.mockResolvedValueOnce({ isDirectory: () => true, isFile: () => false })
    services.projectWorkspaceImportService.importWorkspace.mockResolvedValueOnce({
      status: 'imported',
      manifest: { workspaces: [] },
      workspaceId: 'external-workspace',
      workspacePath: '/tmp/external-workspace',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementImportWorkspace)?.(
        event,
        '/tmp/project',
        '/tmp/renderer-forged-path',
      ),
    ).resolves.toMatchObject({ status: 'imported' })
    expect(showOpenDialog).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        properties: ['openDirectory'],
        title: 'Select Workspace Folder',
      }),
    )
    expect(services.projectWorkspaceImportService.importWorkspace).toHaveBeenCalledWith(
      '/tmp/project',
      '/tmp/external-workspace',
    )
    expect(
      services.projectWorkspaceImportService.importWorkspace,
    ).not.toHaveBeenCalledWith('/tmp/project', '/tmp/renderer-forged-path')
  })

  it('treats a cancelled workspace import picker as a no-op', async () => {
    const { handlers, services } = registerHandlers()
    fromWebContents.mockReturnValue(createWindowDouble())
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementImportWorkspace)?.(
        { sender: {} },
        '/tmp/project',
      ),
    ).resolves.toEqual({ status: 'cancelled' })
    expect(services.projectWorkspaceImportService.importWorkspace).not.toHaveBeenCalled()
  })

  it('checks project consistency through the doctor service', async () => {
    const { handlers, services } = registerHandlers()
    const report = {
      doctor: 'project',
      status: 'failed',
      projectRoot: '/tmp/project',
      checked: 2,
      inconsistent: 1,
      findings: [
        {
          check: 'missing-directory',
          status: 'fail',
          workspace_id: 'ws_0002',
          workspace: '/tmp/project/ws_0002',
          detail: 'workspace directory does not exist',
        },
      ],
    }
    services.projectDoctorService.check.mockResolvedValueOnce(report)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementCheckConsistency)?.(
        { sender: {} },
        '/tmp/project',
      ),
    ).resolves.toEqual(report)
    expect(services.projectDoctorService.check).toHaveBeenCalledWith('/tmp/project')
  })

  it('rejects a consistency check without a project root', async () => {
    const { handlers, services } = registerHandlers()

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementCheckConsistency)?.(
        { sender: {} },
        42,
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Project consistency check requires a project root.' },
    })
    expect(services.projectDoctorService.check).not.toHaveBeenCalled()
  })

  it('repairs project consistency and invalidates the affected project', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } }
    services.projectDoctorService.repair.mockResolvedValueOnce({
      doctor: 'project',
      status: 'fixed',
      projectRoot: '/tmp/project',
      checked: 2,
      inconsistent: 1,
      fixed: 1,
      findings: [],
    })

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementRepairConsistency)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toMatchObject({ status: 'fixed' })
    expect(services.projectDoctorService.repair).toHaveBeenCalledWith('/tmp/project')
    expect(services.backendWorkspaceService.invalidateWindow).toHaveBeenCalledWith(7)
    expect(
      services.backendProjectComparisonService.invalidateProject,
    ).toHaveBeenCalledWith('/tmp/project')
  })

  it('skips invalidation when a consistency repair changed nothing', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } }
    services.projectDoctorService.repair.mockResolvedValueOnce({
      doctor: 'project',
      status: 'ok',
      projectRoot: '/tmp/project',
      checked: 1,
      inconsistent: 0,
      findings: [],
    })

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementRepairConsistency)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toMatchObject({ status: 'ok' })
    expect(services.backendWorkspaceService.invalidateWindow).not.toHaveBeenCalled()
    expect(
      services.backendProjectComparisonService.invalidateProject,
    ).not.toHaveBeenCalled()
  })

  it('blocks consistency repairs while shutdown drains mutations', async () => {
    const { handlers, services } = registerHandlers()
    services.shutdownCoordinator.isMutationBlocked.mockReturnValue(true)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementRepairConsistency)?.(
        { sender: { id: 7 } },
        '/tmp/project',
      ),
    ).resolves.toEqual({
      error: {
        code: 'SHUTDOWN_IN_PROGRESS',
        message: 'Shutdown is in progress.',
        name: 'Error',
      },
      ok: false,
    })
    expect(services.projectDoctorService.repair).not.toHaveBeenCalled()
  })

  it('requires native confirmation before approving external frontend roots', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } }
    const windowDouble = createWindowDouble(false)
    fromWebContents.mockReturnValue(windowDouble)
    services.workspaceService.registerProjectRoot.mockResolvedValue('/tmp/project')
    services.workspaceService.listPendingExternalReadRoots.mockResolvedValue([
      '/tmp/external-rtl',
    ])
    showMessageBox.mockResolvedValue({ response: 1 })

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceRegisterProjectRoot)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toBe('/tmp/project')

    expect(showMessageBox).toHaveBeenCalledWith(
      windowDouble,
      expect.objectContaining({
        buttons: ['Not Now', 'Allow Access'],
        cancelId: 0,
        defaultId: 0,
        detail: expect.stringContaining('/tmp/external-rtl'),
        type: 'warning',
      }),
    )
    expect(
      services.workspaceService.approvePendingExternalReadRoots,
    ).toHaveBeenCalledWith('/tmp/project', ['/tmp/external-rtl'])
  })

  it('keeps external frontend roots blocked when native confirmation is denied', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 7 } }
    fromWebContents.mockReturnValue(createWindowDouble(false))
    services.workspaceService.registerProjectRoot.mockResolvedValue('/tmp/project')
    services.workspaceService.listPendingExternalReadRoots.mockResolvedValue([
      '/tmp/external-rtl',
    ])
    showMessageBox.mockResolvedValue({ response: 0 })

    await handlers.get(desktopApiIpcChannels.workspaceRegisterProjectRoot)?.(
      event,
      '/tmp/project',
    )

    expect(
      services.workspaceService.approvePendingExternalReadRoots,
    ).not.toHaveBeenCalled()
  })

  it('rejects a renderer-supplied rerun contract without a main-process token', async () => {
    const { handlers, services } = registerHandlers()
    const handler = handlers.get(desktopApiIpcChannels.workspacePrepareFlowAgentRerun)

    await expect(
      handler?.(
        { sender: { id: 'web-contents' } },
        {
          design_id: 'gcd',
          end_step: 'place',
          execution_scope: 'single_step',
          parameter_patch: [],
          requires_gui_review: true,
          rerun_id: 'gcd_rerun_place',
          schema_version: 'flow-agent.workspace_rerun_contract.v1',
          source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
          source_flow_json_sha256: 'a'.repeat(64),
          source_stage_artifact_sha256: 'b'.repeat(64),
          source_workspace: '/runs/gcd',
          target_step: 'place',
          target_workspace: '/runs/gcd_rerun_place',
        },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace rerun token is invalid.' },
      ok: false,
    })
    expect(services.eccRuntimeService.openWorkspace).not.toHaveBeenCalled()
  })

  it('hydrates Workspace Agent knobs from ECC domain APIs', async () => {
    const agentRuntimeService = {
      interrupt: vi.fn(),
      onEvent: vi.fn(() => () => undefined),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    let currentHandle = 'workspace-1'
    let currentRevision = 4
    let currentDesign = 'gcd'
    services.eccRuntimeService.openWorkspace.mockImplementation(
      async (request: { directory: string }) => ({
        directory: request.directory,
        workspaceHandle: currentHandle,
      }),
    )
    services.eccRuntimeService.workspaceSnapshot.mockImplementation(async () => ({
      configuration: {
        workspaceSpec: {
          design: { name: currentDesign },
          parameters: {
            'place.target_density': 0.4,
            'cts.skew_bound': '0.08',
          },
        },
      },
      directory: '/runs/gcd',
      engineeringSnapshot: { workspaceRevision: currentRevision },
    }))
    services.eccRuntimeService.readWorkspaceStepConfiguration.mockImplementation(
      async (request: { step: string }) =>
        request.step === 'place'
          ? {
              parameters: [{ param: 'place.target_density', value: 0.55 }],
              status: 'available',
              step: 'place',
              stepId: 'place',
              workspaceId: 'workspace-1',
              workspaceRevision: currentRevision,
            }
          : {
              reason: 'step_configuration_unavailable',
              status: 'unavailable',
              step: request.step,
            },
    )
    const sender = {
      id: 42,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
    }

    // Renderer real shape: directory only, no workspaceId.
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender },
      {
        directory: '/runs/gcd',
        mode: 'workspace',
        providerId: 'ecos_agent',
        sessionId: 'session-1',
      },
    )

    expect(agentRuntimeService?.startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-1',
        workspaceDesignId: 'gcd',
        workspaceRevision: 4,
        workspaceParameterValues: expect.objectContaining({
          // The place Step Option overrides the workspace-wide value.
          'place.target_density': 0.55,
          'cts.skew_bound': 0.08,
        }),
      }),
    )
    expect(
      services.eccRuntimeService.readWorkspaceStepConfiguration,
    ).toHaveBeenCalledWith({ step: 'place', workspaceHandle: 'workspace-1' })

    currentRevision = 5
    await handlers.get(desktopApiIpcChannels.agentSendMessage)?.(
      { sender },
      {
        message: 'lower target density',
        providerId: 'ecos_agent',
        sessionId: 'session-1',
      },
    )
    expect(agentRuntimeService?.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRevision: 5,
        // The canonical design name rides the workspace context on every
        // request; the Agent never infers it from artifact names.
        workspaceDesignId: 'gcd',
      }),
    )

    // An idle-released handle is reopened and the session rebinds to it.
    currentHandle = 'workspace-2'
    currentRevision = 6
    currentDesign = 'gcd_macro'
    await handlers.get(desktopApiIpcChannels.agentSendMessage)?.(
      { sender },
      {
        message: 'widen the die',
        providerId: 'ecos_agent',
        sessionId: 'session-1',
      },
    )
    expect(agentRuntimeService?.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        directory: '/runs/gcd',
        workspaceId: 'workspace-2',
        workspaceRevision: 6,
        // Renamed or replaced workspaces re-sync the design name too.
        workspaceDesignId: 'gcd_macro',
      }),
    )
    expect(services.eccRuntimeService.workspaceSnapshot).toHaveBeenLastCalledWith({
      workspaceHandle: 'workspace-2',
    })
  })

  it('rebinds a home or source-workspace chat to the window workspace without restarting it', async () => {
    const agentRuntimeService = {
      answerInteraction: vi.fn(),
      interrupt: vi.fn(),
      onEvent: vi.fn(() => () => undefined),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const sender = { id: 42, isDestroyed: vi.fn(() => false), once: vi.fn() }
    mockAgentWorkspaceContext(services, 9)
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender },
      { mode: 'home', providerId: 'ecos_agent', sessionId: 'home-chat' },
    )
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender },
      {
        directory: '/runs/source',
        mode: 'workspace',
        providerId: 'ecos_agent',
        sessionId: 'source-chat',
      },
    )
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register('/runs/created', window)
    await handlers.get(desktopApiIpcChannels.agentAnswerInteraction)?.(
      { sender },
      {
        kind: 'choice',
        optionId: 'optimize',
        requestId: 'choice-1',
        providerId: 'ecos_agent',
        sessionId: 'home-chat',
        directory: '/runs/forged',
        workspaceId: 'forged',
        workspaceDesignId: 'forged',
        workspaceRevision: 999,
      },
    )
    expect(agentRuntimeService?.answerInteraction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        directory: '/runs/created',
        workspaceId: 'workspace-1',
        workspaceDesignId: 'gcd',
        workspaceRevision: 9,
      }),
    )
    expect(agentRuntimeService?.answerInteraction).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ episodeId: expect.anything() }),
    )
    for (const sessionId of ['home-chat', 'source-chat']) {
      await handlers.get(desktopApiIpcChannels.agentSendMessage)?.(
        { sender },
        {
          directory: '/runs/created',
          message: 'workspace result',
          providerId: 'ecos_agent',
          sessionId,
          workspaceId: 'forged-handle',
          workspaceRevision: 999,
        },
      )
      expect(agentRuntimeService?.sendMessage).toHaveBeenLastCalledWith({
        directory: '/runs/created',
        message: 'workspace result',
        providerId: 'ecos_agent',
        sessionId,
        workspaceDesignId: 'gcd',
        workspaceId: 'workspace-1',
        workspaceRevision: 9,
      })
      await handlers.get(desktopApiIpcChannels.agentSendMessage)?.(
        { sender },
        {
          message: 'reduce wirelength',
          providerId: 'ecos_agent',
          sessionId,
        },
      )
      expect(agentRuntimeService?.sendMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          directory: '/runs/created',
          workspaceId: 'workspace-1',
          workspaceRevision: 9,
        }),
      )
    }
    expect(agentRuntimeService?.startSession).toHaveBeenCalledTimes(2)
  })

  it('filters Optimization Episodes by window-owned Agent Session and rejects cross-window control', async () => {
    const controlOptimizationEpisode = vi.fn(async () => undefined)
    const acknowledgeOptimizationEpisodeNotification = vi.fn()
    const agentRuntimeService = {
      acknowledgeOptimizationEpisodeNotification,
      controlOptimizationEpisode,
      interrupt: vi.fn(),
      onEvent: vi.fn(() => () => undefined),
      onOptimizationProjectionInvalidated: vi.fn(() => () => undefined),
      optimizationProjection: vi.fn(() => ({
        episodes: [
          {
            agentSessionId: 'session-a',
            episodeId: 'episode-a',
            inFlightCount: 1,
            optimization: {
              episode_id: 'episode-a',
              schema_version: 'ecos.optimization_status.v2',
              state: 'running',
            },
            parentWorkspaceDirectory: '/runs/a',
            providerId: 'ecos_agent',
            startedAt: 1,
            state: 'running',
            turnCount: 1,
            updatedAt: 2,
          },
          {
            agentSessionId: 'session-b',
            episodeId: 'episode-b',
            inFlightCount: 0,
            optimization: {
              episode_id: 'episode-b',
              schema_version: 'ecos.optimization_status.v2',
              state: 'paused',
            },
            parentWorkspaceDirectory: '/runs/b',
            providerId: 'ecos_agent',
            startedAt: 3,
            state: 'paused',
            turnCount: 2,
            updatedAt: 4,
          },
        ],
        generation: 4,
      })),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers } = registerHandlers(agentRuntimeService)
    const senderA = { id: 41, isDestroyed: vi.fn(() => false), once: vi.fn() }
    const senderB = { id: 42, isDestroyed: vi.fn(() => false), once: vi.fn() }
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: senderA },
      { mode: 'home', providerId: 'ecos_agent', sessionId: 'session-a' },
    )
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: senderB },
      { mode: 'home', providerId: 'ecos_agent', sessionId: 'session-b' },
    )

    await expect(
      handlers.get(desktopApiIpcChannels.agentOptimizationProjection)?.({
        sender: senderA,
      }),
    ).resolves.toMatchObject({
      episodes: [expect.objectContaining({ episodeId: 'episode-a' })],
      generation: 4,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.agentOptimizationControl)?.(
        { sender: senderB },
        {
          action: 'stop',
          episodeId: 'episode-a',
          providerId: 'ecos_agent',
          sessionId: 'session-a',
        },
      ),
    ).resolves.toMatchObject({ ok: false })
    expect(controlOptimizationEpisode).not.toHaveBeenCalled()

    await handlers.get(desktopApiIpcChannels.agentOptimizationControl)?.(
      { sender: senderA },
      {
        action: 'retry',
        episodeId: 'episode-a',
        providerId: 'ecos_agent',
        sessionId: 'session-a',
      },
    )
    expect(controlOptimizationEpisode).toHaveBeenCalledWith({
      action: 'retry',
      episodeId: 'episode-a',
      providerId: 'ecos_agent',
      sessionId: 'session-a',
    })
    await handlers.get(desktopApiIpcChannels.agentOptimizationNotificationAck)?.(
      { sender: senderA },
      {
        episodeId: 'episode-a',
        providerId: 'ecos_agent',
        sessionId: 'session-a',
        state: 'completed',
      },
    )
    expect(acknowledgeOptimizationEpisodeNotification).toHaveBeenCalledWith({
      episodeId: 'episode-a',
      providerId: 'ecos_agent',
      sessionId: 'session-a',
      state: 'completed',
    })
  })

  it('discovers and claims a persisted Episode from the window Parent Workspace', async () => {
    const controlOptimizationEpisode = vi.fn(async () => undefined)
    const agentRuntimeService = {
      controlOptimizationEpisode,
      onEvent: vi.fn(() => () => undefined),
      onOptimizationProjectionInvalidated: vi.fn(() => () => undefined),
      optimizationProjection: vi.fn(() => ({
        episodes: [
          {
            agentSessionId: 'session-restored',
            episodeId: 'episode-restored',
            inFlightCount: 0,
            optimization: {
              episode_id: 'episode-restored',
              schema_version: 'ecos.optimization_status.v2',
              state: 'interrupted',
            },
            parentWorkspaceDirectory: '/runs/current',
            providerId: 'ecos_agent',
            startedAt: 1,
            state: 'interrupted',
            turnCount: 2,
            updatedAt: 2,
          },
        ],
        generation: 1,
      })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const sender = {
      id: 42,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      send: vi.fn(),
    }
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register('/runs/current', window)
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/runs/current',
      workspaceHandle: 'workspace-restored',
    })
    services.eccRuntimeService.workspaceSnapshot.mockResolvedValue({
      configuration: { workspaceSpec: {} },
      directory: '/runs/current',
      engineeringSnapshot: { workspaceRevision: 9 },
    })

    await expect(
      handlers.get(desktopApiIpcChannels.agentOptimizationProjection)?.({ sender }),
    ).resolves.toMatchObject({
      episodes: [expect.objectContaining({ episodeId: 'episode-restored' })],
    })
    await handlers.get(desktopApiIpcChannels.agentOptimizationControl)?.(
      { sender },
      {
        action: 'stop',
        episodeId: 'episode-restored',
        providerId: 'ecos_agent',
        sessionId: 'session-restored',
      },
    )
    expect(controlOptimizationEpisode).toHaveBeenCalledOnce()
  })

  it('rejects workspace rebinding outside the directory owned by the window', async () => {
    const agentRuntimeService = {
      interrupt: vi.fn(),
      onEvent: vi.fn(() => () => undefined),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const sender = { id: 42, isDestroyed: vi.fn(() => false), once: vi.fn() }
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender },
      { mode: 'home', providerId: 'ecos_agent', sessionId: 'chat' },
    )
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register('/runs/current', window)
    await expect(
      handlers.get(desktopApiIpcChannels.agentSendMessage)?.(
        { sender },
        {
          directory: '/runs/unrelated',
          message: 'optimize',
          providerId: 'ecos_agent',
          sessionId: 'chat',
        },
      ),
    ).resolves.toMatchObject({ ok: false })
    expect(agentRuntimeService?.sendMessage).not.toHaveBeenCalled()
    expect(services.eccRuntimeService.openWorkspace).not.toHaveBeenCalled()
  })

  it('records renderer-registered agent operation associations for the owning session', async () => {
    const agentRuntimeService = {
      interrupt: vi.fn(),
      onEvent: vi.fn(() => () => undefined),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers } = registerHandlers(agentRuntimeService)
    const sender = {
      id: 42,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
    }
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender },
      { providerId: 'ecos_agent', sessionId: 'session-1' },
    )

    await expect(
      handlers.get(desktopApiIpcChannels.agentRegisterOperationAssociation)?.(
        { sender },
        {
          command: 'workspace.run',
          operationId: 'operation-1',
          providerId: 'ecos_agent',
          sessionId: 'session-1',
        },
      ),
    ).resolves.toBeUndefined()
    expect(
      getAgentOperationAssociation('ecos_agent:session-1', 'operation-1'),
    ).toMatchObject({ command: 'workspace.run' })
    await expect(
      handlers.get(desktopApiIpcChannels.agentRegisterOperationAssociation)?.(
        { sender: { id: 43 } },
        {
          command: 'workspace.run',
          operationId: 'operation-2',
          providerId: 'ecos_agent',
          sessionId: 'session-1',
        },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Unknown agent session for this window.' },
      ok: false,
    })
  })

  it('binds rerun tokens to the agent window and its source workspace', async () => {
    let emitAgentEvent: ((event: Record<string, unknown>) => void) | undefined
    const agentRuntimeService = {
      interrupt: vi.fn(async () => {}),
      onEvent: vi.fn((listener) => {
        emitAgentEvent = listener
        return () => undefined
      }),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const window = {
      focus: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
    }
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register('/runs/other', window)
    const owner = {
      id: 101,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      send: vi.fn(),
    }
    const session = {
      providerId: 'ecos_agent',
      sessionId: 'gui-session-1',
      projectRoot: '/runs',
      knownProjects: [{ name: 'runs', path: '/runs' }],
      pdkInstallations: [
        {
          name: 'ICS55',
          path: '/pdks/ics55',
          source: 'managed' as const,
          version: '1.0',
        },
        { name: 'ICS55 local', path: '/local/ics55', source: 'imported' as const },
      ],
      mode: 'workspace' as const,
    }
    mockAgentWorkspaceContext(services)
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: owner },
      session,
    )
    expect(agentRuntimeService?.startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        ...session,
        directory: '/runs/other',
        workspaceId: 'workspace-1',
      }),
    )

    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: owner },
      {
        ...session,
        sessionId: 'gui-session-frozen',
        directory: '/runs/frozen-tab',
      },
    )
    expect(agentRuntimeService?.startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        ...session,
        sessionId: 'gui-session-frozen',
        directory: '/runs/frozen-tab',
        workspaceId: 'workspace-1',
      }),
    )

    emitAgentEvent?.({
      ...session,
      type: 'workspace_rerun',
      workspaceRerun: {
        design_id: 'gcd',
        end_step: 'place',
        execution_scope: 'single_step',
        parameter_patch: [],
        requires_gui_review: true,
        rerun_id: 'gcd_rerun_place',
        schema_version: 'flow-agent.workspace_rerun_contract.v1',
        source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
        source_flow_json_sha256: 'a'.repeat(64),
        source_stage_artifact_sha256: 'b'.repeat(64),
        source_workspace: '/runs/gcd',
        target_step: 'place',
        target_workspace: '/runs/gcd_rerun_place',
      },
    })
    const forwarded = owner.send.mock.calls[0]?.[1] as { workspaceRerunToken?: string }
    const handler = handlers.get(desktopApiIpcChannels.workspacePrepareFlowAgentRerun)

    await expect(
      handler?.({ sender: { id: 102 } }, { token: forwarded.workspaceRerunToken }),
    ).resolves.toMatchObject({
      error: { message: 'Workspace rerun authorization is invalid.' },
      ok: false,
    })
    await expect(
      handler?.({ sender: owner }, { token: forwarded.workspaceRerunToken }),
    ).resolves.toMatchObject({
      error: { message: 'Workspace rerun source is not bound to this window.' },
      ok: false,
    })
    expect(services.eccRuntimeService.openWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ directory: '/runs/gcd' }),
    )
  })

  it('keeps a rerun token usable when source workspace binding is restored', async () => {
    let emitAgentEvent: ((event: Record<string, unknown>) => void) | undefined
    const agentRuntimeService = {
      interrupt: vi.fn(async () => {}),
      onEvent: vi.fn((listener) => {
        emitAgentEvent = listener
        return () => undefined
      }),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers } = registerHandlers(agentRuntimeService)
    const window = {
      focus: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
    }
    const owner = {
      id: 101,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      send: vi.fn(),
    }
    const session = { providerId: 'ecos_agent', sessionId: 'gui-session-1' }
    const contract = {
      design_id: 'gcd',
      end_step: 'place',
      execution_scope: 'single_step' as const,
      parameter_patch: [],
      requires_gui_review: true as const,
      rerun_id: 'gcd_rerun_place',
      schema_version: 'flow-agent.workspace_rerun_contract.v1' as const,
      source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
      source_flow_json_sha256: 'a'.repeat(64),
      source_stage_artifact_sha256: 'b'.repeat(64),
      source_workspace: '/runs/gcd',
      target_step: 'place',
      target_workspace: '/runs/gcd_rerun_place',
    }
    fromWebContents.mockReturnValue(window)
    prepareWorkspaceRerunMock.mockResolvedValue({
      directory: contract.target_workspace,
      stepName: 'placement',
    })
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: owner },
      session,
    )
    emitAgentEvent?.({ ...session, type: 'workspace_rerun', workspaceRerun: contract })

    const forwarded = owner.send.mock.calls[0]?.[1] as { workspaceRerunToken: string }
    const prepare = handlers.get(desktopApiIpcChannels.workspacePrepareFlowAgentRerun)
    await expect(
      prepare?.({ sender: owner }, { token: forwarded.workspaceRerunToken }),
    ).resolves.toMatchObject({
      error: { message: 'Workspace rerun source is not bound to this window.' },
      ok: false,
    })

    workspaceWindowRegistry.register(contract.source_workspace, window)
    await expect(
      prepare?.({ sender: owner }, { token: forwarded.workspaceRerunToken }),
    ).resolves.toMatchObject({ directory: contract.target_workspace })
    expect(prepareWorkspaceRerunMock).toHaveBeenCalledWith(contract, expect.any(Function))
  })

  it.each([
    ['gcd_rerun_place', 1, 'workspace.derived', true],
    ['other', 1, 'workspace.derived', false],
    ['gcd_rerun_place', 2, 'workspace.derived', false],
    ['gcd_rerun_place', 1, 'workspace.created', false],
  ] as const)(
    'authorizes the prepared rerun only once for snapshot %s v%i %s',
    async (workspaceId, workspaceRevision, cause, authorized) => {
      let emitAgentEvent: ((event: Record<string, unknown>) => void) | undefined
      const agentRuntimeService = {
        onEvent: vi.fn((listener) => {
          emitAgentEvent = listener
          return () => undefined
        }),
        sendMessage: vi.fn(),
        start: vi.fn(),
        startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
      } as unknown as DesktopBridgeServices['agentRuntimeService']
      const { handlers, services } = registerHandlers(agentRuntimeService)
      const window = {
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        isMinimized: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
      }
      const owner = {
        id: 101,
        isDestroyed: vi.fn(() => false),
        once: vi.fn(),
        send: vi.fn(),
      }
      const session = { providerId: 'ecos_agent', sessionId: 'gui-session-1' }
      const contract = {
        design_id: 'gcd',
        end_step: 'Harden',
        execution_scope: 'full_flow' as const,
        parameter_patch: [{ knob_id: 'place.target_density', value: 0.55 }],
        requires_gui_review: true as const,
        rerun_id: 'gcd_rerun_place',
        schema_version: 'flow-agent.workspace_rerun_contract.v1' as const,
        source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
        source_flow_json_sha256: 'a'.repeat(64),
        source_stage_artifact_sha256: 'b'.repeat(64),
        source_workspace: '/runs/gcd',
        target_step: 'place',
        target_workspace: '/runs/gcd_rerun_place',
      }
      fromWebContents.mockReturnValue(window)
      workspaceWindowRegistry.register(contract.source_workspace, window)
      mockAgentWorkspaceContext(services)
      services.eccRuntimeService.deriveWorkspace.mockResolvedValue({
        directory: contract.target_workspace,
        workspaceHandle: 'target-gui-handle',
        workspaceId: contract.rerun_id,
        workspaceRevision: 1,
      })
      const preparation = {
        directory: contract.target_workspace,
        stepName: 'placement',
      }
      prepareWorkspaceRerunMock.mockImplementation(async (_contract, derive) => {
        await derive({
          directory: contract.source_workspace,
          resetFromStep: 'placement',
          targetDirectory: contract.target_workspace,
        })
        return preparation
      })
      await openBackendWorkspace(
        handlers,
        { sender: owner },
        { directory: contract.source_workspace },
      )
      await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
        { sender: owner },
        session,
      )
      emitAgentEvent?.({ ...session, type: 'workspace_rerun', workspaceRerun: contract })

      const forwarded = owner.send.mock.calls[0]?.[1]
      if (!forwarded || typeof forwarded !== 'object') {
        throw new Error('Workspace rerun event was not forwarded.')
      }
      const rerunToken = (forwarded as { workspaceRerunToken: string })
        .workspaceRerunToken
      const prepared = (await handlers.get(
        desktopApiIpcChannels.workspacePrepareFlowAgentRerun,
      )?.({ sender: owner }, { token: rerunToken })) as { executionToken: string }

      await expect(
        handlers.get(desktopApiIpcChannels.workspaceExecuteFlowAgentRerun)?.(
          { sender: owner },
          { token: prepared.executionToken },
        ),
      ).resolves.toMatchObject({
        error: { message: 'Workspace rerun target is not bound to this window.' },
        ok: false,
      })
      workspaceWindowRegistry.register(contract.target_workspace, window)
      expect(prepared).toEqual({
        directory: contract.target_workspace,
        executionToken: expect.any(String),
      })
      expect(services.eccRuntimeService.deriveWorkspace).toHaveBeenCalledExactlyOnceWith({
        commandId: expect.any(String),
        directory: contract.source_workspace,
        resetFromStep: 'placement',
        targetDirectory: contract.target_workspace,
        workspaceHandle: 'workspace-1',
      })
      services.eccRuntimeService.workspaceSnapshot.mockResolvedValue({
        engineeringSnapshot: { workspaceRevision, workspaceId, cause },
      })
      const execute = () =>
        handlers.get(desktopApiIpcChannels.workspaceExecuteFlowAgentRerun)?.(
          { sender: owner },
          { token: prepared.executionToken },
        )
      if (authorized) {
        await expect(execute()).resolves.toBeUndefined()
        expect(executeWorkspaceRerunMock).toHaveBeenCalledExactlyOnceWith(
          contract,
          services.eccRuntimeService,
          'target-gui-handle',
          1,
          preparation,
        )
      } else {
        await expect(execute()).resolves.toMatchObject({
          error: { message: 'Workspace rerun target changed after preparation.' },
          ok: false,
        })
        expect(executeWorkspaceRerunMock).not.toHaveBeenCalled()
      }
      await expect(execute()).resolves.toMatchObject({
        error: { message: 'Workspace rerun execution authorization is invalid.' },
        ok: false,
      })
    },
  )

  it.each([false, true])(
    'checks edit protection before executing a prepared Agent rerun (editor open: %s)',
    async (editorOpen) => {
      let emitAgentEvent: ((event: Record<string, unknown>) => void) | undefined
      const agentRuntimeService = {
        onEvent: vi.fn((listener) => {
          emitAgentEvent = listener
          return () => undefined
        }),
        sendMessage: vi.fn(),
        start: vi.fn(),
        startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
      } as unknown as DesktopBridgeServices['agentRuntimeService']
      const { handlers, services } = registerHandlers(agentRuntimeService)
      const window = {
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        isMinimized: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
      }
      const owner = {
        id: 101,
        isDestroyed: vi.fn(() => false),
        once: vi.fn(),
        send: vi.fn(),
      }
      const session = { providerId: 'ecos_agent', sessionId: 'gui-session-1' }
      const contract = {
        design_id: 'gcd',
        end_step: 'Harden',
        execution_scope: 'full_flow' as const,
        parameter_patch: [{ knob_id: 'place.target_density', value: 0.55 }],
        requires_gui_review: true as const,
        rerun_id: 'gcd_rerun_place',
        schema_version: 'flow-agent.workspace_rerun_contract.v1' as const,
        source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
        source_flow_json_sha256: 'a'.repeat(64),
        source_stage_artifact_sha256: 'b'.repeat(64),
        source_workspace: '/runs/gcd',
        target_step: 'place',
        target_workspace: '/runs/gcd_rerun_place',
      }
      fromWebContents.mockReturnValue(window)
      workspaceWindowRegistry.register(contract.source_workspace, window)
      mockAgentWorkspaceContext(services)
      services.eccRuntimeService.deriveWorkspace.mockResolvedValue({
        directory: contract.target_workspace,
        workspaceHandle: 'target-gui-handle',
        workspaceId: contract.rerun_id,
        workspaceRevision: 1,
      })
      const preparation = {
        directory: contract.target_workspace,
        stepName: 'placement',
      }
      prepareWorkspaceRerunMock.mockImplementation(async (_contract, derive) => {
        await derive({
          directory: contract.source_workspace,
          resetFromStep: 'placement',
          targetDirectory: contract.target_workspace,
        })
        return preparation
      })
      await openBackendWorkspace(
        handlers,
        { sender: owner },
        { directory: contract.source_workspace },
      )
      await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
        { sender: owner },
        session,
      )
      emitAgentEvent?.({ ...session, type: 'workspace_rerun', workspaceRerun: contract })

      const forwarded = owner.send.mock.calls[0]?.[1]
      if (!forwarded || typeof forwarded !== 'object') {
        throw new Error('Workspace rerun event was not forwarded.')
      }
      const rerunToken = (forwarded as { workspaceRerunToken: string })
        .workspaceRerunToken
      const prepared = (await handlers.get(
        desktopApiIpcChannels.workspacePrepareFlowAgentRerun,
      )?.({ sender: owner }, { token: rerunToken })) as { executionToken: string }

      workspaceWindowRegistry.register(contract.target_workspace, window)
      services.eccRuntimeService.workspaceSnapshot.mockResolvedValue({
        engineeringSnapshot: {
          workspaceRevision: 1,
          workspaceId: contract.rerun_id,
          cause: 'workspace.derived',
        },
      })
      services.chipViewerService.isLayoutEditActive.mockReturnValue(editorOpen)
      const execution = handlers.get(
        desktopApiIpcChannels.workspaceExecuteFlowAgentRerun,
      )?.({ sender: owner }, { token: prepared.executionToken })
      await vi.waitFor(() =>
        expect(services.chipViewerService.isLayoutEditActive).toHaveBeenCalledWith(
          contract.target_workspace,
        ),
      )
      if (editorOpen) {
        await expect(execution).resolves.toMatchObject({
          ok: false,
          error: { code: 'CHIP_VIEWER_EDIT_ACTIVE' },
        })
        expect(executeWorkspaceRerunMock).not.toHaveBeenCalled()
        return
      }
      await expect(execution).resolves.toBeUndefined()
      expect(executeWorkspaceRerunMock).toHaveBeenCalledWith(
        contract,
        services.eccRuntimeService,
        'target-gui-handle',
        1,
        preparation,
      )
    },
  )

  it('executes a rerun when ECC opens the target under a canonical path alias', async () => {
    let emitAgentEvent: ((event: Record<string, unknown>) => void) | undefined
    const agentRuntimeService = {
      onEvent: vi.fn((listener) => {
        emitAgentEvent = listener
        return () => undefined
      }),
      sendMessage: vi.fn(),
      start: vi.fn(),
      startSession: vi.fn(async (request) => ({ sessionId: request.sessionId })),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const window = {
      focus: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
    }
    const owner = {
      id: 102,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      send: vi.fn(),
    }
    const contract = {
      design_id: 'gcd',
      end_step: 'place',
      execution_scope: 'full_flow' as const,
      parameter_patch: [{ knob_id: 'place.target_density', value: 0.55 }],
      requires_gui_review: true as const,
      rerun_id: 'gcd_rerun_place',
      schema_version: 'flow-agent.workspace_rerun_contract.v1' as const,
      source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
      source_flow_json_sha256: 'a'.repeat(64),
      source_stage_artifact_sha256: 'b'.repeat(64),
      source_workspace: '/runs/gcd',
      target_step: 'place',
      target_workspace: '/runs/gcd_rerun_place',
    }
    fromWebContents.mockReturnValue(window)
    workspaceWindowRegistry.register(contract.source_workspace, window)
    mockAgentWorkspaceContext(services)
    prepareWorkspaceRerunMock.mockResolvedValue({
      directory: contract.target_workspace,
      stepName: 'placement',
    })
    await openBackendWorkspace(
      handlers,
      { sender: owner },
      { directory: contract.source_workspace },
    )
    await handlers.get(desktopApiIpcChannels.agentStartSession)?.(
      { sender: owner },
      { providerId: 'ecos_agent', sessionId: 'gui-session-alias' },
    )
    emitAgentEvent?.({
      providerId: 'ecos_agent',
      sessionId: 'gui-session-alias',
      type: 'workspace_rerun',
      workspaceRerun: contract,
    })
    const forwarded = owner.send.mock.calls[0]?.[1] as { workspaceRerunToken: string }
    const prepared = (await handlers.get(
      desktopApiIpcChannels.workspacePrepareFlowAgentRerun,
    )?.({ sender: owner }, { token: forwarded.workspaceRerunToken })) as {
      executionToken: string
    }
    workspaceWindowRegistry.register(contract.target_workspace, window)
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/canonical/gcd_rerun_place',
      workspaceHandle: 'aliased-handle',
    })
    services.eccRuntimeService.workspaceSnapshot.mockResolvedValue({
      engineeringSnapshot: {
        workspaceId: contract.rerun_id,
        workspaceRevision: 1,
        cause: 'workspace.derived',
      },
    })
    await openBackendWorkspace(
      handlers,
      { sender: owner },
      { directory: contract.target_workspace },
    )

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceExecuteFlowAgentRerun)?.(
        { sender: owner },
        { token: prepared.executionToken },
      ),
    ).resolves.toBeUndefined()
    expect(executeWorkspaceRerunMock).toHaveBeenCalledWith(
      contract,
      services.eccRuntimeService,
      'aliased-handle',
      1,
      { directory: contract.target_workspace, stepName: 'placement' },
    )
  })

  it('binds an agent session before forwarding its first provider event', async () => {
    let emitAgentEvent:
      | ((event: {
          providerId: string
          sessionId: string
          text: string
          type: 'message'
        }) => void)
      | undefined
    const agentRuntimeService = {
      interrupt: vi.fn(async () => {}),
      onEvent: vi.fn((listener) => {
        emitAgentEvent = listener
        return () => undefined
      }),
      sendMessage: vi.fn(async (request) => ({
        messageId: 'message-1',
        sessionId: request.sessionId,
      })),
      start: vi.fn(async () => {}),
      startSession: vi.fn(async (request) => {
        emitAgentEvent?.({
          providerId: request.providerId,
          sessionId: request.sessionId,
          text: 'Select language',
          type: 'message',
        })
        return { sessionId: request.sessionId }
      }),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers } = registerHandlers(agentRuntimeService)
    const sender = {
      id: 101,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      send: vi.fn(),
    }
    const event = { sender }
    const session = {
      providerId: 'ecos_agent',
      sessionId: 'gui-session-1',
    }
    await expect(
      handlers.get(desktopApiIpcChannels.agentStart)?.(event, {
        providerId: session.providerId,
      }),
    ).resolves.toBeUndefined()
    await expect(
      handlers.get(desktopApiIpcChannels.agentStartSession)?.(event, session),
    ).resolves.toEqual({ sessionId: session.sessionId })
    await expect(
      handlers.get(desktopApiIpcChannels.agentSendMessage)?.(event, {
        ...session,
        message: '',
      }),
    ).resolves.toEqual({
      messageId: 'message-1',
      sessionId: session.sessionId,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.agentInterrupt)?.(event, session),
    ).resolves.toBeUndefined()

    expect(sender.send).toHaveBeenCalledWith(desktopApiEventChannels.agentEvent, {
      providerId: session.providerId,
      sessionId: session.sessionId,
      text: 'Select language',
      type: 'message',
    })
    expect(agentRuntimeService?.sendMessage).toHaveBeenCalledWith({
      ...session,
      message: '',
    })

    const confirmationToken = '00000000-0000-4000-8000-000000000001'
    await handlers.get(desktopApiIpcChannels.agentSendMessage)?.(event, {
      ...session,
      confirmationToken,
      message: '1',
    })
    expect(agentRuntimeService?.sendMessage).toHaveBeenLastCalledWith({
      ...session,
      confirmationToken,
      message: '1',
    })
    expect(agentRuntimeService?.interrupt).toHaveBeenCalledWith(session)
  })

  it('returns version information from the app info service', async () => {
    const { handlers, services } = registerHandlers()
    const versions = {
      gui: '0.1.0-alpha.4',
      runtime: 'ECC RPC',
      ecc: '0.1.0a4',
      dreamplace: '0.1.0a2',
    }
    services.appInfoService.getVersions.mockResolvedValue(versions)

    const handler = handlers.get(desktopApiIpcChannels.appGetVersions)

    expect(handler).toBeDefined()
    await expect(handler?.({ sender: { id: 'web-contents' } })).resolves.toEqual(versions)
    expect(services.appInfoService.getVersions).toHaveBeenCalledTimes(1)
  })

  it('runs ECC environment diagnostics for the current workspace project root', async () => {
    const { handlers, services } = registerHandlers()
    const window = {
      isDestroyed: () => false,
      focus: vi.fn(),
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      webContents: { send: vi.fn() },
    }
    workspaceWindowRegistry.register('/work/demo', window)
    fromWebContents.mockReturnValue(window)
    const result = {
      summary: {
        status: 'ok' as const,
        checked: 1,
        failed: 0,
        attention: 0,
        detail: 'ecc 0.1.0a12',
        installedAt: null,
      },
      components: [],
      projectPath: '/work/demo',
    }
    services.environmentDoctorService?.run.mockResolvedValue(result)
    services.eccRuntimeService.discoverProject.mockResolvedValue({
      projectId: 'demo',
      projectRoot: '/work',
    })

    const handler = handlers.get(desktopApiIpcChannels.appGetEnvironmentDoctor)

    await expect(handler?.({ sender: { id: 'web-contents' } })).resolves.toEqual(result)
    expect(services.eccRuntimeService.discoverProject).toHaveBeenCalledWith('/work/demo')
    expect(services.environmentDoctorService?.run).toHaveBeenCalledWith('/work')
  })

  it('lists typed PDK Installation snapshots', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const installations = [
      {
        id: 'pdk-installation:1',
        familyId: 'ics55',
        displayName: 'ICS55',
        version: '1.10.100',
        root: '/tmp/pdk',
        ownership: 'managed',
        readiness: 'ready',
        reason: null,
      },
    ]
    services.pdkInventoryService.listInstallations.mockResolvedValue(installations)

    await expect(handlers.get('pdk-inventory:list')?.(event)).resolves.toEqual(
      installations,
    )
  })

  it('delegates resource manager calls to the resource manager service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const resources = {
      diagnostics: [],
      resources: [
        {
          id: 'pdk:ics55',
          type: 'pdk',
          name: 'ics55',
          display_name: 'ICSPROUT 55nm PDK',
          description: '',
          category: 'pdk',
          status: 'installed',
          installed_version: null,
          available_versions: [],
          active_version: null,
          active: false,
          path: '/tmp/pdk',
          managed_root: null,
          platform: null,
          size: null,
          source: 'local',
          homepage: '',
          actions: ['activate'],
          health: {},
          error: null,
        },
      ],
    }
    services.resourceManagerService.listResources.mockResolvedValue(resources)
    services.resourceManagerService.installResource.mockResolvedValue({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '0.61',
    })
    services.resourceManagerService.cancelResource.mockResolvedValue({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })
    services.resourceManagerService.readMpcSpec.mockResolvedValue({
      resource_id: 'mpc:mpc-frame',
      installed_version: '0.1.0',
      spec_path: '/tmp/mpc/spec/spec.json.in',
      spec: { designs: [] },
    })
    services.resourceManagerService.importPdkPath.mockResolvedValue(
      resources.resources[0],
    )
    services.resourceManagerService.importLocalPath.mockResolvedValue(
      resources.resources[0],
    )

    await expect(
      handlers.get(desktopApiIpcChannels.resourcesList)?.(event),
    ).resolves.toEqual(resources)
    await expect(
      handlers.get(desktopApiIpcChannels.resourcesInstall)?.(event, {
        resourceId: 'tool:yosys',
        version: '0.61',
      }),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '0.61',
    })
    await expect(
      handlers.get(desktopApiIpcChannels.resourcesReadMpcSpec)?.(event, 'mpc:mpc-frame'),
    ).resolves.toEqual({
      resource_id: 'mpc:mpc-frame',
      installed_version: '0.1.0',
      spec_path: '/tmp/mpc/spec/spec.json.in',
      spec: { designs: [] },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.resourcesImportPdkPath)?.(event, {
        path: '/tmp/pdk',
      }),
    ).resolves.toEqual(resources.resources[0])
    await expect(
      handlers.get(desktopApiIpcChannels.resourcesImportLocalPath)?.(event, {
        resourceId: 'pdk:ics55',
        path: '/tmp/pdk',
      }),
    ).resolves.toEqual(resources.resources[0])
    await expect(
      handlers.get(desktopApiIpcChannels.resourcesCancel)?.(event, 'tool:yosys'),
    ).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })

    expect(services.resourceManagerService.listResources).toHaveBeenCalledTimes(1)
    expect(services.resourceManagerService.installResource).toHaveBeenCalledWith(
      'tool:yosys',
      '0.61',
      expect.any(Function),
    )
    expect(services.resourceManagerService.readMpcSpec).toHaveBeenCalledWith(
      'mpc:mpc-frame',
    )
    expect(services.resourceManagerService.importPdkPath).toHaveBeenCalledWith('/tmp/pdk')
    expect(services.resourceManagerService.importLocalPath).toHaveBeenCalledWith(
      'pdk:ics55',
      '/tmp/pdk',
    )
    expect(services.resourceManagerService.cancelResource).toHaveBeenCalledWith(
      'tool:yosys',
    )
  })

  it('preserves and rejects an invalid existing Binding before workspace creation', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const error = new Error('PDK validation failed for ics55')
    services.pdkInventoryService.resolveBinding.mockResolvedValue({
      installationId: 'pdk-installation:ics55',
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
    })
    services.pdkInventoryService.validateWorkspace.mockRejectedValue(error)

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.create',
        payload: workspaceCreateRequest({
          commandId: 'workspace-create-invalid-binding',
          pdkInstallationId: 'pdk-installation:ics55',
          projectId: 'proj_demo',
          projectRoot: '/tmp/project',
          pdkRequirement: {
            familyId: 'ics55',
            version: null,
            manualConfig: null,
          },
        }),
      }),
    ).resolves.toEqual({
      error: { message: error.message, name: 'Error' },
      ok: false,
    })
    expect(services.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
      requirement: {
        familyId: 'ics55',
        version: null,
        manualConfig: null,
      },
    })
    expect(services.pdkInventoryService.bindInstallation).toHaveBeenCalledWith({
      installationId: 'pdk-installation:ics55',
      requirement: {
        familyId: 'ics55',
        version: null,
        manualConfig: null,
      },
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
    })
    expect(services.eccRuntimeService.createWorkspace).not.toHaveBeenCalled()
  })

  it('rejects backend workspace creation without a PDK Requirement', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.create',
        payload: workspaceCreateRequest({
          commandId: 'workspace-create-missing-requirement',
        }),
      }),
    ).resolves.toEqual({
      error: {
        message: 'PDK Requirement is required for backend workspace creation',
        name: 'Error',
      },
      ok: false,
    })
    expect(
      services.resourceManagerService.validatePdkRootForWorkspace,
    ).not.toHaveBeenCalled()
    expect(services.eccRuntimeService.createWorkspace).not.toHaveBeenCalled()
  })

  it('passes eccPdkConfig to the runtime Project apply transaction', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.pdkInventoryService.resolveBinding.mockResolvedValue(null)
    services.pdkInventoryService.bindInstallation.mockResolvedValue({
      installationId: 'pdk-installation:ics55',
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
    })
    services.pdkInventoryService.validateWorkspace.mockResolvedValue({
      id: 'pdk-installation:ics55',
      familyId: 'ics55',
      displayName: 'ICS55',
      version: null,
      root: '/canonical/pdk',
      ownership: 'imported',
      readiness: 'ready',
      reason: null,
    })
    services.eccRuntimeService.createWorkspace.mockResolvedValue({
      directory: '/tmp/workspace',
      workspaceHandle: 'workspace-handle',
    })
    const eccPdkConfig = {
      externalPaths: ['/macros/sram'],
      overrides: {
        lefs: ['/canonical/pdk/IP/lef/std.lef', '/macros/sram/sram.lef'],
      },
    }

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.create',
        payload: workspaceCreateRequest({
          commandId: 'workspace-create-ecc-pdk-config',
          pdkInstallationId: 'pdk-installation:ics55',
          projectId: 'proj_demo',
          projectRoot: '/tmp/project',
          pdkRequirement: { familyId: 'ics55', version: null, manualConfig: null },
          eccPdkConfig,
        }),
      }),
    ).resolves.toMatchObject({ workspaceHandle: 'workspace-handle' })

    const runtimeCall = services.eccRuntimeService.createWorkspace.mock.calls[0][0]
    expect(runtimeCall).toMatchObject({ eccPdkConfig })
    expect(services.projectEccConfigService.write).not.toHaveBeenCalled()
  })

  it('skips ecc.toml persistence when the create carries no eccPdkConfig', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.pdkInventoryService.resolveBinding.mockResolvedValue({
      installationId: 'pdk-installation:ics55',
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
    })
    services.pdkInventoryService.validateWorkspace.mockResolvedValue({
      id: 'pdk-installation:ics55',
      familyId: 'ics55',
      displayName: 'ICS55',
      version: null,
      root: '/canonical/pdk',
      ownership: 'imported',
      readiness: 'ready',
      reason: null,
    })
    services.eccRuntimeService.createWorkspace.mockResolvedValue({
      directory: '/tmp/workspace',
      workspaceHandle: 'workspace-handle',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.create',
        payload: workspaceCreateRequest({
          commandId: 'workspace-create-without-ecc-pdk-config',
          pdkInstallationId: 'pdk-installation:ics55',
          projectId: 'proj_demo',
          projectRoot: '/tmp/project',
          pdkRequirement: { familyId: 'ics55', version: null, manualConfig: null },
        }),
      }),
    ).resolves.toMatchObject({ workspaceHandle: 'workspace-handle' })
    expect(services.projectEccConfigService.write).not.toHaveBeenCalled()
  })

  it('uses the requested Project Requirement for workspace creation', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const persistedRequirement = {
      familyId: 'ics55',
      version: null,
      manualConfig: {
        techLef: 'tech.lef',
        cellLefs: ['cells.lef'],
        liberty: ['typ.lib'],
      },
    }
    const payload = workspaceCreateRequest({
      commandId: 'workspace-create-persisted-requirement',
      pdkInstallationId: 'pdk-installation:ics55',
      projectId: 'proj_demo',
      projectRoot: '/tmp/project',
      pdkRequirement: persistedRequirement,
      workspaceSpec: {
        pdk: {
          familyId: 'ics55',
          mode: 'manual',
          files: [
            { fileId: 'tech', role: 'tech' },
            { fileId: 'lef-1', role: 'lef' },
            { fileId: 'liberty-1', role: 'liberty' },
          ],
        },
      },
    })
    const result = { directory: '/tmp/workspace', workspaceHandle: 'workspace-handle' }
    services.pdkInventoryService.resolveBinding.mockResolvedValue(null)
    services.pdkInventoryService.bindInstallation.mockResolvedValue({
      installationId: payload.pdkInstallationId,
      projectId: payload.projectId,
      projectRoot: payload.projectRoot,
    })
    services.pdkInventoryService.validateWorkspace.mockResolvedValue({
      id: payload.pdkInstallationId,
      familyId: 'ics55',
      displayName: 'ICS55',
      version: null,
      root: '/canonical/pdk',
      ownership: 'imported',
      readiness: 'ready',
      reason: null,
    })
    services.eccRuntimeService.createWorkspace.mockResolvedValue(result)

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.create',
        payload,
      }),
    ).resolves.toEqual({ ...result, creationId: 'creation-1' })
    expect(services.pdkInventoryService.bindInstallation).toHaveBeenCalledWith({
      installationId: payload.pdkInstallationId,
      requirement: persistedRequirement,
      projectId: payload.projectId,
      projectRoot: payload.projectRoot,
    })
    expect(services.pdkInventoryService.resolveBinding).not.toHaveBeenCalled()
    expect(services.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: payload.projectId,
      projectRoot: payload.projectRoot,
      requirement: persistedRequirement,
    })
    expect(services.eccRuntimeService.createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: payload.commandId,
        targetDirectory: payload.targetDirectory,
        workspaceBindings: {
          inputs: {},
          pdk: {
            files: {
              tech: '/canonical/pdk/tech.lef',
              'lef-1': '/canonical/pdk/cells.lef',
              'liberty-1': '/canonical/pdk/typ.lib',
            },
            root: '/canonical/pdk',
          },
        },
        workspaceSpec: payload.workspaceSpec,
      }),
    )
    expect(services.workspaceCreationJournal.begin).toHaveBeenCalledWith(
      0,
      expect.objectContaining({
        commandId: payload.commandId,
        projectId: payload.projectId,
        projectRoot: payload.projectRoot,
      }),
    )
    expect(services.workspaceCreationJournal.markWorkspaceCreated).toHaveBeenCalledWith(
      'creation-1',
      result,
      0,
    )
    expect(services.workspaceCreationJournal.registerWorkspace).toHaveBeenCalledWith(
      'creation-1',
      0,
    )
    expect(services.workspaceCreationJournal.complete).not.toHaveBeenCalled()
    expect(
      services.workspaceCreationJournal.begin.mock.invocationCallOrder[0],
    ).toBeLessThan(
      services.eccRuntimeService.createWorkspace.mock.invocationCallOrder[0]!,
    )
  })

  it('waits for a runtime operation through the main-process tracker', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const request = { operationId: 'operation-1', workspaceHandle: 'workspace-handle-1' }
    const operation = { operationId: 'operation-1', state: 'succeeded' }
    services.eccRuntimeService.waitForOperation.mockResolvedValue(operation)

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeWaitForOperation)?.(event, request),
    ).resolves.toEqual(operation)
    expect(services.eccRuntimeService.waitForOperation).toHaveBeenCalledWith(request)
  })

  it('forwards resource progress to the requesting renderer during installs', async () => {
    const { handlers, services } = registerHandlers()
    const sender = {
      id: 'web-contents',
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    }
    services.resourceManagerService.installResource.mockImplementation(
      async (_resourceId, _version, listener) => {
        listener?.({
          id: 'job-1',
          resource_id: 'tool:yosys',
          action: 'install',
          phase: 'downloading',
          progress: 0.5,
          message: 'Downloading...',
          error: null,
        })
        return { status: 'started', resource_id: 'tool:yosys', version: '0.61' }
      },
    )

    await handlers.get(desktopApiIpcChannels.resourcesInstall)?.(
      { sender },
      { resourceId: 'tool:yosys', version: '0.61' },
    )

    expect(sender.send).toHaveBeenCalledWith(desktopApiEventChannels.resourcesProgress, {
      id: 'job-1',
      resource_id: 'tool:yosys',
      action: 'install',
      phase: 'downloading',
      progress: 0.5,
      message: 'Downloading...',
      error: null,
    })
  })

  it('validates persisted mirror modes and individual overrides at the bridge', async () => {
    const { handlers, services } = registerHandlers()
    const get = handlers.get(desktopApiIpcChannels.resourcesGetMirrorPreference)!
    const set = handlers.get(desktopApiIpcChannels.resourcesSetMirrorPreference)!
    const install = handlers.get(desktopApiIpcChannels.resourcesInstall)!
    const event = { sender: { send: vi.fn() } }

    await expect(get(event)).resolves.toBe('auto')
    await expect(set(event, 'github')).resolves.toBe('github')
    await expect(set(event, 'cnb')).resolves.toBe('cnb')
    await expect(set(event, { mode: 'auto' })).resolves.toMatchObject({
      ok: false,
      error: { message: 'Invalid resource mirror mode' },
    })
    await expect(
      install(event, { resourceId: 'tool:yosys', mirrorMode: null }),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'Invalid resource mirror mode' },
    })
    expect(services.resourceManagerService.installResource).not.toHaveBeenCalled()

    await install(event, { resourceId: 'tool:yosys', mirrorMode: 'cnb' })
    expect(services.resourceManagerService.installResource).toHaveBeenCalledWith(
      'tool:yosys',
      undefined,
      expect.any(Function),
      'cnb',
    )
  })

  it('broadcasts registry changes to all live windows after a background refresh', () => {
    const { services } = registerHandlers()
    const send = vi.fn()
    const destroyedSend = vi.fn()
    getAllWindows.mockReturnValue([
      { isDestroyed: () => false, webContents: { send } },
      { isDestroyed: () => true, webContents: { send: destroyedSend } },
    ])

    const listener = services.resourceManagerService.onRegistryChanged.mock.calls[0]?.[0]
    expect(listener).toBeTypeOf('function')
    listener()

    expect(send).toHaveBeenCalledWith(desktopApiEventChannels.resourcesChanged)
    expect(destroyedSend).not.toHaveBeenCalled()
  })

  it('logs unexpected handler errors and returns an IPC error result', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const error = new Error('settings store is unavailable')
    services.settingsStore.get.mockRejectedValue(error)

    await expect(
      handlers.get(desktopApiIpcChannels.settingsGet)?.(event, 'recent_projects'),
    ).resolves.toEqual({
      error: {
        message: 'settings store is unavailable',
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).toHaveBeenCalledWith(
      '[ipc] Handler settings:get failed',
      error,
    )
  })

  it('looks up the event window and uses it for window controls', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const windowDouble = createWindowDouble(false)
    fromWebContents.mockReturnValue(windowDouble)

    await handlers.get(desktopApiIpcChannels.windowMinimize)?.(event)
    await handlers.get(desktopApiIpcChannels.windowSetTitle)?.(event, 'ECOS Studio')
    const isMaximized = await handlers.get(desktopApiIpcChannels.windowIsMaximized)?.(
      event,
    )
    await handlers.get(desktopApiIpcChannels.windowClose)?.(event)

    expect(fromWebContents).toHaveBeenCalledTimes(4)
    expect(fromWebContents).toHaveBeenNthCalledWith(1, event.sender)
    expect(windowDouble.minimize).toHaveBeenCalledTimes(1)
    expect(windowDouble.setTitle).toHaveBeenCalledWith('ECOS Studio')
    expect(isMaximized).toBe(false)
    expect(windowDouble.close).toHaveBeenCalledTimes(1)
  })

  it('applies valid zoom factors and rejects values outside the supported range', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const windowDouble = createWindowDouble()
    fromWebContents.mockReturnValue(windowDouble)

    await expect(
      handlers.get(desktopApiIpcChannels.windowSetZoomFactor)?.(event, 1.25),
    ).resolves.toBeUndefined()
    expect(windowDouble.webContents.setZoomFactor).toHaveBeenCalledWith(1.25)

    await expect(
      handlers.get(desktopApiIpcChannels.windowSetZoomFactor)?.(event, 1.5),
    ).resolves.toEqual({
      error: {
        message: 'Zoom factor must be between 0.8 and 1.4',
        name: 'Error',
      },
      ok: false,
    })
    expect(windowDouble.webContents.setZoomFactor).toHaveBeenCalledTimes(1)
  })

  it('toggles maximize by maximizing a normal window and restoring a maximized one', async () => {
    const { handlers } = registerHandlers()
    const toggleHandler = handlers.get(desktopApiIpcChannels.windowToggleMaximize)
    const event = { sender: { id: 'web-contents' } }

    const normalWindow = createWindowDouble(false)
    fromWebContents.mockReturnValueOnce(normalWindow)
    await toggleHandler?.(event)

    expect(normalWindow.maximize).toHaveBeenCalledTimes(1)
    expect(normalWindow.unmaximize).not.toHaveBeenCalled()

    const maximizedWindow = createWindowDouble(true)
    fromWebContents.mockReturnValueOnce(maximizedWindow)
    await toggleHandler?.(event)

    expect(maximizedWindow.unmaximize).toHaveBeenCalledTimes(1)
    expect(maximizedWindow.maximize).not.toHaveBeenCalled()
  })

  it('opens external URLs through the Electron shell', async () => {
    const { handlers } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.systemOpenExternal)?.(
      { sender: { id: 'web-contents' } },
      'https://openecos.org',
    )

    expect(openExternal).toHaveBeenCalledWith('https://openecos.org')
  })

  it('rejects non-web external URLs', async () => {
    const { handlers } = registerHandlers()
    const handler = handlers.get(desktopApiIpcChannels.systemOpenExternal)
    const event = { sender: { id: 'web-contents' } }

    const expectRejected = async (url: unknown, messagePart: string) => {
      const result = (await handler?.(event, url)) as {
        ok: boolean
        error?: { message: string }
      }
      expect(result.ok).toBe(false)
      expect(result.error?.message).toContain(messagePart)
    }

    await expectRejected('file:///etc/passwd', "scheme 'file:'")
    await expectRejected('javascript:alert(1)', "scheme 'javascript:'")
    await expectRejected('ecos-internal://open', "scheme 'ecos-internal:'")
    await expectRejected('not a url', 'absolute URL')
    await expectRejected(42, 'URL string')

    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens validated waveform paths without converting Windows paths to URLs', async () => {
    const { handlers, services } = registerHandlers()
    const requestedPath = String.raw`C:\work\cpu\trace.vcd`
    const canonicalPath = String.raw`C:\work\cpu\trace.vcd`
    services.surferProtocolService.resolveWaveformPath.mockResolvedValue(canonicalPath)
    openPath.mockResolvedValue('')

    await handlers.get(desktopApiIpcChannels.workspaceOpenWaveformExternal)?.(
      { sender: { id: 'web-contents' } },
      requestedPath,
    )

    expect(services.surferProtocolService.resolveWaveformPath).toHaveBeenCalledWith(
      requestedPath,
    )
    expect(openPath).toHaveBeenCalledWith(canonicalPath)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('rejects waveform opens when the operating system reports an error', async () => {
    const { handlers, services } = registerHandlers()
    services.surferProtocolService.resolveWaveformPath.mockResolvedValue(
      '/work/trace.vcd',
    )
    openPath.mockResolvedValue('No application is associated with this file type')

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenWaveformExternal)?.(
        { sender: { id: 'web-contents' } },
        '/work/trace.vcd',
      ),
    ).resolves.toEqual({
      error: {
        message:
          'Unable to open waveform: No application is associated with this file type',
        name: 'Error',
      },
      ok: false,
    })
  })

  it('shows a Save As dialog for the requesting window and returns its path', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const windowDouble = createWindowDouble()
    const options = {
      title: 'Export Signoff Package',
      defaultPath: '/exports/gcd_signoff_package.tar.gz',
      filters: [{ name: 'Tarball', extensions: ['tar.gz'] }],
    }
    fromWebContents.mockReturnValue(windowDouble)
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: options.defaultPath,
    })

    await expect(
      handlers.get(desktopApiIpcChannels.dialogSaveFile)?.(event, options),
    ).resolves.toBe(options.defaultPath)

    expect(fromWebContents).toHaveBeenCalledWith(event.sender)
    expect(showSaveDialog).toHaveBeenCalledWith(windowDouble, options)
  })

  it('creates the requested default directory before showing Save As', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const windowDouble = createWindowDouble()
    const options = {
      title: 'Export Signoff Package',
      defaultPath: '/projects/gcd/signoff/gcd_signoff_package.tar.gz',
      ensureDirectory: true,
    }
    fromWebContents.mockReturnValue(windowDouble)
    mkdirMock.mockResolvedValue(undefined)
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: options.defaultPath,
    })

    await expect(
      handlers.get(desktopApiIpcChannels.dialogSaveFile)?.(event, options),
    ).resolves.toBe(options.defaultPath)

    expect(mkdirMock).toHaveBeenCalledWith('/projects/gcd/signoff', {
      recursive: true,
    })
    expect(showSaveDialog).toHaveBeenCalledWith(windowDouble, {
      title: options.title,
      defaultPath: options.defaultPath,
    })
    expect(mkdirMock.mock.invocationCallOrder[0]).toBeLessThan(
      showSaveDialog.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    )
  })

  it('returns null when the Save As dialog is canceled', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    fromWebContents.mockReturnValue(createWindowDouble())
    showSaveDialog.mockResolvedValue({ canceled: true })

    await expect(
      handlers.get(desktopApiIpcChannels.dialogSaveFile)?.(event, {
        title: 'Export Signoff Package',
      }),
    ).resolves.toBeNull()
  })

  it('delegates native menu enabled-state updates to the menu service', async () => {
    const { handlers } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.menuSetActionEnabled)?.(
      { sender: { id: 'web-contents' } },
      desktopMenuEventIds.exportSignoffPackage,
      true,
    )

    expect(setMenuActionEnabled).toHaveBeenCalledWith(
      desktopMenuEventIds.exportSignoffPackage,
      true,
      'web-contents',
    )
  })

  it('delegates settings, dialog, and workspace calls to the provided services', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    services.settingsStore.get.mockResolvedValue([{ id: 'recent' }])
    services.workspaceService.isProjectDirectory.mockResolvedValue(true)
    services.workspaceService.readProjectTextFile.mockResolvedValue('{"steps":[]}')
    services.workspaceService.readOptionalProjectTextFile.mockResolvedValue(null)
    services.workspaceService.readOptionalProjectTextFileChunk.mockResolvedValue({
      content: 'complete log',
      eof: true,
      nextOffsetBytes: 12,
      sizeBytes: 12,
    })
    services.workspaceService.readProjectTextFileTail.mockResolvedValue('tail log')
    services.workspaceService.readOptionalProjectTextFileTail.mockResolvedValue({
      content: 'tail log',
      truncated: true,
      sizeBytes: 4096,
    })
    services.workspaceService.readProjectBinaryFile.mockResolvedValue(
      Uint8Array.from([0x45, 0x43, 0x4f, 0x53]),
    )
    services.workspaceService.registerProjectRoot.mockResolvedValue('/tmp/project')
    services.workspaceService.registerProjectReadRoot.mockResolvedValue('/tmp/project')
    services.projectManagementReadService.discoverProject.mockResolvedValue({
      name: 'gcd',
    })
    services.projectManagementReadService.readManifest.mockResolvedValue({ name: 'gcd' })
    services.projectManagementReadService.listProjectEntries.mockResolvedValue([
      'project.json',
      'ws_0001',
    ])
    services.workspaceService.requestProjectPathAccess.mockResolvedValue(
      '/tmp/project/config.json',
    )
    services.workspaceService.prepareProjectDirectoryReplacement.mockResolvedValue({
      id: 'replacement-ws-0001',
      targetPath: '/tmp/project/ws_0001',
      backupPath: '/tmp/project/.ws_0001.replace-backup',
    })
    services.workspaceService.listProjectDirectory.mockResolvedValue([
      {
        name: 'gcd_Floorplan.def.gz',
        path: '/tmp/project/origin/gcd_Floorplan.def.gz',
        type: 'file',
      },
    ])
    services.workspaceService.scanPdkDirectory.mockResolvedValue({
      canonicalPath: '/tmp/pdk',
      name: 'ics55',
      description: 'ICSPROUT 55nm process library (auto-detected)',
      techNode: '55nm',
      pdkId: 'ics55',
      detectedFiles: {
        directories: ['IP', 'prtech'],
        files: [],
      },
    })
    showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['/tmp/project'],
    })

    await expect(
      handlers.get(desktopApiIpcChannels.settingsGet)?.(event, 'recent_projects'),
    ).resolves.toEqual([{ id: 'recent' }])
    await handlers.get(desktopApiIpcChannels.settingsSet)?.(event, 'recent_projects', [
      { id: 'recent' },
    ])
    await handlers.get(desktopApiIpcChannels.settingsDelete)?.(event, 'recent_projects')
    await expect(
      handlers.get(desktopApiIpcChannels.dialogPickDirectory)?.(event, {
        title: 'Select Project',
      }),
    ).resolves.toBe('/tmp/project')
    showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/a.v', '/tmp/b.sv'],
    })
    await expect(
      handlers.get(desktopApiIpcChannels.dialogPickFiles)?.(event, {
        title: 'Select RTL',
        multiple: true,
        filters: [{ name: 'HDL Files', extensions: ['v', 'sv'] }],
      }),
    ).resolves.toEqual(['/tmp/a.v', '/tmp/b.sv'])
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceIsProjectDirectory)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toBe(true)
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceRegisterProjectRoot)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toBe('/tmp/project')
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceRegisterProjectReadRoot)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toBe('/tmp/project')
    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementDiscoverProject)?.(
        event,
        '/tmp/project/ws_0001',
      ),
    ).resolves.toEqual({ name: 'gcd' })
    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementReadManifest)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toEqual({ name: 'gcd' })
    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementListEntries)?.(
        event,
        '/tmp/project',
      ),
    ).resolves.toEqual(['project.json', 'ws_0001'])
    await handlers.get(desktopApiIpcChannels.workspaceClearProjectRoot)?.(event)
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceRequestProjectPathAccess)?.(
        event,
        '/tmp/project/config.json',
      ),
    ).resolves.toBe('/tmp/project/config.json')
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadProjectTextFile)?.(
        event,
        '/tmp/project/home/flow.json',
      ),
    ).resolves.toBe('{"steps":[]}')
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadOptionalProjectTextFile)?.(
        event,
        '/tmp/project/Synthesis_yosys/log/Synthesis.log',
      ),
    ).resolves.toBeNull()
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadProjectTextFileTail)?.(
        event,
        '/tmp/project/Synthesis_yosys/log/Synthesis.log',
        1024,
      ),
    ).resolves.toBe('tail log')
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadOptionalProjectTextFileTail)?.(
        event,
        '/tmp/project/Synthesis_yosys/log/Synthesis.log',
        1024,
      ),
    ).resolves.toEqual({
      content: 'tail log',
      truncated: true,
      sizeBytes: 4096,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadOptionalProjectTextFileChunk)?.(
        event,
        '/tmp/project/Synthesis_yosys/log/Synthesis.log',
        0,
        262144,
      ),
    ).resolves.toMatchObject({
      content: 'complete log',
      eof: true,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadProjectBinaryFile)?.(
        event,
        '/tmp/project/output/preview.bin',
      ),
    ).resolves.toEqual(Uint8Array.from([0x45, 0x43, 0x4f, 0x53]))
    await handlers.get(desktopApiIpcChannels.workspaceWriteProjectTextFile)?.(
      event,
      '/tmp/project/home/parameters.json',
      '{"PDK":"ics55"}',
    )
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceListProjectDirectory)?.(
        event,
        '/tmp/project/origin',
      ),
    ).resolves.toEqual([
      {
        name: 'gcd_Floorplan.def.gz',
        path: '/tmp/project/origin/gcd_Floorplan.def.gz',
        type: 'file',
      },
    ])
    const replacement = {
      id: 'replacement-ws-0001',
      targetPath: '/tmp/project/ws_0001',
      backupPath: '/tmp/project/.ws_0001.replace-backup',
    }
    await expect(
      handlers.get(desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement)?.(
        event,
        '/tmp/project/ws_0001',
      ),
    ).resolves.toEqual(replacement)
    await handlers.get(
      desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
    )?.(event, replacement.id)
    await handlers.get(
      desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
    )?.(event, replacement.id)
    await handlers.get(
      desktopApiIpcChannels.workspaceRetainProjectDirectoryReplacement,
    )?.(event, replacement.id)
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceScanPdkDirectory)?.(event, '/tmp/pdk'),
    ).resolves.toMatchObject({
      canonicalPath: '/tmp/pdk',
      pdkId: 'ics55',
    })

    expect(services.settingsStore.get).toHaveBeenCalledWith('recent_projects')
    expect(services.settingsStore.set).toHaveBeenCalledWith('recent_projects', [
      { id: 'recent' },
    ])
    expect(services.settingsStore.delete).toHaveBeenCalledWith('recent_projects')
    expect(showOpenDialog).toHaveBeenCalledWith(window, {
      properties: ['openDirectory'],
      title: 'Select Project',
      buttonLabel: 'Select Folder',
    })
    expect(showOpenDialog).toHaveBeenCalledWith(window, {
      properties: ['openFile', 'multiSelections'],
      title: 'Select RTL',
      filters: [{ name: 'HDL Files', extensions: ['v', 'sv'] }],
    })
    expect(services.workspaceService.readProjectTextFile).toHaveBeenCalledWith(
      '/tmp/project/home/flow.json',
    )
    expect(services.workspaceService.readOptionalProjectTextFile).toHaveBeenCalledWith(
      '/tmp/project/Synthesis_yosys/log/Synthesis.log',
    )
    expect(services.workspaceService.readProjectTextFileTail).toHaveBeenCalledWith(
      '/tmp/project/Synthesis_yosys/log/Synthesis.log',
      1024,
    )
    expect(
      services.workspaceService.readOptionalProjectTextFileTail,
    ).toHaveBeenCalledWith('/tmp/project/Synthesis_yosys/log/Synthesis.log', 1024)
    expect(
      services.workspaceService.readOptionalProjectTextFileChunk,
    ).toHaveBeenCalledWith('/tmp/project/Synthesis_yosys/log/Synthesis.log', 0, 262144)
    expect(services.workspaceService.readProjectBinaryFile).toHaveBeenCalledWith(
      '/tmp/project/output/preview.bin',
    )
    expect(services.workspaceService.writeProjectTextFile).toHaveBeenCalledWith(
      '/tmp/project/home/parameters.json',
      '{"PDK":"ics55"}',
    )
    expect(services.workspaceService.listProjectDirectory).toHaveBeenCalledWith(
      '/tmp/project/origin',
    )
    expect(
      services.workspaceService.prepareProjectDirectoryReplacement,
    ).toHaveBeenCalledWith('/tmp/project/ws_0001')
    expect(
      services.workspaceService.restoreProjectDirectoryReplacement,
    ).toHaveBeenCalledWith(replacement.id)
    expect(
      services.workspaceService.finalizeProjectDirectoryReplacement,
    ).toHaveBeenCalledWith(replacement.id)
    expect(
      services.workspaceService.retainProjectDirectoryReplacement,
    ).toHaveBeenCalledWith(replacement.id)
    expect(services.workspaceService.clearProjectRoot).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed replacement ids before calling the workspace service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement)?.(
        event,
        { id: 'replacement-ws-0001' },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace replacement id must be a string' },
      ok: false,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement)?.(
        event,
        null,
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace replacement id must be a string' },
      ok: false,
    })

    expect(
      services.workspaceService.restoreProjectDirectoryReplacement,
    ).not.toHaveBeenCalled()
    expect(
      services.workspaceService.finalizeProjectDirectoryReplacement,
    ).not.toHaveBeenCalled()
  })

  it('opens RTL source file picker as single file selection and rejects returned directories', async () => {
    const { handlers } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const window = createWindowDouble()
    fromWebContents.mockReturnValue(window)
    showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/a.v'],
    })

    await expect(
      handlers.get(desktopApiIpcChannels.dialogPickRtlSources)?.(event, {
        title: 'Add RTL Design Files',
        multiple: false,
      }),
    ).resolves.toEqual({
      directories: [],
      files: ['/tmp/a.v'],
    })

    expect(showOpenDialog).toHaveBeenCalledWith(window, {
      properties: ['openFile'],
      title: 'Add RTL Design Files',
      filters: [{ name: 'HDL Files', extensions: ['v', 'sv', 'vhd', 'vhdl', 'gz'] }],
    })

    showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/rtl-dir'],
    })

    await expect(
      handlers.get(desktopApiIpcChannels.dialogPickRtlSources)?.(event, {
        title: 'Add RTL Design Files',
        multiple: false,
      }),
    ).resolves.toEqual({
      error: expect.objectContaining({
        message:
          'Please select RTL design files, not folders. Use Select design folder to scan a folder.',
      }),
      ok: false,
    })
  })

  it('reads Replay settings only from the registered workspace', async () => {
    const { handlers, services } = registerHandlers()
    const root = await mkdtemp(join(tmpdir(), 'ecos-replay-ipc-'))
    const actual =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    try {
      await actual.mkdir(join(root, 'home'))
      await writeFile(join(root, 'home/params.toml'), '[params.replay]\nenabled = true\n')
      services.workspaceService.getProjectRoot.mockResolvedValue(root)
      await expect(
        handlers.get(desktopApiIpcChannels.chipViewerReplaySettings)?.(
          { sender: {} },
          '/untrusted/path',
        ),
      ).resolves.toEqual({ enabled: true })
      expect(services.workspaceService.getProjectRoot).toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([desktopApiIpcChannels.chipViewerOpen, desktopApiIpcChannels.chipViewerIsOpen])(
    'rejects Replay requests outside the active workspace on %s',
    async (channel) => {
      const { handlers, services } = registerHandlers()
      await expect(
        handlers.get(channel)?.(
          { sender: {} },
          {
            mode: 'replay',
            projectPath: tmpdir(),
            step: 'replay',
          },
        ),
      ).resolves.toMatchObject({ ok: false })
      for (const invalid of [
        null,
        [],
        { projectPath: ' ', step: 'a' },
        { projectPath: '/work/demo', step: ' ' },
        { projectPath: '/work/demo', step: 'a', mode: 'other' },
      ])
        await expect(
          handlers.get(channel)?.({ sender: {} }, invalid),
        ).resolves.toMatchObject({ ok: false })
      expect(services.chipViewerService.open).not.toHaveBeenCalled()
      expect(services.chipViewerService.isOpen).not.toHaveBeenCalled()
    },
  )

  it('validates and forwards Chip Viewer commands in the active workspace', async () => {
    const { handlers, services } = registerHandlers()
    const api = services.chipViewerService
    const workspacePath = await mkdtemp(join(tmpdir(), 'ecos-viewer-ipc-'))
    onTestFinished(() => rm(workspacePath, { recursive: true, force: true }))
    services.workspaceService.getProjectRoot.mockResolvedValue(workspacePath)
    const invoke = (channel: string, request: unknown) =>
      handlers.get(channel)?.({ sender: {} }, request)
    const focus = {
      workspacePath,
      step: 'STA',
      kind: 'timing_path',
      bbox: [0, -5, 10, 20],
      highlightNet: 'clk',
    }
    await expect(
      invoke(desktopApiIpcChannels.chipViewerFocusTarget, focus),
    ).resolves.toBeUndefined()
    expect(api.focusTarget).toHaveBeenCalledWith(expect.objectContaining(focus))
    for (const invalid of [
      { ...focus, workspacePath: '/work/other' },
      { ...focus, step: '../route' },
      { ...focus, kind: 'invalid' },
      { ...focus, bbox: [0.1, 1, 2, 3] },
      { ...focus, bbox: [0, 1, 2, Infinity] },
      { ...focus, bbox: Array.from({ length: 4 }) },
      { ...focus, bbox: [0, 1, 2] },
      { ...focus, raiseWindow: 'yes' },
    ]) {
      await expect(
        invoke(desktopApiIpcChannels.chipViewerFocusTarget, invalid),
      ).resolves.toMatchObject({ ok: false })
    }
    expect(api.focusTarget).toHaveBeenCalledTimes(1)
    for (const request of [
      { workspacePath, step: 'CTS', kind: 'clock_tree' },
      { ...focus, kind: 'lvs', name: 'clk' },
      { ...focus, kind: 'drc', layer: 'M1' },
      { ...focus, kind: 'bbox', overlay: 'density', overlayName: 'place_density' },
    ]) {
      await invoke(desktopApiIpcChannels.chipViewerFocusTarget, request)
      expect(api.focusTarget).toHaveBeenLastCalledWith(expect.objectContaining(request))
    }
    await expect(
      invoke(desktopApiIpcChannels.chipViewerSetTheme, { theme: 'blue' }),
    ).resolves.toMatchObject({ ok: false })
    await invoke(desktopApiIpcChannels.chipViewerSetTheme, { theme: 'light' })
    expect(api.setTheme).toHaveBeenCalledExactlyOnceWith('light')

    const updating = { workspacePath, step: 'Route', message: 'Routing' }
    await invoke(desktopApiIpcChannels.chipViewerNotifySnapshotUpdating, updating)
    expect(api.notifySnapshotUpdating).toHaveBeenCalledExactlyOnceWith(updating)
    await invoke(desktopApiIpcChannels.chipViewerReloadSnapshot, { workspacePath })
    expect(api.reloadSnapshot).toHaveBeenCalledExactlyOnceWith({ workspacePath })
    const open = {
      projectPath: workspacePath,
      step: 'Route',
      theme: 'light',
      mode: 'edit',
    }
    await expect(
      invoke(desktopApiIpcChannels.chipViewerOpen, { ...open, editDomain: 'unknown' }),
    ).resolves.toMatchObject({ ok: false })
    await invoke(desktopApiIpcChannels.chipViewerOpen, open)
    expect(api.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(open))
  })

  it('routes viewer state and selection only to live web contents authorized for the workspace', async () => {
    const { services } = registerHandlers()
    const rootA = await mkdtemp(join(tmpdir(), 'ecos-viewer-window-a-'))
    const rootB = await mkdtemp(join(tmpdir(), 'ecos-viewer-window-b-'))
    onTestFinished(async () => {
      await Promise.all([rm(rootA, { recursive: true }), rm(rootB, { recursive: true })])
    })
    statMock.mockResolvedValue({ isDirectory: () => true })
    const scope = new ProjectScopeService()
    const workspaceA = await runWithWindowScope(1, () => scope.registerProjectRoot(rootA))
    await runWithWindowScope(2, () => scope.registerProjectRoot(rootB))
    const send = vi.fn()
    const sendB = vi.fn()
    const deadSend = vi.fn()
    services.getAuthorizedWorkspaceRoot.mockImplementation((id) =>
      scope.getRegisteredProjectRoot(id),
    )
    getAllWindows.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { id: 1, send, isDestroyed: () => false },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 2, send: sendB, isDestroyed: () => false },
      },
      { isDestroyed: () => true, webContents: { id: 3, send: deadSend } },
      {
        isDestroyed: () => false,
        webContents: { id: 4, send: deadSend, isDestroyed: () => true },
      },
    ])
    const state: ChipViewerStateEvent = {
      workspacePath: workspaceA,
      step: 'Route',
      mode: 'view',
      theme: 'light',
      open: true,
      dirty: false,
      saving: false,
      busy: false,
      editOpen: false,
      snapshotUpdating: false,
      snapshotEpoch: 1,
    }
    const selection: ChipViewerSelectionEvent = {
      workspacePath: state.workspacePath,
      step: state.step,
      mode: state.mode,
      shapeId: 1,
      layerId: 2,
      layerName: 'met1',
      netName: 'clk',
      bbox: null,
      pinName: null,
      instanceName: null,
    }
    services.chipViewerService.onStateChanged?.(state)
    services.chipViewerService.onSelectionChanged?.(selection)
    const resumeFlow = { workspacePath: state.workspacePath, step: 'preFloorplan' }
    services.chipViewerService.onResumeFlow?.(resumeFlow)
    expect(send.mock.calls).toEqual([
      [desktopApiEventChannels.chipViewerStateChanged, state],
      [desktopApiEventChannels.chipViewerSelectionChanged, selection],
      [desktopApiEventChannels.chipViewerResumeFlow, resumeFlow],
    ])
    expect(sendB).not.toHaveBeenCalled()
    expect(deadSend).not.toHaveBeenCalled()
  })

  it.each(['ENOENT', 'EACCES'])(
    'uses a uniform viewer authorization error for %s',
    async (code) => {
      const { handlers, services } = registerHandlers()
      const request = {
        projectPath: '/work/private/path',
        step: 'replay',
        mode: 'replay',
      }
      realpathMock.mockRejectedValueOnce(
        Object.assign(new Error(`${code}: ${request.projectPath}`), { code }),
      )

      await expect(
        handlers.get(desktopApiIpcChannels.chipViewerOpen)?.({ sender: {} }, request),
      ).resolves.toEqual({
        error: { message: 'Chip Viewer requires the active workspace', name: 'Error' },
        ok: false,
      })
      expect(services.chipViewerService.open).not.toHaveBeenCalled()
    },
  )

  it.each([
    desktopApiIpcChannels.chipViewerReplaySettings,
    desktopApiIpcChannels.chipViewerIsOpen,
  ])('silences workspace teardown warnings on %s', async (channel) => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.getProjectRoot.mockRejectedValue(
      Object.assign(new Error('Project root is not registered'), {
        code: 'PROJECT_ROOT_NOT_REGISTERED',
      }),
    )
    await expect(
      handlers.get(channel)?.(
        { sender: {} },
        { projectPath: '/work/demo', step: 'replay', mode: 'replay' },
      ),
    ).resolves.toMatchObject({
      error: { code: 'PROJECT_ROOT_NOT_REGISTERED' },
      ok: false,
    })
    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('delegates chip viewer launches to the chip viewer service', async () => {
    const { handlers, services } = registerHandlers()
    const projectPath = process.cwd()
    services.workspaceService.getProjectRoot.mockResolvedValue(projectPath)
    const event = { sender: { id: 'web-contents' } }
    const request = {
      mode: 'edit',
      projectPath,
      step: 'Floorplan',
    }
    services.chipViewerService.open.mockResolvedValue({
      geometryManifestPath: join(
        projectPath,
        'Floorplan_ecc/output/geometry/geometry.manifest',
      ),
      spawned: true,
      workspaceStepDirectory: join(projectPath, 'Floorplan_ecc'),
    })

    await expect(
      handlers.get(desktopApiIpcChannels.chipViewerOpen)?.(event, request),
    ).resolves.toEqual({
      geometryManifestPath: join(
        projectPath,
        'Floorplan_ecc/output/geometry/geometry.manifest',
      ),
      spawned: true,
      workspaceStepDirectory: join(projectPath, 'Floorplan_ecc'),
    })

    expect(services.chipViewerService.open).toHaveBeenCalledWith(request)
  })

  it('reports whether a step Chip Viewer is still open', async () => {
    const { handlers, services } = registerHandlers()
    const projectPath = process.cwd()
    services.workspaceService.getProjectRoot.mockResolvedValue(projectPath)
    const event = { sender: { id: 'web-contents' } }
    const request = { projectPath, step: 'Floorplan' }
    services.chipViewerService.isOpen.mockResolvedValue({ open: true })

    await expect(
      handlers.get(desktopApiIpcChannels.chipViewerIsOpen)?.(event, request),
    ).resolves.toEqual({ open: true })

    expect(services.chipViewerService.isOpen).toHaveBeenCalledWith(request)
  })

  it('returns native Replay loading progress through the viewer status channel', async () => {
    const { handlers, services } = registerHandlers()
    const projectPath = process.cwd()
    services.workspaceService.getProjectRoot.mockResolvedValue(projectPath)
    const event = { sender: { id: 'web-contents' } }
    const request = { projectPath, step: 'replay', mode: 'replay' }
    const status: ChipViewerOpenStatus = {
      open: true,
      saving: true,
      replayLoading: {
        state: 'loading',
        phase: 'Finding layout changes',
        name: 'route',
        step: 12,
        steps: 22,
        frame: 18,
        frames: 69,
      },
    }
    services.chipViewerService.isOpen.mockResolvedValue(status)
    await expect(
      handlers.get(desktopApiIpcChannels.chipViewerIsOpen)?.(event, request),
    ).resolves.toEqual(status)
    expect(services.chipViewerService.isOpen).toHaveBeenCalledWith(request)
  })

  it('republishes layout-edit revision bumps on the subscribed workspace handle', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )

    services.chipViewerService.onWorkspaceRevisionChanged?.({
      projectPath: '/work/demo',
      workspaceHandle: 'layout-edit-handle-2',
      workspaceRevision: 5,
    })

    expect(ownerSend).toHaveBeenCalledWith(
      desktopApiEventChannels.designRuntimeEvent,
      expect.objectContaining({
        designTool: 'backend',
        type: 'runtime.protocol',
        workspaceDirectory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
        event: expect.objectContaining({
          type: 'workspace.committed',
          operationId: 'layout-edit-save:layout-edit-handle-2',
          workspaceId: 'layout-edit-handle-2',
          workspaceRevision: 5,
        }),
      }),
    )
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/work/demo')
  })

  it('delegates workspace resource calls to the resource service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const index = {
      design: 'gcd',
      flow: { steps: [] },
      home: {
        checklistJson: {
          exists: false,
          kind: 'checklist',
          path: '/tmp/project/home/checklist.json',
        },
        flowJson: { exists: true, kind: 'flow', path: '/tmp/project/home/flow.json' },
        parametersJson: {
          exists: true,
          kind: 'parameters',
          path: '/tmp/project/home/parameters.json',
        },
      },
      messages: [],
      parameters: {},
      pdk: 'ics55',
      root: '/tmp/project',
      status: 'available',
      topModule: 'gcd',
    }
    services.workspaceResourceService.getIndex.mockResolvedValue(index)
    services.workspaceResourceService.readFlow.mockResolvedValue({ steps: [] })
    services.workspaceResourceService.readParameters.mockResolvedValue({ Design: 'gcd' })
    services.workspaceResourceService.resolveStepInfo.mockResolvedValue({
      id: 'layout',
      info: {},
      message: [],
      missing: [],
      response: 'available',
      step: 'route',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceResourcesGetIndex)?.(event),
    ).resolves.toEqual(index)
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceResourcesReadFlow)?.(event),
    ).resolves.toEqual({ steps: [] })
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceResourcesReadParameters)?.(event),
    ).resolves.toEqual({ Design: 'gcd' })
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceResourcesResolveStepInfo)?.(event, {
        step: 'route',
        id: 'layout',
      }),
    ).resolves.toMatchObject({
      id: 'layout',
      response: 'available',
      step: 'route',
    })

    expect(services.workspaceResourceService.getIndex).toHaveBeenCalledTimes(1)
    expect(services.workspaceResourceService.readFlow).toHaveBeenCalledTimes(1)
    expect(services.workspaceResourceService.readParameters).toHaveBeenCalledTimes(1)
    expect(services.workspaceResourceService.resolveStepInfo).toHaveBeenCalledWith({
      step: 'route',
      id: 'layout',
    })
  })

  it('scopes layout edit history and reset to the owner and publishes the resulting revision', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      id: 14,
      isDestroyed: () => false,
      send: vi.fn(),
    })
    const event = { sender }
    const scope = { workspaceHandle: 'handle-1', step: 'routing' }
    const mutation = { ...scope, commandId: 'reset-1', expectedWorkspaceRevision: 4 }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'handle-1',
    })
    await openBackendWorkspace(handlers, event, { directory: '/work/demo' })
    const read = handlers.get(desktopApiIpcChannels.workspaceReadLayoutEditSummary)!
    const reset = handlers.get(desktopApiIpcChannels.workspaceResetLayoutEdits)!
    await expect(read({ sender: { id: 17 } }, scope)).resolves.toMatchObject({
      ok: false,
    })
    await expect(read(event, { ...scope, step: '../routing' })).resolves.toMatchObject({
      ok: false,
    })
    await expect(reset({ sender: { id: 17 } }, mutation)).resolves.toMatchObject({
      ok: false,
    })
    expect(services.eccRuntimeService.resetLayoutWireEdits).not.toHaveBeenCalled()
    services.workspaceService.readOptionalProjectTextFile
      .mockResolvedValueOnce('{"ops":[{},{}]}')
      .mockResolvedValueOnce('ecc edit')
    await expect(read(event, scope)).resolves.toEqual({ count: 2, tcl: 'ecc edit' })
    expect(services.workspaceService.readOptionalProjectTextFile).toHaveBeenCalledWith(
      '/work/demo/config/edit_routing.json',
    )
    services.eccRuntimeService.resetLayoutWireEdits.mockResolvedValue({
      workspace_revision: 5,
      geometry_manifest_path: 'manifest',
    })
    await expect(reset(event, mutation)).resolves.toMatchObject({ ok: false })
    services.getAuthorizedWorkspaceRoot.mockReturnValue('/work/demo')
    services.chipViewerService.isLayoutEditActive.mockReturnValueOnce(true)
    await expect(reset(event, mutation)).resolves.toMatchObject({ ok: false })
    expect(services.eccRuntimeService.resetLayoutWireEdits).not.toHaveBeenCalled()
    await expect(reset(event, mutation)).resolves.toMatchObject({ workspace_revision: 5 })
    expect(sender.send).toHaveBeenCalledWith(
      desktopApiEventChannels.designRuntimeEvent,
      expect.objectContaining({
        event: expect.objectContaining({
          type: 'workspace.committed',
          workspaceRevision: 5,
        }),
      }),
    )
  })

  it('reads Backend Step Options from the owned ECC Workspace Session', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 42 } }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-1',
    })
    services.eccRuntimeService.readWorkspaceStepConfiguration.mockResolvedValue({
      options: { skew_bound: 0.08 },
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    await openBackendWorkspace(handlers, event, { directory: '/work/demo' })

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceStepConfiguration)?.(
        event,
        {
          designTool: 'backend',
          step: 'CTS',
          workspaceHandle: 'workspace-1',
        },
      ),
    ).resolves.toEqual({
      options: { skew_bound: 0.08 },
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    expect(services.workspaceResourceService.resolveStepInfo).not.toHaveBeenCalled()
  })

  it('resolves Backend Workspace step outputs by directory', async () => {
    const { handlers, services } = registerHandlers()
    const result = {
      design: 'gcd',
      directory: '/project/ws_0001',
      sdc: { path: '/project/ws_0001/origin/gcd.sdc', exists: true },
      steps: [
        {
          step: 'Synthesis',
          tool: 'yosys',
          state: 'Success',
          verilog: {
            path: '/project/ws_0001/Synthesis_yosys/output/gcd_Synthesis.v.gz',
            exists: true,
          },
          def: null,
        },
      ],
    }
    services.eccRuntimeService.workspaceStepOutputs.mockResolvedValue(result)

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceStepOutputs)?.(
        { sender: { id: 1 } },
        { designTool: 'backend', directory: '/project/ws_0001' },
      ),
    ).resolves.toEqual(result)
    expect(services.eccRuntimeService.workspaceStepOutputs).toHaveBeenCalledWith(
      '/project/ws_0001',
      undefined,
    )
    expect(services.workspaceService.requestProjectPathAccess).toHaveBeenCalledWith(
      '/project/ws_0001',
    )
  })

  it('authorizes Project Management Step Configuration reads via the manifest', async () => {
    const { handlers, services } = registerHandlers()
    services.workspaceService.requestProjectPathAccess.mockResolvedValue(
      '/projects/canonical/project.json',
    )
    const result = { status: 'available', step: 'CTS' }
    services.projectManagementReadService.readWorkspaceStepConfiguration.mockResolvedValue(
      result,
    )

    await expect(
      handlers.get(
        desktopApiIpcChannels.projectManagementReadWorkspaceStepConfiguration,
      )?.(
        { sender: { id: 7 } },
        {
          projectRoot: '/projects/requested',
          step: 'CTS',
          workspacePath: '/projects/requested/ws_0001',
        },
      ),
    ).resolves.toEqual(result)
    expect(services.workspaceService.requestProjectPathAccess).toHaveBeenCalledWith(
      '/projects/requested/project.json',
    )
    expect(
      services.projectManagementReadService.readWorkspaceStepConfiguration,
    ).toHaveBeenCalledWith({
      projectRoot: '/projects/canonical',
      step: 'CTS',
      workspacePath: '/projects/requested/ws_0001',
    })
  })

  it('rejects Workspace step outputs without the backend runtime or a directory', async () => {
    const { handlers, services } = registerHandlers()

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceStepOutputs)?.(
        { sender: { id: 1 } },
        { designTool: 'frontend', directory: '/project/ws_0001' },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace step outputs require the backend runtime.' },
      ok: false,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceStepOutputs)?.(
        { sender: { id: 1 } },
        { designTool: 'backend', directory: '' },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace step outputs require a workspace directory.' },
      ok: false,
    })
    expect(services.eccRuntimeService.workspaceStepOutputs).not.toHaveBeenCalled()
  })

  it('delegates Engineering Analysis to the window-scoped backend', async () => {
    const { handlers, services } = registerHandlers()
    const request = { workspacePath: '/project/ws-a', domain: 'power' }
    const snapshot = { workspacePath: request.workspacePath, power: {} }
    services.backendWorkspaceService.readEngineeringAnalysis.mockResolvedValue(snapshot)
    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceReadEngineeringAnalysis)?.(
        { sender: { id: 41 } },
        request,
      ),
    ).resolves.toEqual(snapshot)
    expect(services.backendWorkspaceService.readEngineeringAnalysis).toHaveBeenCalledWith(
      request,
    )
  })

  it('delegates Backend Workspace queries to the scenario service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 41 } }
    const result = {
      generation: 0,
      overview: { identity: { workspaceName: 'Workspace A' } },
      workspaceContextId: 'workspace-context-1',
    }
    services.backendWorkspaceService.getOverview.mockResolvedValue(result)
    const detailRequest = {
      stepId: 'Place',
      workspaceContextId: 'workspace-context-1',
      workspaceRevision: 9,
    }
    const detail = { detail: { status: 'unavailable', issues: [] } }
    services.backendWorkspaceService.getStepDetail.mockResolvedValue(detail)
    services.backendWorkspaceService.getArtifact.mockResolvedValue(detail)
    services.backendWorkspaceService.refreshOverview.mockResolvedValue(result)

    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceGetOverview)?.(event),
    ).resolves.toEqual(result)
    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceGetStepDetail)?.(
        event,
        detailRequest,
      ),
    ).resolves.toEqual(detail)
    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceGetArtifact)?.(event, {
        artifactId: 'layout-place',
        workspaceContextId: 'workspace-context-1',
        workspaceRevision: 9,
      }),
    ).resolves.toEqual(detail)
    const evidenceRequest = {
      findingId: 'place.drc',
      workspaceContextId: 'workspace-context-1',
      workspaceRevision: 9,
    }
    services.backendWorkspaceService.getChecklistEvidence.mockResolvedValue(detail)
    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceGetChecklistEvidence)?.(
        event,
        evidenceRequest,
      ),
    ).resolves.toEqual(detail)
    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceRefreshOverview)?.(event),
    ).resolves.toEqual(result)

    expect(services.backendWorkspaceService.getOverview).toHaveBeenCalledTimes(1)
    expect(services.backendWorkspaceService.getStepDetail).toHaveBeenCalledWith(
      detailRequest,
    )
    expect(services.backendWorkspaceService.getArtifact).toHaveBeenCalledWith({
      artifactId: 'layout-place',
      workspaceContextId: 'workspace-context-1',
      workspaceRevision: 9,
    })
    expect(services.backendWorkspaceService.getChecklistEvidence).toHaveBeenCalledWith(
      evidenceRequest,
    )
    expect(services.backendWorkspaceService.refreshOverview).toHaveBeenCalledTimes(1)
  })

  it('forwards Backend Workspace invalidation only to its owning window', () => {
    const send = vi.fn()
    getAllWindows.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { id: 41, send },
      } as unknown as MockBrowserWindow,
    ])
    const { services } = registerHandlers()
    const listener = services.backendWorkspaceService.onInvalidated.mock.calls[0]?.[0]

    listener?.({
      generation: 2,
      windowId: 41,
      workspaceContextId: 'workspace-context-1',
    })

    expect(send).toHaveBeenCalledWith(
      desktopApiEventChannels.backendWorkspaceInvalidated,
      {
        generation: 2,
        workspaceContextId: 'workspace-context-1',
      },
    )
  })

  it('exports ECC signoff through the runtime service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const request = {
      outputPath: '/exports/custom package.tar.gz',
      workspaceHandle: 'workspace-handle-1',
    }
    const result = { outputPath: request.outputPath }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: request.workspaceHandle,
    })
    services.eccRuntimeService.exportSignoff.mockResolvedValue(result)
    await openBackendWorkspace(handlers, event, {
      directory: '/work/demo',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.exportSignoff',
        payload: request,
      }),
    ).resolves.toEqual(result)

    expect(services.eccRuntimeService.exportSignoff).toHaveBeenCalledWith(request)
  })

  it('routes workspace.update with retainBackup and invalidates workspace projections', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 11 } }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(handlers, event, { directory: '/work/demo' })
    services.workspaceService.pathExists.mockResolvedValue(true)
    services.workspaceService.registerProjectRoot.mockClear()
    services.pdkInventoryService.resolveBinding.mockResolvedValue({
      installationId: 'pdk-installation:ics55',
      projectId: 'proj_demo',
      projectRoot: '/work',
    })
    services.pdkInventoryService.validateWorkspace.mockResolvedValue({
      id: 'pdk-installation:ics55',
      familyId: 'ics55',
      displayName: 'ICS55',
      version: null,
      root: '/canonical/pdk',
      ownership: 'imported',
      readiness: 'ready',
      reason: null,
    })
    services.eccRuntimeService.updateWorkspace.mockResolvedValue({
      backupDirectory: '/work/.demo.replace-backup-1',
      directory: '/work/demo',
      workspaceRevision: 2,
    })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.update',
        payload: {
          commandId: 'workspace-update-1',
          draft: {
            projectRoot: '/work',
            targetDirectory: '/work/demo',
            workspaceBindings: { inputs: {}, pdk: {} },
            workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
            pdkRequirement: { familyId: 'ics55', version: null, manualConfig: null },
          },
          expectedWorkspaceRevision: 1,
          retainBackup: true,
          workspaceHandle: 'workspace-handle-1',
        },
      }),
    ).resolves.toMatchObject({
      backupDirectory: '/work/.demo.replace-backup-1',
      workspaceRevision: 2,
    })

    expect(services.eccRuntimeService.updateWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: 'workspace-update-1',
        expectedWorkspaceRevision: 1,
        retainBackup: true,
        workspaceHandle: 'workspace-handle-1',
      }),
    )
    // The in-place update replaced the journal IPC handlers that used to
    // invalidate the Project Management and Workspace projections.
    expect(services.backendWorkspaceService.invalidateWindow).toHaveBeenCalledWith(11)
    expect(services.workspaceService.registerProjectRoot).not.toHaveBeenCalled()
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/work/demo')
  })

  it('rejects Product Commands from a Renderer that does not own the Workspace', async () => {
    const { handlers, services } = registerHandlers()
    const owner = { sender: { id: 'owner' } }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(handlers, owner, {
      directory: '/work/demo',
    })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(
        { sender: { id: 'other' } },
        {
          command: 'workspace.run',
          payload: {
            expectedWorkspaceRevision: 1,
            idempotencyKey: 'command-1',
            workspaceHandle: 'workspace-handle-1',
          },
        },
      ),
    ).resolves.toEqual({
      error: {
        message: 'Product Command does not own this Workspace handle',
        name: 'Error',
      },
      ok: false,
    })
    expect(services.eccRuntimeService.startFlowOperation).not.toHaveBeenCalled()
  })

  it.each(['workspace.run', 'workspace.runStep'])(
    'blocks %s while the workspace has an editable viewer',
    async (command) => {
      const { handlers, services } = registerHandlers()
      const event = { sender: { id: 'owner' } }
      services.eccRuntimeService.openWorkspace.mockResolvedValue({
        directory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
      })
      await openBackendWorkspace(handlers, event, { directory: '/work/demo' })
      services.chipViewerService.isLayoutEditActive.mockReturnValue(true)
      await expect(
        handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
          command,
          payload: {
            expectedWorkspaceRevision: 1,
            idempotencyKey: 'command-1',
            workspaceHandle: 'workspace-handle-1',
            ...(command === 'workspace.runStep' ? { step: 'place' } : {}),
          },
        }),
      ).resolves.toMatchObject({ error: { code: 'CHIP_VIEWER_EDIT_ACTIVE' }, ok: false })
      expect(
        services.chipViewerService.isLayoutEditActive,
      ).toHaveBeenCalledExactlyOnceWith('/work/demo')
      expect(services.eccRuntimeService.startFlowOperation).not.toHaveBeenCalled()
      expect(services.eccRuntimeService.startStepOperation).not.toHaveBeenCalled()
    },
  )

  it.each(['succeeded', 'failed', 'cancelled', 'wait rejected'])(
    'runs viewer completion for workspace A after the window switches to B (%s)',
    async (state) => {
      const { handlers, services } = registerHandlers()
      const event = { sender: { id: 71 } }
      const workspaceA = '/work/a'
      const workspaceB = '/work/b'
      const workspaceHandle = 'handle-a'
      const operationId = 'operation-a'
      services.workspaceService.getProjectRoot.mockResolvedValue(workspaceA)
      services.eccRuntimeService.openWorkspace.mockResolvedValue({
        directory: workspaceA,
        workspaceHandle,
      })
      const finish = vi.fn(async () => undefined)
      services.chipViewerService.beginWorkspaceRun.mockImplementationOnce(
        async (_request, guard) => {
          guard()
          return finish
        },
      )
      await openBackendWorkspace(handlers, event, { directory: workspaceA })
      services.eccRuntimeService.startStepOperation.mockResolvedValue({
        operationId,
        state: 'running',
      })
      let settle!: () => void
      services.eccRuntimeService.waitForOperation.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () => {
              if (state === 'wait rejected') reject(new Error('Runtime stopped'))
              else resolve({ operationId, state })
            }
          }),
      )
      await expect(
        handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
          command: 'workspace.runStep',
          payload: {
            workspaceHandle,
            step: 'place',
            idempotencyKey: 'run-a',
            expectedWorkspaceRevision: 1,
          },
        }),
      ).resolves.toMatchObject({ operationId })
      expect(
        services.chipViewerService.beginWorkspaceRun,
      ).toHaveBeenCalledExactlyOnceWith(
        { workspacePath: workspaceA, step: 'place' },
        expect.any(Function),
      )
      expect(services.eccRuntimeService.waitForOperation).toHaveBeenCalledExactlyOnceWith(
        { workspaceHandle, operationId },
      )
      services.workspaceService.getProjectRoot.mockResolvedValue(workspaceB)
      await expect(
        handlers.get(desktopApiIpcChannels.chipViewerReloadSnapshot)?.(event, {
          workspacePath: workspaceA,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { message: 'Chip Viewer requires the active workspace' },
      })
      expect(finish).not.toHaveBeenCalled()
      settle()
      await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce())
    },
  )

  it('preserves the Optimization Parent Guard domain error across IPC', async () => {
    const agentRuntimeService = {
      isOptimizationParentGuarded: vi.fn(() => true),
      onEvent: vi.fn(() => () => undefined),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const event = { sender: { id: 'owner' } }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(handlers, event, { directory: '/work/demo' })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.run',
        payload: {
          expectedWorkspaceRevision: 1,
          idempotencyKey: 'command-1',
          workspaceHandle: 'workspace-handle-1',
        },
      }),
    ).resolves.toEqual({
      error: {
        code: 'OPTIMIZATION_PARENT_GUARDED',
        message: 'Optimization is running in the background.',
        name: 'Error',
      },
      ok: false,
    })
    expect(services.eccRuntimeService.startFlowOperation).not.toHaveBeenCalled()
  })

  it('preserves the Parent Guard when the runtime handle was reopened', async () => {
    const agentRuntimeService = {
      isOptimizationParentGuarded: vi.fn(() => false),
      isOptimizationParentDirectoryGuarded: vi.fn(
        (directory: string) => directory === '/work/demo',
      ),
      onEvent: vi.fn(() => () => undefined),
    } as unknown as DesktopBridgeServices['agentRuntimeService']
    const { handlers, services } = registerHandlers(agentRuntimeService)
    const event = { sender: { id: 'owner-reopened' } }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-reopened',
    })
    await openBackendWorkspace(handlers, event, { directory: '/work/demo' })

    await expect(
      handlers.get(desktopApiIpcChannels.productCommandExecute)?.(event, {
        command: 'workspace.run',
        payload: {
          expectedWorkspaceRevision: 7,
          idempotencyKey: 'command-reopened',
          workspaceHandle: 'workspace-handle-reopened',
        },
      }),
    ).resolves.toMatchObject({
      error: {
        code: 'OPTIMIZATION_PARENT_GUARDED',
      },
      ok: false,
    })
    expect(services.eccRuntimeService.startFlowOperation).not.toHaveBeenCalled()
  })

  it('reads the Engineering Snapshot through the runtime service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const request = {
      expectedWorkspaceRevision: 7,
      workspaceHandle: 'workspace-handle-1',
    }
    const result = { workspaceId: 'workspace-1', workspaceRevision: 7 }
    services.eccRuntimeService.engineeringSnapshot.mockResolvedValue(result)

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeEngineeringSnapshot)?.(event, request),
    ).resolves.toEqual(result)

    expect(services.eccRuntimeService.engineeringSnapshot).toHaveBeenCalledWith(request)
  })

  it('returns and invalidates only Operations owned by the sending window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.eccRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/a',
        workspaceHandle: 'workspace-handle-a',
      })
      .mockResolvedValueOnce({
        directory: '/work/b',
        workspaceHandle: 'workspace-handle-b',
      })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/a' },
    )
    await openBackendWorkspace(
      handlers,
      { sender: otherSender },
      { directory: '/work/b' },
    )
    services.eccRuntimeService.operationProjection.mockReturnValue({
      creations: [],
      finalizations: [],
      generation: 4,
      operations: [
        { operationId: 'operation-a', workspaceHandle: 'workspace-handle-a' },
        { operationId: 'operation-b', workspaceHandle: 'workspace-handle-b' },
      ],
      outcomes: [],
    } as unknown as EccBackgroundOperationProjection)

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationProjection)?.({
        sender: ownerSender,
      }),
    ).resolves.toEqual({
      creations: [],
      finalizations: [],
      generation: 4,
      operations: [{ operationId: 'operation-a', workspaceHandle: 'workspace-handle-a' }],
      outcomes: [],
      recoveries: [],
    })
    await handlers.get(desktopApiIpcChannels.eccRuntimeOperationProjection)?.({
      sender: otherSender,
    })

    const invalidate =
      services.eccRuntimeService.onOperationProjectionInvalidated.mock.calls[0]?.[0]
    services.eccRuntimeService.operationProjection.mockReturnValue({
      creations: [],
      finalizations: [],
      generation: 5,
      operations: [],
      outcomes: [],
    })
    invalidate?.(5)
    expect(ownerSend).toHaveBeenCalledWith(
      desktopApiEventChannels.eccRuntimeOperationProjectionInvalidated,
      { generation: 5 },
    )
    expect(otherSend).toHaveBeenCalledWith(
      desktopApiEventChannels.eccRuntimeOperationProjectionInvalidated,
      { generation: 5 },
    )
  })

  it('retains released terminal outcomes for the window that owned the handle', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/a',
      workspaceHandle: 'workspace-handle-a',
    })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/a' },
    )

    const released = services.eccRuntimeService.onWorkspaceReleased.mock.calls[0]?.[0]
    released?.('workspace-handle-a')
    services.eccRuntimeService.operationProjection.mockReturnValue({
      creations: [],
      finalizations: [],
      generation: 5,
      operations: [],
      outcomes: [{ operationId: 'operation-a', workspaceHandle: 'workspace-handle-a' }],
    } as unknown as EccBackgroundOperationProjection)

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationProjection)?.({
        sender: ownerSender,
      }),
    ).resolves.toMatchObject({
      outcomes: [{ operationId: 'operation-a', workspaceHandle: 'workspace-handle-a' }],
    })
    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationProjection)?.({
        sender: Object.assign(new EventEmitter(), {
          id: 22,
          isDestroyed: vi.fn(() => false),
          send: vi.fn(),
        }),
      }),
    ).resolves.toMatchObject({ outcomes: [] })
  })

  it('reuses a tracked backend Workspace Session only for its owning window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
      workspaceId: 'engineering-1',
      workspaceRevision: 7,
    })
    services.eccRuntimeService.workspaceSession.mockReturnValue({
      directory: '/work/demo',
      reused: true,
      workspaceHandle: 'workspace-handle-1',
      workspaceId: 'engineering-1',
      workspaceRevision: 7,
    })

    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await expect(
      openBackendWorkspace(
        handlers,
        { sender: ownerSender },
        { directory: '/work/demo/' },
      ),
    ).resolves.toMatchObject({
      reused: true,
      workspaceHandle: 'workspace-handle-1',
    })

    expect(services.eccRuntimeService.openWorkspace).toHaveBeenCalledOnce()
    expect(services.eccRuntimeService.workspaceSession).toHaveBeenCalledWith(
      'workspace-handle-1',
    )
  })

  it('does not transfer a reused Runtime handle to another window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )

    await expect(
      openBackendWorkspace(
        handlers,
        { sender: otherSender },
        { directory: '/work/demo' },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace Runtime Session is owned by another window.' },
      ok: false,
    })
    expect(services.eccRuntimeService.openWorkspace).toHaveBeenCalledOnce()

    services.eccRuntimeService.operationLog.mockResolvedValue({
      content: 'still owned',
      truncated: false,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationLog)?.(
        { sender: ownerSender },
        { operationId: 'operation-1', workspaceHandle: 'workspace-handle-1' },
      ),
    ).resolves.toMatchObject({ content: 'still owned' })
  })

  it('claims a Workspace directory while an open is in flight', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    let finishOpen:
      | ((value: { directory: string; workspaceHandle: string }) => void)
      | undefined
    services.eccRuntimeService.openWorkspace.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOpen = resolve
      }),
    )

    const firstOpen = openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await vi.waitFor(() =>
      expect(services.eccRuntimeService.openWorkspace).toHaveBeenCalledOnce(),
    )

    await expect(
      openBackendWorkspace(
        handlers,
        { sender: otherSender },
        { directory: '/work/demo' },
      ),
    ).resolves.toMatchObject({
      error: { message: 'Workspace Runtime Session is owned by another window.' },
      ok: false,
    })

    finishOpen?.({ directory: '/work/demo', workspaceHandle: 'workspace-handle-1' })
    await expect(firstOpen).resolves.toMatchObject({
      workspaceHandle: 'workspace-handle-1',
    })
    expect(services.eccRuntimeService.openWorkspace).toHaveBeenCalledOnce()
  })

  it('loads bounded Operation logs only for the window that owns the handle', async () => {
    const { handlers, services } = registerHandlers()
    const owner = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    services.eccRuntimeService.operationLog.mockResolvedValue({
      content: 'route completed',
      truncated: false,
    })
    await openBackendWorkspace(handlers, { sender: owner }, { directory: '/work/demo' })
    const request = {
      operationId: 'operation-1',
      workspaceHandle: 'workspace-handle-1',
    }

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationLog)?.(
        { sender: owner },
        request,
      ),
    ).resolves.toEqual({ content: 'route completed', truncated: false })
    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeOperationLog)?.(
        { sender: { id: 22 } },
        request,
      ),
    ).resolves.toMatchObject({
      error: {
        message: 'Operation log request does not own this Workspace handle.',
      },
      ok: false,
    })
  })

  it('routes directory-scoped runtime.ready only to the matching workspace window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.eccRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
      })
      .mockResolvedValueOnce({
        directory: '/work/other',
        workspaceHandle: 'workspace-handle-2',
      })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await openBackendWorkspace(
      handlers,
      { sender: otherSender },
      { directory: '/work/other' },
    )

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    getAllWindows.mockClear()
    listener?.({
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      designTool: 'backend',
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })
    expect(otherSend).not.toHaveBeenCalled()
    expect(getAllWindows).not.toHaveBeenCalled()
  })

  it('routes directory-scoped runtime.exited only to the matching workspace window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.eccRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
      })
      .mockResolvedValueOnce({
        directory: '/work/other',
        workspaceHandle: 'workspace-handle-2',
      })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await openBackendWorkspace(
      handlers,
      { sender: otherSender },
      { directory: '/work/other' },
    )

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    const exited: EccRuntimeEvent = {
      code: 1,
      reason: 'unexpected',
      signal: null,
      type: 'runtime.exited',
      workspaceDirectory: '/work/demo',
    }
    listener?.(exited)

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      ...exited,
      designTool: 'backend',
    })
    expect(otherSend).not.toHaveBeenCalled()
  })

  it('does not deliver directory-scoped events without a workspaceDirectory', () => {
    const { services } = registerHandlers()
    const webContents = {
      send: vi.fn(),
    }
    getAllWindows.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents,
      },
    ])
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({ type: 'runtime.ready' })

    expect(webContents.send).not.toHaveBeenCalled()
    expect(getAllWindows).not.toHaveBeenCalled()
  })

  it('invalidates Project execution snapshots for a rerun preparation', () => {
    const { services } = registerHandlers()
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]

    listener?.({
      event: {
        eventId: 'event-prepared',
        operationId: 'operation-1',
        origin: 'gui',
        payload: {
          sourceType: 'operation.rerun_prepared',
          workspaceRevision: 2,
        },
        sequence: 2,
        timestamp: 2,
        type: 'execution.progress',
        workspaceId: 'engineering-1',
      },
      type: 'runtime.protocol',
      workspaceDirectory: '/work/demo',
    })

    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledOnce()
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/work/demo')
  })

  it('invalidates Project execution snapshots when the CLI operation projection changes', () => {
    const { services } = registerHandlers()
    const listener =
      services.eccRuntimeService.onOperationProjectionInvalidated.mock.calls[1]?.[0]

    listener?.(2)

    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledOnce()
  })

  it('invalidates Project execution snapshots for step progress without repeating duplicates', () => {
    const { services } = registerHandlers()
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    const stepProgress = (
      operationId: string,
      step: string,
      sequence: number,
    ): EccRuntimeEvent => ({
      event: {
        eventId: `event-${sequence}`,
        operationId,
        origin: 'gui',
        payload: { state: 'running', step, workspaceRevision: 1 },
        sequence,
        timestamp: sequence,
        type: 'execution.progress',
        workspaceId: 'engineering-1',
      },
      type: 'runtime.protocol',
      workspaceDirectory: '/work/demo',
    })

    listener?.(stepProgress('operation-1', 'Synth', 1))
    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledOnce()

    listener?.(stepProgress('operation-1', 'Synth', 2))
    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledOnce()

    listener?.(stepProgress('operation-1', 'Floorplan', 3))
    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledTimes(2)

    listener?.(stepProgress('operation-2', 'Floorplan', 4))
    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).toHaveBeenCalledTimes(3)
  })

  it('does not invalidate Project execution snapshots for progress events without a step', () => {
    const { services } = registerHandlers()
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]

    listener?.({
      event: {
        eventId: 'event-progress',
        operationId: 'operation-1',
        origin: 'gui',
        payload: { state: 'running', workspaceRevision: 1 },
        sequence: 1,
        timestamp: 1,
        type: 'execution.progress',
        workspaceId: 'engineering-1',
      },
      type: 'runtime.protocol',
      workspaceDirectory: '/work/demo',
    })

    expect(
      services.backendProjectComparisonService.invalidateExecution,
    ).not.toHaveBeenCalled()
  })

  it('matches directory-scoped events after normalizing trailing slashes', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo/',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo/' },
    )

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      designTool: 'backend',
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })
  })

  it('routes directory-scoped runtime.stderr to the matching workspace window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.eccRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
      })
      .mockResolvedValueOnce({
        directory: '/work/other',
        workspaceHandle: 'workspace-handle-2',
      })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await openBackendWorkspace(
      handlers,
      { sender: otherSender },
      { directory: '/work/other' },
    )

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({
      text: 'yosys: warning',
      type: 'runtime.stderr',
      workspaceDirectory: '/work/demo',
    })

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      designTool: 'backend',
      text: 'yosys: warning',
      type: 'runtime.stderr',
      workspaceDirectory: '/work/demo',
    })
    expect(otherSend).not.toHaveBeenCalled()
  })

  it('replays buffered runtime.ready when a workspace handle subscribes later', async () => {
    const { handlers, services } = registerHandlers()
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo/',
    })

    const ownerSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      designTool: 'backend',
      type: 'runtime.ready',
      workspaceDirectory: '/work/demo',
    })
  })

  it('unicasts operation ECC events only to the subscribed workspace window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.eccRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/demo',
        workspaceHandle: 'workspace-handle-1',
      })
      .mockResolvedValueOnce({
        directory: '/work/other',
        workspaceHandle: 'workspace-handle-2',
      })
    await openBackendWorkspace(
      handlers,
      { sender: ownerSender },
      { directory: '/work/demo' },
    )
    await openBackendWorkspace(
      handlers,
      { sender: otherSender },
      { directory: '/work/other' },
    )

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    getAllWindows.mockClear()
    listener?.({
      method: 'flow.run_step',
      operationId: 'op-1',
      type: 'operation.started',
      workspaceHandle: 'workspace-handle-1',
    })

    expect(ownerSend).toHaveBeenCalledWith(
      desktopApiEventChannels.designRuntimeEvent,
      expect.objectContaining({
        type: 'operation.started',
        workspaceHandle: 'workspace-handle-1',
      }),
    )
    expect(otherSend).not.toHaveBeenCalled()
    expect(getAllWindows).not.toHaveBeenCalled()
  })

  it('invalidates Backend Workspace before forwarding a committed step event', async () => {
    const { handlers, services } = registerHandlers()
    const send = vi.fn()
    const sender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send,
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })
    await openBackendWorkspace(handlers, { sender }, { directory: '/work/demo' })

    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({
      event: {
        eventId: 'workspace-1:3',
        operationId: 'operation-1',
        origin: 'gui',
        payload: { sourceType: 'step.completed', state: 'Success' },
        sequence: 3,
        timestamp: 1,
        type: 'workspace.committed',
        workspaceId: 'workspace-1',
      },
      type: 'runtime.protocol',
      workspaceHandle: 'workspace-handle-1',
    })

    expect(services.backendWorkspaceService.invalidateWindow).toHaveBeenCalledWith(11)
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledOnce()
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledWith('/work/demo')
    expect(
      services.backendWorkspaceService.invalidateWindow.mock.invocationCallOrder[0],
    ).toBeLessThan(send.mock.invocationCallOrder[0]!)
  })

  it('invalidates workspace and comparison facts only on settled CLI progress', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: () => false,
      send: vi.fn(),
    })
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'handle',
    })
    await openBackendWorkspace(handlers, { sender }, { directory: '/work/demo' })
    const listener = services.eccRuntimeService.onEvent.mock.calls[0]?.[0]
    const progress = {
      type: 'operation.progress',
      phase: 'running',
      method: 'flow.run',
      workspaceDirectory: '/work/demo',
      workspaceHandle: 'handle',
    } as const
    listener?.(progress)
    expect(services.backendWorkspaceService.invalidateWindow).not.toHaveBeenCalled()
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).not.toHaveBeenCalled()
    listener?.({ ...progress, data: { stepCommitted: true, committedSteps: ['place'] } })
    expect(
      services.backendWorkspaceService.invalidateWindow,
    ).toHaveBeenCalledExactlyOnceWith(11)
    expect(
      services.backendProjectComparisonService.invalidateWorkspace,
    ).toHaveBeenCalledExactlyOnceWith('/work/demo')
  })

  it('streams frontend subflow progress to its subscribed workspace window', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const otherSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    const otherSender = Object.assign(new EventEmitter(), {
      id: 22,
      isDestroyed: vi.fn(() => false),
      send: otherSend,
    })
    services.frontendRpcRuntimeService.openWorkspace
      .mockResolvedValueOnce({
        directory: '/work/frontend',
        workspaceHandle: 'workspace-frontend-1',
      })
      .mockResolvedValueOnce({
        directory: '/work/other',
        workspaceHandle: 'workspace-frontend-2',
      })
    await handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(
      { sender: ownerSender },
      { designTool: 'frontend', directory: '/work/frontend' },
    )
    await handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(
      { sender: otherSender },
      { designTool: 'frontend', directory: '/work/other' },
    )

    const listener = services.frontendRpcRuntimeService.onEvent.mock.calls[0]?.[0]
    const progress: EccRuntimeEvent = {
      data: {
        runtimeProtocolType: 'subflow.stage',
        state: 'Success',
        step: 'prepare',
        subflowStep: 'collect inputs',
      },
      method: 'flow.run_step',
      phase: 'subflow.stage',
      step: 'prepare',
      type: 'operation.progress',
      workspaceDirectory: '/work/frontend',
      workspaceHandle: 'workspace-frontend-1',
    }
    listener?.(progress)

    expect(ownerSend).toHaveBeenCalledWith(desktopApiEventChannels.designRuntimeEvent, {
      ...progress,
      designTool: 'frontend',
    })
    expect(otherSend).not.toHaveBeenCalled()
  })

  it('routes frontend progress by directory when a sidecar handle is unavailable', async () => {
    const { handlers, services } = registerHandlers()
    const ownerSend = vi.fn()
    const ownerSender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: ownerSend,
    })
    services.frontendRpcRuntimeService.openWorkspace.mockResolvedValueOnce({
      directory: '/work/frontend',
      workspaceHandle: 'workspace-frontend-1',
    })
    await handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(
      { sender: ownerSender },
      { designTool: 'frontend', directory: '/work/frontend' },
    )

    const listener = services.frontendRpcRuntimeService.onEvent.mock.calls[0]?.[0]
    listener?.({
      data: { step: 'prepare' },
      method: 'flow.run',
      phase: 'started',
      step: 'prepare',
      type: 'operation.progress',
      workspaceDirectory: '/work/frontend',
    })

    expect(ownerSend).toHaveBeenCalledWith(
      desktopApiEventChannels.designRuntimeEvent,
      expect.objectContaining({
        designTool: 'frontend',
        phase: 'started',
        step: 'prepare',
      }),
    )
  })

  it('blocks a frontend flow run while stale resources are pending', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.frontendRpcRuntimeService.openWorkspace.mockResolvedValueOnce({
      directory: '/work/frontend',
      workspaceHandle: 'workspace-frontend-1',
    })
    await handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(
      { sender },
      { designTool: 'frontend', directory: '/work/frontend' },
    )
    services.resourceManagerService.listCachedResources.mockResolvedValue({
      resources: [
        {
          id: 'tool:yosys',
          type: 'tool',
          name: 'yosys',
          display_name: 'Yosys',
          status: 'update_available',
          installed_version: '0.61',
          available_versions: ['0.62'],
          active_version: '0.61',
          active: true,
          update_kind: 'version',
          health: {},
        },
      ],
      diagnostics: [],
    })
    services.pdkInventoryService.listBindings.mockResolvedValue([])

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeFlowRun)?.(
        { sender },
        { designTool: 'frontend', workspaceHandle: 'workspace-frontend-1' },
      ),
    ).resolves.toMatchObject({
      error: {
        code: 'RESOURCE_UPDATE_AVAILABLE',
        details: {
          resources: [
            {
              id: 'tool:yosys',
              display_name: 'Yosys',
              installed_version: '0.61',
              latest_version: '0.62',
              update_kind: 'version',
            },
          ],
        },
      },
      ok: false,
    })
    expect(services.frontendRpcRuntimeService.runFlow).not.toHaveBeenCalled()
  })

  it('runs a frontend flow with allowStaleResources despite the stale listing', async () => {
    const { handlers, services } = registerHandlers()
    services.frontendRpcRuntimeService.runFlow.mockResolvedValueOnce({
      ok: true,
    })
    services.resourceManagerService.listCachedResources.mockResolvedValue({
      resources: [
        {
          id: 'tool:yosys',
          type: 'tool',
          name: 'yosys',
          display_name: 'Yosys',
          status: 'update_available',
          installed_version: '0.61',
          available_versions: ['0.62'],
          active_version: '0.61',
          active: true,
          update_kind: 'version',
          health: {},
        },
      ],
      diagnostics: [],
    })
    services.pdkInventoryService.listBindings.mockResolvedValue([])

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeFlowRun)?.(
        { sender: { id: 7 } },
        {
          allowStaleResources: true,
          designTool: 'frontend',
          workspaceHandle: 'workspace-frontend-1',
        },
      ),
    ).resolves.toEqual({ ok: true })
    expect(services.frontendRpcRuntimeService.runFlow).toHaveBeenCalledWith(
      'workspace-frontend-1',
      false,
    )
  })

  it('blocks a frontend step run on a stale bound PDK', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      id: 11,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.frontendRpcRuntimeService.openWorkspace.mockResolvedValueOnce({
      directory: '/work/frontend/ws_1',
      workspaceHandle: 'workspace-frontend-1',
    })
    await handlers.get(desktopApiIpcChannels.designRuntimeWorkspaceOpen)?.(
      { sender },
      { designTool: 'frontend', directory: '/work/frontend/ws_1' },
    )
    services.resourceManagerService.listCachedResources.mockResolvedValue({
      resources: [
        {
          id: 'pdk-install-1',
          type: 'pdk',
          display_name: 'ICS55 PDK',
          installed_version: '1.0.0',
          available_versions: ['1.1.0'],
          status: 'update_available',
          update_kind: 'version',
          health: {},
        },
      ],
      diagnostics: [],
    })
    services.pdkInventoryService.listBindings.mockResolvedValue([
      {
        projectId: 'project-1',
        projectRoot: '/work/frontend',
        installationId: 'pdk-install-1',
      },
    ])
    services.pdkInventoryService.listInstallations.mockResolvedValue([
      {
        id: 'pdk-install-1',
        familyId: 'ics55',
        displayName: 'ICS55 PDK',
        version: '1.0.0',
        root: '/pdks/ics55',
        ownership: 'managed',
        registrySha256: null,
        readiness: 'ready',
        reason: null,
        supportsEccDefaults: true,
      },
    ])

    await expect(
      handlers.get(desktopApiIpcChannels.designRuntimeFlowRunStep)?.(
        { sender },
        {
          designTool: 'frontend',
          step: 'place',
          workspaceHandle: 'workspace-frontend-1',
        },
      ),
    ).resolves.toMatchObject({
      error: {
        code: 'RESOURCE_UPDATE_AVAILABLE',
        details: {
          resources: [
            {
              id: 'pdk-install-1',
              display_name: 'ICS55 PDK',
              installed_version: '1.0.0',
              latest_version: '1.1.0',
              update_kind: 'version',
            },
          ],
        },
      },
      ok: false,
    })
    expect(services.frontendRpcRuntimeService.runStep).not.toHaveBeenCalled()
  })

  it('focuses an existing workspace window instead of proceeding to open', async () => {
    const { handlers } = registerHandlers()
    const existing = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    const caller = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    workspaceWindowRegistry.register('/work/demo', existing)
    fromWebContents.mockReturnValue(caller)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 1 } },
        '/work/demo/',
      ),
    ).resolves.toEqual({ action: 'focused' })

    expect(existing.focus).toHaveBeenCalledTimes(1)
    expect(caller.focus).not.toHaveBeenCalled()
  })

  it('claims the path on proceed so concurrent opens focus the caller', async () => {
    const { handlers } = registerHandlers()
    const caller = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    const other = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    fromWebContents.mockReturnValueOnce(caller).mockReturnValueOnce(other)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 1 } },
        '/work/demo',
      ),
    ).resolves.toEqual({ action: 'proceed' })
    expect(workspaceWindowRegistry.findWindow('/work/demo')).toBe(caller)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 2 } },
        '/work/demo/',
      ),
    ).resolves.toEqual({ action: 'focused' })
    expect(caller.focus).toHaveBeenCalled()
    expect(other.focus).not.toHaveBeenCalled()
  })

  it('binds and unbinds workspace windows for the caller', async () => {
    const { handlers } = registerHandlers()
    const window = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    fromWebContents.mockReturnValue(window)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceBindWindow)?.(
        { sender: { id: 1 } },
        '/work/demo/',
      ),
    ).resolves.toBe('/work/demo')
    expect(workspaceWindowRegistry.findWindow('/work/demo')).toBe(window)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceGetBoundPath)?.({
        sender: { id: 1 },
      }),
    ).resolves.toBe('/work/demo')

    await handlers.get(desktopApiIpcChannels.workspaceUnbindWindow)?.(
      { sender: { id: 1 } },
      '/work/demo',
    )
    expect(workspaceWindowRegistry.findWindow('/work/demo')).toBeNull()
    await expect(
      handlers.get(desktopApiIpcChannels.workspaceGetBoundPath)?.({
        sender: { id: 1 },
      }),
    ).resolves.toBeNull()
  })

  it('treats openOrFocus as proceed when the caller already owns the path', async () => {
    const { handlers } = registerHandlers()
    const caller = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    workspaceWindowRegistry.register('/work/demo', caller)
    fromWebContents.mockReturnValue(caller)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 1 } },
        '/work/demo/',
      ),
    ).resolves.toEqual({ action: 'proceed' })
    expect(caller.focus).not.toHaveBeenCalled()
    expect(workspaceWindowRegistry.findWindow('/work/demo')).toBe(caller)
  })

  it('returns previousPath when openOrFocus replaces an existing binding', async () => {
    const { handlers } = registerHandlers()
    const caller = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    workspaceWindowRegistry.register('/work/a', caller)
    fromWebContents.mockReturnValue(caller)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 1 } },
        '/work/b',
      ),
    ).resolves.toEqual({ action: 'proceed', previousPath: '/work/a' })
    expect(workspaceWindowRegistry.findWindow('/work/a')).toBeNull()
    expect(workspaceWindowRegistry.findWindow('/work/b')).toBe(caller)
  })

  it('keeps window A bound when openOrFocus focuses window B for a taken path', async () => {
    const { handlers } = registerHandlers()
    const windowA = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    const windowB = {
      focus: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
    }
    workspaceWindowRegistry.register('/work/a', windowA)
    workspaceWindowRegistry.register('/work/b', windowB)
    fromWebContents.mockReturnValue(windowA)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceOpenOrFocus)?.(
        { sender: { id: 1 } },
        '/work/b',
      ),
    ).resolves.toEqual({ action: 'focused' })
    expect(windowB.focus).toHaveBeenCalled()
    expect(workspaceWindowRegistry.findWindow('/work/a')).toBe(windowA)
    expect(workspaceWindowRegistry.findWindow('/work/b')).toBe(windowB)
  })

  it('creates a new empty window through the bridge', async () => {
    const { handlers, services } = registerHandlers()

    await handlers.get(desktopApiIpcChannels.windowCreate)?.(
      { sender: { id: 1 } },
      { initialRoute: '/' },
    )

    expect(services.createWindow).toHaveBeenCalledWith({ initialRoute: '/' })
  })

  it('marks a destroyed renderer Workspace lease for lifecycle-aware release', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
    })
    const event = { sender }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })

    await expect(
      openBackendWorkspace(handlers, event, {
        directory: '/work/demo',
      }),
    ).resolves.toEqual({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })

    expect(sender.listenerCount('destroyed')).toBe(1)
    sender.emit('destroyed')
    const explicitClose = closeBackendWorkspace(handlers, event, {
      workspaceHandle: 'workspace-handle-1',
    })

    await explicitClose

    expect(services.eccRuntimeService.closeWorkspace).not.toHaveBeenCalled()
    expect(services.eccRuntimeService.releaseWorkspace).toHaveBeenCalledWith({
      workspaceHandle: 'workspace-handle-1',
    })
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('tracks a workspace handle again after a successful explicit close', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
    })
    const event = { sender }
    services.eccRuntimeService.openWorkspace.mockResolvedValue({
      directory: '/work/demo',
      workspaceHandle: 'workspace-handle-1',
    })

    await openBackendWorkspace(handlers, event, {
      directory: '/work/demo',
    })
    expect(sender.listenerCount('destroyed')).toBe(1)

    await closeBackendWorkspace(handlers, event, {
      workspaceHandle: 'workspace-handle-1',
    })
    expect(sender.listenerCount('destroyed')).toBe(0)

    await openBackendWorkspace(handlers, event, {
      directory: '/work/demo',
    })

    expect(sender.listenerCount('destroyed')).toBe(1)
  })

  it('creates shell sessions and forwards shell output to the requesting renderer', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    const session = {
      pid: 4242,
      sessionId: 'shell-1',
      shell: '/bin/zsh',
    }
    services.shellService.createSession.mockImplementation(async (_options, listener) => {
      listener({
        data: 'ready\r\n',
        sessionId: 'shell-1',
      })
      listener({
        exitCode: 0,
        sessionId: 'shell-1',
      })
      return session
    })

    await expect(
      handlers.get(desktopApiIpcChannels.shellCreateSession)?.(
        { sender },
        { cols: 120, rows: 32 },
      ),
    ).resolves.toEqual(session)

    expect(services.shellService.createSession).toHaveBeenCalledWith(
      { cols: 120, rows: 32 },
      expect.any(Function),
    )
    expect(sender.send).toHaveBeenCalledWith(desktopApiEventChannels.shellData, {
      data: 'ready\r\n',
      sessionId: 'shell-1',
    })
    expect(sender.send).toHaveBeenCalledWith(desktopApiEventChannels.shellExit, {
      exitCode: 0,
      sessionId: 'shell-1',
    })
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('does not forward shell events after the requesting renderer is destroyed', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => true),
      send: vi.fn(),
    })
    services.shellService.createSession.mockImplementation(async (_options, listener) => {
      listener({
        data: 'hidden',
        sessionId: 'shell-1',
      })
      return {
        pid: 4242,
        sessionId: 'shell-1',
        shell: '/bin/zsh',
      }
    })

    await handlers.get(desktopApiIpcChannels.shellCreateSession)?.(
      { sender },
      { cols: 80, rows: 24 },
    )

    expect(sender.send).not.toHaveBeenCalled()
  })

  it('protects PTY range runs before shell creation and refreshes on exit', async () => {
    const { services, handlers } = registerHandlers()
    const cwd = await realpath(tmpdir())
    services.getAuthorizedWorkspaceRoot.mockReturnValue(cwd)
    const sender = Object.assign(new EventEmitter(), { id: 1, send: vi.fn() })
    const create = () =>
      handlers.get(desktopApiIpcChannels.shellCreateSession)!(
        { sender },
        { cwd, cols: 80, rows: 24, workspaceRun: true },
      )
    services.chipViewerService.isLayoutEditActive.mockReturnValueOnce(true)
    await expect(create()).resolves.toMatchObject({
      ok: false,
      error: { code: 'CHIP_VIEWER_EDIT_ACTIVE' },
    })
    expect(services.shellService.createSession).not.toHaveBeenCalled()
    const finish = vi.fn(async () => {})
    services.chipViewerService.beginWorkspaceRun.mockImplementationOnce(
      async (_, guard) => {
        guard()
        return finish
      },
    )
    services.shellService.createSession.mockResolvedValue({
      sessionId: 'range',
      pid: 22,
      shell: 'sh',
    })
    await create()
    expect(finish).not.toHaveBeenCalled()
    services.shellService.createSession.mock.calls[0][1]({
      exitCode: 1,
      sessionId: 'range',
    })
    await vi.waitFor(() => expect(finish).toHaveBeenCalledTimes(1))
  })

  it('kills shell sessions when the renderer is destroyed or closes them explicitly', async () => {
    const { handlers, services } = registerHandlers()
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    })
    services.shellService.createSession.mockResolvedValue({
      pid: 4242,
      sessionId: 'shell-1',
      shell: '/bin/zsh',
    })

    await handlers.get(desktopApiIpcChannels.shellCreateSession)?.(
      { sender },
      { cols: 80, rows: 24 },
    )
    sender.emit('destroyed')

    await vi.waitFor(() => {
      expect(services.shellService.kill).toHaveBeenCalledWith('shell-1')
    })

    await handlers.get(desktopApiIpcChannels.shellKill)?.({ sender }, 'shell-1')

    expect(services.shellService.kill).toHaveBeenCalledTimes(1)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('delegates shell writes and resizes to the shell service', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }

    services.shellService.createSession.mockResolvedValue({
      pid: 4242,
      sessionId: 'shell-1',
      shell: '/bin/zsh',
    })
    await handlers.get(desktopApiIpcChannels.shellCreateSession)?.(event, {
      cols: 80,
      rows: 24,
    })
    await handlers.get(desktopApiIpcChannels.shellWrite)?.(event, 'shell-1', 'pwd\r')
    await handlers.get(desktopApiIpcChannels.shellResize)?.(event, 'shell-1', 100, 28)

    expect(services.shellService.write).toHaveBeenCalledWith('shell-1', 'pwd\r')
    expect(services.shellService.resize).toHaveBeenCalledWith('shell-1', 100, 28)
  })

  it('denies generic reads, writes, and deletes of protected settings', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    await expect(
      handlers.get(desktopApiIpcChannels.settingsGet)?.(
        event,
        'agent.profile.codex.apiKey',
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('denied') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.settingsSet)?.(event, 'AUTH.state', ''),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('denied') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.settingsDelete)?.(event, 'ui.refreshToken'),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('denied') },
    })
    expect(services.settingsStore.get).not.toHaveBeenCalled()
    expect(services.settingsStore.set).not.toHaveBeenCalled()
    expect(services.settingsStore.delete).not.toHaveBeenCalled()
  })

  it('rejects cross-window terminal controls and invalid owner payloads', async () => {
    const { handlers, services } = registerHandlers()
    const owner = { sender: { id: 'owner' } }
    const other = { sender: { id: 'other' } }
    services.shellService.createSession.mockResolvedValue({
      pid: 4242,
      sessionId: 'shell-1',
      shell: '/bin/zsh',
    })
    await handlers.get(desktopApiIpcChannels.shellCreateSession)?.(owner, {
      cols: 80,
      rows: 24,
    })
    await expect(
      handlers.get(desktopApiIpcChannels.shellWrite)?.(other, 'shell-1', 'pwd'),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Unknown shell session') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.shellResize)?.(other, 'shell-1', 80, 24),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Unknown shell session') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.shellKill)?.(other, 'shell-1'),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Unknown shell session') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.shellWrite)?.(owner, 'shell-1', 42),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('must be a string') },
    })
    await expect(
      handlers.get(desktopApiIpcChannels.shellResize)?.(owner, 'shell-1', 80, Infinity),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('finite numbers') },
    })
    expect(services.shellService.write).not.toHaveBeenCalled()
    expect(services.shellService.resize).not.toHaveBeenCalled()
    expect(services.shellService.kill).not.toHaveBeenCalled()

    await handlers.get(desktopApiIpcChannels.shellKill)?.(owner, 'shell-1')
    await handlers.get(desktopApiIpcChannels.shellKill)?.(other, 'shell-1')
    expect(services.shellService.kill).toHaveBeenCalledExactlyOnceWith('shell-1')
  })

  it('returns ECC MCP discovery status through IPC', async () => {
    const { handlers, services } = registerHandlers()
    const status = {
      availability: 'ready',
      command: '/home/user/.local/bin/ecos-ecc',
      commandSource: 'shim',
      eccVersion: '1.2.3',
      mcpSupported: true,
      detail: null,
      defaultCloudUrl: 'https://factory.openecos.com/eda',
      defaultTokenEnv: 'ECC_API_TOKEN',
    }
    services.eccMcpDiscoveryService.getStatus.mockResolvedValue(status)
    await expect(
      handlers.get(desktopApiIpcChannels.eccMcpGetStatus)?.({
        sender: { id: 'web-contents' },
      }),
    ).resolves.toEqual(status)
    expect(services.eccMcpDiscoveryService.getStatus).toHaveBeenCalledWith()
  })

  it('returns a missing project manifest directory as an IPC error without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const path = '/tmp/gone-project'
    const error = Object.assign(
      new Error(`ENOENT: no such file or directory, realpath '${path}'`),
      {
        code: 'ENOENT',
        path,
      },
    )
    services.projectManagementReadService.readManifest.mockRejectedValue(error)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementReadManifest)?.(event, path),
    ).resolves.toEqual({
      error: {
        code: 'ENOENT',
        message: `ENOENT: no such file or directory, realpath '${path}'`,
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('returns a non-directory project root as an IPC error without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const path = '/tmp/not-a-project'
    const error = Object.assign(
      new Error(`Project management path is not a directory: ${path}`),
      { code: 'ENOTDIR', path },
    )
    services.projectManagementReadService.readManifest.mockRejectedValue(error)

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementReadManifest)?.(event, path),
    ).resolves.toEqual({
      error: {
        code: 'ENOTDIR',
        message: `Project management path is not a directory: ${path}`,
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('returns a missing project binary file as an IPC error without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    const path = '/tmp/project/place_dreamplace/output/minirv_place.png'
    const error = Object.assign(
      new Error(`ENOENT: no such file or directory, open '${path}'`),
      {
        code: 'ENOENT',
        path,
      },
    )
    services.workspaceService.readProjectBinaryFile.mockRejectedValue(error)

    await expect(
      handlers.get(desktopApiIpcChannels.workspaceReadProjectBinaryFile)?.(event, path),
    ).resolves.toEqual({
      error: {
        code: 'ENOENT',
        message: `ENOENT: no such file or directory, open '${path}'`,
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('resolves project discovery outside the granted scope as null without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.workspaceService.requestProjectPathAccess.mockRejectedValue(
      Object.assign(
        new Error('Refusing to grant access outside current project root: /tmp/other'),
        { code: 'PROJECT_PATH_ACCESS_DENIED' },
      ),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementDiscoverProject)?.(
        event,
        '/tmp/other/ws_0001',
      ),
    ).resolves.toBeNull()

    expect(services.projectManagementReadService.discoverProject).not.toHaveBeenCalled()
    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('resolves project discovery of a missing directory as null without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.projectManagementReadService.discoverProject.mockRejectedValue(
      Object.assign(
        new Error("ENOENT: no such file or directory, realpath '/tmp/project/ws_0007'"),
        { code: 'ENOENT' },
      ),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementDiscoverProject)?.(
        event,
        '/tmp/project/ws_0007',
      ),
    ).resolves.toBeNull()

    expect(services.projectManagementReadService.discoverProject).toHaveBeenCalledWith(
      '/tmp/project/ws_0007',
    )
    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('resolves project discovery without a registered root as null without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.workspaceService.requestProjectPathAccess.mockRejectedValue(
      Object.assign(new Error('Project root is not registered'), {
        code: 'PROJECT_ROOT_NOT_REGISTERED',
      }),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.projectManagementDiscoverProject)?.(
        event,
        '/tmp/other/ws_0001',
      ),
    ).resolves.toBeNull()

    expect(services.projectManagementReadService.discoverProject).not.toHaveBeenCalled()
    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('returns an overview refresh racing root teardown as an IPC error without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.backendWorkspaceService.refreshOverview.mockRejectedValue(
      Object.assign(new Error('Project root is not registered'), {
        code: 'PROJECT_ROOT_NOT_REGISTERED',
      }),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.backendWorkspaceRefreshOverview)?.(event),
    ).resolves.toEqual({
      error: {
        code: 'PROJECT_ROOT_NOT_REGISTERED',
        message: 'Project root is not registered',
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).not.toHaveBeenCalled()
  })

  it('returns a Force quit operation rejection as an IPC error without warning', async () => {
    const { handlers, services } = registerHandlers()
    const event = { sender: { id: 'web-contents' } }
    services.eccRuntimeService.waitForOperation.mockRejectedValue(
      Object.assign(new Error('ECC sidecar was terminated during Force quit.'), {
        code: 'ECC_SIDECAR_FORCE_QUIT',
      }),
    )

    await expect(
      handlers.get(desktopApiIpcChannels.eccRuntimeWaitForOperation)?.(event, {
        operationId: 'operation-1',
      }),
    ).resolves.toEqual({
      error: {
        code: 'ECC_SIDECAR_FORCE_QUIT',
        message: 'ECC sidecar was terminated during Force quit.',
        name: 'Error',
      },
      ok: false,
    })

    expect(electronLogger.warn).not.toHaveBeenCalled()
  })
})

it('allocates Quick Start projects exclusively and cleans up only owned pending attempts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ecos-quick-start-ipc-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  mkdirMock.mockImplementation(fs.mkdir)
  const { handlers } = registerHandlers(undefined, root)
  const event = { sender: { id: 7 } }
  const prepare = handlers.get(desktopApiIpcChannels.appPrepareQuickStartProject)!
  const finalize = handlers.get(desktopApiIpcChannels.appFinalizeQuickStartProject)!
  const cleanup = handlers.get(desktopApiIpcChannels.appCleanupQuickStartProject)!
  const project = join(root, 'gcd')

  const userProject = join(root, 'existing')
  await fs.mkdir(userProject)
  const fakeMarker = join(userProject, '.ecos-quick-start-pending')
  await fs.writeFile(fakeMarker, 'attempt')
  await expect(prepare(event, 'existing', 'attempt')).resolves.toMatchObject({
    ok: false,
    error: { code: 'EEXIST' },
  })
  await expect(cleanup(event, userProject, 'attempt')).resolves.toBe(false)
  await expect(fs.readFile(fakeMarker, 'utf8')).resolves.toBe('attempt')

  const allocations = await Promise.all([
    prepare(event, 'gcd', 'attempt'),
    prepare(event, 'gcd', 'other'),
  ])
  expect(allocations).toContain(project)
  expect(allocations).toContainEqual(expect.objectContaining({ ok: false }))
  await expect(fs.readdir(project)).resolves.toEqual([])
  const token = typeof allocations[0] === 'string' ? 'attempt' : 'other'
  await writeFile(join(project, 'partial-rtl.v'), 'module gcd; endmodule')
  const alias = join(root, 'alias')
  await symlink(project, alias)
  await expect(cleanup(event, alias, token)).resolves.toBe(false)
  await expect(cleanup(event, project, 'wrong-token')).resolves.toBe(false)
  await expect(cleanup(event, join(project, 'nested'), token)).resolves.toBe(false)
  await expect(cleanup(event, project, token)).resolves.toBe(true)
  await expect(access(project)).rejects.toMatchObject({ code: 'ENOENT' })

  await expect(prepare(event, 'gcd', 'retry')).resolves.toBe(project)
  await expect(finalize(event, project, 'retry')).resolves.toBeUndefined()
  await expect(cleanup(event, project, 'retry')).resolves.toBe(false)
  await expect(access(project)).resolves.toBeUndefined()
  await expect(fs.readdir(project)).resolves.toEqual([])

  const replaced = join(root, 'replaced')
  await expect(prepare(event, 'replaced', 'valid-token')).resolves.toBe(replaced)
  await fs.rename(replaced, join(root, 'moved'))
  await fs.mkdir(replaced)
  await fs.writeFile(join(replaced, '.ecos-quick-start-pending'), 'valid-token')
  await expect(cleanup(event, replaced, 'valid-token')).resolves.toBe(false)
  await expect(fs.readdir(replaced)).resolves.toEqual(['.ecos-quick-start-pending'])
})

it.each(['RTL import failed', 'Post-exchange fsync failed'])(
  'keeps Quick Start ownership across an ECC init directory exchange when %s',
  async (failure) => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-quick-start-init-ipc-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    mkdirMock.mockImplementation(fs.mkdir)
    const { handlers, services } = registerHandlers(undefined, root)
    const event = { sender: { id: 7 } }
    const prepare = handlers.get(desktopApiIpcChannels.appPrepareQuickStartProject)!
    const mutate = handlers.get(desktopApiIpcChannels.projectManifestMutate)!
    const finalize = handlers.get(desktopApiIpcChannels.appFinalizeQuickStartProject)!
    const cleanup = handlers.get(desktopApiIpcChannels.appCleanupQuickStartProject)!
    const project = join(root, 'gcd')
    const request = {
      projectRoot: project,
      mutation: { type: 'create', name: 'gcd', designName: 'gcd' },
    }
    let originalDirectory = 0
    let failing = true
    services.projectManifestService.mutate.mockImplementation(
      async (
        input: typeof request,
        initialize: import('../services/projectManifestService').ProjectInitializer,
      ) => {
        await initialize(async () => {
          expect(input.projectRoot).toBe(project)
          await expect(
            cleanup(event, project, failing ? 'first' : 'retry'),
          ).resolves.toBe(false)
          await expect(fs.readdir(project)).resolves.toEqual([])
          await fs.rename(project, join(root, 'old-' + originalDirectory++))
          await fs.mkdir(project)
          await fs.writeFile(
            join(project, 'project.json'),
            JSON.stringify({
              schema_version: 1,
              project_id: 'project',
              name: 'gcd',
              design_name: 'gcd',
              root_path: project,
              base_design: {},
              objectives: {},
              workspaces: [],
            }),
          )
          if (failing && failure === 'Post-exchange fsync failed')
            throw new Error(failure)
        })
        if (failing) throw new Error(failure)
        return { manifest: { project_id: 'gcd' } }
      },
    )

    await expect(prepare(event, 'gcd', 'first')).resolves.toBe(project)
    await expect(mutate(event, request)).resolves.toMatchObject({
      ok: false,
      error: { message: failure },
    })
    await expect(cleanup(event, project, 'first')).resolves.toBe(true)
    await expect(access(project)).rejects.toMatchObject({ code: 'ENOENT' })

    failing = false
    await expect(prepare(event, 'gcd', 'retry')).resolves.toBe(project)
    await expect(mutate(event, request)).resolves.toEqual({
      manifest: { project_id: 'gcd' },
    })
    await expect(finalize(event, project, 'retry')).resolves.toBeUndefined()
    await expect(cleanup(event, project, 'retry')).resolves.toBe(false)
    await expect(fs.readdir(project)).resolves.toEqual(['project.json'])
  },
)

it('restores a foreign directory swapped in just before Quick Start cleanup stages it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ecos-quick-start-cleanup-ipc-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  mkdirMock.mockImplementation(fs.mkdir)
  const { handlers } = registerHandlers(undefined, root)
  const event = { sender: { id: 7 } }
  const prepare = handlers.get(desktopApiIpcChannels.appPrepareQuickStartProject)!
  const cleanup = handlers.get(desktopApiIpcChannels.appCleanupQuickStartProject)!
  const project = join(root, 'gcd')
  const original = join(root, 'original')
  await expect(prepare(event, 'gcd', 'attempt')).resolves.toBe(project)
  renameMock.mockImplementationOnce(async (source, staged) => {
    expect(source).toBe(project)
    expect(staged).toMatch(/\/\.gcd\.qs-cleanup-[\w-]+$/)
    await fs.rename(project, original)
    await fs.mkdir(project)
    await fs.writeFile(join(project, 'foreign.txt'), 'keep')
    await fs.rename(source, staged)
  })
  await expect(cleanup(event, project, 'attempt')).resolves.toBe(false)
  await expect(fs.readFile(join(project, 'foreign.txt'), 'utf8')).resolves.toBe('keep')
  await expect(fs.readdir(root)).resolves.toEqual(['gcd', 'original'])
})

it.each([
  {
    label: 'already_exists error',
    error: () =>
      Object.assign(new Error('Project directory is not empty'), {
        code: 'already_exists',
      }),
  },
  {
    label: 'non-already_exists fsync error',
    error: () => new Error('Post-exchange fsync failed'),
  },
])(
  'does not adopt or delete a foreign directory swapped in during a failed Quick Start init ($label)',
  async ({ error }) => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-quick-start-foreign-init-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    mkdirMock.mockImplementation(fs.mkdir)
    const { handlers, services } = registerHandlers(undefined, root)
    const event = { sender: { id: 7 } }
    const prepare = handlers.get(desktopApiIpcChannels.appPrepareQuickStartProject)!
    const mutate = handlers.get(desktopApiIpcChannels.projectManifestMutate)!
    const cleanup = handlers.get(desktopApiIpcChannels.appCleanupQuickStartProject)!
    const project = join(root, 'gcd')
    const request = {
      projectRoot: project,
      mutation: { type: 'create', name: 'gcd', designName: 'gcd' },
    }
    services.projectManifestService.mutate.mockImplementationOnce(
      async (
        _input: typeof request,
        initialize: import('../services/projectManifestService').ProjectInitializer,
      ) => {
        await initialize(async () => {
          await fs.rename(project, join(root, 'original-empty'))
          await fs.mkdir(project)
          await fs.writeFile(join(project, 'foreign.txt'), 'keep-me')
          throw error()
        })
      },
    )

    await expect(prepare(event, 'gcd', 'attempt')).resolves.toBe(project)
    await expect(mutate(event, request)).resolves.toMatchObject({ ok: false })
    await expect(cleanup(event, project, 'attempt')).resolves.toBe(false)
    await expect(fs.readFile(join(project, 'foreign.txt'), 'utf8')).resolves.toBe(
      'keep-me',
    )
  },
)

it('surfaces an explicit error when restoring a swapped foreign directory collides or restore rename fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ecos-quick-start-restore-collision-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  mkdirMock.mockImplementation(fs.mkdir)
  const { handlers } = registerHandlers(undefined, root)
  const event = { sender: { id: 7 } }
  const prepare = handlers.get(desktopApiIpcChannels.appPrepareQuickStartProject)!
  const cleanup = handlers.get(desktopApiIpcChannels.appCleanupQuickStartProject)!

  // Branch 1: destination is occupied before restore rename runs.
  const project = join(root, 'gcd')
  const original = join(root, 'original')
  await expect(prepare(event, 'gcd', 'attempt')).resolves.toBe(project)
  let stagedPath = ''
  renameMock.mockImplementationOnce(async (source, staged) => {
    stagedPath = String(staged)
    await fs.rename(project, original)
    await fs.mkdir(project)
    await fs.writeFile(join(project, 'foreign.txt'), 'keep')
    await fs.rename(source, staged)
    await fs.mkdir(project)
    await fs.writeFile(join(project, 'colliding.txt'), 'newer')
  })
  const occupiedResult = await cleanup(event, project, 'attempt')
  expect(stagedPath).toMatch(/\/\.gcd\.qs-cleanup-[\w-]+$/)
  expect(occupiedResult).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining(stagedPath) },
  })
  await expect(fs.readFile(join(stagedPath, 'foreign.txt'), 'utf8')).resolves.toBe('keep')
  await expect(fs.readFile(join(project, 'colliding.txt'), 'utf8')).resolves.toBe('newer')

  // Branch 2: destination is initially absent, then restore rename itself rejects.
  const project2 = join(root, 'gcd_2')
  const original2 = join(root, 'original_2')
  await expect(prepare(event, 'gcd_2', 'attempt-2')).resolves.toBe(project2)
  let stagedPath2 = ''
  renameMock
    .mockImplementationOnce(async (source, staged) => {
      stagedPath2 = String(staged)
      await fs.rename(project2, original2)
      await fs.mkdir(project2)
      await fs.writeFile(join(project2, 'foreign-2.txt'), 'keep-2')
      await fs.rename(source, staged)
    })
    .mockRejectedValueOnce(Object.assign(new Error('restore denied'), { code: 'EACCES' }))
  const renameFailureResult = await cleanup(event, project2, 'attempt-2')
  expect(stagedPath2).toMatch(/\/\.gcd_2\.qs-cleanup-[\w-]+$/)
  expect(renameFailureResult).toMatchObject({
    ok: false,
    error: {
      message: expect.stringContaining(
        `failed to restore foreign directory from ${stagedPath2}: restore denied`,
      ),
    },
  })
  await expect(fs.readFile(join(stagedPath2, 'foreign-2.txt'), 'utf8')).resolves.toBe(
    'keep-2',
  )
})
