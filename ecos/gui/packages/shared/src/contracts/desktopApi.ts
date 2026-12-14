import type { WorkspaceDiagnosticsApi } from './diagnostics.ts'
import type {
  ChipViewerCompareLayoutRequest,
  ChipViewerEditDomain,
  ChipViewerFocusTargetRequest,
  ChipViewerNotifyUpdatingRequest,
  ChipViewerReloadSnapshotRequest,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
  ChipViewerTheme,
  ChipViewerThemeRequest,
} from './chipViewerIpc.ts'
import type { DesignRuntimeApi } from './designRuntime.ts'
import type { ProductCommandApi } from './productCommands.ts'
import type { WorkspaceCreationModelApi } from './workspaceCreationModel.ts'
import type { BackendWorkspaceApi } from './backendWorkspace.ts'
import type { BackendProjectComparisonApi } from './backendProjectComparison.ts'
import type {
  ProjectWorkspaceFlows,
  ProjectWorkspaceFlowsRequest,
} from './projectWorkspaceFlows.ts'
import type {
  WorkspaceResourceIndex,
  WorkspaceStepInfoRequest,
  WorkspaceStepInfoResult,
} from '../types/workspaceResources.ts'
import type {
  WorkspaceDesignFileAddResult,
  WorkspaceDesignFileEntry,
} from '../types/designFiles.ts'
import type {
  ResourceImportPdkRequest,
  ResourceImportLocalRequest,
  ResourceInfo,
  ResourceInstallRequest,
  ResourceMirrorMode,
  ResourceJob,
  ResourceList,
  MpcSpecReadResult,
  ResourceOperationResult,
  ResourceUpdateCheckResult,
  ResourceUpdatesDetectedEvent,
} from './resources.ts'
import type {
  EccLayoutEditResetRequest,
  EccLayoutEditResetResult,
  EccRuntimeApi,
  EccWorkspaceStepConfigurationReadResult,
} from './eccRuntime.ts'
import type { DesktopShutdownApi } from './shutdown.ts'
import type {
  PdkBinding,
  PdkImportRequest,
  PdkInstallationSnapshot,
  PdkLocateRequest,
  PdkResolveBindingRequest,
} from './pdkInventory.ts'
import type {
  ProjectEccPdkConfigReadResult,
  ProjectEccPdkConfigWriteRequest,
} from './projectEccConfig.ts'
import type {
  ProjectDoctorCheckResult,
  ProjectDoctorRepairResult,
} from './projectDoctor.ts'
import type {
  ProjectManifest,
  ProjectManifestMutationRequest,
  ProjectManifestMutationResult,
} from '../utils/projectManifest.ts'
import type { DesktopEventUnsubscribe, DesktopMenuEventId } from './desktopEvents.ts'
import type {
  DesktopShellDataEvent,
  DesktopShellExitEvent,
  DesktopShellSession,
  DesktopShellSessionOptions,
} from './desktopShell.ts'
import type {
  DesktopAgentEvent,
  DesktopAgentOptimizationEpisodeControlRequest,
  DesktopAgentOptimizationEpisodeNotificationAckRequest,
  DesktopAgentOptimizationEpisodeInvalidatedEvent,
  DesktopAgentOptimizationEpisodeProjection,
  DesktopAgentInterruptRequest,
  DesktopAgentInteractionAnswerRequest,
  DesktopAgentInteractionAnswerResponse,
  DesktopAgentModelSettings,
  DesktopAgentModelSettingsRequest,
  DesktopAgentSetModelSettingsRequest,
  DesktopAgentWorkspaceRerunExecuteRequest,
  DesktopAgentWorkspaceRerunPrepareRequest,
  DesktopAgentWorkspaceRerunPrepareResult,
  DesktopAgentSendMessageRequest,
  DesktopAgentSendMessageResponse,
  DesktopAgentOperationAssociationRequest,
  DesktopAgentStartRequest,
  DesktopAgentStartSessionRequest,
  DesktopAgentStartSessionResponse,
} from './desktopAgent.ts'
import type {
  DesktopCodexDependencyStatus,
  DesktopCodexInstallProgressEvent,
  DesktopCodexSetBinPathRequest,
  DesktopModelProfileIdRequest,
  DesktopModelProfileSetApiKeyRequest,
  DesktopModelProfileState,
  DesktopModelProfileUpsertRequest,
} from './desktopCodex.ts'
import type { CliInstallState, CliInstallerProgressEvent } from './cliInstaller.ts'
import type { EnvironmentDoctorResult } from './environmentDoctor.ts'

