import type { EcosupEvent } from '@ecos-studio/shared'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  desktopApiEventChannels,
  desktopApiIpcChannels,
} from '../../../../packages/shared/src/constants/ipcChannels.ts'
import { isResourceStalenessError } from '../../../../packages/shared/src/utils/resourceStaleness.ts'
import type {
  DesktopApi,
  DesignRuntimeEvent,
  DesktopDirectoryDialogOptions,
  DesktopFileDialogOptions,
  DesktopRtlSourceDialogOptions,
  ChipViewerOpenRequest,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
  ChipViewerSetOverlayRequest,
  ChipViewerVisualFocusTargetRequest,
  ChipViewerCaptureViewportRequest,
  DesktopMenuEventId,
  ProjectManifestMutationRequest,
  ResourceJob,
  ResourceImportLocalRequest,
  ResourceInstallRequest,
  ResourceMirrorMode,
  ResourceUpdatesDetectedEvent,
  DesktopSettingsValue,
  DesktopShellDataEvent,
  DesktopShellExitEvent,
  DesktopShellSessionOptions,
  CliInstallerProgressEvent,
  WorkspaceStepInfoRequest,
} from '@ecos-studio/shared'

export interface DesktopBridgeErrorDto {
  code?: string
  details?: unknown
  ecos_error?: {
    schema_version: 1
    occurrence_id: string
    code: string
    category: string
    retryable: boolean
    retry_mode: string
    message: string
    request_id?: string | null
  }
  message: string
  name: string
  requestId?: string
  retryable?: boolean
}

export type DesktopBridgeResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: DesktopBridgeErrorDto }

function isDesktopBridgeErrorResult(value: unknown): value is {
  error: DesktopBridgeErrorDto
  ok: false
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ok' in value &&
    value.ok === false &&
    'error' in value &&
    typeof value.error === 'object' &&
    value.error !== null &&
    'message' in value.error &&
    typeof value.error.message === 'string'
  )
}

function toErrorFromIpcResult(result: { error: DesktopBridgeErrorDto }): Error {
  return Object.assign(new Error(result.error.message), {
    code: result.error.code,
    details: result.error.details,
    ecos_error: result.error.ecos_error,
    name: result.error.name,
    requestId: result.error.requestId,
    retryable: result.error.retryable,
  })
}

/** SPI-15: Pure structured DTO invocation across contextBridge (never throws an Error subclass across bridge). */
export async function invokeDesktopResult<T = unknown>(
  channel: string,
  ...args: unknown[]
): Promise<DesktopBridgeResult<T>> {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (isDesktopBridgeErrorResult(result)) {
    return { ok: false, error: result.error }
  }
  return { ok: true, data: result as T }
}

async function invokeDesktop<T = unknown>(
  channel: string,
  ...args: unknown[]
): Promise<T> {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (isDesktopBridgeErrorResult(result)) {
    // Electron contextBridge drops code and details on Error instances. The
    // FE runner needs both fields for resource prompts and failed check reports.
    const request = args[0]
    if (
      channel === desktopApiIpcChannels.designRuntimeFlowRunStep &&
      request &&
      typeof request === 'object' &&
      'step' in request &&
      typeof request.step === 'string' &&
      request.step.startsWith('review.') &&
      result.error.code === 'command_failed'
    ) {
      throw result.error
    }
    if (
      (channel === desktopApiIpcChannels.designRuntimeFlowRunStep ||
        channel === desktopApiIpcChannels.designRuntimeFlowRun) &&
      isResourceStalenessError(result.error)
    ) {
      throw result.error
    }
    throw toErrorFromIpcResult(result)
  }
  return result as T
}

