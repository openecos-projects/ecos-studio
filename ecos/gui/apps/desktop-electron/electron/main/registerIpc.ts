import { diagnosticInput, repairInput } from '../services/eccCli/workspaceRepairInput'
import { assertLayoutWireStep } from '../services/eccCli/layoutEdits'
import {
  registerChipViewerCommands,
  type ChipViewerCommands,
} from './chipViewerIpcHandlers'
import { findWorkspaceStepGds, openGdsInKlayout } from '../services/klayoutService'
import { isResourceMirrorMode } from '../services/mirrorFallbackPreference'
import {
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { QuickStartProjectStorage } from '../services/quickStartProjectStorage'
import { StudioSourcesService } from '../services/studioSourcesService'
import { StudioStorageService } from '../services/studioStorageService'
import { studioMetaService } from '../services/studioMetaService'
import type { ProjectInitializer } from '../services/projectManifestService'
import {
  desktopApiEventChannels,
  desktopApiIpcChannels,
  type ChipViewerResumeFlowEvent,
  type ChipViewerSelectionEvent,
  type ChipViewerStateEvent,
  type DesktopProjectDirectoryEntry,
  type DesktopProjectManagementWorkspaceStepConfigurationRequest,
  type DesktopProjectManagementWorkspaceStepConfigurationResult,
  type DesignRuntimeCancelRequest,
  type DesignRuntimeFlowRunRequest,
  type DesignRuntimeFlowRunStepRequest,
  type DesignRuntimeTargetRequest,
  type DesignRuntimeWorkspaceCreateRequest,
  type DesignRuntimeWorkspaceHandleRequest,
  type DesignRuntimeWorkspaceInfoRequest,
  type DesignRuntimeWorkspaceOpenRequest,
  type DesignRuntimeWorkspaceRefreshConfigRequest,
  type DesignRuntimeWorkspaceStepOutputsRequest,
  type DesignTool,
  type DesktopDirectoryDialogOptions,
  type EccLayoutEditResetRequest,
  type EccLayoutEditResetResult,
  type EccFlowRunRequest,
  type EccFlowRunStepRequest,
  type EccBackgroundOperationProjection,
  type EccBackgroundWorkspaceCreation,
  type EccRuntimeEvent,
  type EccRuntimeOperation,
  type EccRuntimeOperationRequest,
  type EccCandidateCapabilitiesRequest,
  type EccCandidateResumeRequest,
  type EccCandidateRerunRequest,
  type EccRuntimeStartFlowRequest,
  type EccRuntimeStartStepRequest,
  type EccWorkspaceConfigurationUpdateRequest,
  type EccWorkspaceCreateRequest,
  type EccWorkspaceDeriveRequest,
  type EccWorkspaceDeriveResult,
  type EccWorkspaceExportSignoffRequest,
  type EccWorkspaceHandleRequest,
  type EccWorkspaceInfoRequest,
  type EccWorkspaceOpenRequest,
  type EccWorkspaceOpenResult,
  type EccWorkspaceStepConfigurationReadResult,
  type EccWorkspaceStepOutputsResult,
  type EccWorkspaceStepConfigurationUpdateRequest,
  type EccWorkspaceCreateValidationRequest,
  type EccWorkspaceCreateValidationResult,
  type EccWorkspaceUpdateRequest,
  type DesktopFileDialogOptions,
  type DesktopMenuEventId,
  type DesktopSaveFileDialogOptions,
  type DesktopRtlSourceDialogOptions,
  type PickedRtlSources,
  type ProjectDoctorCheckResult,
  type ProjectDoctorRepairResult,
  type ProjectManifest,
  type ProjectManifestMutationRequest,
  type ProjectManifestMutationResult,
  type WorkspaceCreationModelRequest,
  type DesktopProjectTextFileChunk,
  type DesktopProjectTextFileTail,
  type DesktopSettingsValue,
  type DesktopEccMcpStatus,
  type DesktopShutdownStatus,
  type DesktopAgentEvent,
  type DesktopAgentOptimizationEpisodeControlRequest,
  type DesktopAgentOptimizationEpisodeProjection,
  type DesktopAgentInteractionAnswerRequest,
  type DesktopAgentInterruptRequest,
  type DesktopAgentModelSettingsRequest,
  type DesktopAgentReasoningEffort,
  type DesktopAgentSetModelSettingsRequest,
  type DesktopAgentWorkspaceRerunContract,
  type DesktopAgentWorkspaceRerunParameterValue,
  type DesktopAgentSendMessageRequest,
  type DesktopAgentOperationAssociationRequest,
  type DesktopAgentStartRequest,
  type DesktopAgentStartSessionRequest,
  type DesktopAgentOptimizationEpisodeSummary,
  type DesktopCodexInstallProgressEvent,
  type ResourceImportPdkRequest,
  type ResourceImportLocalRequest,
  type ResourceInstallRequest,
  type ResourceMirrorMode,
  type ResourceJob,
  type ResourceList,
  type MpcSpecReadResult,
  type PdkBinding,
  type PdkBindRequest,
  type PdkImportRequest,
  type PdkInstallationSnapshot,
  type PdkLocateRequest,
  type PdkResolveBindingRequest,
  type ProjectEccPdkConfigWriteRequest,
  type DesktopShellDataEvent,
  type DesktopShellExitEvent,
  type DesktopShellSession,
  type DesktopShellSessionOptions,
  type ScannedPdkDirectory,
  type ScannedRtlDirectory,
  type HdlModuleDiscoveryRequest,
  type HdlModuleDiscoveryResult,
  type VersionInfo,
  type WorkspaceDirectoryReplacement,
  type WorkspaceOpenOrFocusResult,
  type WorkspaceResourceIndex,
  type WorkspaceStepInfoRequest,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import type { AgentProviderRuntime } from '../services/agent/agentProviderContract'
import { assertRendererSettingKeyAllowed } from './settingsKeyPolicy'
import {
  AGENT_STEP_OPTION_STEPS,
  readAgentWorkspaceParameterValues,
} from '../services/agent/agentWorkspaceParameterUpdates'
import { recordAgentOperationAssociation } from '../services/agent/agentOperationAssociations'
import {
  executeChipViewerProtectedRun,
  type ChipViewerRunProtection,
} from '../services/chipViewer/chipViewerRunExecution'
import type { ChipViewerWorkspaceRevisionNotification } from '../services/chipViewerService'
import type { ProjectWorkspaceConfiguration } from '../services/projectManagementReadService'
import {
  closeWindow,
  isWindowMaximized,
  minimizeWindow,
  setWindowTitle,
  toggleMaximizeWindow,
} from '../services/windowService'
import { electronLogger } from '../services/logger'
import { setMenuActionEnabled } from '../services/menuService'
import { runWithWindowScope } from '../services/windowScopeContext'
import { replaySettings } from '../services/replayService'
import { normalizeWorkspacePath } from '../services/workspacePath'
import {
  workspaceWindowRegistry,
  type WorkspaceWindowLike,
} from '../services/workspaceWindowRegistry'
import {
  executeWorkspaceRerun,
  prepareWorkspaceRerun,
  type PreparedRerun,
} from '../services/workspaceRerun'
import { executeProductCommand } from '../services/productCommandService'
import {
  assessRunStaleness,
  assertRunResourcesFresh,
} from '../services/resourceStalenessGuard'
import { buildWorkspaceCreationModel } from '../services/workspaceCreationModel'
import { validateWorkspaceCreate } from '../services/workspaceCreateValidation'
import { rememberWorkspaceParameterCatalog } from '../services/workspaceParameterCatalogCache'
import {
  authorizeBackendProjectRootForCreate,
  prepareWorkspaceCreateBinding,
  prepareWorkspaceOpenBinding,
} from '../services/workspacePdkBindings'
import { registerBackgroundLifecycleIpc } from './registerBackgroundLifecycleIpc'
import { registerOptimizationEpisodeIpc } from './registerOptimizationEpisodeIpc'
import type { QuickStartBuiltinResources } from '../services/quickStartResourceService'
import { projectWorkspaceImportFailure } from '../services/projectWorkspaceImportService'

export type IpcMainLike = Pick<IpcMain, 'handle'>

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

interface DesktopBridgeErrorResult {
  error: {
    code?: string
    details?: unknown
    message: string
    name: string
  }
  ok: false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isShutdownBlockedProductCommand(value: unknown): boolean {
  if (!isRecord(value) || typeof value.command !== 'string') return false
  return [
    'workspace.create',
    'workspace.run',
    'workspace.runStep',
    'workspace.update',
    'workspace.updateConfiguration',
    'workspace.updateStepConfiguration',
    'workspace.reset',
    'workspace.defView',
    'workspace.exportSignoff',
    'workspace.continueCreation',
    'workspace.abandonCreation',
    'candidate.rerun',
    'candidate.resume',
    'optimization.adoptCandidate',
    'optimization.cleanup',
  ].includes(value.command)
}

const acceptedWorkChannels = new Set<string>([
  desktopApiIpcChannels.applyWorkspaceRepair,
  desktopApiIpcChannels.repairProjectDoctor,
  desktopApiIpcChannels.productCommandExecute,
  desktopApiIpcChannels.studioMetaUpdate,
  desktopApiIpcChannels.studioSourcesWriteFile,
  desktopApiIpcChannels.studioSourcesScaffoldTemplate,
  desktopApiIpcChannels.projectManifestMutate,
  desktopApiIpcChannels.workspaceExecuteFlowAgentRerun,
  desktopApiIpcChannels.workspaceWriteProjectTextFile,
  desktopApiIpcChannels.workspaceResetLayoutEdits,
  desktopApiIpcChannels.workspaceImportMacroLocationFile,
  desktopApiIpcChannels.workspaceDiscardFailedWorkspaceCreate,
  desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot,
  desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement,
  desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
  desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
  desktopApiIpcChannels.workspaceRetainProjectDirectoryReplacement,
  desktopApiIpcChannels.workspaceAddDesignFiles,
  desktopApiIpcChannels.workspaceRemoveDesignFile,
])

export interface DesktopBridgeServices {
  getAuthorizedWorkspaceRoot(windowId: number): string | undefined
  agentQuickRunRoot?: string
  agentRuntimeService?: AgentProviderRuntime & {
    setOptimizationWorkspaceResolver?(
      resolver: (
        directory: string,
      ) => Promise<{ workspaceId: string; workspaceRevision: number }>,
    ): void
    setOptimizationStopReconciler?(
      reconcile: (episode: DesktopAgentOptimizationEpisodeSummary) => Promise<void>,
    ): void
    controlOptimizationEpisode?(
      request: DesktopAgentOptimizationEpisodeControlRequest,
    ): Promise<void>
    onOptimizationProjectionInvalidated?(
      listener: (generation: number) => void,
    ): () => void
    optimizationProjection?(): DesktopAgentOptimizationEpisodeProjection
    isOptimizationParentGuarded?(workspaceId: string): boolean
    isOptimizationParentDirectoryGuarded?(directory: string): boolean
    rebindOptimizationEpisode?(
      episodeId: string,
      workspaceId: string,
      workspaceRevision: number,
      directory: string,
    ): void
    markOptimizationEpisodeCleaned?(episodeId: string): void
    syncEnvironmentOverrides?(
      overrides: Record<string, string | undefined>,
      request?: DesktopAgentStartRequest,
    ): void
  }
  quickStartResourceService?: {
    getResources(): QuickStartBuiltinResources
  }
  codexDependencyService?: {
    getStatus(): Promise<import('@ecos-studio/shared').DesktopCodexDependencyStatus>
    install(): Promise<import('@ecos-studio/shared').DesktopCodexDependencyStatus>
    login(): Promise<import('@ecos-studio/shared').DesktopCodexDependencyStatus>
    recheck(): Promise<import('@ecos-studio/shared').DesktopCodexDependencyStatus>
    setBinPath(
      pathValue: string,
    ): Promise<import('@ecos-studio/shared').DesktopCodexDependencyStatus>
    resolveEnvironmentForAgent(): Promise<Record<string, string | undefined>>
    onProgress(listener: (event: DesktopCodexInstallProgressEvent) => void): () => void
  }
  modelProfileService?: {
    list(): Promise<import('@ecos-studio/shared').DesktopModelProfileState>
    upsert(
      profile: unknown,
    ): Promise<import('@ecos-studio/shared').DesktopModelProfileState>
    delete(
      profileId: string,
    ): Promise<import('@ecos-studio/shared').DesktopModelProfileState>
    select(
      profileId: string,
    ): Promise<import('@ecos-studio/shared').DesktopModelProfileState>
    setApiKey(
      profileId: string,
      apiKey: string,
    ): Promise<import('@ecos-studio/shared').DesktopModelProfileState>
  }
  eccMcpDiscoveryService?: { getStatus(): Promise<DesktopEccMcpStatus> }
  cliInstallerService?: {
    status(): Promise<import('@ecos-studio/shared').CliInstallState>
    ensureBundle(options?: { installShim?: boolean }): Promise<string>
    installShim(): Promise<void>
    uninstall(): Promise<void>
    onProgress(
      listener: (event: import('@ecos-studio/shared').CliInstallerProgressEvent) => void,
    ): () => void
  }
  appInfoService: {
    getVersions(): Promise<VersionInfo>
  }
  environmentDoctorService: {
    run(
      projectPath?: string | null,
    ): Promise<import('@ecos-studio/shared').EnvironmentDoctorResult>
  }
  createWindow?(options?: { initialRoute?: string }): Promise<void>
  settingsStore: {
    delete(key: string): Promise<void>
    get<T extends DesktopSettingsValue = DesktopSettingsValue>(
      key: string,
    ): Promise<T | null>
    set(key: string, value: DesktopSettingsValue): Promise<void>
  }
  projectManifestService: {
    mutate(
      request: ProjectManifestMutationRequest,
      initialize?: ProjectInitializer,
    ): Promise<ProjectManifestMutationResult>
  }
  workspaceDiagnostics: import('@ecos-studio/shared').WorkspaceDiagnosticsApi
  projectDoctorService?: {
    check(projectRoot: string): Promise<ProjectDoctorCheckResult>
    repair(projectRoot: string): Promise<ProjectDoctorRepairResult>
  }
  projectManagementReadService?: {
    discoverProject(directory: string): Promise<ProjectManifest | null>
    readManifest(projectRoot: string): Promise<ProjectManifest | null>
    readFrontendWorkspaceTexts?(
      request: import('@ecos-studio/shared').DesktopFrontendWorkspaceTextsRequest,
    ): Promise<import('@ecos-studio/shared').DesktopFrontendWorkspaceTextsResult>
    listProjectEntries(projectRoot: string): Promise<string[]>
    readWorkspaceStepConfiguration(
      request: DesktopProjectManagementWorkspaceStepConfigurationRequest,
    ): Promise<DesktopProjectManagementWorkspaceStepConfigurationResult>
  }
  projectWorkspaceFlowService?: {
    watch(
      windowId: number,
      request: import('@ecos-studio/shared').ProjectWorkspaceFlowsRequest,
    ): Promise<import('@ecos-studio/shared').ProjectWorkspaceFlows>
    onChanged(listener: (windowId: number) => void): () => void
  }
  backendWorkspaceService: {
    readEngineeringAnalysis(
      request: unknown,
    ): Promise<import('@ecos-studio/shared').WorkspaceEngineeringAnalysisSnapshot>
    clearWindow(windowId: number): void
    getArtifact(
      request: import('@ecos-studio/shared').BackendWorkspaceArtifactRequest,
    ): Promise<import('@ecos-studio/shared').BackendWorkspaceArtifactResult>
    getChecklistEvidence(
      request: import('@ecos-studio/shared').BackendWorkspaceChecklistEvidenceRequest,
    ): Promise<import('@ecos-studio/shared').BackendWorkspaceChecklistEvidenceResult>
    getOverview(): Promise<import('@ecos-studio/shared').BackendWorkspaceOverviewResult>
    getStepDetail(
      request: import('@ecos-studio/shared').BackendWorkspaceStepDetailRequest,
    ): Promise<import('@ecos-studio/shared').BackendWorkspaceStepDetailResult>
    invalidateWindow(windowId: number): void
    onInvalidated(
      listener: (
        event: import('../services/backendWorkspaceService').BackendWorkspaceInvalidation,
      ) => void,
    ): () => void
    refreshOverview(): Promise<
      import('@ecos-studio/shared').BackendWorkspaceOverviewResult
    >
  }
  backendProjectComparisonService: {
    closeProject(windowId: number, contextId: string): Promise<void>
    disposeWindow(windowId: number): void
    getComparison(
      windowId: number,
      contextId: string,
    ): Promise<import('@ecos-studio/shared').BackendProjectComparisonQueryResult>
    getExecutionSnapshot(
      windowId: number,
      contextId: string,
    ): Promise<import('@ecos-studio/shared').BackendProjectExecutionSnapshotResult>
    getStepFindings(
      windowId: number,
      request: {
        projectComparisonContextId: string
        projectWorkspaceId: string
        step: string
      },
    ): Promise<import('@ecos-studio/shared').BackendProjectStepFindingsResult>
    refreshComparison(
      windowId: number,
      contextId: string,
    ): Promise<import('@ecos-studio/shared').BackendProjectComparisonQueryResult>
    selectProject(
      windowId: number,
      request: { projectRootLocator: string },
    ): Promise<import('@ecos-studio/shared').BackendProjectComparisonSelectResult>
    invalidateProject(projectRoot: string): void
    invalidateExecution(): void
    invalidateWorkspace(workspaceRoot: string): void
    onInvalidated(
      listener: (
        windowId: number,
        event: import('@ecos-studio/shared').BackendProjectComparisonInvalidatedEvent,
      ) => void,
    ): () => void
    onExecutionInvalidated(
      listener: (
        windowId: number,
        event: import('@ecos-studio/shared').BackendProjectExecutionInvalidatedEvent,
      ) => void,
    ): () => void
  }
  projectWorkspaceImportService?: {
    importWorkspace(
      projectRoot: string,
      workspacePath: string,
    ): Promise<
      import('@ecos-studio/shared').DesktopProjectManagementWorkspaceImportResult
    >
  }
  workspaceService: {
    approvePendingExternalReadRoots?(
      expectedProjectRoot: string,
      expectedRoots: string[],
    ): Promise<string[]>
    clearProjectRoot(): Promise<void>
    getProjectRoot(): Promise<string>
    isProjectDirectory(path: string): Promise<boolean>
    readProjectBinaryFile(path: string): Promise<Uint8Array>
    readOptionalProjectTextFile(path: string): Promise<string | null>
    readProjectTextFile(path: string): Promise<string>
    readProjectTextFileTail(path: string, maxChars: number): Promise<string | null>
    readOptionalProjectTextFileTail(
      path: string,
      maxChars: number,
    ): Promise<DesktopProjectTextFileTail | null>
    readOptionalProjectTextFileChunk(
      path: string,
      fromOffsetBytes: number,
      maxBytes: number,
    ): Promise<DesktopProjectTextFileChunk | null>
    listPendingExternalReadRoots?(): Promise<string[]>
    registerProjectManagementReadRoot(path: string): Promise<string>
    authorizeProjectManagementReadRoot(path: string): Promise<string>
    registerProjectReadRoot(path: string): Promise<string>
    registerProjectRoot(path: string): Promise<string>
    requestProjectPathAccess(path: string): Promise<string>
    scanPdkDirectory(path: string): Promise<ScannedPdkDirectory>
    scanRtlDirectory(path: string): Promise<ScannedRtlDirectory>
    discoverHdlModules(
      request: HdlModuleDiscoveryRequest,
    ): Promise<HdlModuleDiscoveryResult>
    listDesignFiles(): Promise<import('@ecos-studio/shared').WorkspaceDesignFileEntry[]>
    addDesignFiles(
      sourcePaths: string[],
    ): Promise<import('@ecos-studio/shared').WorkspaceDesignFileAddResult>
    removeDesignFile(
      filelistEntry: string,
    ): Promise<import('@ecos-studio/shared').WorkspaceDesignFileEntry | null>
    prepareProjectDirectoryReplacement(
      path: string,
    ): Promise<WorkspaceDirectoryReplacement | null>
    getProjectDirectoryReplacement(
      replacementId: string,
    ): WorkspaceDirectoryReplacement & { projectRoot: string }
    restoreProjectDirectoryReplacement(replacementId: string): Promise<void>
    finalizeProjectDirectoryReplacement(replacementId: string): Promise<void>
    retainProjectDirectoryReplacement(replacementId: string): Promise<void>
    writeProjectTextFile(path: string, content: string): Promise<void>
    importMacroLocationFile(sourcePath: string): Promise<void>
    listProjectDirectory(path: string): Promise<DesktopProjectDirectoryEntry[]>
    pathExists(path: string): Promise<boolean>
    discardFailedWorkspaceCreate(path: string): Promise<boolean>
    deleteEngineeringSnapshot(path: string): Promise<boolean>
  }
  surferProtocolService: {
    authorizeWaveform(path: string): Promise<string>
    resolveWaveformPath(path: string): Promise<string>
  }
  chipViewerService: ChipViewerCommands &
    ChipViewerRunProtection & {
      onStateChanged?: (event: ChipViewerStateEvent) => void
      onSelectionChanged?: (event: ChipViewerSelectionEvent) => void
      onResumeFlow?: (event: ChipViewerResumeFlowEvent) => void
      onWorkspaceRevisionChanged?: (
        notification: ChipViewerWorkspaceRevisionNotification,
      ) => void
    }
  workspaceResourceService: {
    getIndex(): Promise<WorkspaceResourceIndex>
    readFlow(): Promise<Record<string, unknown> | null>
    readParameters(): Promise<Record<string, unknown> | null>
    resolveStepInfo(request: WorkspaceStepInfoRequest): Promise<WorkspaceStepInfoResult>
  }
  resourceManagerService: {
    getStorageRoots?(): readonly string[]
    getMirrorPreference(): Promise<ResourceMirrorMode>
    setMirrorPreference(mode: ResourceMirrorMode): Promise<ResourceMirrorMode>
    listResources(): Promise<ResourceList>
    listCachedResources(): Promise<ResourceList>
    getResource(resourceId: string): Promise<unknown>
    readMpcSpec(resourceId: string): Promise<MpcSpecReadResult>
    installResource(
      resourceId: string,
      version?: string,
      listener?: (event: ResourceJob) => void,
      mirrorMode?: ResourceMirrorMode,
    ): Promise<unknown>
    updateResource(
      resourceId: string,
      listener?: (event: ResourceJob) => void,
    ): Promise<unknown>
    cancelResource(resourceId: string): Promise<unknown>
    uninstallResource(resourceId: string): Promise<unknown>
    validatePdk(resourceId: string): Promise<unknown>
    removePdkReference(resourceId: string): Promise<unknown>
    importPdkPath(path: string): Promise<unknown>
    importLocalPath(resourceId: string, path: string): Promise<unknown>
    validatePdkRootForWorkspace(pdkRoot: string): Promise<void>
    refreshRegistry(): Promise<unknown>
    checkResourceUpdates(options?: {
      force?: boolean
      refreshRegistry?: boolean
    }): Promise<unknown>
    onRegistryChanged(listener: () => void): () => void
  }
  pdkInventoryService: {
    bindInstallation(request: PdkBindRequest): Promise<PdkBinding>
    importInstallation(request: PdkImportRequest): Promise<PdkInstallationSnapshot>
    listInstallations(): Promise<PdkInstallationSnapshot[]>
    listBindings(): Promise<PdkBinding[]>
    locateInstallation(request: PdkLocateRequest): Promise<PdkInstallationSnapshot>
    previewWorkspaceInstallation(
      request: import('@ecos-studio/shared').PdkWorkspaceValidationRequest & {
        installationId?: string
      },
    ): Promise<PdkInstallationSnapshot>
    removeInstallation(installationId: string): Promise<{ unboundProjectIds: string[] }>
    resolveBinding(request: PdkResolveBindingRequest): Promise<PdkBinding | null>
    validateWorkspace(
      request: import('@ecos-studio/shared').PdkWorkspaceValidationRequest,
    ): Promise<PdkInstallationSnapshot>
  }
  projectEccConfigService: {
    read(
      projectRoot: string,
    ): Promise<import('@ecos-studio/shared').ProjectEccPdkConfigReadResult>
    write(
      request: import('@ecos-studio/shared').ProjectEccPdkConfigWriteRequest,
    ): Promise<import('@ecos-studio/shared').ProjectEccPdkConfigReadResult>
  }
  frontendRpcRuntimeService: {
    cancelOperationLegacy(
      operationId?: string,
    ): Promise<{ cancelled: boolean; operationId?: string }>
    catalogList(): Promise<Record<string, unknown>>
    closeWorkspace(workspaceHandle: string): Promise<unknown>
    createWorkspace(
      payload: Record<string, unknown> & { directory: string },
    ): Promise<unknown>
    onEvent(listener: (event: EccRuntimeEvent) => void): () => void
    openWorkspace(directory: string): Promise<unknown>
    refreshConfig(workspaceHandle: string): Promise<unknown>
    resetFlow(workspaceHandle: string): Promise<unknown>
    rpcHello(): Promise<unknown>
    rpcPing(): Promise<unknown>
    rpcShutdown(): Promise<unknown>
    runFlow(workspaceHandle: string, rerun?: boolean): Promise<unknown>
    runStep(
      workspaceHandle: string,
      payload: Record<string, unknown> & { step: string },
    ): Promise<unknown>
    validateConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>>
    workspaceInfo(workspaceHandle: string, step: string, id: string): Promise<unknown>
  }
  eccRuntimeService: {
    cancelOperation(request: EccRuntimeOperationRequest): Promise<unknown>
    candidateCapabilities(request: EccCandidateCapabilitiesRequest): Promise<unknown>
    candidateRerun(request: EccCandidateRerunRequest): Promise<unknown>
    candidateResume(request: EccCandidateResumeRequest): Promise<unknown>
    cancelOperationLegacy(
      operationId?: string,
    ): Promise<{ cancelled: boolean; operationId?: string }>
    closeWorkspace(request: EccWorkspaceHandleRequest): Promise<unknown>
    createWorkspace(request: EccWorkspaceCreateRequest): Promise<unknown>
    discoverProject(directory: string): Promise<{
      projectId: string
      projectRoot: string
    } | null>
    describeWorkspaceSpec(): Promise<unknown>
    deriveWorkspace(
      request: EccWorkspaceDeriveRequest & { workspaceHandle: string },
    ): Promise<EccWorkspaceDeriveResult>
    exportSignoff(request: EccWorkspaceExportSignoffRequest): Promise<unknown>
    engineeringSnapshot(request: EccWorkspaceHandleRequest): Promise<unknown>
    onEvent(listener: (event: EccRuntimeEvent) => void): () => void
    onOperationProjectionInvalidated(listener: (generation: number) => void): () => void
    onWorkspaceReleased?(listener: (workspaceHandle: string) => void): () => void
    operationProjection(): EccBackgroundOperationProjection
    reconcileOperationProjection?(): Promise<EccBackgroundOperationProjection>
    operationLog(request: EccRuntimeOperationRequest): Promise<unknown>
    operationStatus(request: EccRuntimeOperationRequest): Promise<EccRuntimeOperation>
    waitForOperation(request: EccRuntimeOperationRequest): Promise<EccRuntimeOperation>
    openWorkspace(
      request: EccWorkspaceOpenRequest,
    ): Promise<{ directory: string; workspaceHandle: string }>
    readWorkspaceBindingRequirement(directory: string): Promise<Record<string, unknown>>
    readWorkspaceConfiguration(directory: string): Promise<ProjectWorkspaceConfiguration>
    refreshConfig(request: EccWorkspaceHandleRequest): Promise<unknown>
    releaseWorkspace(
      request: EccWorkspaceHandleRequest,
    ): Promise<{ ok: boolean; retained?: boolean }>
    resetLayoutWireEdits(
      request: EccLayoutEditResetRequest,
    ): Promise<EccLayoutEditResetResult>
    retryFinalSnapshot(request: EccWorkspaceHandleRequest): Promise<boolean>
    resetFlow(request: EccWorkspaceHandleRequest): Promise<unknown>
    runFlow(request: EccFlowRunRequest): Promise<unknown>
    runStep(request: EccFlowRunStepRequest): Promise<unknown>
    startFlowOperation(request: EccRuntimeStartFlowRequest): Promise<EccRuntimeOperation>
    startStepOperation(request: EccRuntimeStartStepRequest): Promise<EccRuntimeOperation>
    updateWorkspaceConfiguration(
      request: EccWorkspaceConfigurationUpdateRequest,
    ): Promise<{ workspaceRevision: number }>
    updateWorkspaceStepConfiguration(
      request: EccWorkspaceStepConfigurationUpdateRequest,
    ): Promise<{ workspaceRevision: number }>
    readWorkspaceStepConfiguration(
      request: import('@ecos-studio/shared').EccWorkspaceStepConfigurationReadRequest,
    ): Promise<EccWorkspaceStepConfigurationReadResult>
    readWorkspaceStepConfigurationForDirectory(
      directory: string,
      step: string,
    ): Promise<EccWorkspaceStepConfigurationReadResult>
    workspaceStepOutputs(
      directory: string,
      step?: string,
    ): Promise<EccWorkspaceStepOutputsResult>
    updateWorkspace(request: EccWorkspaceUpdateRequest): Promise<unknown>
    validateWorkspaceCreate(
      request: EccWorkspaceCreateValidationRequest,
    ): Promise<EccWorkspaceCreateValidationResult>
    workspaceInfo(request: EccWorkspaceInfoRequest): Promise<unknown>
    workspaceSnapshot(request: EccWorkspaceHandleRequest): Promise<unknown>
    workspaceSession(workspaceHandle: string): Promise<EccWorkspaceOpenResult>
  }
  workspaceCreationJournal?: {
    abandon(creationId: string, ownerWindowId: number): Promise<{ abandoned: boolean }>
    begin(
      ownerWindowId: number,
      request: EccWorkspaceCreateRequest,
    ): Promise<{ creationId: string; targetDirectory: string }>
    complete(creationId: string, ownerWindowId: number): Promise<void>
    continueInitialization(
      creationId: string,
      ownerWindowId: number,
    ): Promise<{ recovered: boolean; issue?: string }>
    allowsRegistration(
      windowId: number,
      projectRoot: string,
      targetDirectory: string,
    ): Promise<boolean>
    entriesForWindow(windowId: number): Promise<EccBackgroundWorkspaceCreation[]>
    generation: number
    markUnfinished(
      creationId: string,
      issue: string,
      ownerWindowId: number,
    ): Promise<void>
    markWorkspaceCreated(
      creationId: string,
      result: { workspaceId?: string; workspaceRevision?: number },
      ownerWindowId: number,
    ): Promise<void>
    onInvalidated(listener: (generation: number) => void): () => void
    registerWorkspace(creationId: string, ownerWindowId: number): Promise<void>
  }
  shutdownCoordinator?: {
    beginAcceptedWork?(windowId: number): () => void
    cancelShutdown(): void | Promise<void>
    completeRendererCleanup(
      attemptId: string,
      windowId: number,
      ok: boolean,
      issue?: string,
    ): Promise<void>
    isMutationBlocked(windowId: number): boolean
    onStatusChanged(listener: (status: DesktopShutdownStatus) => void): () => void
    reviewShutdownOptions(): Promise<void>
    statusForWindow(windowId: number): DesktopShutdownStatus
    trackWorkspaceHandle(windowId: number, workspaceHandle: string): void
    untrackWorkspaceHandle(workspaceHandle: string): void
  }
  shellService: {
    createSession(
      options: DesktopShellSessionOptions,
      listener: (event: DesktopShellDataEvent | DesktopShellExitEvent) => void,
    ): Promise<DesktopShellSession>
    write(sessionId: string, data: string): void | Promise<void>
    resize(sessionId: string, cols: number, rows: number): void | Promise<void>
    kill(sessionId: string): void | Promise<void>
  }
}

function getEventWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const targetWindow = BrowserWindow.fromWebContents(event.sender)

  if (!targetWindow) {
    throw new Error('Unable to resolve the Electron window for this IPC request.')
  }

  return targetWindow
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === code
  )
}

function readErrorPath(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'path' in error &&
    typeof error.path === 'string'
  ) {
    return error.path
  }

  return null
}

