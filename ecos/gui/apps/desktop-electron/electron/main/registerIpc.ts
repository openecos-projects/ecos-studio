import {
  inspectFrontendInputs,
  readFrontendInput,
} from '../services/frontendInputPreview'
import {
  FrontendSourceAccess,
  openFrontendFolder,
  saveSharedRtl,
} from '../services/frontendSourceAccess'
import {
  artifactPath,
  listArtifacts,
  readArtifact,
  validateRtlProject,
} from '../services/frontendArtifacts'
import type {
  FrontendInputs,
  FrontendSourceChange,
  FrontendRtlProject,
  FrontendRtlRevision,
} from '@ecos-studio/shared'
import { scanRtlDirectory } from '../services/rtlDirectoryScanner'
import { frontendProjectRuns } from '../services/frontendProjectRuns'
import type { TimingEstimateService } from '../services/timingEstimateService'
import { readProjectManifest } from '../services/eccCli/persistedState'
import {
  previewSlim,
  slimIntermediates,
  slimCandidates,
} from '../services/workspaceSlimService'
import { experimentReadiness, exportReceipt } from '../services/experimentService'
import { registerAreaEstimateIpc } from './registerAreaEstimateIpc'
import type { AreaEstimateService } from '../services/areaEstimateService'
import { serializeIpcError, type DesktopBridgeErrorResult } from './ipcErrors'
import {
  registerAiWorkspaceIpc,
  aiWorkspaceWrites,
  type AiWorkspaceServices,
} from './registerAiWorkspaceIpc'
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
  clipboard,
  dialog,
  ipcMain,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron'
import { homedir } from 'node:os'
import { redactCopilotText } from '@ecos/ai-core/playbook'
import { isCredentialVariable } from '../services/copilot/credentialResolver'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { StudioSourcesService } from '../services/studioSourcesService'
import { StudioStorageService } from '../services/studioStorageService'
import { studioMetaService } from '../services/studioMetaService'
import type { ProjectInitializer } from '../services/projectManifestService'
import {
  sanitizeDiagnosticText,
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
  type ResourceImportPdkRequest,
  type ResourceImportLocalRequest,
  type ResourceInstallRequest,
  type ResourceMirrorMode,
  type ResourceJob,
  type ResourceList,
  type MpcSpecReadResult,
  type PdkBinding,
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
  type FrontendReviewUpdate,
  type WorkspaceStepInfoRequest,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import { assertRendererSettingKeyAllowed } from './settingsKeyPolicy'
import {
  executeChipViewerProtectedRun,
  type ChipViewerRunProtection,
} from '../services/chipViewer/chipViewerRunExecution'
import type { ChipViewerWorkspaceRevisionNotification } from '../services/chipViewerService'
import { registerAiRunnerIpc } from './registerAiRunnerIpc'
import type { AiRunnerService } from '../services/aiRunner/runnerService'
import { registerCopilotIpc, type CopilotIpcService } from './registerCopilotIpc'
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
import {
  getDesktopOperationContext,
  runWithDesktopOperationContext,
} from '../services/windowScopeContext'
import { replaySettings } from '../services/replayService'
import { normalizeWorkspacePath } from '../services/workspacePath'
import {
  workspaceWindowRegistry,
  type WorkspaceWindowLike,
} from '../services/workspaceWindowRegistry'
import type {
  PdkInventoryService,
  PdkWorkspacePreviewRequest,
} from '../services/pdkInventoryService'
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
  commitDeferredWorkspacePdkBinding,
  type DeferredWorkspacePdkBinding,
  prepareWorkspaceCreateBinding,
  prepareWorkspaceCreateBindingPlan,
  prepareWorkspaceOpenBinding,
} from '../services/workspacePdkBindings'
import { registerBackgroundLifecycleIpc } from './registerBackgroundLifecycleIpc'
import { projectWorkspaceImportFailure } from '../services/projectWorkspaceImportService'
import type {
  ChipViewerHealthStateMachine,
  ProcessSupervisor,
  SidecarName,
} from '../services/processSupervisor'

export { serializeIpcError }

export type IpcMainLike = Pick<IpcMain, 'handle'>

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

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
  ].includes(value.command)
}