export type DesktopSettingsValue =
  | string
  | number
  | boolean
  | null
  | DesktopSettingsValue[]
  | {
      [key: string]: DesktopSettingsValue
    }

export interface DesktopDirectoryDialogOptions {
  title?: string
}

export interface QuickStartBuiltinResource {
  id: string
  path: string
  version: string
}

export interface QuickStartBuiltinResources {
  design: QuickStartBuiltinResource | null
  diagnostics: string[]
  pdk: QuickStartBuiltinResource | null
}

export interface DesktopFileDialogFilter {
  name: string
  extensions: string[]
}

export interface DesktopFileDialogOptions {
  title?: string
  multiple?: boolean
  filters?: DesktopFileDialogFilter[]
}

export interface DesktopSaveFileDialogOptions {
  title?: string
  defaultPath?: string
  filters?: DesktopFileDialogFilter[]
  ensureDirectory?: boolean
  content?: string
}

export interface DesktopRtlSourceDialogOptions {
  title?: string
  multiple?: boolean
}

export interface PickedRtlSources {
  files: string[]
  directories: string[]
}

export interface PdkDetectedFiles {
  directories: string[]
  files: string[]
}

export interface ScannedPdkDirectory {
  canonicalPath: string
  name: string
  description: string
  techNode: string
  pdkId: string
  detectedFiles: PdkDetectedFiles
}

export interface ScannedRtlDirectory {
  rootPath: string
  files: string[]
}

export type HdlModuleDiscoveryStatus =
  | 'complete'
  | 'partial_read_failure'
  | 'total_read_failure'
  | 'incomplete'

export interface HdlModuleDiscoveryRequest {
  designName?: string
  filelistPath?: string
  manifestTopModule?: string
  originVerilogPath?: string
  rtlPaths?: string[]
  sourceTopModule?: string
}

export interface HdlModuleDiscoveryResult {
  candidates: string[]
  reason?: string
  status: HdlModuleDiscoveryStatus
  suggested: string
}

export interface VersionInfo {
  gui: string
  runtime: string
  ecc: string
  dreamplace: string
  eccTools?: string
}

export interface DesktopProjectTextFileTail {
  content: string
  truncated: boolean
  sizeBytes: number
}

export interface DesktopFrontendWorkspaceTextsRequest {
  projectRoot: string
  workspacePath: string
  paths: string[]
}

export interface DesktopFrontendWorkspaceTextsResult {
  texts: Record<string, string | null>
  unavailablePaths: string[]
}

/** A bounded sequential chunk from a project-scoped UTF-8 text file. */
export interface DesktopProjectTextFileChunk {
  content: string
  eof: boolean
  nextOffsetBytes: number
  sizeBytes: number
}

export interface DesktopProjectDirectoryEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

export interface DesktopProjectManagementWorkspaceStepConfigurationRequest {
  projectRoot: string
  step: string
  workspacePath: string
}

export type DesktopProjectManagementWorkspaceStepConfigurationResult =
  EccWorkspaceStepConfigurationReadResult

export type DesktopProjectManagementWorkspaceImportFailureCode =
  | 'project_invalid'
  | 'workspace_id_conflict'
  | 'workspace_not_importable'
  | 'workspace_path_conflict'

export type DesktopProjectManagementWorkspaceImportResult =
  | { status: 'cancelled' }
  | {
      status: 'imported' | 'already_registered'
      manifest: ProjectManifest
      workspaceId: string
      workspacePath: string
    }
  | {
      status: 'failed'
      code: DesktopProjectManagementWorkspaceImportFailureCode
      message: string
    }

export interface GdsViewerFindStepRequest {
  workspacePath: string
  step: string
}

export interface GdsViewerFindStepResult {
  gdsPath: string | null
  stepDirectory: string | null
}