function summarizeProjectBinaryReadError(path: string, error: unknown): string {
  if (isNodeErrorWithCode(error, 'ENOENT')) {
    const errorPath = readErrorPath(error) ?? path
    return `[workspace] Missing project binary file: ${errorPath}`
  }

  return `[workspace] Failed to read project binary file: ${path}`
}

function serializeError(error: unknown): {
  code?: string
  details?: unknown
  message: string
  name: string
} {
  if (error instanceof Error) {
    const details = (error as { details?: unknown }).details
    return {
      code:
        typeof (error as NodeJS.ErrnoException).code === 'string'
          ? (error as NodeJS.ErrnoException).code
          : undefined,
      // Only plain JSON-shaped details cross the bridge; anything else is dropped.
      details: isRecord(details) || Array.isArray(details) ? details : undefined,
      message: error.message,
      name: error.name,
    }
  }

  return {
    message: String(error),
    name: 'Error',
  }
}

function shouldSilenceIpcError(channel: string, error: unknown): boolean {
  // Force quit deliberately rejects in-flight sidecar operations.
  if (isNodeErrorWithCode(error, 'ECC_SIDECAR_FORCE_QUIT')) return true
  // Window teardown can clear the project root while the renderer still has a
  // refresh in flight.
  if (
    (channel === desktopApiIpcChannels.backendWorkspaceGetOverview ||
      channel === desktopApiIpcChannels.backendWorkspaceRefreshOverview ||
      channel === desktopApiIpcChannels.chipViewerReplaySettings ||
      channel === desktopApiIpcChannels.chipViewerIsOpen) &&
    isNodeErrorWithCode(error, 'PROJECT_ROOT_NOT_REGISTERED')
  ) {
    return true
  }
  if (
    channel === desktopApiIpcChannels.workspaceReadProjectBinaryFile &&
    isNodeErrorWithCode(error, 'ENOENT')
  ) {
    return true
  }
  return (
    channel === desktopApiIpcChannels.projectManagementReadManifest &&
    (isNodeErrorWithCode(error, 'ENOENT') || isNodeErrorWithCode(error, 'ENOTDIR'))
  )
}

function summarizeIpcError(channel: string, args: unknown[], error: unknown): string {
  if (channel === desktopApiIpcChannels.workspaceReadProjectBinaryFile) {
    return summarizeProjectBinaryReadError(String(args[0] ?? ''), error)
  }

  return `[ipc] Handler ${channel} failed`
}

function wrapIpcHandler(channel: string, handler: IpcHandler): IpcHandler {
  return async (event, ...args): Promise<unknown | DesktopBridgeErrorResult> => {
    const windowId = typeof event?.sender?.id === 'number' ? event.sender.id : undefined
    const run = async (): Promise<unknown | DesktopBridgeErrorResult> => {
      try {
        return await handler(event, ...args)
      } catch (error) {
        if (!shouldSilenceIpcError(channel, error)) {
          electronLogger.warn(summarizeIpcError(channel, args, error), error)
        }
        return {
          error: serializeError(error),
          ok: false,
        }
      }
    }
    if (windowId === undefined) {
      return await run()
    }
    return await runWithWindowScope(windowId, run)
  }
}

function readWorkspaceHandleFromEvent(event: EccRuntimeEvent): string | undefined {
  if (!('workspaceHandle' in event)) return undefined
  const handle = event.workspaceHandle
  return typeof handle === 'string' && handle ? handle : undefined
}

function requireDesignTool(value: unknown): DesignTool {
  if (value === 'backend' || value === 'frontend') return value
  throw new Error(`Unsupported design runtime: ${String(value)}`)
}

function readWorkspaceDirectoryFromEvent(event: EccRuntimeEvent): string | undefined {
  if (!('workspaceDirectory' in event)) return undefined
  const directory = event.workspaceDirectory
  return typeof directory === 'string' && directory ? directory : undefined
}

/** Directory-scoped lifecycle events that should not be broadcast to every window. */
export function isDirectoryScopedEccRuntimeEvent(event: EccRuntimeEvent): boolean {
  return (
    event.type === 'runtime.ready' ||
    event.type === 'runtime.exited' ||
    event.type === 'runtime.stderr'
  )
}

/** @deprecated Use isDirectoryScopedEccRuntimeEvent. Kept for existing test imports. */
export function isGlobalEccRuntimeEvent(event: EccRuntimeEvent): boolean {
  return isDirectoryScopedEccRuntimeEvent(event)
}

let openOrFocusQueue: Promise<unknown> = Promise.resolve()