function subscribeToDesktopEvent(
  channel: string,
  listener: (...args: unknown[]) => void,
): () => void {
  ipcRenderer.on(channel, listener)

  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const desktopApi: DesktopApi = {
  getPathForFile: (file) => webUtils.getPathForFile(file),
  app: {
    getVersions: () => invokeDesktop(desktopApiIpcChannels.appGetVersions),
    getEnvironmentDoctor: () =>
      invokeDesktop(desktopApiIpcChannels.appGetEnvironmentDoctor),
  },
  productCommands: {
    execute: (request) =>
      invokeDesktop(desktopApiIpcChannels.productCommandExecute, request),
  },
  diagnostics: {
    copyText: (text) => invokeDesktop(desktopApiIpcChannels.copyDiagnosticText, text),
    previewWorkspaceRepair: (input) =>
      invokeDesktop(desktopApiIpcChannels.previewWorkspaceRepair, input),
    applyWorkspaceRepair: (input) =>
      invokeDesktop(desktopApiIpcChannels.applyWorkspaceRepair, input),
    exportDiagnosticBundle: (input) =>
      invokeDesktop(desktopApiIpcChannels.exportDiagnosticBundle, input),
    checkWorkspaceReadiness: (input) =>
      invokeDesktop(desktopApiIpcChannels.checkWorkspaceReadiness, input),
    inspectProjectDoctor: (input) =>
      invokeDesktop(desktopApiIpcChannels.inspectProjectDoctor, input),
    repairProjectDoctor: (input) =>
      invokeDesktop(desktopApiIpcChannels.repairProjectDoctor, input),
  },
  workspaceCreationModel: {
    get: (request) =>
      invokeDesktop(desktopApiIpcChannels.workspaceCreationModelGet, request),
    validate: (request) =>
      invokeDesktop(desktopApiIpcChannels.workspaceCreationValidate, request),
  },
  window: {
    minimize: () => invokeDesktop(desktopApiIpcChannels.windowMinimize),
    toggleMaximize: () => invokeDesktop(desktopApiIpcChannels.windowToggleMaximize),
    close: () => invokeDesktop(desktopApiIpcChannels.windowClose),
    setTitle: (title) => invokeDesktop(desktopApiIpcChannels.windowSetTitle, title),
    isMaximized: () => invokeDesktop(desktopApiIpcChannels.windowIsMaximized),
    setZoomFactor: (factor) =>
      invokeDesktop(desktopApiIpcChannels.windowSetZoomFactor, factor),
    create: (options) => invokeDesktop(desktopApiIpcChannels.windowCreate, options),
    onResized: (listener) =>
      subscribeToDesktopEvent(desktopApiEventChannels.windowResized, () => {
        listener()
      }),
    onMaximizedChanged: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.windowMaximizedChanged,
        (_event, isMaximized: unknown) => {
          listener(Boolean(isMaximized))
        },
      ),
  },
  shutdown: {
    cancel: () => invokeDesktop(desktopApiIpcChannels.shutdownCancel),
    completeCleanup: (request) =>
      invokeDesktop(desktopApiIpcChannels.shutdownCompleteCleanup, request),
    getStatus: () => invokeDesktop(desktopApiIpcChannels.shutdownGetStatus),
    reviewOptions: () => invokeDesktop(desktopApiIpcChannels.shutdownReviewOptions),
    onCleanupRequested: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.shutdownCleanupRequested,
        (_event, payload: unknown) => listener(payload as { attemptId: string }),
      ),
    onStatusChanged: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.shutdownStatusChanged,
        (_event, payload: unknown) =>
          listener(payload as import('@ecos-studio/shared').DesktopShutdownStatus),
      ),
  },
  menu: {
    onAction: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.menuAction,
        (_event, action: unknown) => {
          listener(action as DesktopMenuEventId)
        },
      ),
    setActionEnabled: (action, enabled) =>
      invokeDesktop(desktopApiIpcChannels.menuSetActionEnabled, action, enabled),
  },
  system: {
    openExternal: (url) => invokeDesktop(desktopApiIpcChannels.systemOpenExternal, url),
  },
  settings: {
    get: <T extends DesktopSettingsValue = DesktopSettingsValue>(key: string) =>
      invokeDesktop<T | null>(desktopApiIpcChannels.settingsGet, key),
    set: (key, value) => invokeDesktop(desktopApiIpcChannels.settingsSet, key, value),
    delete: (key) => invokeDesktop(desktopApiIpcChannels.settingsDelete, key),
  },
  studioStorage: {
    inspect: (roots) =>
      invokeDesktop(desktopApiIpcChannels.studioStorageInspect, [...roots]),
    openInFolder: (path) =>
      invokeDesktop(desktopApiIpcChannels.studioStorageOpenInFolder, path),
  },
  aiWorkspace: {
    pickLocalRtl: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspacePickLocalRtl, input),
    inspectLocalRtl: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceInspectLocalRtl, input),
    createProjectFromIntake: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceCreateProjectFromIntake, input),
    createDemoProject: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceCreateDemoProject, input),
    loadProjectRtlContext: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceLoadProjectRtlContext, input),
    previewDraft: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspacePreviewDraft, input),
    generateDraft: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceGenerateDraft, input),
    simulateDraft: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceSimulateDraft, input),
    applyDraft: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceApplyDraft, input),
    launchAutoClosure: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceLaunchAutoClosure, input),
    autoClosureStatus: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceAutoClosureStatus, input),
    selectBaseline: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceSelectBaseline, input),
    openCandidate: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiWorkspaceOpenCandidate, input),
  },
  studioSources: {
    scaffoldTemplate: (targetDir, templateId) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesScaffoldTemplate, {
        targetDir,
        templateId,
      }),
    readWorkspaceStepLog: (request) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesReadWorkspaceStepLog, request),
    listFiles: (root) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesListFiles, root),
    readFile: (root, path) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesReadFile, root, path),
    writeFile: (...args) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesWriteFile, ...args),
    searchFiles: (root, query) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesSearchFiles, root, query),
    diffWorkspace: (root, path) =>
      invokeDesktop(desktopApiIpcChannels.studioSourcesDiffWorkspace, root, path),
  },
  studioMeta: {
    read: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.studioMetaRead, projectRoot),
    update: (projectRoot, patch) =>
      invokeDesktop(desktopApiIpcChannels.studioMetaUpdate, projectRoot, patch),
  },
  projectManifest: {
    mutate: (request: ProjectManifestMutationRequest) =>
      invokeDesktop(desktopApiIpcChannels.projectManifestMutate, request),
  },
  backendWorkspace: {
    readEngineeringAnalysis: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.backendWorkspaceReadEngineeringAnalysis,
        request,
      ),
    readQualityAnalysis: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendWorkspaceReadQualityAnalysis, request),
    getArtifact: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendWorkspaceGetArtifact, request),
    getChecklistEvidence: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendWorkspaceGetChecklistEvidence, request),
    getOverview: () => invokeDesktop(desktopApiIpcChannels.backendWorkspaceGetOverview),
    getStepDetail: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendWorkspaceGetStepDetail, request),
    refreshOverview: () =>
      invokeDesktop(desktopApiIpcChannels.backendWorkspaceRefreshOverview),
    onInvalidated: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.backendWorkspaceInvalidated,
        (_event, payload: unknown) => {
          listener(payload as Parameters<typeof listener>[0])
        },
      ),
  },
  backendProjectComparison: {
    closeProject: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendProjectComparisonCloseProject, request),
    selectProject: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendProjectComparisonSelectProject, request),
    getComparison: (request) =>
      invokeDesktop(desktopApiIpcChannels.backendProjectComparisonGetComparison, request),
    getExecutionSnapshot: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.backendProjectComparisonGetExecutionSnapshot,
        request,
      ),
    getStepFindings: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.backendProjectComparisonGetStepFindings,
        request,
      ),
    refreshComparison: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.backendProjectComparisonRefreshComparison,
        request,
      ),
    onInvalidated: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.backendProjectComparisonInvalidated,
        (_event, payload: unknown) => {
          listener(payload as Parameters<typeof listener>[0])
        },
      ),
    onExecutionInvalidated: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.backendProjectExecutionInvalidated,
        (_event, payload: unknown) => {
          listener(payload as Parameters<typeof listener>[0])
        },
      ),
  },
  projectManagement: {
    watchWorkspaceFlows: (request) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementWatchWorkspaceFlows, request),
    onWorkspaceFlowsChanged: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.projectWorkspaceFlowsChanged,
        listener,
      ),
    discoverProject: (directory) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementDiscoverProject, directory),
    readManifest: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementReadManifest, projectRoot),
    readFrontendWorkspaceTexts: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.projectManagementReadFrontendWorkspaceTexts,
        request,
      ),
    listProjectEntries: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementListEntries, projectRoot),
    readWorkspaceStepConfiguration: (request) =>
      invokeDesktop(
        desktopApiIpcChannels.projectManagementReadWorkspaceStepConfiguration,
        request,
      ),
    importWorkspace: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementImportWorkspace, projectRoot),
    checkConsistency: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.projectManagementCheckConsistency, projectRoot),
    repairConsistency: (projectRoot) =>
      invokeDesktop(
        desktopApiIpcChannels.projectManagementRepairConsistency,
        projectRoot,
      ),
  },
  dialog: {
    openFrontend: () => invokeDesktop(desktopApiIpcChannels.dialogOpenFrontend),
    pickDirectory: (options?: DesktopDirectoryDialogOptions) =>
      invokeDesktop(desktopApiIpcChannels.dialogPickDirectory, options),
    pickFiles: (options?: DesktopFileDialogOptions) =>
      invokeDesktop(desktopApiIpcChannels.dialogPickFiles, options),
    saveFile: (options) => invokeDesktop(desktopApiIpcChannels.dialogSaveFile, options),
    pickRtlSources: (options?: DesktopRtlSourceDialogOptions) =>
      invokeDesktop(desktopApiIpcChannels.dialogPickRtlSources, options),
  },
  workspace: {
    openFrontendDirectory: (root, folder) =>
      invokeDesktop(desktopApiIpcChannels.workspaceOpenFrontendDirectory, root, folder),
    listFrontendDirectory: (root, folder) =>
      invokeDesktop(desktopApiIpcChannels.workspaceListFrontendDirectory, root, folder),
    pickFrontendSources: (root) =>
      invokeDesktop(desktopApiIpcChannels.workspacePickFrontendSources, root),
    saveFrontendSources: (change) =>
      invokeDesktop(desktopApiIpcChannels.workspaceSaveFrontendSources, change),
    frontendRtlProject: (root) =>
      invokeDesktop(desktopApiIpcChannels.workspaceFrontendRtlProject, root),
    frontendRtlHistory: (root) =>
      invokeDesktop(desktopApiIpcChannels.workspaceFrontendRtlHistory, root),
    commitFrontendRtl: (root, message, expectedHead) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceCommitFrontendRtl,
        root,
        message,
        expectedHead,
      ),
    listFrontendArtifacts: (root, folder) =>
      invokeDesktop(desktopApiIpcChannels.workspaceListFrontendArtifacts, root, folder),
    readFrontendArtifact: (root, path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceReadFrontendArtifact, root, path),
    openFrontendArtifacts: (root, folder) =>
      invokeDesktop(desktopApiIpcChannels.workspaceOpenFrontendArtifacts, root, folder),
    frontendRevisionFiles: (root, revision) =>
      invokeDesktop(desktopApiIpcChannels.workspaceFrontendRevisionFiles, root, revision),
    readFrontendRevision: (root, revision, path) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceReadFrontendRevision,
        root,
        revision,
        path,
      ),
    exportFrontendRevision: (root, revision) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceExportFrontendRevision,
        root,
        revision,
      ),
    restoreFrontendRevision: (root, revision) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceRestoreFrontendRevision,
        root,
        revision,
      ),
    frontendInputs: (discoverPorts) =>
      invokeDesktop(desktopApiIpcChannels.workspaceFrontendInputs, discoverPorts),
    closeFrontendPreview: (root) =>
      invokeDesktop(desktopApiIpcChannels.workspaceCloseFrontendPreview, root),
    previewFrontendInput: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspacePreviewFrontendInput, path),
    previewSlim: (handle, id) =>
      invokeDesktop(desktopApiIpcChannels.workspacePreviewSlim, handle, id),
    slimIntermediates: (handle, id, previewId) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceSlimIntermediates,
        handle,
        id,
        previewId,
      ),
    experimentReadiness: (handle) =>
      invokeDesktop(desktopApiIpcChannels.workspaceExperimentReadiness, handle),
    exportReceipt: (handle) =>
      invokeDesktop(desktopApiIpcChannels.workspaceExportReceipt, handle),
    resetLayoutEdits: (request) =>
      invokeDesktop(desktopApiIpcChannels.workspaceResetLayoutEdits, request),
    readLayoutEditSummary: (request) =>
      invokeDesktop(desktopApiIpcChannels.workspaceReadLayoutEditSummary, request),
    applyRtlPatch: (input) =>
      invokeDesktop(desktopApiIpcChannels.workspaceApplyRtlPatch, input),
    runFastcheck: (input) =>
      invokeDesktop(desktopApiIpcChannels.workspaceRunFastcheck, input),
    isProjectDirectory: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceIsProjectDirectory, path),
    openOrFocus: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceOpenOrFocus, path),
    bindWindow: (path) => invokeDesktop(desktopApiIpcChannels.workspaceBindWindow, path),
    unbindWindow: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceUnbindWindow, path),
    getBoundPath: () => invokeDesktop(desktopApiIpcChannels.workspaceGetBoundPath),
    registerProjectRoot: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceRegisterProjectRoot, path),
    registerProjectReadRoot: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceRegisterProjectReadRoot, path),
    clearProjectRoot: () =>
      invokeDesktop(desktopApiIpcChannels.workspaceClearProjectRoot),
    requestProjectPathAccess: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceRequestProjectPathAccess, path),
    authorizeWaveform: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceAuthorizeWaveform, path),
    openWaveformExternal: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceOpenWaveformExternal, path),
    readProjectTextFile: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceReadProjectTextFile, path),
    readOptionalProjectTextFile: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceReadOptionalProjectTextFile, path),
    readProjectTextFileTail: (path, maxChars) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceReadProjectTextFileTail,
        path,
        maxChars,
      ),
    readOptionalProjectTextFileTail: (path, maxChars) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceReadOptionalProjectTextFileTail,
        path,
        maxChars,
      ),
    readOptionalProjectTextFileChunk: (path, fromOffsetBytes, maxBytes) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceReadOptionalProjectTextFileChunk,
        path,
        fromOffsetBytes,
        maxBytes,
      ),
    readProjectBinaryFile: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceReadProjectBinaryFile, path),
    updateFrontendReview: (update) =>
      invokeDesktop(desktopApiIpcChannels.workspaceUpdateFrontendReview, update),
    writeProjectTextFile: (path, content) =>
      invokeDesktop(desktopApiIpcChannels.workspaceWriteProjectTextFile, path, content),
    importMacroLocationFile: (sourcePath) =>
      invokeDesktop(desktopApiIpcChannels.workspaceImportMacroLocationFile, sourcePath),
    listProjectDirectory: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceListProjectDirectory, path),
    pathExists: (path) => invokeDesktop(desktopApiIpcChannels.workspacePathExists, path),
    discardFailedWorkspaceCreate: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceDiscardFailedWorkspaceCreate, path),
    deleteEngineeringSnapshot: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot, path),
    prepareProjectDirectoryReplacement: (path) =>
      invokeDesktop(
        desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement,
        path,
      ),
    restoreProjectDirectoryReplacement: (replacementId) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
        replacementId,
      ),
    finalizeProjectDirectoryReplacement: (replacementId) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
        replacementId,
      ),
    retainProjectDirectoryReplacement: (replacementId) =>
      invokeDesktop(
        desktopApiIpcChannels.workspaceRetainProjectDirectoryReplacement,
        replacementId,
      ),
    scanPdkDirectory: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceScanPdkDirectory, path),
    scanRtlDirectory: (path) =>
      invokeDesktop(desktopApiIpcChannels.workspaceScanRtlDirectory, path),
    discoverHdlModules: (request) =>
      invokeDesktop(desktopApiIpcChannels.workspaceDiscoverHdlModules, request),
    listDesignFiles: () => invokeDesktop(desktopApiIpcChannels.workspaceListDesignFiles),
    addDesignFiles: (sourcePaths) =>
      invokeDesktop(desktopApiIpcChannels.workspaceAddDesignFiles, sourcePaths),
    removeDesignFile: (filelistEntry) =>
      invokeDesktop(desktopApiIpcChannels.workspaceRemoveDesignFile, filelistEntry),
  },
  chipViewer: {
    replaySettings: () => invokeDesktop(desktopApiIpcChannels.chipViewerReplaySettings),
    open: (request: ChipViewerOpenRequest) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerOpen, request),
    isOpen: (request: ChipViewerOpenRequest) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerIsOpen, request),
    setOverlay: (request: ChipViewerSetOverlayRequest) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerSetOverlay, request),
    visualFocusTarget: (request: ChipViewerVisualFocusTargetRequest) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerVisualFocusTarget, request),
    captureViewport: (request: ChipViewerCaptureViewportRequest) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerCaptureViewport, request),
    focusTarget: (request) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerFocusTarget, request),
    setTheme: (request) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerSetTheme, request),
    notifySnapshotUpdating: (request) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerNotifySnapshotUpdating, request),
    reloadSnapshot: (request) =>
      invokeDesktop(desktopApiIpcChannels.chipViewerReloadSnapshot, request),
    onStateChanged: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.chipViewerStateChanged,
        (_event, payload) => listener(payload as ChipViewerStateEvent),
      ),
    onSelectionChanged: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.chipViewerSelectionChanged,
        (_event, payload) => listener(payload as ChipViewerSelectionEvent),
      ),
    onResumeFlow: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.chipViewerResumeFlow,
        (_event, payload) => listener(payload as ChipViewerResumeFlowEvent),
      ),
  },
  gdsViewer: {
    findStepGds: (request) =>
      invokeDesktop(desktopApiIpcChannels.gdsViewerFindStepGds, request),
    open: (request) => invokeDesktop(desktopApiIpcChannels.gdsViewerOpen, request),
  },
  workspaceResources: {
    getIndex: () => invokeDesktop(desktopApiIpcChannels.workspaceResourcesGetIndex),
    readFlow: () => invokeDesktop(desktopApiIpcChannels.workspaceResourcesReadFlow),
    readParameters: () =>
      invokeDesktop(desktopApiIpcChannels.workspaceResourcesReadParameters),
    resolveStepInfo: (request: WorkspaceStepInfoRequest) =>
      invokeDesktop(desktopApiIpcChannels.workspaceResourcesResolveStepInfo, request),
  },
  resources: {
    getMirrorPreference: () =>
      invokeDesktop(desktopApiIpcChannels.resourcesGetMirrorPreference),
    setMirrorPreference: (mode: ResourceMirrorMode) =>
      invokeDesktop(desktopApiIpcChannels.resourcesSetMirrorPreference, mode),
    list: () => invokeDesktop(desktopApiIpcChannels.resourcesList),
    get: (resourceId) => invokeDesktop(desktopApiIpcChannels.resourcesGet, resourceId),
    readMpcSpec: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesReadMpcSpec, resourceId),
    install: (request: ResourceInstallRequest) =>
      invokeDesktop(desktopApiIpcChannels.resourcesInstall, request),
    update: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesUpdate, resourceId),
    cancel: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesCancel, resourceId),
    uninstall: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesUninstall, resourceId),
    validatePdk: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesValidatePdk, resourceId),
    removePdkReference: (resourceId) =>
      invokeDesktop(desktopApiIpcChannels.resourcesRemovePdkReference, resourceId),
    importPdkPath: (request) =>
      invokeDesktop(desktopApiIpcChannels.resourcesImportPdkPath, request),
    importLocalPath: (request: ResourceImportLocalRequest) =>
      invokeDesktop(desktopApiIpcChannels.resourcesImportLocalPath, request),
    refreshRegistry: () => invokeDesktop(desktopApiIpcChannels.resourcesRefreshRegistry),
    checkUpdates: (options) =>
      invokeDesktop(desktopApiIpcChannels.resourcesCheckUpdates, options),
    onProgress: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.resourcesProgress,
        (_event, payload: unknown) => {
          listener(payload as ResourceJob)
        },
      ),
    onChanged: (listener) =>
      subscribeToDesktopEvent(desktopApiEventChannels.resourcesChanged, () => {
        listener()
      }),
    onUpdatesDetected: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.resourcesUpdatesDetected,
        (_event, payload: unknown) => {
          listener(payload as ResourceUpdatesDetectedEvent)
        },
      ),
  },
  pdkInventory: {
    list: () => invokeDesktop(desktopApiIpcChannels.pdkInventoryList),
    import: (request) => invokeDesktop(desktopApiIpcChannels.pdkInventoryImport, request),
    locate: (request) => invokeDesktop(desktopApiIpcChannels.pdkInventoryLocate, request),
    remove: (installationId) =>
      invokeDesktop(desktopApiIpcChannels.pdkInventoryRemove, installationId),
    resolveBinding: (request) =>
      invokeDesktop(desktopApiIpcChannels.pdkInventoryResolveBinding, request),
  },
  projectEccConfig: {
    read: (projectRoot) =>
      invokeDesktop(desktopApiIpcChannels.projectEccConfigRead, projectRoot),
    write: (request) =>
      invokeDesktop(desktopApiIpcChannels.projectEccConfigWrite, request),
  },
  runtime: {
    cancel: (request) =>
      invokeDesktop(desktopApiIpcChannels.designRuntimeCancel, request),
    events: {
      onEvent: (listener) =>
        subscribeToDesktopEvent(
          desktopApiEventChannels.designRuntimeEvent,
          (_event, payload: unknown) => {
            listener(payload as DesignRuntimeEvent)
          },
        ),
    },
    flow: {
      run: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeFlowRun, request),
      runStep: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeFlowRunStep, request),
    },
    frontend: {
      catalog: () => invokeDesktop(desktopApiIpcChannels.designRuntimeFrontendCatalog),
      validateConfig: (payload) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeFrontendValidateConfig, payload),
    },
    rpc: {
      hello: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeRpcHello, request),
      ping: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeRpcPing, request),
      shutdown: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeRpcShutdown, request),
    },
    workspace: {
      close: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceClose, request),
      create: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceCreate, request),
      info: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceInfo, request),
      stepConfiguration: (request) =>
        invokeDesktop(
          desktopApiIpcChannels.designRuntimeWorkspaceStepConfiguration,
          request,
        ),
      stepOutputs: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceStepOutputs, request),
      open: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceOpen, request),
      refreshConfig: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceRefreshConfig, request),
      resetFlow: (request) =>
        invokeDesktop(desktopApiIpcChannels.designRuntimeWorkspaceResetFlow, request),
    },
  },
  ecc: {
    runtime: {
      engineeringSnapshot: (request) =>
        invokeDesktop(desktopApiIpcChannels.eccRuntimeEngineeringSnapshot, request),
      operationProjection: () =>
        invokeDesktop(desktopApiIpcChannels.eccRuntimeOperationProjection),
      operationLog: (request) =>
        invokeDesktop(desktopApiIpcChannels.eccRuntimeOperationLog, request),
      onOperationProjectionInvalidated: (listener) =>
        subscribeToDesktopEvent(
          desktopApiEventChannels.eccRuntimeOperationProjectionInvalidated,
          (_event, payload: unknown) => {
            listener(payload as { generation: number })
          },
        ),
      snapshot: (request) =>
        invokeDesktop(desktopApiIpcChannels.eccRuntimeSnapshot, request),
      waitForOperation: (request) =>
        invokeDesktop(desktopApiIpcChannels.eccRuntimeWaitForOperation, request),
    },
  },
  timingEstimate: {
    run: (input) => invokeDesktop(desktopApiIpcChannels.timingEstimateRun, input),
    whatIf: (input) => invokeDesktop(desktopApiIpcChannels.timingEstimateWhatIf, input),
    cancel: () => invokeDesktop(desktopApiIpcChannels.timingEstimateCancel),
  },
  areaEstimate: {
    pickDirectory: () => invokeDesktop(desktopApiIpcChannels.areaEstimatePickDirectory),
    run: (input) => invokeDesktop(desktopApiIpcChannels.areaEstimateRun, input),
    whatIf: (input) => invokeDesktop(desktopApiIpcChannels.areaEstimateWhatIf, input),
    cancel: () => invokeDesktop(desktopApiIpcChannels.areaEstimateCancel),
    pickFiles: () => invokeDesktop(desktopApiIpcChannels.areaEstimatePickFiles),
    applyProjectCoreUtil: (input) =>
      invokeDesktop(desktopApiIpcChannels.areaEstimateApplyProjectCoreUtil, input),
  },
  aiRunner: {
    getStatus: () => invokeDesktop(desktopApiIpcChannels.aiRunnerGetStatus),
    startAutopilot: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerStartAutopilot, input),
    getAutopilot: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerGetAutopilot, input),
    submitDecision: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerSubmitDecision, input),
    resumeWithCredentials: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerResumeWithCredentials, input),
    startTuning: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerStartTuning, input),
    getTuning: (input) => invokeDesktop(desktopApiIpcChannels.aiRunnerGetTuning, input),
    approveTuningRound: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerApproveTuningRound, input),
    hardenTuningCandidate: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerHardenTuningCandidate, input),
    cancelSession: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerCancelSession, input),
    listSessions: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerListSessions, input),
    reconcileSessions: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerReconcileSessions, input),
    openLayout: (input) => invokeDesktop(desktopApiIpcChannels.aiRunnerOpenLayout, input),
    getActiveOperationSummaries: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerGetActiveOperationSummaries, input),
    subscribe: (input) => invokeDesktop(desktopApiIpcChannels.aiRunnerSubscribe, input),
    unsubscribe: (input) =>
      invokeDesktop(desktopApiIpcChannels.aiRunnerUnsubscribe, input),
    onEvent: (listener) =>
      subscribeToDesktopEvent(desktopApiEventChannels.aiRunnerEvent, (_, event) =>
        listener(event as import('@ecos-studio/shared').AiRunnerEvent),
      ),
  },
  copilot: {
    runFastcheck: (id) => invokeDesktop(desktopApiIpcChannels.runFastcheck, id),
    applyRtlProposal: (id) => invokeDesktop(desktopApiIpcChannels.applyRtlProposal, id),
    applyMacroProposal: (id) =>
      invokeDesktop(desktopApiIpcChannels.applyMacroProposal, id),
    discoverLocalModels: () =>
      invokeDesktop(desktopApiIpcChannels.copilotDiscoverLocalModels),
    discoverLocalConfigs: () =>
      invokeDesktop(desktopApiIpcChannels.copilotDiscoverLocalConfigs),
    pickLocalConfigFile: () =>
      invokeDesktop(desktopApiIpcChannels.copilotPickLocalConfigFile),
    importLocalConfig: (input) =>
      invokeDesktop(desktopApiIpcChannels.copilotImportLocalConfig, input),
    fetchModels: (input) =>
      invokeDesktop(desktopApiIpcChannels.copilotFetchModels, input),
    diagnoseAiProvider: (input) =>
      invokeDesktop(desktopApiIpcChannels.copilotDiagnoseAiProvider, input),
    probeCapabilities: (input) =>
      invokeDesktop(desktopApiIpcChannels.copilotProbeCapabilities, input),
    setSessionApiKey: (key, endpoint) =>
      invokeDesktop(desktopApiIpcChannels.copilotSetSessionApiKey, { key, endpoint }),
    clearSessionApiKey: () =>
      invokeDesktop(desktopApiIpcChannels.copilotClearSessionApiKey),
    listThreads: () => invokeDesktop(desktopApiIpcChannels.copilotListThreads),
    createThread: (title) =>
      invokeDesktop(desktopApiIpcChannels.copilotCreateThread, title),
    selectThread: (threadId) =>
      invokeDesktop(desktopApiIpcChannels.copilotSelectThread, threadId),
    deleteThread: (threadId) =>
      invokeDesktop(desktopApiIpcChannels.copilotDeleteThread, threadId),
    confirmProposal: (proposalId) =>
      invokeDesktop(desktopApiIpcChannels.copilotConfirmProposal, proposalId),
    confirmProjectConfigProposal: (proposalId) =>
      invokeDesktop(
        desktopApiIpcChannels.copilotConfirmProjectConfigProposal,
        proposalId,
      ),
    confirmTuningLaunchProposal: (proposalId) =>
      invokeDesktop(desktopApiIpcChannels.copilotConfirmTuningLaunchProposal, proposalId),
    dismissProposal: (proposalId) =>
      invokeDesktop(desktopApiIpcChannels.copilotDismissProposal, proposalId),
    focusLayoutTarget: (target, options) =>
      invokeDesktop(desktopApiIpcChannels.copilotFocusLayoutTarget, { target, options }),
    getPriorsStatus: () => invokeDesktop(desktopApiIpcChannels.copilotGetPriorsStatus),
    getStatus: () => invokeDesktop(desktopApiIpcChannels.copilotGetStatus),
    saveConfig: (request) =>
      invokeDesktop(desktopApiIpcChannels.copilotSaveConfig, request),
    clearApiKey: () => invokeDesktop(desktopApiIpcChannels.copilotClearApiKey),
    sendMessage: (request) =>
      invokeDesktop(desktopApiIpcChannels.copilotSendMessage, request),
    getHistory: (path) => invokeDesktop(desktopApiIpcChannels.copilotGetHistory, path),
    clearHistory: (path) =>
      invokeDesktop(desktopApiIpcChannels.copilotClearHistory, path),
    abort: (runId) => invokeDesktop(desktopApiIpcChannels.copilotAbort, runId),
    onEvent: (listener) =>
      subscribeToDesktopEvent(desktopApiEventChannels.copilotEvent, (_event, payload) =>
        listener(payload as Parameters<typeof listener>[0]),
      ),
  },
  eccMcp: {
    getStatus: () => invokeDesktop(desktopApiIpcChannels.eccMcpGetStatus),
  },
  ecosup: {
    run: (request) => invokeDesktop(desktopApiIpcChannels.ecosup, request),
    onProgress: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.ecosupProgress,
        (_event, payload: unknown) => listener(payload as EcosupEvent),
      ),
  },
  cliInstaller: {
    getStatus: () => invokeDesktop(desktopApiIpcChannels.cliInstallerGetStatus),
    install: () => invokeDesktop(desktopApiIpcChannels.cliInstallerInstall),
    uninstall: () => invokeDesktop(desktopApiIpcChannels.cliInstallerUninstall),
    onProgress: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.cliInstallerProgress,
        (_event, payload: unknown) => {
          listener(payload as CliInstallerProgressEvent)
        },
      ),
  },
  shell: {
    createSession: (options: DesktopShellSessionOptions) =>
      invokeDesktop(desktopApiIpcChannels.shellCreateSession, options),
    write: (sessionId, data) =>
      invokeDesktop(desktopApiIpcChannels.shellWrite, sessionId, data),
    resize: (sessionId, cols, rows) =>
      invokeDesktop(desktopApiIpcChannels.shellResize, sessionId, cols, rows),
    kill: (sessionId) => invokeDesktop(desktopApiIpcChannels.shellKill, sessionId),
    onData: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.shellData,
        (_event, payload: unknown) => {
          listener(payload as DesktopShellDataEvent)
        },
      ),
    onExit: (listener) =>
      subscribeToDesktopEvent(
        desktopApiEventChannels.shellExit,
        (_event, payload: unknown) => {
          listener(payload as DesktopShellExitEvent)
        },
      ),
  },
}