export interface GdsViewerOpenRequest {
  gdsPath?: string
  workspacePath?: string
  step?: string
}

export interface GdsViewerOpenResult {
  gdsPath: string
  executable: string
}

export interface ChipViewerOpenRequest {
  editDomain?: ChipViewerEditDomain
  projectPath: string
  step: string
  mode?: 'view' | 'edit' | 'replay'
  theme?: ChipViewerTheme
  compareManifest?: string
  compareStep?: string
  /** Include live session state for this step, or a workspace summary for Home. */
  includeWorkspaceState?: boolean
}

export interface ChipViewerOpenResult {
  editCommandDirectory?: string
  editResultDirectory?: string
  geometryManifestPath: string
  macroStaging?: {
    enabled: boolean
    warning?: string
  }
  workspaceStepDirectory: string
  spawned: boolean
}

export interface ChipViewerOpenStatus {
  open: boolean
  workspacePath?: string
  saving?: boolean
  state?: ChipViewerStateEvent
  selection?: ChipViewerSelectionEvent
  replayLoading?: ReplayLoadingProgress
}

/** Native Replay startup status, sampled through the existing viewer status API. */
export interface ReplayLoadingProgress {
  state: 'loading' | 'ready'
  phase: string
  step: number
  steps: number
  name: string
  frame: number
  frames: number
}

export interface WorkspaceDirectoryReplacement {
  id: string
  targetPath: string
  backupPath: string
}

export type WorkspaceOpenOrFocusResult =
  | {
      action: 'focused'
    }
  | {
      action: 'proceed'
      /** Path previously bound to the caller window, if openOrFocus replaced it. */
      previousPath?: string
    }

import type { StudioSourcesApi } from './studioSources.ts'
import type { StudioStorageApi } from './studioStorage.ts'
import type { StudioMetaApi } from './studioMeta.ts'
export type {
  EngineeringAnalysisRequest,
  WorkspaceEngineeringAnalysisSnapshot,
} from './engineeringAnalysis.ts'
export type { StudioMetaApi } from './studioMeta.ts'