const proposalWriteChannels = new Set<string>([
  ...aiWorkspaceWrites,
  desktopApiIpcChannels.workspaceApplyRtlPatch,
  desktopApiIpcChannels.applyRtlProposal,
  desktopApiIpcChannels.applyMacroProposal,
  desktopApiIpcChannels.copilotConfirmProposal,
  desktopApiIpcChannels.copilotConfirmProjectConfigProposal,
  desktopApiIpcChannels.copilotConfirmTuningLaunchProposal,
])
const acceptedWorkChannels = new Set<string>([
  desktopApiIpcChannels.workspaceSlimIntermediates,
  desktopApiIpcChannels.applyWorkspaceRepair,
  desktopApiIpcChannels.repairProjectDoctor,
  ...proposalWriteChannels,
  desktopApiIpcChannels.productCommandExecute,
  desktopApiIpcChannels.studioMetaUpdate,
  desktopApiIpcChannels.studioSourcesWriteFile,
  desktopApiIpcChannels.studioSourcesScaffoldTemplate,
  desktopApiIpcChannels.projectManifestMutate,
  desktopApiIpcChannels.workspaceSaveFrontendSources,
  desktopApiIpcChannels.workspaceRestoreFrontendRevision,
  desktopApiIpcChannels.workspaceExportFrontendRevision,
  desktopApiIpcChannels.workspaceCommitFrontendRtl,
  desktopApiIpcChannels.workspaceUpdateFrontendReview,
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
  aiWorkspace?: AiWorkspaceServices
  getAuthorizedWorkspaceRoot(windowId: number): string | undefined
  areaEstimate?: AreaEstimateService
  timingEstimate?: TimingEstimateService
  aiRunner?: AiRunnerService
  sidecarSupervisors?: Record<SidecarName, ProcessSupervisor>
  chipViewerHealth?: ChipViewerHealthStateMachine
  copilotService: CopilotIpcService &
    Pick<import('../services/copilot/copilotService').CopilotService, 'runnerProfile'>
  eccMcpDiscoveryService?: { getStatus(): Promise<DesktopEccMcpStatus> }
  tiers?: Pick<import('../services/ecosup/pdkTierService').PdkTierService, 'run'> & {
    discover?(): Promise<void>
    rediscover?(): Promise<void>
  }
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
    readQualityAnalysis(
      request: unknown,
    ): Promise<import('@ecos-studio/shared').QualityAnalysisResult>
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
    updateFrontendReview(update: FrontendReviewUpdate): Promise<void>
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
    getSharedDataRoots?(): readonly string[]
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
    onManifestChanged?(listener: () => void | Promise<void>): () => void
    onRegistryChanged(listener: () => void): () => void
  }
  pdkInventoryService: {
    bindInstallation: PdkInventoryService['bindInstallation']
    importInstallation(request: PdkImportRequest): Promise<PdkInstallationSnapshot>
    listInstallations(): Promise<PdkInstallationSnapshot[]>
    listBindings(): Promise<PdkBinding[]>
    locateInstallation(request: PdkLocateRequest): Promise<PdkInstallationSnapshot>
    previewWorkspaceInstallation(
      request: PdkWorkspacePreviewRequest,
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
    rtlVersion(
      directory: string,
      revision: string,
      action: string,
      options?: { path?: string; digest?: string },
    ): Promise<unknown>
    rtlProject(directory: string): Promise<FrontendRtlProject | null>
    rtlHistory(directory: string): Promise<FrontendRtlRevision[]>
    commitRtl(
      directory: string,
      message: string,
      expectedHead: string,
      approved: string[],
    ): Promise<FrontendRtlProject>
    updateSources(change: FrontendSourceChange): Promise<unknown>
    isWorkspaceRuntimeActive(directory: string): boolean
    inspectInputs(
      directory: string,
      approved: string[],
      discoverPorts?: boolean,
    ): Promise<unknown>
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
    applyProjectSettings?(
      projectRoot: string,
      sets: readonly string[],
      unsets: readonly string[],
    ): Promise<void>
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
    workspaceSnapshot(
      request: EccWorkspaceHandleRequest,
    ): Promise<import('@ecos-studio/shared').EccWorkspaceRuntimeSnapshot>
    workspaceSession(workspaceHandle: string): Promise<EccWorkspaceOpenResult>
  }
  workspaceCreationJournal?: {
    abandon(creationId: string, ownerWindowId: number): Promise<{ abandoned: boolean }>
    begin(
      ownerWindowId: number,
      request: EccWorkspaceCreateRequest,
      options?: { deferredPdkBinding?: DeferredWorkspacePdkBinding },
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
    markPdkBindingCommitted(creationId: string, ownerWindowId: number): Promise<void>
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

// File logs persist Error stacks. Only record projected identifiers and classification.
function warnIpcFailure(message: string, error: DesktopBridgeErrorResult['error']) {
  const { code, category, occurrence_id } = error.ecos_error
  electronLogger.warn(message, {
    code,
    category,
    occurrence_id,
    requestId: error.requestId,
  })
}

function wrapIpcHandler(channel: string, handler: IpcHandler): IpcHandler {
  return async (event, ...args): Promise<unknown | DesktopBridgeErrorResult> => {
    const windowId = typeof event?.sender?.id === 'number' ? event.sender.id : null
    const requestId = randomUUID()
    const run = async (): Promise<unknown | DesktopBridgeErrorResult> => {
      try {
        return await handler(event, ...args)
      } catch (error) {
        const serialized = serializeIpcError(error, requestId)
        if (!shouldSilenceIpcError(channel, error))
          warnIpcFailure(`[ipc] Handler ${channel} failed`, serialized)
        return { error: serialized, ok: false }
      }
    }
    return await runWithDesktopOperationContext(
      { windowId, requestId, channel, startedAt: Date.now() },
      run,
    )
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

  if (options?.frontendWorkspace === true) {
    return pickSavedRun(event, selectedPath, await frontendProjectRuns(selectedPath))
  }
  return selectedPath
}

async function pickSavedRun(
  event: IpcMainInvokeEvent,
  selectedPath: string,
  choices: string[] | null,
) {
  if (choices) {
    if (choices.length === 1) return choices[0]
    const parent = getEventWindow(event)
    if (!choices.length) {
      await dialog.showMessageBox(parent, {
        type: 'info',
        message: 'No saved ECC-FE runs',
        detail:
          'In this project directory, run ecc-fe run --to prepare, then open the project again.',
      })
      return null
    }
    const run = await dialog.showOpenDialog(parent, {
      title: 'Select a saved ECC-FE run',
      buttonLabel: 'Open Run',
      defaultPath: join(selectedPath, 'runs'),
      properties: ['openDirectory'],
    })
    if (run.canceled) return null
    if (!choices.includes(run.filePaths[0]))
      throw new Error('Select a saved run under this project’s runs directory.')
    return run.filePaths[0]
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
  if (options?.frontendFolders) {
    const result = await dialog.showOpenDialog(getEventWindow(event), {
      properties: ['openDirectory', 'multiSelections'],
      title: options.title,
    })
    if (result.canceled || !result.filePaths.length) return null
    const files = new Set<string>()
    const directories: string[] = []
    for (const path of result.filePaths) {
      const scanned = await scanRtlDirectory(path, 'frontend')
      directories.push(scanned.rootPath)
      for (const file of scanned.files) files.add(file)
    }
    return { files: [...files], directories }
  }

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

  const registerWorkspaceHandler = (channel: string, listener: IpcHandler) => {
    if (!proposalWriteChannels.has(channel)) return handle(channel, listener)
    handle(channel, async (event, input) => {
      requireBackendMutationAllowed(event)
      const result = await listener(event, input)
      invalidateBackendWorkspaceForSender(event.sender)
      return result
    })
  }
  registerAreaEstimateIpc(
    handle,
    services.areaEstimate,
    (id) => services.getAuthorizedWorkspaceRoot(id),
    (path) => services.eccRuntimeService.discoverProject(path),
    services.timingEstimate,
    {
      authorizeProject: (path) =>
        services.workspaceService.authorizeProjectManagementReadRoot(path),
      applyProjectCoreUtil: async (event, projectRoot, coreUtil) => {
        requireBackendMutationAllowed(event)
        if (!services.eccRuntimeService.applyProjectSettings) {
          throw new Error('项目配置写入服务不可用')
        }
        await services.eccRuntimeService.applyProjectSettings(
          projectRoot,
          [`floorplan.core_util=${coreUtil}`],
          [],
        )
        invalidateBackendWorkspaceForSender(event.sender)
      },
    },
  )
  registerAiRunnerIpc(handle, services.aiRunner)
  registerCopilotIpc(registerWorkspaceHandler, services.copilotService)
  registerAiWorkspaceIpc(registerWorkspaceHandler, services.aiWorkspace)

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
        payload: { source: notification.source ?? `layout.edit.${action}` },
        sequence: 0,
        timestamp: Date.now(),
        workspaceId: notification.workspaceHandle,
        workspaceRevision: notification.workspaceRevision,
      },
    })
  }

  services.chipViewerService.onWorkspaceRevisionChanged = publishLayoutRevision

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
        warnIpcFailure(
          '[ipc] Failed to release workspace handle during window teardown',
          serializeIpcError(error, randomUUID()),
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
    sharedDataRoots: services.resourceManagerService.getSharedDataRoots?.(),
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
    const result = await services.projectManifestService.mutate(manifestRequest)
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
  handle(desktopApiIpcChannels.copyDiagnosticText, async (_event, input) => {
    if (typeof input !== 'string' || input.length > 8 * 1024 * 1024)
      throw Error('Invalid diagnostic text')
    const { key } = await services.copilotService.runnerProfile()
    const secrets = Object.entries(process.env).flatMap(([name, value]) =>
      value && isCredentialVariable(name) && /(?:KEY|TOKEN|SECRET)$/.test(name)
        ? [value]
        : [],
    )
    if (key) secrets.push(key)
    clipboard.writeText(
      sanitizeDiagnosticText(redactCopilotText(input, secrets), homedir()),
    )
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

  const sourceAccess = new WeakMap<IpcMainInvokeEvent['sender'], FrontendSourceAccess>()
  const previews = new WeakMap<IpcMainInvokeEvent['sender'], FrontendInputs>()
  const confirmInput = async (event: IpcMainInvokeEvent, path: string) => {
    const result = await dialog.showMessageBox(getEventWindow(event), {
      type: 'warning',
      title: 'External Frontend Sources',
      message: 'Allow read-only access to this external file?',
      detail: path,
      buttons: ['Not Now', 'Allow Access'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    return result.response === 1
  }
  const inspect = async (
    event: IpcMainInvokeEvent,
    root: string,
    discoverPorts = false,
  ) => {
    const runtime = services.frontendRpcRuntimeService
    const hello = (await runtime.rpcHello()) as {
      capabilities?: string[]
      supportsPortDiscovery?: boolean
    }
    if (!hello.capabilities?.includes('project.inspect')) return null
    // Older sidecars reject unknown project.inspect fields. Leave the
    // existing Review netlist fallback available on those versions.
    if (discoverPorts && hello.supportsPortDiscovery !== true) return null
    const inputs = await inspectFrontendInputs(
      root,
      (dir, approved) => runtime.inspectInputs(dir, approved, discoverPorts),
      async (path) => {
        if (discoverPorts) {
          // Reuse only canonical, read-only grants for the active workspace.
          if (root !== (await services.workspaceService.getProjectRoot()))
            throw new Error('Workspace changed.')
          try {
            return (
              (await services.workspaceService.requestProjectPathAccess(path)) === path
            )
          } catch (error) {
            if (!isNodeErrorWithCode(error, 'PROJECT_PATH_ACCESS_DENIED')) throw error
          }
        }
        return confirmInput(event, path)
      },
    )
    if (
      !discoverPorts &&
      inputs?.layout === 'workspace' &&
      hello.capabilities.includes('project.rtl_state')
    ) {
      inputs.project =
        validateRtlProject(inputs.root, await runtime.rtlProject(inputs.root)) ??
        undefined
    }
    return inputs
  }
  handle(desktopApiIpcChannels.dialogOpenFrontend, async (event) => {
    const path = await pickDirectory(event, {
      title: 'Select ECOS Studio Project Directory',
    })
    if (!path) return null
    previews.delete(event.sender)
    sourceAccess.delete(event.sender)
    const choices = await frontendProjectRuns(path)
    if (!choices) return path
    const inputs = await inspect(event, path)
    if (!inputs) return pickSavedRun(event, path, choices)
    previews.set(event.sender, inputs)
    sourceAccess.set(event.sender, new FrontendSourceAccess(inputs))
    return inputs
  })
  handle(desktopApiIpcChannels.workspaceCloseFrontendPreview, (event, root) => {
    if (previews.get(event.sender)?.root === root) {
      previews.delete(event.sender)
      sourceAccess.delete(event.sender)
    }
  })
  handle(desktopApiIpcChannels.workspacePreviewFrontendInput, async (event, path) => {
    const inputs = previews.get(event.sender)
    if (!inputs) throw new Error('Reopen the project to preview its files.')
    const text = await readFrontendInput(inputs, path, (file) =>
      confirmInput(event, file),
    )
    if (previews.get(event.sender) !== inputs) throw new Error('Project changed.')
    return text
  })
  handle(
    desktopApiIpcChannels.workspaceFrontendInputs,
    async (event, discoverPorts: unknown = false) => {
      if (typeof discoverPorts !== 'boolean')
        throw new Error('Invalid port discovery request.')
      const root = await services.workspaceService.getProjectRoot()
      if (!root) return null
      const inputs = await inspect(event, root, discoverPorts)
      if (root !== (await services.workspaceService.getProjectRoot()))
        throw new Error('Workspace changed.')
      if (inputs && !discoverPorts)
        sourceAccess.set(event.sender, new FrontendSourceAccess(inputs))
      return inputs
    },
  )

  const accessFor = async (event: IpcMainInvokeEvent, root: unknown) => {
    const access = sourceAccess.get(event.sender)
    if (
      !access ||
      access.inputs.root !== root ||
      (access.inputs.layout === 'workspace' &&
        (await services.workspaceService.getProjectRoot()) !== root) ||
      sourceAccess.get(event.sender) !== access
    )
      throw new Error('Reopen the project to manage files.')
    return access
  }
  handle(
    desktopApiIpcChannels.workspaceOpenFrontendDirectory,
    async (event, root, folder) => {
      const access = await accessFor(event, root)
      const directory = await access.directory(folder)
      if (access !== (await accessFor(event, root))) throw new Error('Project changed.')
      await openFrontendFolder(directory, (path) => shell.openPath(path))
    },
  )
  handle(
    desktopApiIpcChannels.workspaceListFrontendDirectory,
    async (event, root, folder) => {
      const access = await accessFor(event, root)
      return access.list(folder)
    },
  )
  const rtlRuntime = services.frontendRpcRuntimeService
  const revisionAccess = async (
    event: IpcMainInvokeEvent,
    root: unknown,
    revision: unknown,
  ) => {
    const access = await accessFor(event, root)
    if (
      typeof revision !== 'string' ||
      !access.inputs.project?.history.some((item) => item.id === revision)
    )
      throw new Error('Choose a revision from this project.')
    return { directory: access.inputs.root, revision, access }
  }
  handle(
    desktopApiIpcChannels.workspaceFrontendRevisionFiles,
    async (event, root, id) => {
      const { directory, revision } = await revisionAccess(event, root, id)
      return rtlRuntime.rtlVersion(directory, revision, 'files')
    },
  )
  handle(
    desktopApiIpcChannels.workspaceReadFrontendRevision,
    async (event, root, id, path) => {
      const { directory, revision } = await revisionAccess(event, root, id)
      if (typeof path !== 'string') throw new Error('Choose a file from the revision.')
      return rtlRuntime.rtlVersion(directory, revision, 'read', { path })
    },
  )
  handle(
    desktopApiIpcChannels.workspaceExportFrontendRevision,
    async (event, root, id) => {
      requireBackendMutationAllowed(event)
      const { directory, revision, access } = await revisionAccess(event, root, id)
      const path = await pickDirectory(event, {
        title: 'Export RTL version to a new folder in…',
      })
      if (!path) return null
      if (access !== (await accessFor(event, root))) throw new Error('Workspace changed.')
      return rtlRuntime.rtlVersion(directory, revision, 'export', { path })
    },
  )
  handle(
    desktopApiIpcChannels.workspaceRestoreFrontendRevision,
    async (event, root, id) => {
      requireBackendMutationAllowed(event)
      const { directory, revision, access } = await revisionAccess(event, root, id)
      const selected = access.inputs.selection
      const busy = () =>
        access.inputs.project?.workspaces.some((item) =>
          rtlRuntime.isWorkspaceRuntimeActive(item.root),
        )
      if (!selected?.revision || busy())
        throw new Error('Open an idle working tree to restore RTL files.')
      const plan = (await rtlRuntime.rtlVersion(directory, revision, 'plan')) as {
        digest: string
        paths: string[]
      }
      if (!plan.paths.length)
        throw new Error('The selected files already match this revision.')
      if (!plan.paths.every((path) => selected.paths.includes(path)) || !plan.digest)
        throw new Error('Selection changed. Reopen the workspace to restore files.')
      const answer = await dialog.showMessageBox(getEventWindow(event), {
        type: 'warning',
        title: 'Restore RTL version',
        message:
          'Replace the following original files with version ' +
          revision.slice(0, 8) +
          '?',
        detail: [
          'This includes external link targets. Current contents will be backed up in .ecos/backups/.',
          '',
          ...plan.paths,
        ].join('\n'),
        buttons: ['Cancel', 'Back up and restore'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (answer.response !== 1) return false
      requireBackendMutationAllowed(event)
      if (access !== (await accessFor(event, root)) || busy())
        throw new Error('Workspace changed or a run started.')
      return rtlRuntime.rtlVersion(directory, revision, 'restore', {
        digest: plan.digest,
      })
    },
  )
  handle(desktopApiIpcChannels.workspaceFrontendRtlProject, async (event, root) => {
    const access = await accessFor(event, root)
    if (!access.inputs.project) return null
    const result = validateRtlProject(
      access.inputs.root,
      await rtlRuntime.rtlProject(access.inputs.root),
    )
    if (access !== (await accessFor(event, root))) throw new Error('Workspace changed.')
    access.inputs.project = result ?? undefined
    return result
  })
  handle(desktopApiIpcChannels.workspaceFrontendRtlHistory, async (_event, root) => {
    const project = await requireStudioProject(root)
    const hello = (await rtlRuntime.rpcHello()) as { capabilities?: string[] }
    if (!hello.capabilities?.includes('project.rtl_history')) return []
    return rtlRuntime.rtlHistory(project)
  })
  handle(
    desktopApiIpcChannels.workspaceCommitFrontendRtl,
    async (event, root, message, expectedHead) => {
      requireBackendMutationAllowed(event)
      const access = await accessFor(event, root)
      const { inputs } = access
      const selected = inputs.selection
      if (
        !inputs.project ||
        !selected?.revision ||
        typeof message !== 'string' ||
        !message.trim() ||
        message.length > 4096 ||
        typeof expectedHead !== 'string' ||
        expectedHead !== (inputs.project.history[0]?.id ?? '')
      )
        throw new Error('Refresh the project and enter a commit message.')
      if (rtlRuntime.isWorkspaceRuntimeActive(inputs.root))
        throw new Error('Wait for the current run to finish.')
      if ((await services.workspaceService.listPendingExternalReadRoots?.())?.length)
        throw new Error(
          'Reopen the workspace and approve external source access before committing.',
        )
      if (access !== (await accessFor(event, root))) throw new Error('Workspace changed.')
      const project = validateRtlProject(
        inputs.root,
        await rtlRuntime.commitRtl(
          inputs.root,
          message.trim(),
          expectedHead,
          selected.paths,
        ),
      )
      if (!project || access !== (await accessFor(event, root)))
        throw new Error('Reopen to check the saved version.')
      inputs.project = project
      return project
    },
  )
  handle(
    desktopApiIpcChannels.workspaceListFrontendArtifacts,
    async (event, root, folder) => {
      const access = await accessFor(event, root)
      const files = await listArtifacts(access.inputs, folder)
      if (access !== (await accessFor(event, root))) throw new Error('Workspace changed.')
      return files
    },
  )
  handle(
    desktopApiIpcChannels.workspaceReadFrontendArtifact,
    async (event, root, path) => {
      const access = await accessFor(event, root)
      const text = await readArtifact(access.inputs, path)
      if (access !== (await accessFor(event, root))) throw new Error('Workspace changed.')
      return text
    },
  )
  handle(
    desktopApiIpcChannels.workspaceOpenFrontendArtifacts,
    async (event, root, folder) => {
      const access = await accessFor(event, root)
      const path = await artifactPath(access.inputs, folder, true)
      if (!(await stat(path)).isDirectory() || access !== (await accessFor(event, root)))
        throw new Error('Select a workspace directory.')
      await openFrontendFolder(path, (dir) => shell.openPath(dir))
    },
  )
  handle(desktopApiIpcChannels.workspacePickFrontendSources, async (event, root) => {
    const access = await accessFor(event, root)
    const files = await pickFiles(event, {
      title: 'Add RTL sources',
      multiple: true,
      filters: [
        { name: 'RTL sources and headers', extensions: ['v', 'sv', 'vh', 'svh'] },
      ],
    })
    if (access !== (await accessFor(event, root))) throw new Error('Project changed.')
    return access.pick(files ?? [])
  })
  handle(desktopApiIpcChannels.workspaceSaveFrontendSources, async (event, value) => {
    requireBackendMutationAllowed(event)
    const change = value as FrontendSourceChange
    const access = await accessFor(event, change?.root)
    await access.validate(change, async (paths) => {
      const confirmation = await dialog.showMessageBox(getEventWindow(event), {
        type: 'question',
        title: 'External Frontend Sources',
        message: 'Allow ECC-FE to read these external sources?',
        detail: [
          'ECC-FE checks selected sources and archives removed links. Original files are kept.',
          '',
          ...paths,
        ].join('\n'),
        buttons: ['Cancel', 'Allow read access'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return confirmation.response === 1
    })
    const runtime = services.frontendRpcRuntimeService
    requireBackendMutationAllowed(event)
    if (access !== (await accessFor(event, change.root)))
      throw new Error('Project changed.')
    if (runtime.isWorkspaceRuntimeActive(change.root))
      throw new Error('Wait for the current run to finish.')
    const data = await runtime.updateSources(change)
    const updated = await inspectFrontendInputs(
      change.root,
      async () => data,
      async () => false,
    )
    if (!updated || sourceAccess.get(event.sender) !== access)
      throw new Error('Project changed. Reopen to check the saved inputs.')
    const external = (path: string) => !path.startsWith(change.root + '/')
    if (
      updated.layout === 'workspace' &&
      (change.paths.some(external) || access.inputs.selection?.paths?.some(external))
    ) {
      try {
        await registerProjectRoot(event, change.root)
      } catch (error) {
        throw new Error(
          'Inputs were saved. Reopen the workspace to refresh external access.',
          { cause: error },
        )
      }
      if (sourceAccess.get(event.sender) !== access)
        throw new Error('Workspace changed after saving.')
    }
    if (access.inputs.project) {
      updated.project =
        validateRtlProject(updated.root, await runtime.rtlProject(updated.root)) ??
        undefined
      if (access !== (await accessFor(event, change.root)))
        throw new Error('Workspace changed.')
    }
    if (previews.get(event.sender) === access.inputs) previews.set(event.sender, updated)
    sourceAccess.set(event.sender, new FrontendSourceAccess(updated))
    return updated
  })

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
    previews.delete(_event.sender)
    sourceAccess.delete(_event.sender)
    return registerProjectRoot(_event, path as string)
  })

  async function registerProjectRoot(_event: IpcMainInvokeEvent, path: string) {
    const projectRoot = await services.workspaceService.registerProjectRoot(path)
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
        warnIpcFailure(
          '[workspace] Failed to persist external source approval',
          serializeIpcError(
            error,
            getDesktopOperationContext()?.requestId ?? randomUUID(),
          ),
        )
      }
    }
    return projectRoot
  }

  handle(desktopApiIpcChannels.workspaceRegisterProjectReadRoot, async (_event, path) => {
    return await services.workspaceService.registerProjectReadRoot(path as string)
  })

  handle(desktopApiIpcChannels.workspaceClearProjectRoot, async (event) => {
    const sender = event.sender
    sourceAccess.delete(sender)
    previews.delete(sender)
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

  handle(desktopApiIpcChannels.workspaceUpdateFrontendReview, async (event, update) => {
    requireBackendMutationAllowed(event)
    await services.workspaceService.updateFrontendReview(update as FrontendReviewUpdate)
  })

  handle(
    desktopApiIpcChannels.workspaceWriteProjectTextFile,
    async (event, path, content) => {
      requireBackendMutationAllowed(event)
      const access = sourceAccess.get(event.sender)
      if (
        access?.inputs.sourceRoot &&
        typeof path === 'string' &&
        access.inputs.selection?.paths?.includes(path)
      ) {
        const inputs = access.inputs
        if (access !== (await accessFor(event, inputs.root)))
          throw new Error('Workspace changed.')
        await saveSharedRtl(inputs, path, content, async () => {
          const confirmation = await dialog.showMessageBox(getEventWindow(event), {
            type: 'warning',
            title: 'Save shared RTL source',
            message: 'Save changes to the original file used by live workspaces?',
            detail: path,
            buttons: ['Cancel', 'Save original'],
            cancelId: 0,
            defaultId: 0,
            noLink: true,
          })
          if (confirmation.response !== 1) throw new Error('Original file unchanged.')
          requireBackendMutationAllowed(event)
          if (
            access !== (await accessFor(event, inputs.root)) ||
            inputs.project?.workspaces.some((ws) =>
              rtlRuntime.isWorkspaceRuntimeActive(ws.root),
            )
          )
            throw new Error('Workspace changed or a run started.')
        })
      } else {
        await services.workspaceService.writeProjectTextFile(
          path as string,
          content as string,
        )
      }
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
  services.chipViewerService.onStateChanged = (event) => {
    // P1-N16: Drive both ChipViewerHealthStateMachine and chip-viewer ProcessSupervisor from real runtime state events.
    if (services.chipViewerHealth) {
      services.chipViewerHealth.update({
        processAlive: event.open,
        ipcBound: event.open,
        handshakeOk: event.open,
        snapshotValid: event.open && !event.snapshotUpdating,
        viewportReady: event.open && !event.busy && !event.snapshotUpdating,
      })
    }
    const viewerSupervisor = services.sidecarSupervisors?.['chip-viewer']
    if (viewerSupervisor) {
      if (event.open) {
        if (event.busy || event.snapshotUpdating) viewerSupervisor.markStarting()
        else viewerSupervisor.markReady()
      } else {
        viewerSupervisor.markStopped()
      }
    }
    sendViewerEvent(desktopApiEventChannels.chipViewerStateChanged, event)
  }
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

  handle(
    desktopApiIpcChannels.backendWorkspaceReadQualityAnalysis,
    async (_event, request) => {
      return await services.backendWorkspaceService.readQualityAnalysis(request)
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
    await services.tiers?.discover?.().catch(() => undefined)
    return await services.resourceManagerService.listResources()
  })

  handle(desktopApiIpcChannels.resourcesGet, async (_event, resourceId) => {
    await services.tiers?.discover?.().catch(() => undefined)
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

  const broadcastResourcesChanged = (): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(desktopApiEventChannels.resourcesChanged)
      }
    }
  }

  handle(
    desktopApiIpcChannels.resourcesRemovePdkReference,
    async (_event, resourceId) => {
      const result = await services.resourceManagerService.removePdkReference(
        resourceId as string,
      )
      broadcastResourcesChanged()
      return result
    },
  )

  handle(desktopApiIpcChannels.resourcesImportPdkPath, async (_event, request) => {
    const result = await services.resourceManagerService.importPdkPath(
      (request as ResourceImportPdkRequest).path,
    )
    broadcastResourcesChanged()
    return result
  })

  handle(desktopApiIpcChannels.resourcesImportLocalPath, async (_event, request) => {
    const importRequest = request as ResourceImportLocalRequest
    const result = await services.resourceManagerService.importLocalPath(
      importRequest.resourceId,
      importRequest.path,
    )
    broadcastResourcesChanged()
    return result
  })

  handle(desktopApiIpcChannels.resourcesRefreshRegistry, async () => {
    await services.tiers?.rediscover?.().catch(() => undefined)
    return await services.resourceManagerService.refreshRegistry()
  })

  handle(desktopApiIpcChannels.resourcesCheckUpdates, async (_event, options) => {
    const checkOptions = options as
      | { force?: boolean; refreshRegistry?: boolean }
      | undefined
    if (checkOptions?.force || checkOptions?.refreshRegistry) {
      await services.tiers?.rediscover?.().catch(() => undefined)
    }
    return await services.resourceManagerService.checkResourceUpdates(checkOptions)
  })

  // Registry listings are served cache-first while a background refresh runs;
  // broadcast completed refreshes and runtime/manifest changes so renderers
  // across panels and windows stay synchronized without manual reload.
  services.resourceManagerService.onRegistryChanged(broadcastResourcesChanged)
  services.resourceManagerService.onManifestChanged?.(broadcastResourcesChanged)

  handle(desktopApiIpcChannels.pdkInventoryList, async () => {
    await services.tiers?.discover?.().catch(() => undefined)
    return await services.pdkInventoryService.listInstallations()
  })
  handle(desktopApiIpcChannels.pdkInventoryImport, async (_event, request) => {
    const { root, displayName, familyId, version } = request as PdkImportRequest
    const result = await services.pdkInventoryService.importInstallation({
      root,
      displayName,
      familyId,
      version,
    })
    broadcastResourcesChanged()
    return result
  })
  handle(desktopApiIpcChannels.pdkInventoryLocate, async (_event, request) => {
    const result = await services.pdkInventoryService.locateInstallation(
      request as PdkLocateRequest,
    )
    broadcastResourcesChanged()
    return result
  })
  handle(desktopApiIpcChannels.pdkInventoryRemove, async (_event, installationId) => {
    const result = await services.pdkInventoryService.removeInstallation(
      String(installationId ?? ''),
    )
    broadcastResourcesChanged()
    return result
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
    let deferredPdkBinding: DeferredWorkspacePdkBinding | undefined
    return await executeProductCommand(request, {
      beginCreate: services.workspaceCreationJournal
        ? (createRequest) =>
            deferredPdkBinding
              ? services.workspaceCreationJournal!.begin(ownerWindowId, createRequest, {
                  deferredPdkBinding,
                })
              : services.workspaceCreationJournal!.begin(ownerWindowId, createRequest)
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
        if (!isRecord(request) || request.command !== 'workspace.create') {
          if (createRequest.projectMode === 'create') {
            throw new Error('Workspace update cannot create a Project')
          }
          return await prepareWorkspaceCreateBinding(services, createRequest)
        }
        await authorizeBackendProjectRootForCreate(services, createRequest)
        const plan = await prepareWorkspaceCreateBindingPlan(services, createRequest)
        deferredPdkBinding = plan.deferredPdkBinding
        return plan.request
      },
      finalizeCreate: async (result, creationId) => {
        if (!deferredPdkBinding) return
        const directory = workspaceDirectoryFromResult(result)
        if (!directory) {
          throw new Error('Created Workspace directory is required for PDK binding')
        }
        await commitDeferredWorkspacePdkBinding(services, deferredPdkBinding, directory)
        if (creationId) {
          await services.workspaceCreationJournal!.markPdkBindingCommitted(
            creationId,
            ownerWindowId,
          )
        }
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
    const parameters = runtimeRequest.payload.parameters as
      | Record<string, unknown>
      | undefined
    if (parameters?.rtl_project_root || parameters?.rtl_revision) {
      const hello = (await rtlRuntime.rpcHello()) as { capabilities?: string[] }
      if (!hello.capabilities?.includes('project.rtl_history'))
        throw new Error(
          'Update ECC-FE to create a workspace with shared or versioned RTL.',
        )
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

  async function ownedExperiment(event: IpcMainInvokeEvent, workspaceHandle: unknown) {
    if (typeof workspaceHandle !== 'string') throw new Error('Invalid workspace handle.')
    const sub = workspaceHandleSubscriptions.get(workspaceHandle)
    if (!sub || sub.sender !== event.sender || sub.designTool !== 'backend')
      throw new Error('An owned backend workspace is required.')
    const snapshot = await services.eccRuntimeService.workspaceSnapshot({
      workspaceHandle,
    })
    if (
      !snapshot ||
      snapshot.workspaceHandle !== workspaceHandle ||
      typeof snapshot.directory !== 'string' ||
      !sub.directories.has(normalizeWorkspacePath(snapshot.directory)) ||
      workspaceHandleSubscriptions.get(workspaceHandle) !== sub
    )
      throw new Error('Workspace session changed.')
    const project = await services.eccRuntimeService.discoverProject(snapshot.directory)
    const scope = project && {
      projectRoot: project.projectRoot,
      currentDirectory: snapshot.directory,
      isActive(directory: string) {
        return (
          workspaceHandleSubscriptions.get(workspaceHandle) !== sub ||
          backendWorkspaceOpenClaims.has(directory) ||
          Boolean(workspaceWindowRegistry.findWindow(directory)) ||
          [...workspaceHandleSubscriptions.values()].some((session) =>
            session.directories.has(directory),
          )
        )
      },
    }
    return { snapshot, scope }
  }
  async function slimScope(event: IpcMainInvokeEvent, handle: unknown, id: unknown) {
    if (typeof id !== 'string' || !id) throw Error('Invalid workspace ID')
    const { scope } = await ownedExperiment(event, handle)
    if (!scope) throw Error('An owned project is required')
    return { scope, id }
  }
  handle(desktopApiIpcChannels.workspacePreviewSlim, async (event, handle, target) => {
    const { scope, id } = await slimScope(event, handle, target)
    return previewSlim(scope, id)
  })
  handle(
    desktopApiIpcChannels.workspaceSlimIntermediates,
    async (event, handle, target, previewId) => {
      if (typeof previewId !== 'string' || !/^[a-f0-9]{64}$/.test(previewId))
        throw Error('Invalid preview')
      const { scope, id } = await slimScope(event, handle, target)
      return slimIntermediates(scope, id, previewId)
    },
  )

  async function experimentContext(event: IpcMainInvokeEvent, handle: unknown) {
    const { snapshot, scope } = await ownedExperiment(event, handle)
    const [cli, installations] = await Promise.all([
      services.cliInstallerService?.status().catch(() => undefined),
      services.pdkInventoryService.listInstallations().catch(() => []),
    ])
    const manifest = scope
      ? await readProjectManifest(scope.projectRoot).catch(() => undefined)
      : undefined
    const analysis = await services.backendWorkspaceService
      .readEngineeringAnalysis({ workspacePath: snapshot.directory, domain: 'power' })
      .catch(() => undefined)
    return {
      snapshot,
      cli,
      installations,
      manifest,
      slimCandidates:
        manifest && scope ? await slimCandidates(manifest, scope).catch(() => []) : [],
      emir: analysis?.power?.emir,
    }
  }
  handle(desktopApiIpcChannels.workspaceExperimentReadiness, async (event, handle) =>
    experimentReadiness(await experimentContext(event, handle)),
  )
  handle(desktopApiIpcChannels.workspaceExportReceipt, async (event, handle) => {
    const context = await experimentContext(event, handle)
    const version =
      context.cli?.status === 'dev-wrapper' || context.cli?.status === 'ready'
        ? await services.appInfoService.getVersions().catch(() => undefined)
        : undefined
    return exportReceipt({ ...context, runtimeEcc: version?.ecc })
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

  handle(desktopApiIpcChannels.eccMcpGetStatus, async () => {
    if (!services.eccMcpDiscoveryService) {
      throw new Error('ECC MCP discovery service is unavailable.')
    }
    return await services.eccMcpDiscoveryService.getStatus()
  })

  handle(desktopApiIpcChannels.ecosup, async (_event, request) => {
    if (!services.tiers) throw new Error('ecosup unavailable')
    return services.tiers.run(request)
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

  // P1-N16 / SPI-15: Expose live sidecar supervision snapshots + ChipViewer 5-condition health state machine.
  handle(desktopApiIpcChannels.diagnosticsGetSidecarHealth, async () => {
    const sidecars = services.sidecarSupervisors
      ? Object.fromEntries(
          Object.entries(services.sidecarSupervisors).map(([name, supervisor]) => [
            name,
            supervisor.snapshot(),
          ]),
        )
      : {}
    return {
      sidecars,
      chipViewer: services.chipViewerHealth?.snapshot() ?? null,
    }
  })
}

function requireCliInstallerService(
  services: DesktopBridgeServices,
): NonNullable<DesktopBridgeServices['cliInstallerService']> {
  if (!services.cliInstallerService) {
    throw new Error('CLI installer service is unavailable.')
  }
  return services.cliInstallerService
}