contextBridge.exposeInMainWorld('ecosDesktop', desktopApi)
// SPI-15 / P1-N15: Expose ONLY explicit allowlisted pure-DTO DesktopResult bridge methods
// (NO generic arbitrary-channel invoke and NO thrown Error subclasses across contextBridge!).
contextBridge.exposeInMainWorld('ecosDesktopResult', {
  getSidecarHealth: () =>
    invokeDesktopResult(desktopApiIpcChannels.diagnosticsGetSidecarHealth),
  getVersions: () => invokeDesktopResult(desktopApiIpcChannels.appGetVersions),
  getEnvironmentDoctor: () =>
    invokeDesktopResult(desktopApiIpcChannels.appGetEnvironmentDoctor),
  previewWorkspaceRepair: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.previewWorkspaceRepair, input),
  applyWorkspaceRepair: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.applyWorkspaceRepair, input),
  exportDiagnosticBundle: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.exportDiagnosticBundle, input),
  checkWorkspaceReadiness: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.checkWorkspaceReadiness, input),
  inspectProjectDoctor: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.inspectProjectDoctor, input),
  repairProjectDoctor: (input: unknown) =>
    invokeDesktopResult(desktopApiIpcChannels.repairProjectDoctor, input),
})

if (process.env.ECOS_ELECTRON_SMOKE === '1') {
  contextBridge.exposeInMainWorld('electronSmoke', {
    complete: () => ipcRenderer.send('ecos-smoke:complete'),
    failed: (message: string) => ipcRenderer.send('ecos-smoke:failed', message),
  })
}