export interface DesktopApi {
  getPathForFile?(file: File): string
  studioMeta?: StudioMetaApi
  studioStorage?: StudioStorageApi
  studioSources?: StudioSourcesApi
  app: {
    getVersions(): Promise<VersionInfo>
    getEnvironmentDoctor(): Promise<EnvironmentDoctorResult>
    getQuickStartResources?(): Promise<QuickStartBuiltinResources>
    getQuickStartRoot?(): Promise<string>
    prepareQuickStartProject?(name: string, attemptToken?: string): Promise<string>
    finalizeQuickStartProject?(projectRoot: string, attemptToken: string): Promise<void>
    cleanupQuickStartProject?(projectRoot: string, attemptToken: string): Promise<boolean>
  }
  productCommands: ProductCommandApi
  diagnostics: WorkspaceDiagnosticsApi
  workspaceCreationModel: WorkspaceCreationModelApi
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    setTitle(title: string): Promise<void>
    isMaximized(): Promise<boolean>
    setZoomFactor(factor: number): Promise<void>
    create(options?: { initialRoute?: string }): Promise<void>
    onResized(listener: () => void): DesktopEventUnsubscribe
    onMaximizedChanged(listener: (isMaximized: boolean) => void): DesktopEventUnsubscribe
  }
  menu: {
    onAction(listener: (eventId: DesktopMenuEventId) => void): DesktopEventUnsubscribe
    setActionEnabled(action: DesktopMenuEventId, enabled: boolean): Promise<void>
  }
  system: {
    openExternal(url: string): Promise<void>
  }
  settings: {
    get<T extends DesktopSettingsValue = DesktopSettingsValue>(
      key: string,
    ): Promise<T | null>
    set(key: string, value: DesktopSettingsValue): Promise<void>
    delete(key: string): Promise<void>
  }
  projectManifest: {
    mutate(
      request: ProjectManifestMutationRequest,
    ): Promise<ProjectManifestMutationResult>
  }
  backendWorkspace: BackendWorkspaceApi
  backendProjectComparison: BackendProjectComparisonApi
  projectManagement?: {
    watchWorkspaceFlows(
      request: ProjectWorkspaceFlowsRequest,
    ): Promise<ProjectWorkspaceFlows>
    onWorkspaceFlowsChanged(listener: () => void): DesktopEventUnsubscribe
    discoverProject(directory: string): Promise<ProjectManifest | null>
    readManifest(projectRoot: string): Promise<ProjectManifest | null>
    readFrontendWorkspaceTexts(
      request: DesktopFrontendWorkspaceTextsRequest,
    ): Promise<DesktopFrontendWorkspaceTextsResult>
    listProjectEntries(projectRoot: string): Promise<string[]>
    readWorkspaceStepConfiguration(
      request: DesktopProjectManagementWorkspaceStepConfigurationRequest,
    ): Promise<DesktopProjectManagementWorkspaceStepConfigurationResult>
    importWorkspace(
      projectRoot: string,
    ): Promise<DesktopProjectManagementWorkspaceImportResult>
    checkConsistency(projectRoot: string): Promise<ProjectDoctorCheckResult>
    repairConsistency(projectRoot: string): Promise<ProjectDoctorRepairResult>
  }
  dialog: {
    pickDirectory(options?: DesktopDirectoryDialogOptions): Promise<string | null>
    pickFiles(options?: DesktopFileDialogOptions): Promise<string[] | null>
    saveFile(options?: DesktopSaveFileDialogOptions): Promise<string | null>
    pickRtlSources(
      options?: DesktopRtlSourceDialogOptions,
    ): Promise<PickedRtlSources | null>
  }
  workspace: {
    resetLayoutEdits(
      request: EccLayoutEditResetRequest,
    ): Promise<EccLayoutEditResetResult>
    readLayoutEditSummary(
      request: Pick<EccLayoutEditResetRequest, 'workspaceHandle' | 'step'>,
    ): Promise<{ count: number; tcl: string } | null>
    isProjectDirectory(path: string): Promise<boolean>
    openOrFocus(path: string): Promise<WorkspaceOpenOrFocusResult>
    prepareFlowAgentRerun?(
      request: DesktopAgentWorkspaceRerunPrepareRequest,
    ): Promise<DesktopAgentWorkspaceRerunPrepareResult>
    executeFlowAgentRerun?(
      request: DesktopAgentWorkspaceRerunExecuteRequest,
    ): Promise<void>
    bindWindow(path: string): Promise<string>
    unbindWindow(path?: string): Promise<void>
    getBoundPath(): Promise<string | null>
    registerProjectRoot(path: string): Promise<string>
    registerProjectReadRoot(path: string): Promise<string>
    clearProjectRoot(): Promise<void>
    requestProjectPathAccess(path: string): Promise<string>
    authorizeWaveform(path: string): Promise<string>
    openWaveformExternal(path: string): Promise<void>
    readProjectTextFile(path: string): Promise<string>
    readOptionalProjectTextFile(path: string): Promise<string | null>
    readProjectTextFileTail(path: string, maxChars: number): Promise<string | null>
    readOptionalProjectTextFileTail?(
      path: string,
      maxChars: number,
    ): Promise<DesktopProjectTextFileTail | null>
    readOptionalProjectTextFileChunk?(
      path: string,
      fromOffsetBytes: number,
      maxBytes: number,
    ): Promise<DesktopProjectTextFileChunk | null>
    readProjectBinaryFile(path: string): Promise<Uint8Array>
    writeProjectTextFile(path: string, content: string): Promise<void>
    importMacroLocationFile(sourcePath: string): Promise<void>
    listProjectDirectory(path: string): Promise<DesktopProjectDirectoryEntry[]>
    pathExists(path: string): Promise<boolean>
    discardFailedWorkspaceCreate(path: string): Promise<boolean>
    deleteEngineeringSnapshot(path: string): Promise<boolean>
    prepareProjectDirectoryReplacement(
      path: string,
    ): Promise<WorkspaceDirectoryReplacement | null>
    restoreProjectDirectoryReplacement(replacementId: string): Promise<void>
    finalizeProjectDirectoryReplacement(replacementId: string): Promise<void>
    retainProjectDirectoryReplacement(replacementId: string): Promise<void>
    scanPdkDirectory(path: string): Promise<ScannedPdkDirectory>
    scanRtlDirectory(path: string): Promise<ScannedRtlDirectory>
    discoverHdlModules(
      request: HdlModuleDiscoveryRequest,
    ): Promise<HdlModuleDiscoveryResult>
    listDesignFiles(): Promise<WorkspaceDesignFileEntry[]>
    addDesignFiles(sourcePaths: string[]): Promise<WorkspaceDesignFileAddResult>
    removeDesignFile(filelistEntry: string): Promise<WorkspaceDesignFileEntry | null>
  }
  chipViewer: {
    replaySettings(): Promise<{ enabled: boolean }>
    open(request: ChipViewerOpenRequest): Promise<ChipViewerOpenResult>
    isOpen(request: ChipViewerOpenRequest): Promise<ChipViewerOpenStatus>
    focusTarget(request: ChipViewerFocusTargetRequest): Promise<void>
    setTheme(request: ChipViewerThemeRequest): Promise<void>
    notifySnapshotUpdating(request: ChipViewerNotifyUpdatingRequest): Promise<void>
    reloadSnapshot(request: ChipViewerReloadSnapshotRequest): Promise<void>
    canCompareProjectLayouts?(request: ChipViewerCompareLayoutRequest): Promise<boolean>
    compareLayout(request: ChipViewerCompareLayoutRequest): Promise<void>
    onStateChanged(listener: (event: ChipViewerStateEvent) => void): () => void
    onSelectionChanged(listener: (event: ChipViewerSelectionEvent) => void): () => void
    onResumeFlow?(listener: (event: ChipViewerResumeFlowEvent) => void): () => void
  }
  gdsViewer?: {
    findStepGds(request: GdsViewerFindStepRequest): Promise<GdsViewerFindStepResult>
    open(request: GdsViewerOpenRequest): Promise<GdsViewerOpenResult>
  }
  workspaceResources: {
    getIndex(): Promise<WorkspaceResourceIndex>
    readFlow(): Promise<Record<string, unknown> | null>
    readParameters(): Promise<Record<string, unknown> | null>
    resolveStepInfo(request: WorkspaceStepInfoRequest): Promise<WorkspaceStepInfoResult>
  }
  resources: {
    getMirrorPreference(): Promise<ResourceMirrorMode>
    setMirrorPreference(mode: ResourceMirrorMode): Promise<ResourceMirrorMode>
    list(): Promise<ResourceList>
    get(resourceId: string): Promise<ResourceInfo>
    readMpcSpec(resourceId: string): Promise<MpcSpecReadResult>
    install(request: ResourceInstallRequest): Promise<ResourceOperationResult>
    update(resourceId: string): Promise<ResourceOperationResult>
    cancel(resourceId: string): Promise<ResourceOperationResult>
    uninstall(resourceId: string): Promise<ResourceOperationResult>
    validatePdk(
      resourceId: string,
    ): Promise<{ resource_id: string; health: { status: string } }>
    removePdkReference(resourceId: string): Promise<ResourceOperationResult>
    importPdkPath(request: ResourceImportPdkRequest): Promise<ResourceInfo>
    importLocalPath(request: ResourceImportLocalRequest): Promise<ResourceInfo>
    refreshRegistry(): Promise<{ status: string; tools_count: number }>
    checkUpdates(options?: {
      force?: boolean
      refreshRegistry?: boolean
    }): Promise<ResourceUpdateCheckResult>
    onProgress(listener: (event: ResourceJob) => void): DesktopEventUnsubscribe
    /**
     * Fired when a background registry refresh completes with changed data,
     * so listings rendered from the cache can be re-fetched silently.
     */
    onChanged(listener: () => void): DesktopEventUnsubscribe
    /**
     * Fired when an automatic (non-manual) update check finds newly available
     * resource updates, so the UI can notify without polling.
     */
    onUpdatesDetected(
      listener: (event: ResourceUpdatesDetectedEvent) => void,
    ): DesktopEventUnsubscribe
  }
  pdkInventory: {
    list(): Promise<PdkInstallationSnapshot[]>
    import(request: PdkImportRequest): Promise<PdkInstallationSnapshot>
    locate(request: PdkLocateRequest): Promise<PdkInstallationSnapshot>
    remove(installationId: string): Promise<{ unboundProjectIds: string[] }>
    resolveBinding(request: PdkResolveBindingRequest): Promise<PdkBinding | null>
  }
  projectEccConfig: {
    read(projectRoot: string): Promise<ProjectEccPdkConfigReadResult>
    write(
      request: ProjectEccPdkConfigWriteRequest,
    ): Promise<ProjectEccPdkConfigReadResult>
  }
  runtime: DesignRuntimeApi
  ecc: EccRuntimeApi
  shutdown?: DesktopShutdownApi
  agent?: {
    controlOptimizationEpisode(
      request: DesktopAgentOptimizationEpisodeControlRequest,
    ): Promise<void>
    acknowledgeOptimizationEpisodeNotification(
      request: DesktopAgentOptimizationEpisodeNotificationAckRequest,
    ): Promise<void>
    interrupt(request: DesktopAgentInterruptRequest): Promise<void>
    start(request: DesktopAgentStartRequest): Promise<void>
    startSession(
      request: DesktopAgentStartSessionRequest,
    ): Promise<DesktopAgentStartSessionResponse>
    sendMessage(
      request: DesktopAgentSendMessageRequest,
    ): Promise<DesktopAgentSendMessageResponse>
    registerOperationAssociation(
      request: DesktopAgentOperationAssociationRequest,
    ): Promise<void>
    getModelSettings(
      request: DesktopAgentModelSettingsRequest,
    ): Promise<DesktopAgentModelSettings>
    setModelSettings(
      request: DesktopAgentSetModelSettingsRequest,
    ): Promise<DesktopAgentModelSettings>
    answerInteraction(
      request: DesktopAgentInteractionAnswerRequest,
    ): Promise<DesktopAgentInteractionAnswerResponse>
    onEvent(listener: (event: DesktopAgentEvent) => void): DesktopEventUnsubscribe
    onOptimizationProjectionInvalidated(
      listener: (event: DesktopAgentOptimizationEpisodeInvalidatedEvent) => void,
    ): DesktopEventUnsubscribe
    optimizationProjection(): Promise<DesktopAgentOptimizationEpisodeProjection>
    codex?: {
      getStatus(): Promise<DesktopCodexDependencyStatus>
      install(): Promise<DesktopCodexDependencyStatus>
      login(): Promise<DesktopCodexDependencyStatus>
      recheck(): Promise<DesktopCodexDependencyStatus>
      setBinPath(
        request: DesktopCodexSetBinPathRequest,
      ): Promise<DesktopCodexDependencyStatus>
      listProfiles(): Promise<DesktopModelProfileState>
      upsertProfile(
        request: DesktopModelProfileUpsertRequest,
      ): Promise<DesktopModelProfileState>
      /** Delete a custom profile, or restore a built-in profile while keeping its key. */
      deleteProfile(
        request: DesktopModelProfileIdRequest,
      ): Promise<DesktopModelProfileState>
      selectProfile(
        request: DesktopModelProfileIdRequest,
      ): Promise<DesktopModelProfileState>
      setProfileApiKey(
        request: DesktopModelProfileSetApiKeyRequest,
      ): Promise<DesktopModelProfileState>
      onProgress(
        listener: (event: DesktopCodexInstallProgressEvent) => void,
      ): DesktopEventUnsubscribe
    }
  }
  cliInstaller: {
    getStatus(): Promise<CliInstallState>
    install(): Promise<CliInstallState>
    uninstall(): Promise<CliInstallState>
    onProgress(
      listener: (event: CliInstallerProgressEvent) => void,
    ): DesktopEventUnsubscribe
  }
  shell: {
    createSession(options: DesktopShellSessionOptions): Promise<DesktopShellSession>
    write(sessionId: string, data: string): Promise<void>
    resize(sessionId: string, cols: number, rows: number): Promise<void>
    kill(sessionId: string): Promise<void>
    onData(listener: (event: DesktopShellDataEvent) => void): DesktopEventUnsubscribe
    onExit(listener: (event: DesktopShellExitEvent) => void): DesktopEventUnsubscribe
  }
}