function enqueueOpenOrFocus<T>(operation: () => Promise<T>): Promise<T> {
  const next = openOrFocusQueue.then(operation, operation)
  openOrFocusQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

async function pickDirectory(
  event: IpcMainInvokeEvent,
  options?: DesktopDirectoryDialogOptions,
): Promise<string | null> {
  const result = await dialog.showOpenDialog(getEventWindow(event), {
    properties: ['openDirectory'],
    title: options?.title,
    buttonLabel: 'Select Folder',
  })

  if (result.canceled) {
    return null
  }

  const selectedPath = result.filePaths[0]
  if (!selectedPath) {
    return null
  }

  const info = await stat(selectedPath)
  if (!info.isDirectory()) {
    throw new Error('Please select a directory, not a file.')
  }

  return selectedPath
}

async function pickFiles(
  event: IpcMainInvokeEvent,
  options?: DesktopFileDialogOptions,
): Promise<string[] | null> {
  const result = await dialog.showOpenDialog(getEventWindow(event), {
    properties: options?.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
    title: options?.title,
    filters: options?.filters,
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  const filePaths: string[] = []
  const directoryPaths: string[] = []
  for (const selectedPath of result.filePaths) {
    const info = await stat(selectedPath)
    if (info.isFile()) {
      filePaths.push(selectedPath)
    } else if (info.isDirectory()) {
      directoryPaths.push(selectedPath)
    }
  }

  if (filePaths.length === 0 && directoryPaths.length > 0) {
    throw new Error(
      'Please select files, not folders. Use Browse Directory to add RTL files from a folder.',
    )
  }

  return filePaths.length > 0 ? filePaths : null
}

async function saveFile(
  event: IpcMainInvokeEvent,
  options?: DesktopSaveFileDialogOptions,
): Promise<string | null> {
  const { ensureDirectory, content, ...dialogOptions } = options ?? {}
  if (ensureDirectory && dialogOptions.defaultPath) {
    await mkdir(dirname(dialogOptions.defaultPath), { recursive: true })
  }

  const result = await dialog.showSaveDialog(getEventWindow(event), dialogOptions)
  if (result.canceled || !result.filePath) return null

  if (typeof content === 'string') {
    await mkdir(dirname(result.filePath), { recursive: true })
    await writeFile(result.filePath, content, 'utf8')
  }

  return result.filePath
}

async function classifyLocalPaths(paths: string[]): Promise<PickedRtlSources> {
  const files: string[] = []
  const directories: string[] = []

  for (const selectedPath of paths) {
    const info = await stat(selectedPath)
    if (info.isFile()) {
      files.push(selectedPath)
    } else if (info.isDirectory()) {
      directories.push(selectedPath)
    }
  }

  return { files, directories }
}

async function pickRtlSources(
  event: IpcMainInvokeEvent,
  options?: DesktopRtlSourceDialogOptions,
): Promise<PickedRtlSources | null> {
  const result = await dialog.showOpenDialog(getEventWindow(event), {
    properties:
      options?.multiple === false ? ['openFile'] : ['openFile', 'multiSelections'],
    title: options?.title,
    filters: [
      {
        name: 'HDL Files',
        extensions: ['v', 'sv', 'vhd', 'vhdl', 'gz'],
      },
    ],
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  const picked = await classifyLocalPaths(result.filePaths)
  if (picked.directories.length > 0) {
    throw new Error(
      'Please select RTL design files, not folders. Use Select design folder to scan a folder.',
    )
  }

  return picked.files.length > 0 ? picked : null
}

async function guardFrontendRunStaleness(
  services: DesktopBridgeServices,
  workspaceHandleSubscriptions: ReadonlyMap<string, { directories: Set<string> }>,
  workspaceHandle: string,
  allowStaleResources: boolean | undefined,
  runLabel: string,
): Promise<void> {
  const workspaceDirectory =
    workspaceHandleSubscriptions.get(workspaceHandle)?.directories.values().next()
      .value ?? null
  const items = await assessRunStaleness({
    resourceManagerService: services.resourceManagerService,
    pdkInventoryService: services.pdkInventoryService,
    workspaceDirectory,
  })
  assertRunResourcesFresh(items, allowStaleResources, runLabel)
}

export function registerIpc(
  target: IpcMainLike = ipcMain,
  services: DesktopBridgeServices,
): void {
  const handle = (channel: string, handler: IpcHandler): void => {
    const trackedHandler: IpcHandler = async (event, ...args) => {
      const finish = acceptedWorkChannels.has(channel)
        ? services.shutdownCoordinator?.beginAcceptedWork?.(event.sender.id)
        : undefined
      try {
        return await handler(event, ...args)
      } finally {
        finish?.()
      }
    }
    target.handle(channel, wrapIpcHandler(channel, trackedHandler))
  }

  services.backendWorkspaceService.onInvalidated((event) => {
    const targetWindow = BrowserWindow.getAllWindows().find(
      (window) => window.webContents.id === event.windowId,
    )
    if (!targetWindow || targetWindow.isDestroyed()) return
    targetWindow.webContents.send(desktopApiEventChannels.backendWorkspaceInvalidated, {
      generation: event.generation,
      workspaceContextId: event.workspaceContextId,
    })
  })
  services.backendProjectComparisonService.onInvalidated((windowId, event) => {
    const targetWindow = BrowserWindow.getAllWindows().find(
      (window) => window.webContents.id === windowId,
    )
    if (!targetWindow || targetWindow.isDestroyed()) return
    targetWindow.webContents.send(
      desktopApiEventChannels.backendProjectComparisonInvalidated,
      event,
    )
  })
  services.projectWorkspaceFlowService?.onChanged((windowId) => {
    const window = BrowserWindow.getAllWindows().find(
      (item) => item.webContents.id === windowId,
    )
    if (window && !window.isDestroyed())
      window.webContents.send(desktopApiEventChannels.projectWorkspaceFlowsChanged)
  })
  services.backendProjectComparisonService.onExecutionInvalidated((windowId, event) => {
    const targetWindow = BrowserWindow.getAllWindows().find(
      (window) => window.webContents.id === windowId,
    )
    if (!targetWindow || targetWindow.isDestroyed()) return
    targetWindow.webContents.send(
      desktopApiEventChannels.backendProjectExecutionInvalidated,
      event,
    )
  })
  const shellRunCompletions = new Map<string, () => void>()
  const shellSessions = new Map<
    string,
    {
      sender: IpcMainInvokeEvent['sender']
      onDestroyed: () => void
    }
  >()
  const workspaceHandleSubscriptions = new Map<
    string,
    {
      designTool: DesignTool
      /** Request path and ECC-canonical path may both be registered for one handle. */
      directories: Set<string>
      sender: IpcMainInvokeEvent['sender']
      onDestroyed: () => void
    }
  >()
  const workspaceHandleClosePromises = new Map<string, Promise<unknown>>()
  const backendWorkspaceOpenClaims = new Map<string, IpcMainInvokeEvent['sender']>()
  const executionProgressSignatures = new Map<string, string>()
  const agentSessionSubscriptions = new Map<
    string,
    {
      sender: IpcMainInvokeEvent['sender']
      onDestroyed: () => void
      workspaceId?: string
      directory?: string
    }
  >()
  const pendingWorkspaceReruns = new Map<
    string,
    {
      contract: DesktopAgentWorkspaceRerunContract
      sender: IpcMainInvokeEvent['sender']
    }
  >()
  const pendingWorkspaceRerunExecutions = new Map<
    string,
    {
      contract: DesktopAgentWorkspaceRerunContract
      sender: IpcMainInvokeEvent['sender']
      prepared: PreparedRerun
    }
  >()
  /** Last runtime.ready per tool and directory, replayed when a handle subscribes. */
  const lastReadyByDirectory = new Map<string, EccRuntimeEvent>()
  const releasedWorkspaceHandleOwnerIds = new Map<string, number>()
  const readyKey = (designTool: DesignTool, directory: string): string =>
    `${designTool}:${directory}`
  registerBackgroundLifecycleIpc({
    creationJournal: services.workspaceCreationJournal,
    handle,
    ownsWorkspaceHandle: (sender, workspaceHandle) =>
      workspaceHandleSubscriptions.get(workspaceHandle)?.sender === sender ||
      releasedWorkspaceHandleOwnerIds.get(workspaceHandle) === sender.id,
    runtime: services.eccRuntimeService,
    shutdown: services.shutdownCoordinator,
  })
  services.eccRuntimeService.onOperationProjectionInvalidated(() => {
    services.backendProjectComparisonService.invalidateExecution()
  })
  services.eccRuntimeService.onWorkspaceReleased?.((workspaceHandle) => {
    services.shutdownCoordinator?.untrackWorkspaceHandle(workspaceHandle)
    const subscription = workspaceHandleSubscriptions.get(workspaceHandle)
    if (!subscription) return
    releasedWorkspaceHandleOwnerIds.set(workspaceHandle, subscription.sender.id)
    while (releasedWorkspaceHandleOwnerIds.size > 64) {
      releasedWorkspaceHandleOwnerIds.delete(
        releasedWorkspaceHandleOwnerIds.keys().next().value!,
      )
    }
    workspaceHandleSubscriptions.delete(workspaceHandle)
    if (typeof subscription.sender.off === 'function') {
      subscription.sender.off('destroyed', subscription.onDestroyed)
    }
  })

  const sendDesignRuntimeEventToSender = (
    sender: IpcMainInvokeEvent['sender'],
    designTool: DesignTool,
    payload: EccRuntimeEvent,
  ): void => {
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return
    sender.send(desktopApiEventChannels.designRuntimeEvent, { ...payload, designTool })
  }

  const invalidateBackendWorkspaceForSender = (
    sender: IpcMainInvokeEvent['sender'],
  ): void => {
    if (typeof sender.id === 'number') {
      services.backendWorkspaceService.invalidateWindow(sender.id)
    }
  }

  const requireBackendMutationAllowed = (event: IpcMainInvokeEvent): void => {
    if (!services.shutdownCoordinator?.isMutationBlocked(event.sender.id)) return
    throw Object.assign(new Error('Shutdown is in progress.'), {
      code: 'SHUTDOWN_IN_PROGRESS',
    })
  }

  const requireOptimizationParentDirectoryAllowed = (
    _event: IpcMainInvokeEvent,
    directory: string,
  ): void => {
    if (services.agentRuntimeService?.isOptimizationParentDirectoryGuarded?.(directory)) {
      throw Object.assign(new Error('Optimization is running in the background.'), {
        code: 'OPTIMIZATION_PARENT_GUARDED',
      })
    }
  }

  const requireOptimizationWindowWorkspaceAllowed = (event: IpcMainInvokeEvent): void => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const directory = window ? workspaceWindowRegistry.getPathForWindow(window) : null
    if (directory) requireOptimizationParentDirectoryAllowed(event, directory)
  }

  const requireCreationCleanupAllowed = async (
    event: IpcMainInvokeEvent,
    projectRoot: string,
    targetDirectory: string,
  ): Promise<void> => {
    if (!services.shutdownCoordinator?.isMutationBlocked(event.sender.id)) return
    const allowed =
      (await services.workspaceCreationJournal?.allowsRegistration(
        event.sender.id,
        projectRoot,
        targetDirectory,
      )) ?? false
    if (!allowed) requireBackendMutationAllowed(event)
  }

  const runtimeEventCommitsWorkspaceFacts = (payload: EccRuntimeEvent): boolean => {
    if (payload.type === 'operation.progress') return payload.data?.stepCommitted === true
    if (
      payload.type === 'operation.completed' ||
      payload.type === 'operation.failed' ||
      payload.type === 'operation.cancelled'
    ) {
      return true
    }
    if (payload.type !== 'runtime.protocol') return false
    if (payload.event.type === 'workspace.committed') return true
    return (
      payload.event.type === 'execution.progress' &&
      payload.event.payload.sourceType === 'operation.rerun_prepared'
    )
  }

  const agentSessionKey = (providerId: string, sessionId: string): string =>
    `${providerId}:${sessionId}`

  const sendAgentEventToSender = (
    sender: IpcMainInvokeEvent['sender'],
    payload: DesktopAgentEvent,
  ): void => {
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return
    sender.send(desktopApiEventChannels.agentEvent, payload)
  }

  const trackAgentSession = (
    sender: IpcMainInvokeEvent['sender'],
    request: DesktopAgentStartSessionRequest,
  ): void => {
    const providerId = readAgentProviderId(request)
    const key = agentSessionKey(providerId, request.sessionId ?? '')
    const previous = agentSessionSubscriptions.get(key)
    if (previous && previous.sender !== sender) {
      throw new Error('Agent session belongs to another window.')
    }
    if (previous) {
      // Rebind: the same window refreshes its Workspace context, e.g. after
      // the runtime released an idle handle under the previous one.
      if (request.workspaceId) previous.workspaceId = request.workspaceId
      if (request.directory) previous.directory = request.directory
      return
    }

    const onDestroyed = (): void => {
      agentSessionSubscriptions.delete(key)
    }
    agentSessionSubscriptions.set(key, {
      sender,
      onDestroyed,
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      ...(request.directory ? { directory: request.directory } : {}),
    })
    if (typeof sender.once === 'function') sender.once('destroyed', onDestroyed)
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) onDestroyed()
  }

  const requireAgentSessionOwner = (
    sender: IpcMainInvokeEvent['sender'],
    request: { providerId?: string; sessionId: string },
  ) => {
    const providerId = readAgentProviderId(request)
    const subscription = agentSessionSubscriptions.get(
      agentSessionKey(providerId, request.sessionId),
    )
    if (!subscription || subscription.sender !== sender) {
      throw new Error('Unknown agent session for this window.')
    }
    return subscription
  }

  interface AgentWorkspaceContext {
    workspaceHandle: string
    workspaceRevision: number
    workspaceParameterValues: Record<string, DesktopAgentWorkspaceRerunParameterValue>
    workspaceDesignId?: string
  }

  /**
   * Resolves the current canonical Workspace context for an Agent session.
   * openWorkspace reuses the live runtime handle or reopens it, so a handle
   * released by idle cleanup is healed by re-resolution.
   * ponytail: canonical parameter values are still read from files by the
   * Python provider when generating contracts, so an external config sync or a
   * partially applied save can leave Python's displayed values briefly stale;
   * the upgrade path is a host `workspace.parameters` query command.
   */
  const resolveAgentWorkspaceContext = async (
    directory: string,
  ): Promise<AgentWorkspaceContext> => {
    const opened = await services.eccRuntimeService.openWorkspace({ directory })
    const workspaceHandle = workspaceHandleFromResult(opened)
    if (!workspaceHandle) throw new Error('ECC Workspace handle is unavailable.')
    const snapshot = await services.eccRuntimeService.workspaceSnapshot({
      workspaceHandle,
    })
    if (
      !isRecord(snapshot) ||
      typeof snapshot.directory !== 'string' ||
      normalizeWorkspacePath(snapshot.directory) !== normalizeWorkspacePath(directory)
    ) {
      throw new Error('Agent Workspace context does not match its ECC session.')
    }
    const configuration = isRecord(snapshot.configuration) ? snapshot.configuration : null
    const workspaceSpec = isRecord(configuration?.workspaceSpec)
      ? configuration.workspaceSpec
      : null
    if (!workspaceSpec) throw new Error('ECC Workspace configuration is unavailable.')
    const engineeringSnapshot = isRecord(snapshot.engineeringSnapshot)
      ? snapshot.engineeringSnapshot
      : null
    const workspaceRevision = engineeringSnapshot?.workspaceRevision
    if (!Number.isInteger(workspaceRevision) || Number(workspaceRevision) < 1) {
      throw new Error('ECC Workspace Revision is unavailable.')
    }
    const stepConfigurations: Record<string, Record<string, unknown>> = {}
    await Promise.all(
      AGENT_STEP_OPTION_STEPS.map(async (step) => {
        try {
          const result = await services.eccRuntimeService.readWorkspaceStepConfiguration({
            step,
            workspaceHandle,
          })
          if (result.status !== 'available') return
          stepConfigurations[step] = Object.fromEntries(
            result.parameters.map((parameter) => [parameter.param, parameter.value]),
          )
        } catch {
          // The step is not part of this Workspace flow; it contributes no options.
        }
      }),
    )
    const design = isRecord(workspaceSpec.design) ? workspaceSpec.design : null
    return {
      workspaceHandle,
      workspaceRevision: Number(workspaceRevision),
      workspaceParameterValues: readAgentWorkspaceParameterValues(
        workspaceSpec,
        stepConfigurations,
      ),
      ...(typeof design?.name === 'string' && design.name
        ? { workspaceDesignId: design.name }
        : {}),
    }
  }

  const refreshAgentSessionWorkspaceContext = async (
    sender: IpcMainInvokeEvent['sender'],
    request: Pick<
      DesktopAgentSendMessageRequest,
      'directory' | 'workspaceId' | 'workspaceDesignId' | 'workspaceRevision'
    >,
    subscription: ReturnType<typeof requireAgentSessionOwner>,
  ): Promise<void> => {
    const window = BrowserWindow.fromWebContents(sender)
    const windowDirectory = window
      ? workspaceWindowRegistry.getPathForWindow(window)
      : null
    if (
      request.directory &&
      (!windowDirectory ||
        normalizeWorkspacePath(request.directory) !==
          normalizeWorkspacePath(windowDirectory))
    ) {
      throw new Error('Agent Workspace must match the Workspace bound to this window.')
    }
    const directory = request.directory || subscription.directory || windowDirectory
    if (directory) {
      const context = await resolveAgentWorkspaceContext(directory)
      request.directory = directory
      request.workspaceId = context.workspaceHandle
      request.workspaceRevision = context.workspaceRevision
      if (context.workspaceDesignId) {
        request.workspaceDesignId = context.workspaceDesignId
      }
      subscription.directory = directory
      subscription.workspaceId = context.workspaceHandle
    } else if (subscription.workspaceId) {
      const snapshot = await services.eccRuntimeService.workspaceSnapshot({
        workspaceHandle: subscription.workspaceId,
      })
      const engineeringSnapshot =
        isRecord(snapshot) && isRecord(snapshot.engineeringSnapshot)
          ? snapshot.engineeringSnapshot
          : null
      const revision = engineeringSnapshot?.workspaceRevision
      if (!Number.isInteger(revision) || Number(revision) < 1) {
        throw new Error('ECC Workspace Revision is unavailable.')
      }
      request.workspaceRevision = Number(revision)
      request.workspaceId = subscription.workspaceId
      // Keep the canonical design name in sync with the workspace snapshot on
      // every refresh; the Agent must never infer it from artifact names.
      const configuration =
        isRecord(snapshot) && isRecord(snapshot.configuration)
          ? snapshot.configuration
          : null
      const workspaceSpec = isRecord(configuration?.workspaceSpec)
        ? configuration.workspaceSpec
        : null
      const design = isRecord(workspaceSpec?.design) ? workspaceSpec.design : null
      if (typeof design?.name === 'string' && design.name) {
        request.workspaceDesignId = design.name
      }
    }
  }

  services.agentRuntimeService?.setOptimizationWorkspaceResolver?.(async (directory) => {
    const context = await resolveAgentWorkspaceContext(directory)
    return {
      workspaceId: context.workspaceHandle,
      workspaceRevision: context.workspaceRevision,
    }
  })

  services.agentRuntimeService?.setOptimizationStopReconciler?.(async (episode) => {
    const parent = episode.parentWorkspaceDirectory
    const context = await resolveAgentWorkspaceContext(parent)
    if (context.workspaceRevision !== episode.parentWorkspaceRevision) {
      throw new Error('Optimization Parent Revision changed; Stop needs attention.')
    }
    const candidatesRoot = join(parent, '.agent', 'candidates')
    let candidates: string[] = []
    try {
      if (!(await lstat(candidatesRoot)).isDirectory()) {
        throw new Error('Optimization candidate directory is not a directory.')
      }
      const prefix = `candidate-${createHash('sha256').update(episode.episodeId).digest('hex').slice(0, 16)}-`
      candidates = (await readdir(candidatesRoot)).filter((name) =>
        name.startsWith(prefix),
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const workspaces = [{ directory: parent, handle: context.workspaceHandle }]
    for (const name of candidates) {
      const directory = join(candidatesRoot, name)
      if (!(await lstat(directory)).isDirectory()) {
        throw new Error(
          'Optimization candidate evidence is incomplete; Parent remains guarded.',
        )
      }
      const opened = await services.eccRuntimeService.openWorkspace({ directory })
      const handle = workspaceHandleFromResult(opened)
      if (!handle) throw new Error('Optimization candidate ECC handle is unavailable.')
      workspaces.push({ directory, handle })
    }
    for (const workspace of workspaces) {
      const snapshot = await services.eccRuntimeService.workspaceSnapshot({
        workspaceHandle: workspace.handle,
      })
      if (
        !isRecord(snapshot) ||
        typeof snapshot.directory !== 'string' ||
        !Array.isArray(snapshot.operations)
      ) {
        throw new Error('ECC Operation evidence is unavailable; Parent remains guarded.')
      }
      if (
        normalizeWorkspacePath(snapshot.directory) !==
        normalizeWorkspacePath(workspace.directory)
      ) {
        throw new Error('Optimization ECC Operation evidence has a different Workspace.')
      }
      for (const operation of snapshot.operations) {
        if (
          !isRecord(operation) ||
          typeof operation.operationId !== 'string' ||
          typeof operation.state !== 'string'
        ) {
          throw new Error('ECC Operation evidence is invalid; Parent remains guarded.')
        }
        if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(operation.state))
          continue
        if (workspace.directory === parent) {
          throw new Error('Parent has an active ECC Operation; Parent remains guarded.')
        }
        const request = {
          workspaceHandle: workspace.handle,
          operationId: operation.operationId,
        }
        await services.eccRuntimeService.cancelOperation(request)
        let terminal = false
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const status = await services.eccRuntimeService.operationStatus(request)
          if (
            ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(status.state)
          ) {
            terminal = true
            break
          }
          await new Promise((done) => setTimeout(done, 250))
        }
        if (!terminal)
          throw new Error('ECC Operation has not stopped; Parent remains guarded.')
      }
    }
  })

  const deliverDirectoryScopedEvent = (
    designTool: DesignTool,
    payload: EccRuntimeEvent,
  ): number => {
    const workspaceDirectory = readWorkspaceDirectoryFromEvent(payload)
    if (!workspaceDirectory) {
      return 0
    }
    const normalizedDirectory = normalizeWorkspacePath(workspaceDirectory)
    if (!normalizedDirectory) {
      return 0
    }

    if (payload.type === 'runtime.ready') {
      lastReadyByDirectory.set(readyKey(designTool, normalizedDirectory), {
        ...payload,
        workspaceDirectory: normalizedDirectory,
      })
    } else if (payload.type === 'runtime.exited') {
      lastReadyByDirectory.delete(readyKey(designTool, normalizedDirectory))
    }

    if (designTool === 'backend' && runtimeEventCommitsWorkspaceFacts(payload)) {
      services.backendProjectComparisonService.invalidateWorkspace(normalizedDirectory)
    }

    const deliveredSenders = new Set<IpcMainInvokeEvent['sender']>()
    for (const [subscribedHandle, subscription] of workspaceHandleSubscriptions) {
      if (subscription.designTool !== designTool) continue
      if (!subscription.directories.has(normalizedDirectory)) continue
      if (deliveredSenders.has(subscription.sender)) continue
      deliveredSenders.add(subscription.sender)
      const scopedPayload = {
        ...payload,
        workspaceDirectory: normalizedDirectory,
        // Directory fallback is used when a sidecar event carries an
        // unattached or stale GUI handle. Route it under the handle that the
        // target renderer actually owns so its workspace filter accepts it.
        ...(readWorkspaceHandleFromEvent(payload)
          ? { workspaceHandle: subscribedHandle }
          : {}),
      }
      if (designTool === 'backend' && runtimeEventCommitsWorkspaceFacts(payload)) {
        invalidateBackendWorkspaceForSender(subscription.sender)
      }
      sendDesignRuntimeEventToSender(subscription.sender, designTool, scopedPayload)
    }
    return deliveredSenders.size
  }

  const invalidateExecutionForRuntimeEvent = (payload: EccRuntimeEvent): void => {
    if (payload.type !== 'runtime.protocol') return
    const event = payload.event
    if (event.type !== 'execution.progress') return
    if (event.payload.sourceType === 'operation.rerun_prepared') {
      services.backendProjectComparisonService.invalidateExecution()
      return
    }
    if (typeof event.payload.step !== 'string' || !event.payload.step) return
    const signature = `${String(event.payload.state ?? '')}:${event.payload.step}`
    if (executionProgressSignatures.get(event.operationId) === signature) return
    executionProgressSignatures.set(event.operationId, signature)
    services.backendProjectComparisonService.invalidateExecution()
  }

  const deliverRuntimeEvent = (
    designTool: DesignTool,
    payload: EccRuntimeEvent,
  ): void => {
    if (designTool === 'backend') {
      invalidateExecutionForRuntimeEvent(payload)
    }
    const workspaceHandle = readWorkspaceHandleFromEvent(payload)
    if (workspaceHandle) {
      const subscription = workspaceHandleSubscriptions.get(workspaceHandle)
      if (subscription && subscription.designTool === designTool) {
        if (designTool === 'backend' && runtimeEventCommitsWorkspaceFacts(payload)) {
          invalidateBackendWorkspaceForSender(subscription.sender)
          const directory =
            readWorkspaceDirectoryFromEvent(payload) ??
            subscription.directories.values().next().value
          if (directory)
            services.backendProjectComparisonService.invalidateWorkspace(directory)
        }
        sendDesignRuntimeEventToSender(subscription.sender, designTool, payload)
        return
      }

      // A sidecar progress notification can arrive before the runtime has
      // attached the GUI handle, or carry a stale handle after a workspace
      // reopen. The explicit directory is still scoped to the owning window,
      // so use it as a routing fallback instead of dropping the progress event.
      deliverDirectoryScopedEvent(designTool, payload)
      return
    }
    // Frontend legacy RPC progress events are directory-scoped even though
    // they do not carry the shared runtime protocol's workspaceHandle.
    if (!readWorkspaceDirectoryFromEvent(payload)) return
    const delivered = deliverDirectoryScopedEvent(designTool, payload)
    void delivered
  }

  services.eccRuntimeService.onEvent((payload) => deliverRuntimeEvent('backend', payload))
  services.frontendRpcRuntimeService.onEvent((payload) =>
    deliverRuntimeEvent('frontend', payload),
  )

  // Layout edit saves advance the Workspace revision inside ECC without
  // emitting a runtime protocol event. Republish the adopted revision as a
  // synthetic workspace.committed event so the window refreshes the revision
  // it sends with the next step run (ECC rejects stale expected revisions
  // with revision_conflict) and invalidates its workspace caches.
  const publishLayoutRevision = (
    notification: ChipViewerWorkspaceRevisionNotification,
    action: 'save' | 'reset' = 'save',
  ) => {
    deliverRuntimeEvent('backend', {
      type: 'runtime.protocol',
      workspaceHandle: notification.workspaceHandle,
      workspaceDirectory: notification.projectPath,
      event: {
        type: 'workspace.committed',
        eventId: `layout-edit-${action}:${notification.workspaceHandle}:${notification.workspaceRevision}:${randomUUID()}`,
        operationId: `layout-edit-${action}:${notification.workspaceHandle}`,
        origin: 'gui',
        payload: { source: `layout.edit.${action}` },
        sequence: 0,
        timestamp: Date.now(),
        workspaceId: notification.workspaceHandle,
        workspaceRevision: notification.workspaceRevision,
      },
    })
  }

  services.chipViewerService.onWorkspaceRevisionChanged = publishLayoutRevision

  services.agentRuntimeService?.onEvent((payload) => {
    if (!payload.providerId || !payload.sessionId) return
    const subscription = agentSessionSubscriptions.get(
      agentSessionKey(payload.providerId, payload.sessionId),
    )
    if (!subscription) return
    if (payload.type !== 'workspace_rerun' || !payload.workspaceRerun) {
      sendAgentEventToSender(subscription.sender, payload)
      return
    }
    const token = randomUUID()
    pendingWorkspaceReruns.set(token, {
      contract: payload.workspaceRerun,
      sender: subscription.sender,
    })
    sendAgentEventToSender(subscription.sender, {
      ...payload,
      workspaceRerunToken: token,
    })
  })
  const requireShellSessionOwner = (
    sender: IpcMainInvokeEvent['sender'],
    sessionId: unknown,
  ): string => {
    if (
      typeof sessionId !== 'string' ||
      shellSessions.get(sessionId)?.sender !== sender
    ) {
      throw new Error('Unknown shell session for this window.')
    }
    return sessionId
  }

  const killShellSession = async (sessionId: string): Promise<void> => {
    const session = shellSessions.get(sessionId)

    if (!session) {
      return
    }

    shellSessions.delete(sessionId)
    if (typeof session.sender.off === 'function') {
      session.sender.off('destroyed', session.onDestroyed)
    }
    try {
      await services.shellService.kill(sessionId)
    } finally {
      shellRunCompletions.get(sessionId)?.()
      shellRunCompletions.delete(sessionId)
    }
  }

  const detachTrackedWorkspaceHandle = async (
    workspaceHandle: string,
  ): Promise<unknown> => {
    const existingClose = workspaceHandleClosePromises.get(workspaceHandle)
    if (existingClose) {
      return await existingClose
    }

    const subscription = workspaceHandleSubscriptions.get(workspaceHandle)
    if (subscription) {
      workspaceHandleSubscriptions.delete(workspaceHandle)
      if (typeof subscription.sender.off === 'function') {
        subscription.sender.off('destroyed', subscription.onDestroyed)
      }
    }

    // Backend release is lifecycle-aware: active work is retained, then an
    // unreferenced Session closes only after terminal snapshot finalization.
    const closePromise =
      subscription?.designTool === 'backend'
        ? services.eccRuntimeService.releaseWorkspace({ workspaceHandle })
        : Promise.resolve({ ok: true })
    const trackedClosePromise = closePromise.finally(() => {
      workspaceHandleClosePromises.delete(workspaceHandle)
    })
    workspaceHandleClosePromises.set(workspaceHandle, trackedClosePromise)
    return await trackedClosePromise
  }

  const trackWorkspaceHandle = (
    sender: IpcMainInvokeEvent['sender'],
    workspaceHandle: string,
    directory: string,
    designTool: DesignTool = 'backend',
  ): void => {
    if (!workspaceHandle || workspaceHandleClosePromises.has(workspaceHandle)) {
      return
    }

    const normalizedDirectory = normalizeWorkspacePath(directory)
    if (!normalizedDirectory) {
      return
    }

    const previous = workspaceHandleSubscriptions.get(workspaceHandle)
    releasedWorkspaceHandleOwnerIds.delete(workspaceHandle)
    if (previous && previous.sender !== sender) {
      throw new Error('Workspace Runtime Session is owned by another window.')
    }

    const onDestroyed = (): void => {
      void detachTrackedWorkspaceHandle(workspaceHandle).catch((error: unknown) => {
        electronLogger.warn(
          `[ipc] Failed to release workspace handle during window teardown: ${workspaceHandle}`,
          error,
        )
      })
    }
    const directories = previous?.directories ?? new Set<string>()
    directories.add(normalizedDirectory)
    workspaceHandleSubscriptions.set(workspaceHandle, {
      designTool,
      directories,
      sender,
      onDestroyed: previous?.sender === sender ? previous.onDestroyed : onDestroyed,
    })
    if (typeof sender.id === 'number') {
      services.shutdownCoordinator?.trackWorkspaceHandle(sender.id, workspaceHandle)
    }
    if (previous?.sender !== sender && typeof sender.once === 'function') {
      sender.once('destroyed', onDestroyed)
    }

    const isDestroyed =
      typeof sender.isDestroyed === 'function' ? sender.isDestroyed() : false
    if (isDestroyed) {
      onDestroyed()
      return
    }

    const pendingReady = lastReadyByDirectory.get(
      readyKey(designTool, normalizedDirectory),
    )
    if (pendingReady) {
      sendDesignRuntimeEventToSender(sender, designTool, pendingReady)
    }
  }

  const workspaceHandleFromResult = (result: unknown): string | null => {
    if (typeof result !== 'object' || result === null) return null
    if (!('workspaceHandle' in result)) return null
    return typeof result.workspaceHandle === 'string' ? result.workspaceHandle : null
  }

  const workspaceDirectoryFromResult = (result: unknown): string | null => {
    if (typeof result !== 'object' || result === null) return null
    if (!('directory' in result)) return null
    return typeof result.directory === 'string' ? result.directory : null
  }

  const workspaceHandleForSender = (
    sender: IpcMainInvokeEvent['sender'],
    directory: string,
  ): string | null => {
    const normalizedDirectory = normalizeWorkspacePath(directory)
    for (const [workspaceHandle, subscription] of workspaceHandleSubscriptions) {
      if (
        subscription.sender === sender &&
        subscription.directories.has(normalizedDirectory)
      ) {
        return workspaceHandle
      }
    }
    return null
  }

  const workspaceOwnedByAnotherSender = (
    sender: IpcMainInvokeEvent['sender'],
    directory: string,
  ): boolean => {
    const normalizedDirectory = normalizeWorkspacePath(directory)
    return [...workspaceHandleSubscriptions.values()].some(
      (subscription) =>
        subscription.sender !== sender &&
        subscription.directories.has(normalizedDirectory),
    )
  }

  const optimizationEpisodeCommands = registerOptimizationEpisodeIpc({
    handle,
    runtime: services.agentRuntimeService,
    updateWorkspaceStepConfiguration: (request) =>
      services.eccRuntimeService.updateWorkspaceStepConfiguration(request),
    getWindowDirectory: (sender) => {
      const window = BrowserWindow.fromWebContents(sender)
      return window ? workspaceWindowRegistry.getPathForWindow(window) : null
    },
    getSessionOwner: (providerId, sessionId) =>
      agentSessionSubscriptions.get(agentSessionKey(providerId, sessionId))?.sender,
    getSessionSenders: () =>
      [...agentSessionSubscriptions.values()].map((subscription) => subscription.sender),
    trackAgentSession,
    requireAgentSessionOwner,
    resolveAgentWorkspaceContext,
  })

  handle(desktopApiIpcChannels.appGetVersions, async () => {
    return await services.appInfoService.getVersions()
  })

  handle(desktopApiIpcChannels.appGetEnvironmentDoctor, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const workspacePath = window ? workspaceWindowRegistry.getPathForWindow(window) : null
    const discoveredProject = workspacePath
      ? await services.eccRuntimeService.discoverProject(workspacePath)
      : null
    return await services.environmentDoctorService.run(
      discoveredProject?.projectRoot ?? workspacePath,
    )
  })

  handle(desktopApiIpcChannels.appGetQuickStartRoot, async () => {
    if (!services.agentQuickRunRoot)
      throw new Error('Quick Start storage is unavailable.')
    await mkdir(services.agentQuickRunRoot, { recursive: true })
    return services.agentQuickRunRoot
  })

  handle(desktopApiIpcChannels.appGetQuickStartResources, async () => {
    if (!services.quickStartResourceService) {
      throw new Error('Quick Start resources are unavailable.')
    }
    return services.quickStartResourceService.getResources()
  })

  const quickStartStorage = new QuickStartProjectStorage(services.agentQuickRunRoot)
  handle(
    desktopApiIpcChannels.appPrepareQuickStartProject,
    (_event, name, attemptToken) =>
      quickStartStorage.prepareQuickStartProject(name, attemptToken),
  )
  handle(
    desktopApiIpcChannels.appFinalizeQuickStartProject,
    async (_event, projectRoot, attemptToken) => {
      if (
        !(await quickStartStorage.settleQuickStartProject(
          projectRoot,
          attemptToken,
          'finalize',
        ))
      ) {
        throw new Error('Quick Start project ownership could not be verified.')
      }
    },
  )
  handle(
    desktopApiIpcChannels.appCleanupQuickStartProject,
    (_event, projectRoot, attemptToken) =>
      quickStartStorage.settleQuickStartProject(projectRoot, attemptToken, 'cleanup'),
  )

  handle(desktopApiIpcChannels.windowMinimize, (event) => {
    minimizeWindow(getEventWindow(event))
  })

  handle(desktopApiIpcChannels.windowToggleMaximize, (event) => {
    toggleMaximizeWindow(getEventWindow(event))
  })

  handle(desktopApiIpcChannels.windowClose, (event) => {
    closeWindow(getEventWindow(event))
  })

  handle(desktopApiIpcChannels.windowSetTitle, (event, title) => {
    setWindowTitle(getEventWindow(event), title as string)
  })

  handle(desktopApiIpcChannels.windowIsMaximized, (event) => {
    return isWindowMaximized(getEventWindow(event))
  })

  handle(desktopApiIpcChannels.windowSetZoomFactor, (event, factor) => {
    const value = Number(factor)
    if (!Number.isFinite(value) || value < 0.8 || value > 1.4) {
      throw new Error('Zoom factor must be between 0.8 and 1.4')
    }
    getEventWindow(event).webContents.setZoomFactor(value)
  })

  handle(desktopApiIpcChannels.windowCreate, async (_event, options) => {
    if (!services.createWindow) {
      throw new Error('Window creation is not available')
    }
    const initialRoute =
      typeof options === 'object' &&
      options !== null &&
      'initialRoute' in options &&
      typeof options.initialRoute === 'string'
        ? options.initialRoute
        : '/'
    await services.createWindow({ initialRoute })
  })

  handle(desktopApiIpcChannels.workspaceOpenOrFocus, async (event, path) => {
    return await enqueueOpenOrFocus(async (): Promise<WorkspaceOpenOrFocusResult> => {
      if (typeof path !== 'string') {
        throw new Error('Workspace path must be a string')
      }
      const caller = BrowserWindow.fromWebContents(event.sender)
      const existing = workspaceWindowRegistry.findWindow(path)
      if (existing) {
        // Same window already owns the path (e.g. renderer reload): idempotent proceed.
        if (caller && existing === (caller as WorkspaceWindowLike)) {
          return { action: 'proceed' }
        }
        workspaceWindowRegistry.focusWindow(existing)
        return { action: 'focused' }
      }
      if (!caller) {
        throw new Error('Caller window is not available')
      }
      const previousPath = workspaceWindowRegistry.getPathForWindow(
        caller as WorkspaceWindowLike,
      )
      // Claim the path immediately so a concurrent open in another window focuses us.
      const claimed = workspaceWindowRegistry.register(
        path,
        caller as WorkspaceWindowLike,
      )
      if (previousPath && previousPath !== claimed) {
        return { action: 'proceed', previousPath }
      }
      return { action: 'proceed' }
    })
  })

  handle(desktopApiIpcChannels.workspacePrepareFlowAgentRerun, async (event, request) => {
    requireBackendMutationAllowed(event)
    const token = readWorkspaceRerunToken(request)
    const pending = pendingWorkspaceReruns.get(token)
    if (!pending || pending.sender !== event.sender) {
      throw new Error('Workspace rerun authorization is invalid.')
    }
    const caller = BrowserWindow.fromWebContents(event.sender)
    if (!caller) throw new Error('Caller window is not available')
    const sourceWorkspace = workspaceWindowRegistry.getPathForWindow(
      caller as WorkspaceWindowLike,
    )
    if (
      !sourceWorkspace ||
      normalizeWorkspacePath(sourceWorkspace) !==
        normalizeWorkspacePath(pending.contract.source_workspace)
    ) {
      throw new Error('Workspace rerun source is not bound to this window.')
    }
    requireOptimizationParentDirectoryAllowed(event, sourceWorkspace)
    pendingWorkspaceReruns.delete(token)
    const prepared = await prepareWorkspaceRerun(pending.contract, async (request) => {
      const workspaceHandle = workspaceHandleForSender(event.sender, sourceWorkspace)
      if (!workspaceHandle)
        throw new Error('Workspace rerun source is not active in this window.')
      const target = request.targetDirectory
      if (
        backendWorkspaceOpenClaims.has(target) ||
        workspaceOwnedByAnotherSender(event.sender, target)
      ) {
        throw new Error('Workspace Runtime Session is owned by another window.')
      }
      backendWorkspaceOpenClaims.set(target, event.sender)
      try {
        const result = await services.eccRuntimeService.deriveWorkspace({
          ...request,
          workspaceHandle,
          commandId: randomUUID(),
        })
        if (result.directory !== target || result.workspaceHandle === workspaceHandle) {
          throw new Error('Workspace rerun target mismatch.')
        }
        trackWorkspaceHandle(event.sender, result.workspaceHandle, target)
        return result
      } finally {
        backendWorkspaceOpenClaims.delete(target)
      }
    })
    const executionToken = randomUUID()
    pendingWorkspaceRerunExecutions.set(executionToken, { ...pending, prepared })
    return { directory: prepared.directory, executionToken }
  })

  handle(desktopApiIpcChannels.workspaceExecuteFlowAgentRerun, async (event, request) => {
    requireBackendMutationAllowed(event)
    const token = readWorkspaceRerunToken(request)
    const pending = pendingWorkspaceRerunExecutions.get(token)
    if (!pending || pending.sender !== event.sender) {
      throw new Error('Workspace rerun execution authorization is invalid.')
    }
    const caller = BrowserWindow.fromWebContents(event.sender)
    if (!caller) throw new Error('Caller window is not available')
    const targetWorkspace = workspaceWindowRegistry.getPathForWindow(
      caller as WorkspaceWindowLike,
    )
    if (
      !targetWorkspace ||
      normalizeWorkspacePath(targetWorkspace) !==
        normalizeWorkspacePath(pending.contract.target_workspace)
    ) {
      throw new Error('Workspace rerun target is not bound to this window.')
    }
    pendingWorkspaceRerunExecutions.delete(token)
    let workspaceHandle =
      workspaceHandleForSender(event.sender, targetWorkspace) ||
      workspaceHandleForSender(event.sender, pending.contract.target_workspace)
    if (!workspaceHandle) {
      // openProject may have bound the window while ECC returned a different
      // canonical directory than the contract path; open/track under both.
      const opened = await services.eccRuntimeService.openWorkspace({
        directory: targetWorkspace,
      })
      const openedHandle = workspaceHandleFromResult(opened)
      const openedDirectory = workspaceDirectoryFromResult(opened)
      if (!openedHandle) {
        throw new Error('Workspace rerun target is not active in this window.')
      }
      trackWorkspaceHandle(event.sender, openedHandle, targetWorkspace)
      trackWorkspaceHandle(event.sender, openedHandle, pending.contract.target_workspace)
      if (openedDirectory) {
        trackWorkspaceHandle(event.sender, openedHandle, openedDirectory)
      }
      workspaceHandle = openedHandle
    }
    const runtimeSnapshot = await services.eccRuntimeService.workspaceSnapshot({
      workspaceHandle,
    })
    const snapshot =
      isRecord(runtimeSnapshot) && isRecord(runtimeSnapshot.engineeringSnapshot)
        ? runtimeSnapshot.engineeringSnapshot
        : undefined
    if (
      snapshot?.workspaceId !== pending.contract.rerun_id ||
      snapshot.workspaceRevision !== 1 ||
      snapshot.cause !== 'workspace.derived'
    ) {
      throw new Error('Workspace rerun target changed after preparation.')
    }
    const workspaceRevision = snapshot.workspaceRevision
    await executeChipViewerProtectedRun(
      services.chipViewerService,
      {
        workspacePath: targetWorkspace,
        workspaceHandle,
        step:
          pending.contract.execution_scope === 'full_flow'
            ? undefined
            : pending.contract.target_step,
      },
      () =>
        executeWorkspaceRerun(
          pending.contract,
          services.eccRuntimeService,
          workspaceHandle,
          workspaceRevision,
          pending.prepared,
        ),
    )
  })

  handle(desktopApiIpcChannels.workspaceBindWindow, async (event, path) => {
    if (typeof path !== 'string') {
      throw new Error('Workspace path must be a string')
    }
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) {
      throw new Error('Caller window is not available')
    }
    const existing = workspaceWindowRegistry.findWindow(path)
    if (existing && existing !== (window as WorkspaceWindowLike)) {
      workspaceWindowRegistry.focusWindow(existing)
      throw new Error('Workspace is already open in another window')
    }
    return workspaceWindowRegistry.register(path, window as WorkspaceWindowLike)
  })

  handle(desktopApiIpcChannels.workspaceUnbindWindow, async (event, path) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (typeof path === 'string' && path.trim()) {
      const owner = workspaceWindowRegistry.findWindow(path)
      if (owner && window && owner !== (window as WorkspaceWindowLike)) {
        return
      }
      workspaceWindowRegistry.unregisterByPath(path)
      return
    }
    if (window) {
      workspaceWindowRegistry.unregisterByWindow(window as WorkspaceWindowLike)
    }
  })

  handle(desktopApiIpcChannels.workspaceGetBoundPath, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    return workspaceWindowRegistry.getPathForWindow(window as WorkspaceWindowLike)
  })

  handle(desktopApiIpcChannels.menuSetActionEnabled, (event, action, enabled) => {
    setMenuActionEnabled(
      action as DesktopMenuEventId,
      enabled as boolean,
      event.sender.id,
    )
  })

  handle(desktopApiIpcChannels.settingsGet, async (_event, key) => {
    return await services.settingsStore.get(assertRendererSettingKeyAllowed(key))
  })

  handle(desktopApiIpcChannels.settingsSet, async (_event, key, value) => {
    await services.settingsStore.set(
      assertRendererSettingKeyAllowed(key),
      value as DesktopSettingsValue,
    )
  })

  handle(desktopApiIpcChannels.settingsDelete, async (_event, key) => {
    await services.settingsStore.delete(assertRendererSettingKeyAllowed(key))
  })

  const studioStorage = new StudioStorageService({
    resourceRoots: services.resourceManagerService.getStorageRoots?.(),
    requireProjectManifest: true,
    openPath: (path) => shell.openPath(path),
    showItemInFolder: (path) => shell.showItemInFolder(path),
  })
  handle(desktopApiIpcChannels.studioStorageInspect, (event, projectRoots) =>
    studioStorage.inspect(projectRoots, event.sender),
  )
  handle(desktopApiIpcChannels.studioStorageOpenInFolder, (event, path) =>
    studioStorage.openInFolder(path, event.sender),
  )

  const studioSources = new StudioSourcesService(true)
  handle(desktopApiIpcChannels.studioSourcesListFiles, (_event, root) =>
    studioSources.listFiles(root),
  )
  handle(desktopApiIpcChannels.studioSourcesReadFile, (_event, root, path) =>
    studioSources.readFile(root, path),
  )
  handle(desktopApiIpcChannels.studioSourcesScaffoldTemplate, (event, request) => {
    requireBackendMutationAllowed(event)
    if (!isRecord(request)) throw new Error('Invalid design template scaffold request')
    return studioSources.scaffoldTemplate(request.targetDir, request.templateId)
  })
  handle(
    desktopApiIpcChannels.studioSourcesWriteFile,
    (event, root, path, content, expectedMtimeMs) => {
      requireBackendMutationAllowed(event)
      return studioSources.writeFile(root, path, content, expectedMtimeMs)
    },
  )
  handle(desktopApiIpcChannels.studioSourcesSearchFiles, (_event, root, query) =>
    studioSources.searchFiles(root, query),
  )
  handle(desktopApiIpcChannels.studioSourcesReadWorkspaceStepLog, (_event, request) =>
    studioSources.readWorkspaceStepLog(request),
  )
  handle(desktopApiIpcChannels.studioSourcesDiffWorkspace, (_event, root, path) =>
    studioSources.diffWorkspace(root, path),
  )

  async function requireStudioProject(projectRoot: unknown): Promise<string> {
    const root = await studioMetaService.resolveProjectDirectory(projectRoot)
    if (!(await services.projectManagementReadService?.readManifest(root))) {
      throw new Error('Studio metadata requires an existing project')
    }
    return root
  }

  handle(
    desktopApiIpcChannels.studioMetaRead,
    async (_event, root) =>
      await studioMetaService.read(await requireStudioProject(root)),
  )
  handle(desktopApiIpcChannels.studioMetaUpdate, async (event, root, patch) => {
    requireBackendMutationAllowed(event)
    return await studioMetaService.update(await requireStudioProject(root), patch)
  })

  handle(desktopApiIpcChannels.projectManifestMutate, async (event, request) => {
    if (!isRecord(request))
      throw new Error('Project manifest mutation request must be an object')
    if (typeof request.projectRoot !== 'string') {
      throw new Error('Project manifest mutation projectRoot must be a string')
    }
    if (!isRecord(request.mutation) || typeof request.mutation.type !== 'string') {
      throw new Error('Project manifest mutation must include a type')
    }
    let acceptedCreationRegistration = false
    const mutationInput = isRecord(request.mutation.input) ? request.mutation.input : {}
    if (
      request.mutation.type === 'delete-workspace' ||
      request.mutation.type === 'archive-workspace' ||
      request.mutation.type === 'record-replacement-backup'
    ) {
      requireOptimizationWindowWorkspaceAllowed(event)
    }
    const mutationBlocked =
      services.shutdownCoordinator?.isMutationBlocked(event.sender.id) ?? false
    if (mutationBlocked && request.mutation.type === 'register-workspace') {
      acceptedCreationRegistration =
        (await services.workspaceCreationJournal?.allowsRegistration(
          event.sender.id,
          request.projectRoot,
          String(mutationInput.workspacePath ?? ''),
        )) ?? false
    } else if (mutationBlocked && request.mutation.type === 'record-replacement-backup') {
      const replacement = services.workspaceService.getProjectDirectoryReplacement(
        String(mutationInput.replacementId ?? ''),
      )
      acceptedCreationRegistration =
        (await services.workspaceCreationJournal?.allowsRegistration(
          event.sender.id,
          request.projectRoot,
          replacement.targetPath,
        )) ?? false
    }
    if (mutationBlocked && !acceptedCreationRegistration) {
      requireBackendMutationAllowed(event)
    }
    const manifestRequest = request as unknown as ProjectManifestMutationRequest
    const result =
      manifestRequest.mutation.type === 'create'
        ? await quickStartStorage.withProjectCreation(
            manifestRequest.projectRoot,
            (initialize) =>
              initialize
                ? services.projectManifestService.mutate(manifestRequest, initialize)
                : services.projectManifestService.mutate(manifestRequest),
            {
              name: manifestRequest.mutation.name,
              designName: manifestRequest.mutation.designName,
            },
          )
        : await services.projectManifestService.mutate(manifestRequest)
    invalidateBackendWorkspaceForSender(event.sender)
    services.backendProjectComparisonService.invalidateProject(request.projectRoot)
    return result
  })

  handle(
    desktopApiIpcChannels.backendProjectComparisonSelectProject,
    async (event, request) => {
      if (!isRecord(request) || typeof request.projectRootLocator !== 'string') {
        throw new Error('Backend project comparison selection is invalid.')
      }
      let projectRoot: string | undefined
      try {
        try {
          await services.workspaceService.getProjectRoot()
        } catch (error) {
          if (!isNodeErrorWithCode(error, 'PROJECT_ROOT_NOT_REGISTERED')) {
            throw error
          }
          projectRoot = await services.workspaceService.registerProjectRoot(
            request.projectRootLocator,
          )
        }
        if (!projectRoot) {
          try {
            projectRoot = await services.workspaceService.registerProjectReadRoot(
              request.projectRootLocator,
            )
          } catch {
            // Project Management browses projects independently of the active
            // workspace, so fall back to a dedicated read scope when the
            // selected project does not declare the active workspace.
            projectRoot =
              await services.workspaceService.registerProjectManagementReadRoot(
                request.projectRootLocator,
              )
          }
        }
      } catch (error) {
        // Neither read scope grant succeeded (for example the project manifest
        // is invalid); surface that as a selection result instead of an IPC
        // failure.
        return {
          ok: false,
          code: 'invalid-project',
          detail: error instanceof Error ? error.message : String(error),
        }
      }
      return await services.backendProjectComparisonService.selectProject(
        event.sender.id,
        {
          projectRootLocator: projectRoot,
        },
      )
    },
  )

  handle(
    desktopApiIpcChannels.backendProjectComparisonCloseProject,
    async (event, request) => {
      if (!isRecord(request) || typeof request.projectComparisonContextId !== 'string') {
        throw new Error('Backend project comparison close request is invalid.')
      }
      await services.backendProjectComparisonService.closeProject(
        event.sender.id,
        request.projectComparisonContextId,
      )
    },
  )

  handle(
    desktopApiIpcChannels.backendProjectComparisonGetComparison,
    async (event, request) => {
      if (!isRecord(request) || typeof request.projectComparisonContextId !== 'string') {
        throw new Error('Backend project comparison query is invalid.')
      }
      return await services.backendProjectComparisonService.getComparison(
        event.sender.id,
        request.projectComparisonContextId,
      )
    },
  )

  handle(
    desktopApiIpcChannels.backendProjectComparisonGetExecutionSnapshot,
    async (event, request) => {
      if (!isRecord(request) || typeof request.projectComparisonContextId !== 'string') {
        throw new Error('Backend project execution query is invalid.')
      }
      return await services.backendProjectComparisonService.getExecutionSnapshot(
        event.sender.id,
        request.projectComparisonContextId,
      )
    },
  )

  handle(
    desktopApiIpcChannels.backendProjectComparisonGetStepFindings,
    async (event, request) => {
      if (
        !isRecord(request) ||
        typeof request.projectComparisonContextId !== 'string' ||
        typeof request.projectWorkspaceId !== 'string' ||
        typeof request.step !== 'string'
      ) {
        throw new Error('Backend project Findings query is invalid.')
      }
      return await services.backendProjectComparisonService.getStepFindings(
        event.sender.id,
        {
          projectComparisonContextId: request.projectComparisonContextId,
          projectWorkspaceId: request.projectWorkspaceId,
          step: request.step,
        },
      )
    },
  )

  handle(
    desktopApiIpcChannels.backendProjectComparisonRefreshComparison,
    async (event, request) => {
      if (!isRecord(request) || typeof request.projectComparisonContextId !== 'string') {
        throw new Error('Backend project comparison refresh is invalid.')
      }
      return await services.backendProjectComparisonService.refreshComparison(
        event.sender.id,
        request.projectComparisonContextId,
      )
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementDiscoverProject,
    async (_event, directory) => {
      if (!services.projectManagementReadService) {
        throw new Error('Project management reads are unavailable.')
      }
      if (typeof directory !== 'string') {
        throw new Error('Project management directory must be a string.')
      }
      let authorizedDirectory: string
      try {
        authorizedDirectory =
          await services.workspaceService.requestProjectPathAccess(directory)
      } catch (error) {
        // Discovery is a probe: a path outside the granted scope (or one probed
        // before any project root is registered) simply has no visible project.
        if (
          isNodeErrorWithCode(error, 'PROJECT_PATH_ACCESS_DENIED') ||
          isNodeErrorWithCode(error, 'PROJECT_ROOT_NOT_REGISTERED')
        ) {
          return null
        }
        throw error
      }
      try {
        return await services.projectManagementReadService.discoverProject(
          authorizedDirectory,
        )
      } catch (error) {
        // A probe target that does not exist yet (for example a workspace whose
        // directory is still being created) has no visible project either.
        if (
          isNodeErrorWithCode(error, 'ENOENT') ||
          isNodeErrorWithCode(error, 'ENOTDIR')
        ) {
          return null
        }
        throw error
      }
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementReadManifest,
    async (_event, projectRoot) => {
      if (!services.projectManagementReadService) {
        throw new Error('Project management reads are unavailable.')
      }
      if (typeof projectRoot !== 'string') {
        throw new Error('Project management projectRoot must be a string.')
      }
      return await services.projectManagementReadService.readManifest(projectRoot)
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementWatchWorkspaceFlows,
    async (event, request) => {
      if (!services.projectWorkspaceFlowService)
        throw new Error('Workspace Flow reads are unavailable.')
      return await services.projectWorkspaceFlowService.watch(
        event.sender.id,
        request as import('@ecos-studio/shared').ProjectWorkspaceFlowsRequest,
      )
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementReadFrontendWorkspaceTexts,
    async (_event, request) => {
      if (!services.projectManagementReadService?.readFrontendWorkspaceTexts) {
        throw new Error('Project management reads are unavailable.')
      }
      if (
        !isRecord(request) ||
        typeof request.projectRoot !== 'string' ||
        typeof request.workspacePath !== 'string' ||
        !Array.isArray(request.paths) ||
        request.paths.some((path) => typeof path !== 'string')
      )
        throw new Error('Frontend workspace report request is invalid.')
      return await services.projectManagementReadService.readFrontendWorkspaceTexts(
        request as unknown as import('@ecos-studio/shared').DesktopFrontendWorkspaceTextsRequest,
      )
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementListEntries,
    async (_event, projectRoot) => {
      if (!services.projectManagementReadService) {
        throw new Error('Project management reads are unavailable.')
      }
      if (typeof projectRoot !== 'string') {
        throw new Error('Project management projectRoot must be a string.')
      }
      return await services.projectManagementReadService.listProjectEntries(projectRoot)
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementReadWorkspaceStepConfiguration,
    async (_event, request) => {
      if (!services.projectManagementReadService) {
        throw new Error('Project management reads are unavailable.')
      }
      if (
        !isRecord(request) ||
        typeof request.projectRoot !== 'string' ||
        typeof request.workspacePath !== 'string' ||
        typeof request.step !== 'string'
      ) {
        throw new Error('Project management Step Configuration request is invalid.')
      }
      const manifestPath = await services.workspaceService.requestProjectPathAccess(
        join(request.projectRoot, 'project.json'),
      )
      return await services.projectManagementReadService.readWorkspaceStepConfiguration({
        ...(request as unknown as DesktopProjectManagementWorkspaceStepConfigurationRequest),
        projectRoot: dirname(manifestPath),
      })
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementImportWorkspace,
    async (event, projectRoot) => {
      if (!services.projectWorkspaceImportService) {
        return {
          status: 'failed',
          code: 'project_invalid',
          message: 'Project workspace import is unavailable.',
        }
      }
      if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
        return {
          status: 'failed',
          code: 'project_invalid',
          message: 'Project workspace import requires a project root.',
        }
      }
      requireBackendMutationAllowed(event)
      const workspacePath = await pickDirectory(event, {
        title: 'Select Workspace Folder',
      })
      if (!workspacePath) return { status: 'cancelled' }
      try {
        const result = await services.projectWorkspaceImportService.importWorkspace(
          projectRoot,
          workspacePath,
        )
        invalidateBackendWorkspaceForSender(event.sender)
        services.backendProjectComparisonService.invalidateProject(projectRoot)
        return result
      } catch (error) {
        return projectWorkspaceImportFailure(error)
      }
    },
  )

  handle(desktopApiIpcChannels.previewWorkspaceRepair, (_event, input) =>
    services.workspaceDiagnostics.previewWorkspaceRepair(repairInput(input)),
  )
  handle(desktopApiIpcChannels.applyWorkspaceRepair, async (event, input) => {
    requireBackendMutationAllowed(event)
    const request = repairInput(input)
    const result = await services.workspaceDiagnostics.applyWorkspaceRepair(request)
    if (
      result.availability === 'available' &&
      ['applied', 'already_applied'].includes(result.status)
    ) {
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateProject(request.projectPath)
    }
    return result
  })
  handle(desktopApiIpcChannels.exportDiagnosticBundle, (_event, input) =>
    services.workspaceDiagnostics.exportDiagnosticBundle(diagnosticInput(input)),
  )
  handle(desktopApiIpcChannels.checkWorkspaceReadiness, (_event, input) => {
    if (
      !isRecord(input) ||
      typeof input.projectPath !== 'string' ||
      typeof input.workspacePath !== 'string' ||
      (input.workspaceId !== undefined && typeof input.workspaceId !== 'string') ||
      (input.mode !== undefined && input.mode !== 'fast' && input.mode !== 'deep')
    )
      throw new Error('Invalid workspace check request.')
    return services.workspaceDiagnostics.checkWorkspaceReadiness({
      projectPath: input.projectPath,
      workspacePath: input.workspacePath,
      workspaceId: input.workspaceId,
      mode: input.mode,
    })
  })
  handle(desktopApiIpcChannels.inspectProjectDoctor, (_event, input) => {
    if (!isRecord(input) || typeof input.projectPath !== 'string')
      throw new Error('Invalid project doctor request.')
    return services.workspaceDiagnostics.inspectProjectDoctor({
      projectPath: input.projectPath,
    })
  })
  handle(desktopApiIpcChannels.repairProjectDoctor, async (event, input) => {
    if (
      !isRecord(input) ||
      typeof input.projectPath !== 'string' ||
      (input.action !== 'fix' && input.action !== 'reconcile')
    )
      throw new Error('Invalid project repair request.')
    requireBackendMutationAllowed(event)
    const result = await services.workspaceDiagnostics.repairProjectDoctor({
      projectPath: input.projectPath,
      action: input.action,
    })
    invalidateBackendWorkspaceForSender(event.sender)
    services.backendProjectComparisonService.invalidateProject(input.projectPath)
    return result
  })

  handle(
    desktopApiIpcChannels.projectManagementCheckConsistency,
    async (_event, projectRoot) => {
      if (!services.projectDoctorService) {
        throw new Error('Project consistency checks are unavailable.')
      }
      if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
        throw new Error('Project consistency check requires a project root.')
      }
      return await services.projectDoctorService.check(projectRoot)
    },
  )

  handle(
    desktopApiIpcChannels.projectManagementRepairConsistency,
    async (event, projectRoot) => {
      if (!services.projectDoctorService) {
        throw new Error('Project consistency repairs are unavailable.')
      }
      if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
        throw new Error('Project consistency repair requires a project root.')
      }
      // Repair is an explicit, visible mutation of project.json.
      requireBackendMutationAllowed(event)
      const result = await services.projectDoctorService.repair(projectRoot)
      if (result.status === 'fixed' || result.status === 'failed') {
        invalidateBackendWorkspaceForSender(event.sender)
        services.backendProjectComparisonService.invalidateProject(
          result.projectRoot ?? projectRoot,
        )
      }
      return result
    },
  )

  handle(desktopApiIpcChannels.dialogPickDirectory, async (event, options) => {
    return await pickDirectory(
      event,
      options as DesktopDirectoryDialogOptions | undefined,
    )
  })

  handle(desktopApiIpcChannels.dialogPickFiles, async (event, options) => {
    return await pickFiles(event, options as DesktopFileDialogOptions | undefined)
  })

  handle(desktopApiIpcChannels.dialogPickRtlSources, async (event, options) => {
    return await pickRtlSources(
      event,
      options as DesktopRtlSourceDialogOptions | undefined,
    )
  })

  handle(desktopApiIpcChannels.dialogSaveFile, async (event, options) => {
    return await saveFile(event, options as DesktopSaveFileDialogOptions | undefined)
  })

  handle(desktopApiIpcChannels.workspaceIsProjectDirectory, async (_event, path) => {
    return await services.workspaceService.isProjectDirectory(path as string)
  })

  handle(desktopApiIpcChannels.workspaceRegisterProjectRoot, async (_event, path) => {
    const projectRoot = await services.workspaceService.registerProjectRoot(
      path as string,
    )
    if (typeof _event.sender.id === 'number') {
      services.backendWorkspaceService.clearWindow(_event.sender.id)
    }
    const pendingRoots =
      (await services.workspaceService.listPendingExternalReadRoots?.()) ?? []
    if (pendingRoots.length === 0) return projectRoot

    const visibleRoots = pendingRoots.slice(0, 8)
    const hiddenCount = pendingRoots.length - visibleRoots.length
    const detail = [
      'This frontend workspace references files outside its project directory:',
      '',
      ...visibleRoots.map((root) => `- ${root}`),
      ...(hiddenCount > 0 ? [`- ...and ${hiddenCount} more`] : []),
      '',
      'Allow read-only access to these locations?',
    ].join('\n')
    const result = await dialog.showMessageBox(getEventWindow(_event), {
      type: 'warning',
      title: 'External Frontend Sources',
      message: 'Allow this workspace to read external source locations?',
      detail,
      buttons: ['Not Now', 'Allow Access'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (result.response === 1) {
      try {
        await services.workspaceService.approvePendingExternalReadRoots?.(
          projectRoot,
          pendingRoots,
        )
      } catch (error) {
        electronLogger.warn(
          '[workspace] Failed to persist external source approval: %s',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    return projectRoot
  })

  handle(desktopApiIpcChannels.workspaceRegisterProjectReadRoot, async (_event, path) => {
    return await services.workspaceService.registerProjectReadRoot(path as string)
  })

  handle(desktopApiIpcChannels.workspaceClearProjectRoot, async (event) => {
    const sender = event.sender
    await services.workspaceService.clearProjectRoot()
    if (typeof sender.id === 'number') {
      services.backendWorkspaceService.clearWindow(sender.id)
    }
  })

  handle(
    desktopApiIpcChannels.workspaceRequestProjectPathAccess,
    async (_event, path) => {
      return await services.workspaceService.requestProjectPathAccess(path as string)
    },
  )

  handle(desktopApiIpcChannels.workspaceAuthorizeWaveform, async (_event, path) => {
    return await services.surferProtocolService.authorizeWaveform(path as string)
  })

  handle(desktopApiIpcChannels.workspaceOpenWaveformExternal, async (_event, path) => {
    const canonicalPath = await services.surferProtocolService.resolveWaveformPath(
      path as string,
    )
    const error = await shell.openPath(canonicalPath)
    if (error) throw new Error(`Unable to open waveform: ${error}`)
  })

  handle(desktopApiIpcChannels.workspaceReadProjectTextFile, async (_event, path) => {
    return await services.workspaceService.readProjectTextFile(path as string)
  })

  handle(
    desktopApiIpcChannels.workspaceReadOptionalProjectTextFile,
    async (_event, path) => {
      return await services.workspaceService.readOptionalProjectTextFile(path as string)
    },
  )

  handle(
    desktopApiIpcChannels.workspaceReadProjectTextFileTail,
    async (_event, path, maxChars) => {
      return await services.workspaceService.readProjectTextFileTail(
        path as string,
        maxChars as number,
      )
    },
  )

  handle(
    desktopApiIpcChannels.workspaceReadOptionalProjectTextFileTail,
    async (_event, path, maxChars) => {
      return await services.workspaceService.readOptionalProjectTextFileTail(
        path as string,
        maxChars as number,
      )
    },
  )

  handle(
    desktopApiIpcChannels.workspaceReadOptionalProjectTextFileChunk,
    async (_event, path, fromOffsetBytes, maxBytes) => {
      return await services.workspaceService.readOptionalProjectTextFileChunk(
        path as string,
        fromOffsetBytes as number,
        maxBytes as number,
      )
    },
  )

  handle(desktopApiIpcChannels.workspaceReadProjectBinaryFile, async (_event, path) => {
    return await services.workspaceService.readProjectBinaryFile(path as string)
  })

  handle(
    desktopApiIpcChannels.workspaceWriteProjectTextFile,
    async (event, path, content) => {
      requireBackendMutationAllowed(event)
      await services.workspaceService.writeProjectTextFile(
        path as string,
        content as string,
      )
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(path as string)
    },
  )

  handle(
    desktopApiIpcChannels.workspaceImportMacroLocationFile,
    async (event, sourcePath) => {
      requireBackendMutationAllowed(event)
      await services.workspaceService.importMacroLocationFile(sourcePath as string)
      const workspaceRoot = await services.workspaceService.getProjectRoot()
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(workspaceRoot)
    },
  )

  handle(desktopApiIpcChannels.workspaceListProjectDirectory, async (_event, path) => {
    return await services.workspaceService.listProjectDirectory(path as string)
  })

  handle(desktopApiIpcChannels.workspacePathExists, async (_event, path) => {
    if (typeof path !== 'string') {
      throw new Error('Workspace path must be a string')
    }
    return await services.workspaceService.pathExists(path)
  })

  handle(
    desktopApiIpcChannels.workspaceDiscardFailedWorkspaceCreate,
    async (event, path) => {
      requireBackendMutationAllowed(event)
      if (typeof path !== 'string') {
        throw new Error('Workspace path must be a string')
      }
      return await services.workspaceService.discardFailedWorkspaceCreate(path)
    },
  )

  handle(
    desktopApiIpcChannels.workspaceDeleteEngineeringSnapshot,
    async (event, path) => {
      requireBackendMutationAllowed(event)
      if (typeof path !== 'string') {
        throw new Error('Workspace path must be a string')
      }
      const deleted = await services.workspaceService.deleteEngineeringSnapshot(path)
      if (deleted) {
        invalidateBackendWorkspaceForSender(event.sender)
        services.backendProjectComparisonService.invalidateWorkspace(path)
      }
      return deleted
    },
  )

  handle(
    desktopApiIpcChannels.workspacePrepareProjectDirectoryReplacement,
    async (event, path) => {
      requireBackendMutationAllowed(event)
      return await services.workspaceService.prepareProjectDirectoryReplacement(
        (() => {
          if (typeof path !== 'string') throw new Error('Workspace path must be a string')
          requireOptimizationParentDirectoryAllowed(event, path)
          return path
        })(),
      )
    },
  )

  handle(
    desktopApiIpcChannels.workspaceRestoreProjectDirectoryReplacement,
    async (event, replacementId) => {
      if (typeof replacementId !== 'string') {
        throw new Error('Workspace replacement id must be a string')
      }
      const replacement =
        services.workspaceService.getProjectDirectoryReplacement(replacementId)
      requireOptimizationParentDirectoryAllowed(event, replacement.targetPath)
      await requireCreationCleanupAllowed(
        event,
        replacement.projectRoot,
        replacement.targetPath,
      )
      await services.workspaceService.restoreProjectDirectoryReplacement(replacementId)
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(replacement.targetPath)
    },
  )

  handle(
    desktopApiIpcChannels.workspaceFinalizeProjectDirectoryReplacement,
    async (event, replacementId) => {
      if (typeof replacementId !== 'string') {
        throw new Error('Workspace replacement id must be a string')
      }
      const replacement =
        services.workspaceService.getProjectDirectoryReplacement(replacementId)
      requireOptimizationParentDirectoryAllowed(event, replacement.targetPath)
      await requireCreationCleanupAllowed(
        event,
        replacement.projectRoot,
        replacement.targetPath,
      )
      await services.workspaceService.finalizeProjectDirectoryReplacement(replacementId)
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(replacement.targetPath)
    },
  )

  handle(
    desktopApiIpcChannels.workspaceRetainProjectDirectoryReplacement,
    async (event, replacementId) => {
      if (typeof replacementId !== 'string') {
        throw new Error('Workspace replacement id must be a string')
      }
      const replacement =
        services.workspaceService.getProjectDirectoryReplacement(replacementId)
      await requireCreationCleanupAllowed(
        event,
        replacement.projectRoot,
        replacement.targetPath,
      )
      await services.workspaceService.retainProjectDirectoryReplacement(replacementId)
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(replacement.targetPath)
    },
  )

  handle(desktopApiIpcChannels.workspaceScanPdkDirectory, async (_event, path) => {
    return await services.workspaceService.scanPdkDirectory(path as string)
  })

  handle(desktopApiIpcChannels.workspaceScanRtlDirectory, async (_event, path) => {
    return await services.workspaceService.scanRtlDirectory(path as string)
  })

  handle(desktopApiIpcChannels.workspaceDiscoverHdlModules, async (_event, request) => {
    return await services.workspaceService.discoverHdlModules(
      (request ?? {}) as HdlModuleDiscoveryRequest,
    )
  })

  handle(desktopApiIpcChannels.workspaceListDesignFiles, async () => {
    return await services.workspaceService.listDesignFiles()
  })

  handle(desktopApiIpcChannels.workspaceAddDesignFiles, async (event, sourcePaths) => {
    requireBackendMutationAllowed(event)
    const result = await services.workspaceService.addDesignFiles(sourcePaths as string[])
    const workspaceRoot = await services.workspaceService.getProjectRoot()
    invalidateBackendWorkspaceForSender(event.sender)
    services.backendProjectComparisonService.invalidateWorkspace(workspaceRoot)
    return result
  })

  handle(
    desktopApiIpcChannels.workspaceRemoveDesignFile,
    async (event, filelistEntry) => {
      requireBackendMutationAllowed(event)
      const result = await services.workspaceService.removeDesignFile(
        filelistEntry as string,
      )
      const workspaceRoot = await services.workspaceService.getProjectRoot()
      invalidateBackendWorkspaceForSender(event.sender)
      services.backendProjectComparisonService.invalidateWorkspace(workspaceRoot)
      return result
    },
  )

  handle(desktopApiIpcChannels.chipViewerReplaySettings, async () => {
    return replaySettings(await services.workspaceService.getProjectRoot())
  })

  registerChipViewerCommands(handle, services.chipViewerService, () =>
    services.workspaceService.getProjectRoot(),
  )
  const sendViewerEvent = (
    channel: string,
    event: ChipViewerStateEvent | ChipViewerSelectionEvent | ChipViewerResumeFlowEvent,
  ) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue
      if (
        services.getAuthorizedWorkspaceRoot(window.webContents.id) === event.workspacePath
      )
        window.webContents.send(channel, event)
    }
  }
  services.chipViewerService.onStateChanged = (event) =>
    sendViewerEvent(desktopApiEventChannels.chipViewerStateChanged, event)
  services.chipViewerService.onSelectionChanged = (event) =>
    sendViewerEvent(desktopApiEventChannels.chipViewerSelectionChanged, event)
  services.chipViewerService.onResumeFlow = (event) =>
    sendViewerEvent(desktopApiEventChannels.chipViewerResumeFlow, event)

  async function authorizeGdsWorkspaceRoot(workspacePath: string): Promise<string> {
    if (!workspacePath.trim() || workspacePath.includes('\0')) {
      throw new Error('Invalid GDS Viewer workspace path')
    }
    const activeRoot = await services.workspaceService.getProjectRoot()
    const [canonicalActive, requestedRoot] = await Promise.all([
      realpath(activeRoot).catch(() => resolve(activeRoot)),
      realpath(workspacePath).catch(() => null),
    ])
    if (!requestedRoot || requestedRoot !== canonicalActive) {
      throw new Error('GDS Viewer requires the active workspace')
    }
    return canonicalActive
  }

  function validateGdsStepName(value: unknown): string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      /[/\\]/.test(value) ||
      [...value].some((ch) => ch < ' ' || ch === '\x7f') ||
      value.trim() === '.' ||
      value.trim() === '..'
    ) {
      throw new Error('Invalid GDS Viewer step name')
    }
    return value.trim()
  }

  handle(desktopApiIpcChannels.gdsViewerFindStepGds, async (_event, payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Invalid GDS Viewer request')
    }
    const input = payload as Record<string, unknown>
    if (typeof input.workspacePath !== 'string') {
      throw new Error('Invalid GDS Viewer workspace path')
    }
    const root = await authorizeGdsWorkspaceRoot(input.workspacePath)
    const step = validateGdsStepName(input.step)
    return await findWorkspaceStepGds(root, step)
  })

  handle(desktopApiIpcChannels.gdsViewerOpen, async (_event, payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Invalid GDS Viewer request')
    }
    const input = payload as Record<string, unknown>
    const gdsPath = typeof input.gdsPath === 'string' ? input.gdsPath : undefined
    const workspacePath =
      typeof input.workspacePath === 'string' ? input.workspacePath : undefined
    const step = input.step !== undefined ? validateGdsStepName(input.step) : undefined
    return await openGdsInKlayout(
      { gdsPath, workspacePath, step },
      authorizeGdsWorkspaceRoot,
    )
  })

  handle(desktopApiIpcChannels.workspaceResourcesGetIndex, async () => {
    return await services.workspaceResourceService.getIndex()
  })

  handle(
    desktopApiIpcChannels.backendWorkspaceReadEngineeringAnalysis,
    async (_event, request) => {
      return await services.backendWorkspaceService.readEngineeringAnalysis(request)
    },
  )

  handle(desktopApiIpcChannels.backendWorkspaceGetOverview, async () => {
    return await services.backendWorkspaceService.getOverview()
  })

  handle(desktopApiIpcChannels.backendWorkspaceGetArtifact, async (_event, request) => {
    return await services.backendWorkspaceService.getArtifact(
      request as import('@ecos-studio/shared').BackendWorkspaceArtifactRequest,
    )
  })

  handle(
    desktopApiIpcChannels.backendWorkspaceGetChecklistEvidence,
    async (_event, request) => {
      return await services.backendWorkspaceService.getChecklistEvidence(
        request as import('@ecos-studio/shared').BackendWorkspaceChecklistEvidenceRequest,
      )
    },
  )

  handle(desktopApiIpcChannels.backendWorkspaceGetStepDetail, async (_event, request) => {
    return await services.backendWorkspaceService.getStepDetail(
      request as import('@ecos-studio/shared').BackendWorkspaceStepDetailRequest,
    )
  })

  handle(desktopApiIpcChannels.backendWorkspaceRefreshOverview, async () => {
    return await services.backendWorkspaceService.refreshOverview()
  })

  handle(desktopApiIpcChannels.workspaceResourcesReadFlow, async () => {
    return await services.workspaceResourceService.readFlow()
  })

  handle(desktopApiIpcChannels.workspaceResourcesReadParameters, async () => {
    return await services.workspaceResourceService.readParameters()
  })

  handle(
    desktopApiIpcChannels.workspaceResourcesResolveStepInfo,
    async (_event, request) => {
      return await services.workspaceResourceService.resolveStepInfo(
        request as WorkspaceStepInfoRequest,
      )
    },
  )

  handle(desktopApiIpcChannels.resourcesList, async () => {
    return await services.resourceManagerService.listResources()
  })

  handle(desktopApiIpcChannels.resourcesGet, async (_event, resourceId) => {
    return await services.resourceManagerService.getResource(resourceId as string)
  })

  handle(desktopApiIpcChannels.resourcesReadMpcSpec, async (_event, resourceId) => {
    return await services.resourceManagerService.readMpcSpec(resourceId as string)
  })

  handle(desktopApiIpcChannels.resourcesGetMirrorPreference, () =>
    services.resourceManagerService.getMirrorPreference(),
  )

  handle(desktopApiIpcChannels.resourcesSetMirrorPreference, (_event, mode) => {
    if (!isResourceMirrorMode(mode)) throw new Error('Invalid resource mirror mode')
    return services.resourceManagerService.setMirrorPreference(mode)
  })

  handle(desktopApiIpcChannels.resourcesInstall, async (event, request) => {
    const sender = event.sender
    const listener = (payload: ResourceJob): void => {
      if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return
      if (typeof sender.send === 'function') {
        sender.send(desktopApiEventChannels.resourcesProgress, payload)
      }
    }
    const installRequest = request as ResourceInstallRequest | null
    if (
      !installRequest ||
      typeof installRequest.resourceId !== 'string' ||
      !installRequest.resourceId.trim() ||
      (installRequest.version !== undefined && typeof installRequest.version !== 'string')
    )
      throw new Error('Invalid resource install request')
    const { mirrorMode } = installRequest
    if (mirrorMode !== undefined && !isResourceMirrorMode(mirrorMode)) {
      throw new Error('Invalid resource mirror mode')
    }
    return await services.resourceManagerService.installResource(
      installRequest.resourceId,
      installRequest.version,
      listener,
      ...(mirrorMode === undefined ? [] : [mirrorMode]),
    )
  })

  handle(desktopApiIpcChannels.resourcesUpdate, async (event, resourceId) => {
    const sender = event.sender
    const listener = (payload: ResourceJob): void => {
      if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return
      if (typeof sender.send === 'function') {
        sender.send(desktopApiEventChannels.resourcesProgress, payload)
      }
    }
    return await services.resourceManagerService.updateResource(
      resourceId as string,
      listener,
    )
  })

  handle(desktopApiIpcChannels.resourcesCancel, async (_event, resourceId) => {
    return await services.resourceManagerService.cancelResource(resourceId as string)
  })

  handle(desktopApiIpcChannels.resourcesUninstall, async (_event, resourceId) => {
    return await services.resourceManagerService.uninstallResource(resourceId as string)
  })

  handle(desktopApiIpcChannels.resourcesValidatePdk, async (_event, resourceId) => {
    return await services.resourceManagerService.validatePdk(resourceId as string)
  })

  handle(
    desktopApiIpcChannels.resourcesRemovePdkReference,
    async (_event, resourceId) => {
      return await services.resourceManagerService.removePdkReference(
        resourceId as string,
      )
    },
  )

  handle(desktopApiIpcChannels.resourcesImportPdkPath, async (_event, request) => {
    return await services.resourceManagerService.importPdkPath(
      (request as ResourceImportPdkRequest).path,
    )
  })

  handle(desktopApiIpcChannels.resourcesImportLocalPath, async (_event, request) => {
    const importRequest = request as ResourceImportLocalRequest
    return await services.resourceManagerService.importLocalPath(
      importRequest.resourceId,
      importRequest.path,
    )
  })

  handle(desktopApiIpcChannels.resourcesRefreshRegistry, async () => {
    return await services.resourceManagerService.refreshRegistry()
  })

  handle(desktopApiIpcChannels.resourcesCheckUpdates, async (_event, options) => {
    return await services.resourceManagerService.checkResourceUpdates(
      options as { force?: boolean; refreshRegistry?: boolean } | undefined,
    )
  })

  // Registry listings are served cache-first while a background refresh runs;
  // broadcast a completed refresh so renderers can re-fetch stale listings.
  services.resourceManagerService.onRegistryChanged(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(desktopApiEventChannels.resourcesChanged)
      }
    }
  })

  handle(desktopApiIpcChannels.pdkInventoryList, async () => {
    return await services.pdkInventoryService.listInstallations()
  })
  handle(desktopApiIpcChannels.pdkInventoryImport, async (_event, request) => {
    return await services.pdkInventoryService.importInstallation(
      request as PdkImportRequest,
    )
  })
  handle(desktopApiIpcChannels.pdkInventoryLocate, async (_event, request) => {
    return await services.pdkInventoryService.locateInstallation(
      request as PdkLocateRequest,
    )
  })
  handle(desktopApiIpcChannels.pdkInventoryRemove, async (_event, installationId) => {
    return await services.pdkInventoryService.removeInstallation(
      String(installationId ?? ''),
    )
  })
  handle(desktopApiIpcChannels.pdkInventoryResolveBinding, async (_event, request) => {
    return await services.pdkInventoryService.resolveBinding(
      request as PdkResolveBindingRequest,
    )
  })
  // ecc.toml is a project declaration rather than a backend-workspace
  // artifact, so writes skip backend workspace invalidation.
  handle(desktopApiIpcChannels.projectEccConfigRead, async (_event, projectRoot) => {
    return await services.projectEccConfigService.read(String(projectRoot ?? ''))
  })
  handle(desktopApiIpcChannels.projectEccConfigWrite, async (event, request) => {
    requireBackendMutationAllowed(event)
    return await services.projectEccConfigService.write(
      request as ProjectEccPdkConfigWriteRequest,
    )
  })

  handle(desktopApiIpcChannels.designRuntimeCancel, async (_event, request) => {
    const runtimeRequest = request as DesignRuntimeCancelRequest
    if (requireDesignTool(runtimeRequest.designTool) !== 'frontend') {
      throw new Error('Backend operation cancellation requires a Product Command')
    }
    return await services.frontendRpcRuntimeService.cancelOperationLegacy(
      runtimeRequest.operationId,
    )
  })

  handle(desktopApiIpcChannels.designRuntimeRpcHello, async (_event, request) => {
    if (
      requireDesignTool((request as DesignRuntimeTargetRequest).designTool) !== 'frontend'
    ) {
      throw new Error('Backend runtime negotiation is not supported')
    }
    return await services.frontendRpcRuntimeService.rpcHello()
  })

  handle(desktopApiIpcChannels.workspaceCreationModelGet, async (_event, request) => {
    const [discovery, pdkInstallations] = await Promise.all([
      services.eccRuntimeService.describeWorkspaceSpec(),
      services.pdkInventoryService.listInstallations(),
    ])
    rememberWorkspaceParameterCatalog(discovery)
    return buildWorkspaceCreationModel(
      discovery as Record<string, unknown>,
      pdkInstallations,
      (request as WorkspaceCreationModelRequest | undefined) ?? {},
    )
  })

  handle(desktopApiIpcChannels.workspaceCreationValidate, async (_event, request) =>
    validateWorkspaceCreate(services, request),
  )

  handle(desktopApiIpcChannels.productCommandExecute, async (event, request) => {
    if (
      services.shutdownCoordinator?.isMutationBlocked(event.sender.id) &&
      isShutdownBlockedProductCommand(request)
    ) {
      throw Object.assign(new Error('Shutdown is in progress.'), {
        code: 'SHUTDOWN_IN_PROGRESS',
      })
    }
    const ownerWindowId = typeof event.sender.id === 'number' ? event.sender.id : 0
    return await executeProductCommand(request, {
      workspaceDirectoryForHandle: (workspaceHandle) =>
        workspaceHandleSubscriptions.get(workspaceHandle)?.directories.values().next()
          .value,
      authorizeWorkspaceMutation: (_command, workspaceHandle, workspaceDirectory) => {
        if (
          !services.agentRuntimeService?.isOptimizationParentGuarded?.(workspaceHandle) &&
          !(
            workspaceDirectory &&
            services.agentRuntimeService?.isOptimizationParentDirectoryGuarded?.(
              workspaceDirectory,
            )
          )
        ) {
          return
        }
        throw Object.assign(new Error('Optimization is running in the background.'), {
          code: 'OPTIMIZATION_PARENT_GUARDED',
        })
      },
      adoptOptimizationCandidate: optimizationEpisodeCommands.adoptOptimizationCandidate,
      beginCreate: services.workspaceCreationJournal
        ? (createRequest) =>
            services.workspaceCreationJournal!.begin(ownerWindowId, createRequest)
        : undefined,
      abandonCreate: services.workspaceCreationJournal
        ? (creationId) =>
            services.workspaceCreationJournal!.abandon(creationId, ownerWindowId)
        : undefined,
      completeCreate: services.workspaceCreationJournal
        ? (creationId) =>
            services.workspaceCreationJournal!.complete(creationId, ownerWindowId)
        : undefined,
      continueCreate: services.workspaceCreationJournal
        ? (creationId) =>
            services.workspaceCreationJournal!.continueInitialization(
              creationId,
              ownerWindowId,
            )
        : undefined,
      cleanupOptimizationEpisode: optimizationEpisodeCommands.cleanupOptimizationEpisode,
      failCreate: services.workspaceCreationJournal
        ? (creationId, error) =>
            services.workspaceCreationJournal!.markUnfinished(
              creationId,
              error instanceof Error ? error.message : String(error),
              ownerWindowId,
            )
        : undefined,
      markCreateWorkspaceCreated: services.workspaceCreationJournal
        ? (creationId, result) =>
            services.workspaceCreationJournal!.markWorkspaceCreated(
              creationId,
              result,
              ownerWindowId,
            )
        : undefined,
      registerCreateWorkspace: services.workspaceCreationJournal
        ? (creationId) =>
            services.workspaceCreationJournal!.registerWorkspace(
              creationId,
              ownerWindowId,
            )
        : undefined,
      ownsWorkspaceHandle: (workspaceHandle) =>
        workspaceHandleSubscriptions.get(workspaceHandle)?.sender === event.sender,
      executeWorkspaceRun: (workspaceHandle, step, execute) => {
        const workspacePath = workspaceHandleSubscriptions
          .get(workspaceHandle)
          ?.directories.values()
          .next().value
        if (!workspacePath) throw new Error('Workspace run target is not registered.')
        return executeChipViewerProtectedRun(
          services.chipViewerService,
          { workspacePath, workspaceHandle, step },
          execute,
          (operation) =>
            services.eccRuntimeService.waitForOperation({
              workspaceHandle,
              operationId: operation.operationId,
            }),
        )
      },
      // An in-place workspace update commits new workspace facts and (when a
      // backup is retained) a new archived manifest entry, without any of the
      // directory-replacement IPC handlers that used to trigger invalidation.
      invalidateWorkspace: (workspaceDirectory) => {
        invalidateBackendWorkspaceForSender(event.sender)
        services.backendProjectComparisonService.invalidateWorkspace(workspaceDirectory)
      },
      prepareCreate: async (createRequest) => {
        // Updates already own a live workspace handle. Registering the parent
        // here would redirect subsequent dashboard reads away from that workspace.
        if (!isRecord(request) || request.command !== 'workspace.update') {
          await authorizeBackendProjectRootForCreate(services, createRequest)
        }
        return await prepareWorkspaceCreateBinding(services, createRequest)
      },
      runtime: services.eccRuntimeService,
      trackCreateResult: (result) => {
        const workspaceHandle = workspaceHandleFromResult(result)
        const directory = workspaceDirectoryFromResult(result)
        if (workspaceHandle && directory) {
          trackWorkspaceHandle(event.sender, workspaceHandle, directory)
        }
      },
    })
  })

  handle(desktopApiIpcChannels.designRuntimeRpcPing, async (_event, request) => {
    if (
      requireDesignTool((request as DesignRuntimeTargetRequest).designTool) !== 'frontend'
    ) {
      throw new Error('Backend runtime ping is not supported')
    }
    return await services.frontendRpcRuntimeService.rpcPing()
  })

  handle(desktopApiIpcChannels.designRuntimeRpcShutdown, async (_event, request) => {
    if (
      requireDesignTool((request as DesignRuntimeTargetRequest).designTool) !== 'frontend'
    ) {
      throw new Error('Backend runtime shutdown RPC is not supported')
    }
    return await services.frontendRpcRuntimeService.rpcShutdown()
  })

  handle(
    desktopApiIpcChannels.designRuntimeFrontendCatalog,
    async () => await services.frontendRpcRuntimeService.catalogList(),
  )
  handle(
    desktopApiIpcChannels.designRuntimeFrontendValidateConfig,
    async (_event, payload) =>
      await services.frontendRpcRuntimeService.validateConfig(
        payload as Record<string, unknown>,
      ),
  )

  handle(desktopApiIpcChannels.designRuntimeWorkspaceCreate, async (event, request) => {
    const runtimeRequest = request as DesignRuntimeWorkspaceCreateRequest
    const designTool = requireDesignTool(runtimeRequest.designTool)
    if (designTool !== 'frontend') {
      throw new Error('Backend workspace creation requires a Product Command')
    }
    const result = await services.frontendRpcRuntimeService.createWorkspace(
      runtimeRequest.payload,
    )
    const workspaceHandle = workspaceHandleFromResult(result)
    if (workspaceHandle) {
      trackWorkspaceHandle(
        event.sender,
        workspaceHandle,
        runtimeRequest.payload.directory,
        designTool,
      )
      const directory = workspaceDirectoryFromResult(result)
      if (directory)
        trackWorkspaceHandle(event.sender, workspaceHandle, directory, designTool)
    }
    return result
  })

  handle(desktopApiIpcChannels.designRuntimeWorkspaceOpen, async (event, request) => {
    const runtimeRequest = request as DesignRuntimeWorkspaceOpenRequest
    const designTool = requireDesignTool(runtimeRequest.designTool)
    const openDirectory =
      designTool === 'backend'
        ? await realpath(runtimeRequest.directory).catch(() =>
            normalizeWorkspacePath(runtimeRequest.directory),
          )
        : runtimeRequest.directory
    if (
      designTool === 'backend' &&
      (workspaceOwnedByAnotherSender(event.sender, openDirectory) ||
        backendWorkspaceOpenClaims.has(openDirectory))
    ) {
      throw new Error('Workspace Runtime Session is owned by another window.')
    }
    if (designTool === 'backend') {
      backendWorkspaceOpenClaims.set(openDirectory, event.sender)
    }
    try {
      const existingHandle =
        designTool === 'backend'
          ? workspaceHandleForSender(event.sender, openDirectory)
          : null
      const result =
        designTool === 'frontend'
          ? await services.frontendRpcRuntimeService.openWorkspace(openDirectory)
          : existingHandle
            ? await services.eccRuntimeService.workspaceSession(existingHandle)
            : await services.eccRuntimeService.openWorkspace(
                await prepareWorkspaceOpenBinding(services, openDirectory),
              )
      const workspaceHandle = workspaceHandleFromResult(result)
      if (workspaceHandle) {
        trackWorkspaceHandle(event.sender, workspaceHandle, openDirectory, designTool)
        const directory = workspaceDirectoryFromResult(result)
        if (directory)
          trackWorkspaceHandle(event.sender, workspaceHandle, directory, designTool)
      }
      return result
    } finally {
      if (backendWorkspaceOpenClaims.get(openDirectory) === event.sender) {
        backendWorkspaceOpenClaims.delete(openDirectory)
      }
    }
  })

  handle(desktopApiIpcChannels.designRuntimeWorkspaceClose, async (event, request) => {
    const runtimeRequest = request as DesignRuntimeWorkspaceHandleRequest
    const subscription = workspaceHandleSubscriptions.get(runtimeRequest.workspaceHandle)
    if (!subscription || subscription.sender !== event.sender) return { ok: true }
    const designTool = requireDesignTool(
      runtimeRequest.designTool ?? subscription?.designTool,
    )
    const existingClose = workspaceHandleClosePromises.get(runtimeRequest.workspaceHandle)
    if (existingClose) return await existingClose

    const closePromise = Promise.resolve()
      .then(() =>
        designTool === 'frontend'
          ? services.frontendRpcRuntimeService.closeWorkspace(
              runtimeRequest.workspaceHandle,
            )
          : services.eccRuntimeService.releaseWorkspace({
              workspaceHandle: runtimeRequest.workspaceHandle,
            }),
      )
      .then((result) => {
        const retained = isRecord(result) && result.retained === true
        if (!retained) {
          workspaceHandleSubscriptions.delete(runtimeRequest.workspaceHandle)
          services.shutdownCoordinator?.untrackWorkspaceHandle(
            runtimeRequest.workspaceHandle,
          )
          if (typeof subscription.sender.off === 'function') {
            subscription.sender.off('destroyed', subscription.onDestroyed)
          }
        }
        return result
      })
    const trackedClosePromise = closePromise.finally(() => {
      workspaceHandleClosePromises.delete(runtimeRequest.workspaceHandle)
    })
    workspaceHandleClosePromises.set(runtimeRequest.workspaceHandle, trackedClosePromise)
    return await trackedClosePromise
  })

  handle(desktopApiIpcChannels.designRuntimeWorkspaceInfo, async (_event, request) => {
    const runtimeRequest = request as DesignRuntimeWorkspaceInfoRequest
    return requireDesignTool(runtimeRequest.designTool) === 'frontend'
      ? await services.frontendRpcRuntimeService.workspaceInfo(
          runtimeRequest.workspaceHandle,
          runtimeRequest.step,
          runtimeRequest.id,
        )
      : await services.eccRuntimeService.workspaceInfo(
          runtimeRequest as unknown as EccWorkspaceInfoRequest,
        )
  })

  function ownedEditScope(event: IpcMainInvokeEvent, request: unknown) {
    if (!isRecord(request) || typeof request.workspaceHandle !== 'string')
      throw new Error('Invalid layout edit request.')
    assertLayoutWireStep(request.step)
    const sub = workspaceHandleSubscriptions.get(request.workspaceHandle)
    const directory = sub?.directories.values().next().value
    if (!sub || sub.sender !== event.sender || sub.designTool !== 'backend' || !directory)
      throw new Error('Layout edits require an owned backend Workspace Session.')
    return { workspaceHandle: request.workspaceHandle, step: request.step, directory }
  }

  handle(desktopApiIpcChannels.workspaceReadLayoutEditSummary, async (event, request) => {
    const { directory, step } = ownedEditScope(event, request)
    const base = join(directory, 'config', `edit_${step}`)
    const json = await services.workspaceService.readOptionalProjectTextFile(
      base + '.json',
    )
    if (json === null) return null
    const patch: unknown = JSON.parse(json)
    if (!isRecord(patch) || !Array.isArray(patch.ops))
      throw new Error('Invalid saved layout edit history.')
    const tcl = await services.workspaceService.readOptionalProjectTextFile(base + '.tcl')
    return { count: patch.ops.length, tcl: tcl ?? '' }
  })

  handle(desktopApiIpcChannels.workspaceResetLayoutEdits, async (event, request) => {
    const { directory, workspaceHandle, step } = ownedEditScope(event, request)
    if (directory !== services.getAuthorizedWorkspaceRoot(event.sender.id))
      throw new Error('Layout reset requires the active workspace.')
    if (
      !isRecord(request) ||
      typeof request.commandId !== 'string' ||
      !request.commandId.trim() ||
      typeof request.expectedWorkspaceRevision !== 'number' ||
      !Number.isSafeInteger(request.expectedWorkspaceRevision) ||
      request.expectedWorkspaceRevision < 0
    )
      throw new Error('Invalid layout reset request.')
    const mutation = {
      workspaceHandle,
      step,
      commandId: request.commandId,
      expectedWorkspaceRevision: request.expectedWorkspaceRevision,
    }
    const result = await executeChipViewerProtectedRun(
      services.chipViewerService,
      { workspaceHandle, workspacePath: directory, step },
      () => services.eccRuntimeService.resetLayoutWireEdits(mutation),
    )
    publishLayoutRevision(
      {
        workspaceHandle,
        projectPath: directory,
        workspaceRevision: result.workspace_revision,
      },
      'reset',
    )
    return result
  })

  handle(
    desktopApiIpcChannels.designRuntimeWorkspaceStepConfiguration,
    async (event, request) => {
      const runtimeRequest = request as DesignRuntimeWorkspaceHandleRequest & {
        step: string
      }
      if (requireDesignTool(runtimeRequest.designTool) !== 'backend') {
        return {
          status: 'unavailable',
          step: runtimeRequest.step,
          reason: 'step_configuration_not_supported',
        } satisfies EccWorkspaceStepConfigurationReadResult
      }
      const subscription = workspaceHandleSubscriptions.get(
        runtimeRequest.workspaceHandle,
      )
      if (
        !subscription ||
        subscription.sender !== event.sender ||
        subscription.designTool !== 'backend'
      ) {
        throw new Error('Backend Step Configuration requires an owned Workspace Session.')
      }
      return await services.eccRuntimeService.readWorkspaceStepConfiguration({
        step: runtimeRequest.step,
        workspaceHandle: runtimeRequest.workspaceHandle,
      })
    },
  )

  handle(
    desktopApiIpcChannels.designRuntimeWorkspaceStepOutputs,
    async (_event, request) => {
      const runtimeRequest = request as DesignRuntimeWorkspaceStepOutputsRequest
      if (requireDesignTool(runtimeRequest.designTool) !== 'backend') {
        throw new Error('Workspace step outputs require the backend runtime.')
      }
      const directory = normalizeWorkspacePath(runtimeRequest.directory)
      if (!directory) {
        throw new Error('Workspace step outputs require a workspace directory.')
      }
      const authorizedDirectory =
        await services.workspaceService.requestProjectPathAccess(directory)
      return await services.eccRuntimeService.workspaceStepOutputs(
        authorizedDirectory,
        runtimeRequest.step,
      )
    },
  )

  handle(
    desktopApiIpcChannels.designRuntimeWorkspaceRefreshConfig,
    async (_event, request) => {
      const runtimeRequest = request as DesignRuntimeWorkspaceRefreshConfigRequest
      return requireDesignTool(runtimeRequest.designTool) === 'frontend'
        ? await services.frontendRpcRuntimeService.refreshConfig(
            runtimeRequest.workspaceHandle,
          )
        : await services.eccRuntimeService.refreshConfig(runtimeRequest)
    },
  )

  handle(
    desktopApiIpcChannels.designRuntimeWorkspaceResetFlow,
    async (_event, request) => {
      const runtimeRequest = request as DesignRuntimeWorkspaceHandleRequest
      if (requireDesignTool(runtimeRequest.designTool) !== 'frontend') {
        throw new Error('Backend flow reset requires a Product Command')
      }
      return await services.frontendRpcRuntimeService.resetFlow(
        runtimeRequest.workspaceHandle,
      )
    },
  )

  handle(desktopApiIpcChannels.designRuntimeFlowRun, async (_event, request) => {
    const runtimeRequest = request as DesignRuntimeFlowRunRequest
    if (requireDesignTool(runtimeRequest.designTool) !== 'frontend') {
      throw new Error('Backend flow execution requires a Product Command')
    }
    await guardFrontendRunStaleness(
      services,
      workspaceHandleSubscriptions,
      runtimeRequest.workspaceHandle,
      runtimeRequest.allowStaleResources,
      'designRuntime.flow.run',
    )
    return await services.frontendRpcRuntimeService.runFlow(
      runtimeRequest.workspaceHandle,
      Boolean(runtimeRequest.rerun),
    )
  })

  handle(desktopApiIpcChannels.designRuntimeFlowRunStep, async (_event, request) => {
    const runtimeRequest = request as DesignRuntimeFlowRunStepRequest
    if (requireDesignTool(runtimeRequest.designTool) !== 'frontend') {
      throw new Error('Backend flow execution requires a Product Command')
    }
    await guardFrontendRunStaleness(
      services,
      workspaceHandleSubscriptions,
      runtimeRequest.workspaceHandle,
      runtimeRequest.allowStaleResources,
      'designRuntime.flow.runStep',
    )
    return await services.frontendRpcRuntimeService.runStep(
      runtimeRequest.workspaceHandle,
      {
        ...runtimeRequest.options,
        rerun: Boolean(runtimeRequest.rerun),
        step: runtimeRequest.step,
      },
    )
  })

  handle(desktopApiIpcChannels.eccRuntimeEngineeringSnapshot, async (_event, request) => {
    return await services.eccRuntimeService.engineeringSnapshot(
      request as EccWorkspaceHandleRequest,
    )
  })

  handle(desktopApiIpcChannels.eccRuntimeWaitForOperation, async (_event, request) => {
    return await services.eccRuntimeService.waitForOperation(
      request as EccRuntimeOperationRequest,
    )
  })

  handle(desktopApiIpcChannels.eccRuntimeSnapshot, async (_event, request) => {
    return await services.eccRuntimeService.workspaceSnapshot(
      request as EccWorkspaceHandleRequest,
    )
  })

  handle(desktopApiIpcChannels.agentStart, async (_event, request) => {
    const agentRequest = readAgentStartRequest(request)
    await applyCodexBinEnv(services, agentRequest)
    await requireAgentRuntime(services).start(agentRequest)
  })

  handle(desktopApiIpcChannels.agentCodexGetStatus, async () => {
    return await requireCodexDependencyService(services).getStatus()
  })

  handle(desktopApiIpcChannels.agentCodexRecheck, async () => {
    return await requireCodexDependencyService(services).recheck()
  })

  handle(desktopApiIpcChannels.agentCodexInstall, async (event) => {
    const sender = event.sender
    const unsubscribe = requireCodexDependencyService(services).onProgress((payload) => {
      if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return
      if (typeof sender.send === 'function') {
        sender.send(desktopApiEventChannels.agentCodexProgress, payload)
      }
    })
    try {
      return await requireCodexDependencyService(services).install()
    } finally {
      unsubscribe()
      await applyCodexBinEnv(services)
    }
  })

  handle(desktopApiIpcChannels.agentCodexLogin, async () => {
    const status = await requireCodexDependencyService(services).login()
    await applyCodexBinEnv(services)
    return status
  })

  handle(desktopApiIpcChannels.agentCodexSetBinPath, async (_event, request) => {
    const pathValue = readCodexBinPathRequest(request)
    const status = await requireCodexDependencyService(services).setBinPath(pathValue)
    await applyCodexBinEnv(services)
    return status
  })

  handle(desktopApiIpcChannels.agentProfileList, async () => {
    return await requireModelProfileService(services).list()
  })

  handle(desktopApiIpcChannels.agentProfileUpsert, async (_event, request) => {
    const state = await requireModelProfileService(services).upsert(
      isRecord(request) ? request.profile : undefined,
    )
    await applyCodexBinEnv(services)
    return state
  })

  handle(desktopApiIpcChannels.agentProfileDelete, async (_event, request) => {
    const state = await requireModelProfileService(services).delete(
      readProfileIdRequest(request),
    )
    await applyCodexBinEnv(services)
    return state
  })

  handle(desktopApiIpcChannels.agentProfileSelect, async (_event, request) => {
    const state = await requireModelProfileService(services).select(
      readProfileIdRequest(request),
    )
    await applyCodexBinEnv(services)
    return state
  })

  handle(desktopApiIpcChannels.agentProfileSetApiKey, async (_event, request) => {
    const { profileId, apiKey } = readProfileApiKeyRequest(request)
    const state = await requireModelProfileService(services).setApiKey(profileId, apiKey)
    await applyCodexBinEnv(services)
    return state
  })

  handle(desktopApiIpcChannels.eccMcpGetStatus, async () => {
    if (!services.eccMcpDiscoveryService) {
      throw new Error('ECC MCP discovery service is unavailable.')
    }
    return await services.eccMcpDiscoveryService.getStatus()
  })

  handle(desktopApiIpcChannels.cliInstallerGetStatus, async () => {
    return await requireCliInstallerService(services).status()
  })

  handle(desktopApiIpcChannels.cliInstallerInstall, async () => {
    const installer = requireCliInstallerService(services)
    // Development mode has no bundle: installing only (re)creates the shim
    // that execs the repository wrapper.
    if ((await installer.status()).status === 'dev-wrapper') {
      await installer.installShim()
      return await installer.status()
    }
    // A shim failure (including the manual-shim remediation) is published as
    // a terminal error event and reflected on the returned failed status.
    await installer.ensureBundle({ installShim: true }).catch(() => undefined)
    return await installer.status()
  })

  handle(desktopApiIpcChannels.cliInstallerUninstall, async () => {
    const installer = requireCliInstallerService(services)
    await installer.uninstall()
    return await installer.status()
  })

  handle(desktopApiIpcChannels.agentStartSession, async (event, request) => {
    const agentRequest = readAgentStartSessionRequest(request)
    const window = BrowserWindow.fromWebContents(event.sender)
    const windowDirectory = window
      ? workspaceWindowRegistry.getPathForWindow(window)
      : null
    // Prefer the tab's frozen workspace directory when provided.
    if (!agentRequest.directory && windowDirectory) {
      agentRequest.directory = windowDirectory
    }
    if (agentRequest.directory) {
      // The renderer only sends a directory, so main process resolves the
      // current handle, revision, canonical parameters, and Step Options.
      const context = await resolveAgentWorkspaceContext(agentRequest.directory)
      agentRequest.workspaceId = context.workspaceHandle
      agentRequest.workspaceRevision = context.workspaceRevision
      agentRequest.workspaceParameterValues = context.workspaceParameterValues
      if (context.workspaceDesignId) {
        agentRequest.workspaceDesignId = context.workspaceDesignId
      }
    }
    trackAgentSession(event.sender, agentRequest)
    return await requireAgentRuntime(services).startSession(agentRequest)
  })

  handle(desktopApiIpcChannels.agentSendMessage, async (event, request) => {
    const agentRequest = readAgentSendMessageRequest(request)
    const subscription = requireAgentSessionOwner(event.sender, agentRequest)
    if (agentRequest.confirmationToken && agentRequest.directory) {
      throw new Error('Agent Workspace context cannot change during confirmation.')
    }
    if (!agentRequest.confirmationToken) {
      await refreshAgentSessionWorkspaceContext(event.sender, agentRequest, subscription)
    }
    return await requireAgentRuntime(services).sendMessage(agentRequest)
  })

  handle(
    desktopApiIpcChannels.agentRegisterOperationAssociation,
    async (event, request) => {
      const association = readAgentOperationAssociationRequest(request)
      requireAgentSessionOwner(event.sender, association)
      recordAgentOperationAssociation(
        agentSessionKey(readAgentProviderId(association), association.sessionId),
        {
          command: association.command,
          operationId: association.operationId,
          ...(association.workspaceHandle
            ? { workspaceHandle: association.workspaceHandle }
            : {}),
        },
      )
    },
  )

  handle(desktopApiIpcChannels.agentGetModelSettings, async (event, request) => {
    const agentRequest = readAgentModelSettingsRequest(request)
    requireAgentSessionOwner(event.sender, agentRequest)
    return await requireAgentRuntime(services).getModelSettings(agentRequest)
  })

  handle(desktopApiIpcChannels.agentSetModelSettings, async (event, request) => {
    const agentRequest = readAgentSetModelSettingsRequest(request)
    requireAgentSessionOwner(event.sender, agentRequest)
    return await requireAgentRuntime(services).setModelSettings(agentRequest)
  })

  handle(desktopApiIpcChannels.agentAnswerInteraction, async (event, request) => {
    const agentRequest = readAgentInteractionAnswerRequest(request)
    const subscription = requireAgentSessionOwner(event.sender, agentRequest)
    await refreshAgentSessionWorkspaceContext(event.sender, agentRequest, subscription)
    return await requireAgentRuntime(services).answerInteraction(agentRequest)
  })

  handle(desktopApiIpcChannels.agentInterrupt, async (event, request) => {
    const agentRequest = readAgentInterruptRequest(request)
    requireAgentSessionOwner(event.sender, agentRequest)
    await requireAgentRuntime(services).interrupt(agentRequest)
  })

  handle(desktopApiIpcChannels.shellCreateSession, async (event, options) => {
    const sender = event.sender
    const isSenderDestroyed = (): boolean =>
      typeof sender.isDestroyed === 'function' ? sender.isDestroyed() : false
    let sessionId: string | null = null
    let exited = false
    const onDestroyed = (): void => {
      if (!sessionId) return
      void killShellSession(sessionId)
    }

    const create = () =>
      services.shellService.createSession(
        options as DesktopShellSessionOptions,
        (payload) => {
        if ('data' in payload) {
          if (!isSenderDestroyed())
            sender.send?.(desktopApiEventChannels.shellData, payload)
          return
        }

        exited = true
        finishRun?.()
        shellSessions.delete(payload.sessionId)
        sender.off?.('destroyed', onDestroyed)
        if (!isSenderDestroyed())
          sender.send?.(desktopApiEventChannels.shellExit, payload)
        },
      )
    const input = options as DesktopShellSessionOptions
    let finishRun: (() => void) | undefined
    const createProtected = async () => {
      if (input.workspaceRun !== true || typeof input.cwd !== 'string')
        throw new Error('Invalid workspace run')
      const root = await realpath(input.cwd)
      if (root !== services.getAuthorizedWorkspaceRoot(sender.id))
        throw new Error('Workspace run requires the active workspace')
      const done = new Promise<void>((resolve) => {
        finishRun = () => {
          exited = true
          if (sessionId) shellRunCompletions.delete(sessionId)
          resolve()
        }
      })
      return executeChipViewerProtectedRun(
        services.chipViewerService,
        {
          workspacePath: root,
          workspaceHandle: workspaceHandleForSender(sender, root) ?? root,
        },
        create,
        () => done,
      )
    }
    const session =
      input.workspaceRun === undefined || input.workspaceRun === false
        ? await create()
        : await createProtected()
    sessionId = session.sessionId
    if (exited) return session
    if (finishRun) shellRunCompletions.set(sessionId, finishRun)
    shellSessions.set(session.sessionId, {
      sender,
      onDestroyed,
    })
    if (typeof sender.once === 'function') {
      sender.once('destroyed', onDestroyed)
    }

    if (isSenderDestroyed()) {
      onDestroyed()
    }

    return session
  })

  handle(desktopApiIpcChannels.shellWrite, async (event, sessionId, data) => {
    const id = requireShellSessionOwner(event.sender, sessionId)
    if (typeof data !== 'string') throw new Error('Shell input must be a string.')
    await services.shellService.write(id, data)
  })

  handle(desktopApiIpcChannels.shellResize, async (event, sessionId, cols, rows) => {
    const id = requireShellSessionOwner(event.sender, sessionId)
    if (
      typeof cols !== 'number' ||
      !Number.isFinite(cols) ||
      typeof rows !== 'number' ||
      !Number.isFinite(rows)
    ) {
      throw new Error('Shell dimensions must be finite numbers.')
    }
    await services.shellService.resize(id, cols, rows)
  })

  handle(desktopApiIpcChannels.shellKill, async (event, sessionId) => {
    if (typeof sessionId === 'string' && !shellSessions.has(sessionId)) return
    await killShellSession(requireShellSessionOwner(event.sender, sessionId))
  })

  handle(desktopApiIpcChannels.systemOpenExternal, async (_event, url) => {
    if (typeof url !== 'string') {
      throw new Error('openExternal requires a URL string')
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('openExternal requires an absolute URL')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Refusing to open external URL with scheme '${parsed.protocol}'`)
    }
    await shell.openExternal(url)
  })
}

function requireAgentRuntime(
  services: DesktopBridgeServices,
): NonNullable<DesktopBridgeServices['agentRuntimeService']> {
  if (!services.agentRuntimeService) {
    throw new Error(
      'No ECOS Agent provider is available. Check the in-tree agent or ECOS_AGENT_PROVIDER_ROOTS.',
    )
  }
  return services.agentRuntimeService
}

function requireCodexDependencyService(
  services: DesktopBridgeServices,
): NonNullable<DesktopBridgeServices['codexDependencyService']> {
  if (!services.codexDependencyService) {
    throw new Error('Codex dependency service is unavailable.')
  }
  return services.codexDependencyService
}

function requireModelProfileService(
  services: DesktopBridgeServices,
): NonNullable<DesktopBridgeServices['modelProfileService']> {
  if (!services.modelProfileService) {
    throw new Error('Model profile service is unavailable.')
  }
  return services.modelProfileService
}

function requireCliInstallerService(
  services: DesktopBridgeServices,
): NonNullable<DesktopBridgeServices['cliInstallerService']> {
  if (!services.cliInstallerService) {
    throw new Error('CLI installer service is unavailable.')
  }
  return services.cliInstallerService
}

async function applyCodexBinEnv(
  services: DesktopBridgeServices,
  request?: DesktopAgentStartRequest,
): Promise<void> {
  const runtime = services.agentRuntimeService
  if (!runtime?.syncEnvironmentOverrides || !services.codexDependencyService) {
    return
  }
  runtime.syncEnvironmentOverrides(
    await services.codexDependencyService.resolveEnvironmentForAgent(),
    request,
  )
}

function readCodexBinPathRequest(value: unknown): string {
  if (typeof value === 'string') return value
  if (isRecord(value) && typeof value.path === 'string') {
    return value.path
  }
  throw new Error('Invalid Codex binary path request')
}

function readProfileIdRequest(value: unknown): string {
  const profileId = isRecord(value) ? value.profileId : value
  if (typeof profileId !== 'string' || !profileId.trim()) {
    throw new Error('Invalid model profile request')
  }
  return profileId.trim()
}

function readProfileApiKeyRequest(value: unknown): { profileId: string; apiKey: string } {
  if (!isRecord(value)) {
    throw new Error('Invalid profile API key request')
  }
  const profileId = readProfileIdRequest(value)
  const apiKey = value.apiKey
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4096) {
    throw new Error('Invalid profile API key request')
  }
  return { profileId, apiKey: apiKey.trim() }
}

function readAgentStartRequest(value: unknown): DesktopAgentStartRequest {
  return { providerId: readAgentProviderId(value) }
}

function readAgentStartSessionRequest(value: unknown): DesktopAgentStartSessionRequest {
  const record = readAgentRecord(value)
  const mode = record.mode
  const projectRoot =
    typeof record.projectRoot === 'string' && record.projectRoot.trim()
      ? record.projectRoot.trim()
      : undefined
  const directory =
    typeof record.directory === 'string' && record.directory.trim()
      ? record.directory.trim()
      : undefined
  const knownProjects = readAgentKnownProjects(record.knownProjects)
  const pdkInstallations = readAgentPdkInstallations(record.pdkInstallations)
  const workspaceId =
    typeof record.workspaceId === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(record.workspaceId)
      ? record.workspaceId.trim()
      : undefined
  return {
    providerId: readAgentProviderId(record),
    sessionId: readAgentSessionId(record.sessionId),
    mode: mode === 'home' || mode === 'workspace' ? mode : undefined,
    ...(record.reconnect === true ? { reconnect: true } : {}),
    ...(directory ? { directory } : {}),
    ...(projectRoot ? { projectRoot } : {}),
    ...(knownProjects ? { knownProjects } : {}),
    ...(pdkInstallations ? { pdkInstallations } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  }
}

function readAgentKnownProjects(
  value: unknown,
): DesktopAgentStartSessionRequest['knownProjects'] {
  if (!Array.isArray(value)) return undefined
  const projects = value
    .slice(0, 32)
    .map((item) => {
      if (!isRecord(item)) return null
      const path = typeof item.path === 'string' ? item.path.trim() : ''
      if (!path) return null
      const name =
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : path.split(/[/\\]/).filter(Boolean).at(-1) || path
      return { name, path }
    })
    .filter((item): item is { name: string; path: string } => item !== null)
  return projects.length > 0 ? projects : undefined
}

function readAgentPdkInstallations(
  value: unknown,
): DesktopAgentStartSessionRequest['pdkInstallations'] {
  if (!Array.isArray(value)) return undefined
  const installations = value
    .slice(0, 32)
    .map((item) => {
      if (!isRecord(item)) return null
      const path = typeof item.path === 'string' ? item.path.trim() : ''
      const source =
        item.source === 'managed' || item.source === 'imported' ? item.source : null
      if (!path || !source) return null
      const name =
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : path.split(/[/\\]/).filter(Boolean).at(-1) || path
      const version =
        typeof item.version === 'string' && item.version.trim()
          ? item.version.trim()
          : undefined
      return { name, path, source, ...(version ? { version } : {}) }
    })
    .filter(
      (item): item is { name: string; path: string; source: 'managed' | 'imported' } =>
        item !== null,
    )
  return installations.length > 0 ? installations : undefined
}

function readAgentSendMessageRequest(value: unknown): DesktopAgentSendMessageRequest {
  const record = readAgentRecord(value)
  const message = record.message
  if (typeof message !== 'string' || message.length > 4096) {
    throw new Error('Agent message must be a string of at most 4096 characters.')
  }
  const confirmationToken =
    typeof record.confirmationToken === 'string' &&
    /^[a-f0-9-]{36}$/.test(record.confirmationToken)
      ? record.confirmationToken
      : undefined
  if (record.confirmationToken !== undefined && !confirmationToken) {
    throw new Error('Agent execution confirmation token is invalid.')
  }
  if (
    record.directory !== undefined &&
    (typeof record.directory !== 'string' ||
      !record.directory.trim() ||
      record.directory.length > 4096)
  ) {
    throw new Error('Agent Workspace directory is invalid.')
  }
  return {
    ...(confirmationToken ? { confirmationToken } : {}),
    ...(typeof record.directory === 'string'
      ? { directory: record.directory.trim() }
      : {}),
    message,
    providerId: readAgentProviderId(record),
    sessionId: readAgentSessionId(record.sessionId),
  }
}

const agentOperationAssociationCommands = new Set([
  'workspace.run',
  'workspace.runStep',
  'candidate.rerun',
  'candidate.resume',
])

function readAgentOperationAssociationRequest(
  value: unknown,
): DesktopAgentOperationAssociationRequest {
  const record = readAgentRecord(value)
  const command = record.command
  const operationId = record.operationId
  const workspaceHandle =
    typeof record.workspaceHandle === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(record.workspaceHandle)
      ? record.workspaceHandle
      : undefined
  if (
    typeof command !== 'string' ||
    !agentOperationAssociationCommands.has(command) ||
    typeof operationId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(operationId)
  ) {
    throw new Error('Agent operation association is invalid.')
  }
  return {
    command: command as DesktopAgentOperationAssociationRequest['command'],
    operationId,
    providerId: readAgentProviderId(record),
    sessionId: readAgentSessionId(record.sessionId),
    ...(workspaceHandle ? { workspaceHandle } : {}),
  }
}

const agentReasoningEfforts = new Set<DesktopAgentReasoningEffort>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
])

function readAgentModelSettingsRequest(value: unknown): DesktopAgentModelSettingsRequest {
  const record = readAgentRecord(value)
  return {
    providerId: readAgentProviderId(record),
    sessionId: readAgentSessionId(record.sessionId),
  }
}

function readAgentSetModelSettingsRequest(
  value: unknown,
): DesktopAgentSetModelSettingsRequest {
  const record = readAgentRecord(value)
  const request = readAgentModelSettingsRequest(record)
  const model =
    typeof record.model === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.model)
      ? record.model
      : undefined
  const reasoningEffort = agentReasoningEfforts.has(
    record.reasoningEffort as DesktopAgentReasoningEffort,
  )
    ? (record.reasoningEffort as DesktopAgentReasoningEffort)
    : undefined
  if (
    (record.model !== undefined && model === undefined) ||
    (record.reasoningEffort !== undefined && reasoningEffort === undefined) ||
    (!model && !reasoningEffort)
  ) {
    throw new Error('Invalid Agent model settings request.')
  }
  return {
    ...request,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

function readAgentInteractionAnswerRequest(
  value: unknown,
): DesktopAgentInteractionAnswerRequest {
  const record = readAgentRecord(value)
  const kind = record.kind
  const requestId = record.requestId
  if (
    (kind !== 'choice' && kind !== 'confirm' && kind !== 'form') ||
    typeof requestId !== 'string' ||
    !requestId.trim()
  ) {
    throw new Error('Invalid agent interaction answer request.')
  }
  if (record.undo === true) {
    if (
      record.optionId !== undefined ||
      record.text !== undefined ||
      record.values !== undefined
    ) {
      throw new Error('Undo interaction cannot include an answer.')
    }
    return {
      kind,
      providerId: readAgentProviderId(record),
      requestId: requestId.trim(),
      sessionId: readAgentSessionId(record.sessionId),
      undo: true,
    }
  }
  if (kind === 'form') {
    if (!isRecord(record.values))
      throw new Error('Form interaction values must be an object.')
    const entries = Object.entries(record.values)
    if (entries.length > 16) throw new Error('Form interaction has too many fields.')
    for (const [fieldId, fieldValue] of entries) {
      if (
        !fieldId.trim() ||
        (typeof fieldValue !== 'string' &&
          typeof fieldValue !== 'number' &&
          fieldValue !== null) ||
        (typeof fieldValue === 'string' && fieldValue.length > 4096) ||
        (typeof fieldValue === 'number' && !Number.isFinite(fieldValue))
      ) {
        throw new Error('Invalid form interaction value.')
      }
    }
    return {
      kind,
      providerId: readAgentProviderId(record),
      requestId: requestId.trim(),
      sessionId: readAgentSessionId(record.sessionId),
      values: record.values as Record<string, string | number | null>,
    }
  }
  if (record.text !== undefined) {
    if (
      typeof record.text !== 'string' ||
      !record.text.trim() ||
      record.text.length > 4096 ||
      record.optionId !== undefined
    ) {
      throw new Error('Invalid typed interaction answer.')
    }
    return {
      kind,
      providerId: readAgentProviderId(record),
      requestId: requestId.trim(),
      sessionId: readAgentSessionId(record.sessionId),
      text: record.text.trim(),
    }
  }
  if (typeof record.optionId !== 'string' || !record.optionId.trim()) {
    throw new Error('Agent interaction optionId is required.')
  }
  return {
    kind,
    optionId: record.optionId.trim(),
    providerId: readAgentProviderId(record),
    requestId: requestId.trim(),
    sessionId: readAgentSessionId(record.sessionId),
  }
}

function readAgentInterruptRequest(value: unknown): DesktopAgentInterruptRequest {
  const record = readAgentRecord(value)
  return {
    providerId: readAgentProviderId(record),
    sessionId: readAgentSessionId(record.sessionId),
  }
}

function readWorkspaceRerunToken(value: unknown): string {
  if (
    !isRecord(value) ||
    typeof value.token !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(value.token)
  ) {
    throw new Error('Workspace rerun token is invalid.')
  }
  return value.token
}

function readAgentRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Agent request must be an object.')
  return value
}

function readAgentProviderId(value: unknown): string {
  const providerId = isRecord(value) ? value.providerId : undefined
  if (
    typeof providerId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(providerId)
  ) {
    throw new Error('Agent providerId is invalid.')
  }
  return providerId
}

function readAgentSessionId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) {
    throw new Error('Agent sessionId is invalid.')
  }
  return value
}
