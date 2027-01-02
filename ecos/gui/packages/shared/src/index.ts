export * from './contracts/qualityAnalysis.ts'
export { emirTechnologyProblem, sanitizeDiagnosticText } from './utils/diagnosticText.ts'
export {
  clockConstraintCandidates,
  hasCreateClock,
  inspectClockConstraint,
  reciprocalClockValue,
  rewritePrimaryClockPeriod,
} from './utils/clockInspector.ts'
export type * from './contracts/experiment.ts'
export * from './contracts/timingEstimate.ts'
export * from './contracts/areaEstimate.ts'
export {
  desktopApiEventChannels,
  desktopApiIpcChannels,
} from './constants/ipcChannels.ts'
export type { DesktopShutdownStatus } from './contracts/shutdown.ts'
export type {
  DesktopFrontendWorkspaceTextsRequest,
  DesktopFrontendWorkspaceTextsResult,
} from './contracts/desktopApi.ts'
export type {
  ProjectDoctorCheckResult,
  ProjectDoctorCheckStatus,
  ProjectDoctorFinding,
  ProjectDoctorFixAction,
  ProjectDoctorFixRecord,
  ProjectDoctorRepairResult,
  ProjectDoctorRepairStatus,
} from './contracts/projectDoctor.ts'
export type { ProductCommandRequest } from './contracts/productCommands.ts'
export type {
  WorkspaceCreationModel,
  WorkspaceCreationModelRequest,
} from './contracts/workspaceCreationModel.ts'
export {
  WORKSPACE_FLOW_DEFAULTS,
  normalizeGeometryMode,
  workspaceFlowOverrides,
} from './utils/workspaceFlowDefaults.ts'
export type { WorkspaceParameterCatalogEntry } from './contracts/parameterCatalog.ts'
export {
  assertWorkspaceCreateMaxFanout,
  CTS_MAX_FANOUT_RANGE,
  isCtsMaxFanout,
} from './contracts/ctsMaxFanout.ts'
export {
  buildWorkspaceDisplayKeyIndex,
  buildWorkspaceKnobIndex,
  workspaceParameterCatalogEntries,
} from './contracts/parameterCatalog.ts'
export type {
  BackendWorkspaceArtifactContent,
  BackendWorkspaceArtifactRequest,
  BackendWorkspaceArtifactResult,
  BackendWorkspaceChecklistEvidenceRequest,
  BackendWorkspaceChecklistEvidenceResult,
  BackendWorkspaceInvalidatedEvent,
  BackendWorkspaceOverviewResult,
  BackendWorkspaceQualityAnalysisRequest,
  BackendWorkspaceStepDetailRequest,
  BackendWorkspaceStepDetailResult,
  ChecklistFinding,
  FlowStepSummary,
  FlowStepState,
  MetricComparison,
  MetricValue,
  QorStepSummary,
  ReadIssue,
  ReadSection,
  WorkspaceBaselineComparison,
  WorkspaceArtifactDescriptor,
  WorkspaceChecklistSummary,
  WorkspaceChecklistEvidence,
  WorkspaceConfigurationSummary,
  WorkspaceCongestionStatistic,
  WorkspaceDashboardMetric,
  WorkspaceDatabaseFacts,
  WorkspaceDrcHotspot,
  WorkspaceDrcInsights,
  WorkspaceFlowInsightsSummary,
  WorkspaceFlowSummary,
  WorkspaceLvsInsights,
  WorkspacePhaseTable,
  WorkspaceOverviewCore,
  WorkspaceOverviewIdentity,
  WorkspaceQorSummary,
  WorkspaceResultFreshness,
  WorkspaceRcxInsights,
  WorkspaceStaInsights,
  WorkspaceStaTimingIssue,
  WorkspaceStaTimingIssuesDetail,
  WorkspaceTimingPathsDetail,
  WorkspaceTimingSummaryDetail,
  WorkspaceStepDetail,
} from './contracts/backendWorkspace.ts'
export type * from './contracts/engineeringAnalysis.ts'
export type {
  BackendProjectComparison,
  BackendProjectComparisonInvalidatedEvent,
  BackendProjectComparisonQueryResult,
  BackendProjectComparisonSelectResult,
  BackendProjectActiveOperation,
  BackendProjectExecutionInvalidatedEvent,
  BackendProjectExecutionSnapshot,
  BackendProjectExecutionSnapshotResult,
  ProjectAnalysisArtifactStatus,
  ProjectAnalysisReportItem,
  ProjectAnalysisSnapshot,
  ProjectAnalysisStepSnapshot,
  ProjectAnalysisStatus,
  ProjectQorAnalysisIntegrityIssue,
  ProjectQorBlockingIssue,
  ProjectQorCornerContext,
  ProjectQorDataQuality,
  ProjectQorDelta,
  ProjectQorDetailDescriptor,
  ProjectQorFindingEvidence,
  ProjectQorHardGateFailure,
  ProjectQorHotspot,
  ProjectQorMetricRecord,
  ProjectQorMetricBaselineComparison,
  ProjectQorMissingMetric,
  ProjectQorRegression,
  ProjectQorRisk,
  ProjectQorSignoffReadiness,
  ProjectQorTimingCoverage,
  ProjectQorTimingConstraints,
  ProjectQorTimingIssue,
  ProjectQorTimingSummary,
  ProjectQorTimingTriage,
  ProjectQorTrendPoint,
  ProjectQorTrendSummary,
  ProjectQorTrendWorkspaceSummary,
  ProjectRecommendation,
  ProjectStepComparison,
  ProjectStepStatus,
  QorGateStatus,
  QorMetricCategory,
  QorPolarity,
  QorStatus,
} from './contracts/backendProjectComparison.ts'
export type {
  ProjectWorkspaceFlowState,
  ProjectWorkspaceFlows,
  ProjectWorkspaceFlowsRequest,
} from './contracts/projectWorkspaceFlows.ts'
export { FRONTEND_TOOL_MISSING } from './contracts/designRuntime.ts'
export type {
  DesignRuntimeCancelRequest,
  DesignRuntimeEvent,
  DesignRuntimeFlowRunRequest,
  DesignRuntimeFlowRunStepRequest,
  DesignRuntimeHelloResult,
  DesignRuntimeWorkspaceCreateRequest,
  DesignRuntimeWorkspaceHandleRequest,
  DesignRuntimeWorkspaceInfoRequest,
  DesignRuntimeWorkspaceOpenRequest,
  DesignRuntimeWorkspaceRefreshConfigRequest,
  DesignRuntimeWorkspaceStepOutputsRequest,
} from './contracts/designRuntime.ts'
export type {
  DesktopApi,
  DesktopDirectoryDialogOptions,
  DesktopFileDialogOptions,
  DesktopSaveFileDialogOptions,
  DesktopRtlSourceDialogOptions,
  PickedRtlSources,
  DesktopProjectManagementWorkspaceImportFailureCode,
  DesktopProjectManagementWorkspaceImportResult,
  DesktopProjectTextFileChunk,
  DesktopProjectTextFileTail,
  DesktopSettingsValue,
  ChipViewerOpenRequest,
  ChipViewerOpenResult,
  ChipViewerOpenStatus,
  GdsViewerFindStepResult,
  GdsViewerOpenRequest,
  GdsViewerOpenResult,
  ReplayLoadingProgress,
  PdkDetectedFiles,
  ScannedPdkDirectory,
  ScannedRtlDirectory,
  HdlModuleDiscoveryRequest,
  HdlModuleDiscoveryResult,
  VersionInfo,
  WorkspaceDirectoryReplacement,
  WorkspaceOpenOrFocusResult,
} from './contracts/desktopApi.ts'
export {
  ECC_FLOW_STEPS,
  ECC_LEGACY_RETIRED_FLOW_STEPS,
  ECC_LEGACY_RETIRED_PERSISTED_STEPS,
  isRetiredEccFlowStep,
  flowStepNameMatches,
  persistedStepName,
  rtl2gdsRangeIncludesEmir,
} from './contracts/eccFlowSteps.ts'
export {
  ECC_POST_HARDEN_STEPS,
  ECC_POST_HARDEN_STEP_DIRECTORIES,
  ECC_STEP_DIRECTORIES,
  eccStaTimingIssuesPath,
  eccStepAnalysisPaths,
  resolveEccStepDirectory,
} from './contracts/eccStepDirectories.ts'
export type { EccFlowStepDirectoryRecord } from './contracts/eccStepDirectories.ts'
export type {
  QorReportBottleneckClass,
  QorReportCriticalPathAnatomy,
  QorReportDimension,
  QorReportDimensionKey,
  QorReportDimensionState,
  QorReportDiagnosis,
  QorReportEarlyWarningSeverity,
  QorReportEvidence,
  QorReportFailureDomain,
  QorReportFeature,
  QorReportFeasibility,
  QorReportFeasibilityGate,
  QorReportFeasibilityStatus,
  QorReportFeasibilityVerdict,
  QorReportInflation,
  QorReportIntervention,
  QorReportParamPatch,
  QorReportParamPatchValue,
  QorReportPowerAdvisoryBand,
  QorReportPowerObservation,
  QorReportPowerReferenceKind,
  QorReportPreRouteEarlyWarning,
  QorReportPrescription,
  QorReportPriorsMatchLevel,
  QorReportPriorsSource,
  QorReportScalarSummary,
  QorReportStageTrajectory,
  QorReportStageTrajectoryPoint,
  QorReportSupportingMetric,
  QorReportTimingSlack,
  QorReportV3,
  QorReport,
  QorScoringEngine,
} from './contracts/qorReport.ts'
export { parseQorReport, SUPPORTED_QOR_SCORING_ENGINES } from './contracts/qorReport.ts'
export {
  enrichQorSnapshotExtensionWithReport,
  validQorSnapshotExtension,
} from './utils/qorSnapshotExtension.ts'
export type {
  EccFlowRunRequest,
  EccFlowRunResult,
  EccFlowRunStepRequest,
  EccFlowRunStepResult,
  EccLayoutEditPatch,
  EccLayoutEditApplyRequest,
  EccLayoutEditApplyResult,
  EccLayoutEditVerifyRequest,
  EccLayoutEditVerifyResult,
  EccLayoutEditResetRequest,
  EccLayoutEditResetResult,
  EccBackgroundOperation,
  EccBackgroundFinalization,
  EccBackgroundWorkspaceCreation,
  EccBackgroundOperationInvalidatedEvent,
  EccBackgroundOperationLogResult,
  EccBackgroundOperationOutcome,
  EccBackgroundOperationProjection,
  EccBackgroundOperationRecovery,
  EccEngineeringAnalysisArtifactRef,
  EccEngineeringMetric,
  EccEngineeringSnapshot,
  EccQorSnapshotCriticalPathAnatomy,
  EccQorSnapshotExtension,
  EccQorSnapshotPreRouteEarlyWarning,
  EccQorSnapshotPrescription,
  EccQorSnapshotPriorsSource,
  EccQorSnapshotStageTrajectory,
  EccQorSnapshotStageTrajectoryPoint,
  EccPersistedEngineeringSnapshot,
  EccSnapshotChecklistItem,
  EccSnapshotChecklistProjection,
  EccTimingPreview,
  EccRuntimeError,
  EccRuntimeEvent,
  EccRuntimeInterruptibility,
  EccRuntimeOperation,
  EccRuntimeOperationRequest,
  EccRuntimeOperationState,
  EccCandidateCapabilitiesRequest,
  EccCandidateCapabilitiesResult,
  EccCandidatePatchItem,
  EccCandidateResumeRequest,
  EccCandidateRerunRequest,
  EccRuntimeStartFlowRequest,
  EccWorkspaceCreationStage,
  EccRuntimeStartStepRequest,
  EccRuntimeStepSnapshot,
  EccSignoffReviewDetail,
  EccSignoffReviewStatus,
  EccWorkspaceCloseResult,
  EccWorkspaceCreateRequest,
  EccWorkspaceCreateResult,
  EccWorkspaceConfigurationUpdateRequest,
  EccWorkspaceDeriveRequest,
  EccWorkspaceDeriveResult,
  EccWorkspaceDefViewRequest,
  EccWorkspaceDefViewResult,
  EccWorkspaceExportSignoffRequest,
  EccWorkspaceExportSignoffResult,
  SignoffAdditionalFile,
  EccWorkspaceHandleRequest,
  EccWorkspaceRefreshConfigRequest,
  EccWorkspaceInspectSignoffResult,
  EccWorkspaceInfoRequest,
  EccWorkspaceInfoResult,
  EccWorkspaceOpenRequest,
  EccWorkspaceOpenResult,
  EccWorkspaceParameterRecord,
  EccWorkspaceRefreshConfigResult,
  EccWorkspaceResetFlowResult,
  EccWorkspaceStepConfigurationUpdateRequest,
  EccWorkspaceStepConfigurationReadRequest,
  EccWorkspaceStepConfigurationReadResult,
  EccWorkspaceStepOutputArtifact,
  EccWorkspaceStepOutputsResult,
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
  EccWorkspaceSpecValidationRequest,
  EccWorkspaceSpecValidationResult,
  EccWorkspaceUpdateRequest,
  EccWorkspaceUpdateResult,
  EccWorkspaceRuntimeSnapshot,
} from './contracts/eccRuntime.ts'
export {
  ENGINEERING_SNAPSHOT_MAX_BYTES,
  SNAPSHOT_IDENTITY_MISMATCH,
  SNAPSHOT_REBUILD_REQUIRED,
  classifyWorkspaceOpenError,
  parseEngineeringSnapshotJson,
  validateEngineeringSnapshot,
  type EngineeringSnapshotValidationResult,
  type WorkspaceOpenSnapshotErrorCode,
} from './utils/engineeringSnapshot.ts'
export {
  advisoryStepHasAnomaly,
  isAdvisoryChecklistStep,
  reconcileAdvisoryChecklistFindings,
  reconcileAdvisoryStepChecklistStatus,
} from './utils/advisoryChecklist.ts'
export { engineeringSnapshotMetricStep } from './utils/engineeringMetricStep.ts'
export { qorScalarStatusForScore, type QorScalarStatus } from './utils/qorScoreBands.ts'
export type {
  ResourceAction,
  ResourceImportLocalRequest,
  ResourceInfo,
  ResourceInstallRequest,
  ResourceMirrorMode,
  ResourceJob,
  ResourceList,
  MpcSpecReadResult,
  ResourceOperationResult,
  ResourceStalenessItem,
  ResourceStatus,
  ResourceType,
  ResourceUpdateCheckResult,
  ResourceUpdateKind,
  ResourceUpdatesDetectedEvent,
  ResourceUpdatesDetectedItem,
} from './contracts/resources.ts'
export {
  isResourceStalenessError,
  readResourceStalenessPayload,
  RESOURCE_UPDATE_AVAILABLE,
} from './utils/resourceStaleness.ts'
export type {
  DesktopShellDataEvent,
  DesktopShellExitEvent,
  DesktopShellSession,
  DesktopShellSessionOptions,
} from './contracts/desktopShell.ts'
export type {
  CliInstallSelfCheck,
  CliInstallSource,
  CliInstallState,
  CliInstallerProgressEvent,
  CliManagedInstallSource,
} from './contracts/cliInstaller.ts'
export type {
  EnvironmentDoctorComponent,
  EnvironmentDoctorComponentStatus,
  EnvironmentDoctorResult,
  EnvironmentDoctorStatus,
  EnvironmentDoctorSummary,
} from './contracts/environmentDoctor.ts'
export { normalizeEccVersion } from './utils/eccVersion.ts'
export {
  ECC_BUNDLE_RESOURCE_ID,
  EXPECTED_ECC_BUNDLE_VERSION,
  EXPECTED_ECC_COMMIT,
} from './constants/eccBundle.ts'
export {
  appMenuActionIds,
  desktopMenuEventIds,
  type AppMenuAction,
  type DesktopMenuEventId,
} from './contracts/desktopEvents.ts'
export type {
  ManualPdkConfiguration,
  PdkBinding,
  PdkBindRequest,
  PdkImportRequest,
  PdkInstallationRecord,
  PdkInstallationSnapshot,
  PdkLocateRequest,
  PdkReadiness,
  PdkRequirement,
  PdkResolveBindingRequest,
  PdkWorkspaceValidationRequest,
} from './contracts/pdkInventory.ts'
export type {
  EccPdkOverrides,
  EccWorkspacePdkConfigPersist,
  ProjectEccPdkConfigReadResult,
  ProjectEccPdkConfigWriteRequest,
} from './contracts/projectEccConfig.ts'
export type {
  DesignTool,
  GeometryMode,
  WorkspaceConfig,
  WorkspaceParameters,
  WorkspaceStatus,
  WorkspaceSummary,
} from './types/workspace.ts'
export type {
  WorkspaceDesignFileAddResult,
  WorkspaceDesignFileEntry,
} from './types/designFiles.ts'
export type {
  WorkspaceResourceFile,
  WorkspaceResourceIndex,
  WorkspaceResourceStatus,
  WorkspaceStepInfoRequest,
  WorkspaceStepInfoResult,
  WorkspaceStepResource,
  WorkspaceTechResources,
} from './types/workspaceResources.ts'
export {
  isAbsoluteLocalPath,
  joinLocalPath,
  LocalPathOutsideRootError,
  normalizeLocalPath,
  resolveContainedLocalPath,
} from './utils/localPath.ts'
export { isHdlFilePath } from './utils/hdlPath.ts'
export { isVerilogIdentifier } from './utils/verilogIdentifier.ts'
export {
  projectAnalysisArtifactPolicy,
  projectManagementFrontendWorkspaceSummaryPaths,
  projectManagementStaTimingIssuesPath,
  legacyProjectManagementWorkspaceStepAnalysisSpecs,
  projectManagementWorkspaceStepAnalysisSpecs,
} from './utils/projectManagementSummary.ts'
export {
  checklistDisplayState,
  isChecklistItemBlocked,
  type ChecklistDisplayState,
} from './utils/checklistDisplay.ts'
export { stepAnalysisAvailability } from './utils/projectAnalysisAvailability.ts'
export {
  isValidMpcSpecPath,
  MPC_SPEC_PATHS,
  MPC66_V1_INTERFACE,
  MPC66_V1_PORTS,
  validateMpcManifest,
  validateMpcSpec,
  type MpcContractVersion,
} from './utils/mpcSpec.ts'
export {
  DEFAULT_ICS55_FAMILY_ID,
  DEFAULT_ICS55_VERSION,
  DEFAULT_ICS55_DATA_VERSION,
} from './constants/pdk.ts'
export {
  activeFlowStepRegistry,
  activeFlowStepCanonicalIds,
  isLegacyFlowStep,
  flowStepCanonicalIds,
  flowStepDefinition,
  flowStepRegistry,
  eccFlowStepKey,
  eccCliFlowStepId,
  eccStepDirectoryKey,
  isLayoutFlowStep,
  isObsoleteFlowStepName,
  normalizeFlowState,
  projectStepStatus,
} from './utils/flowStepRegistry.ts'
export {
  normalizeProjectManifestFlowStep,
  normalizeProjectManifestStage,
  parseProjectManifestFlowStep,
  projectManifestForPresentation,
  projectIdFromName,
  projectManifestFlowSteps,
  projectManifestFrontendFlowSteps,
  isProjectManifestType,
  sameProjectManifestFlowStep,
} from './utils/projectManifest.ts'
export type {
  EccProjectManifest,
  ProjectManifestType,
  ProjectManifestStage,
  ProjectManifestFrontendFlowStep,
  ProjectManifest,
  ProjectManifestBaseDesign,
  ProjectManifestFlowStep,
  ProjectManifestMpc,
  ProjectManifestMutation,
  ProjectManifestMutationRequest,
  ProjectManifestMutationResult,
  ProjectRuntimeProcessEntry,
  ProjectManifestWorkspace,
  ProjectManifestWorkspaceStatus,
} from './utils/projectManifest.ts'
export {
  applyProjectManifestMutation as applyFrontendProjectManifestMutation,
  createProjectManifestDraft,
  normalizeProjectManifestMpc,
  parseProjectManifest,
  recordReplacementBackupInManifest,
  registerWorkspaceInManifest,
  serializeProjectManifest,
} from './utils/frontendProjectManifest.ts'
export type {
  DesignReportData,
  DesignReportExportOptions,
  DesignReportFormat,
} from './contracts/designReport.ts'
export {
  canonicalizeStageName,
  extractDesignReportData,
  parsePowerRpt,
  parseQorSummaryRpt,
  parseRuntimeSeconds,
  type ParsedPowerMetrics,
  type ParsedQorSummaryMetrics,
} from './utils/designReportExtract.ts'
export { generateDesignReport } from './utils/designReportFormatters/index.ts'
export {
  normalizeFrontendDesignKind,
  frontendDesignKindFromConfig,
  frontendFlowSteps,
  type FrontendDesignKind,
} from './utils/frontendDesign'

export type * from './contracts/chipViewerVisualIpc.ts'

export * from './contracts/studioMeta.ts'
export type * from './contracts/studioStorage.ts'
export type {
  ProjectSourceFileEntry,
  ProjectSourceFileContent,
  ProjectSourceSearchHit,
  WorkspaceSourceDiffFile,
  WorkspaceSourceDiffResult,
  StudioSourceWriteRequest,
  StudioSourcesApi,
  StudioTemplateScaffoldRequest,
  StudioTemplateScaffoldResult,
} from './contracts/studioSources.ts'
export {
  BUILTIN_DESIGN_TEMPLATES,
  getDesignTemplate,
  type DesignTemplateId,
} from './utils/designTemplates.ts'
export * from './contracts/diagnostics.ts'
export {
  isWorkspaceRepairAction,
  validRepairWorkspaceId,
  isJsonValue,
} from './contracts/workspaceRepair.ts'
export { wirelengthDivisor } from './wirelength.ts'
export {
  ECOS_AGENT_RESOURCE_ID,
  ECC_MCP_DEFAULT_CLOUD_URL,
  ECC_MCP_DEFAULT_TOKEN_ENV,
  type DesktopEccMcpAvailability,
  type DesktopEccMcpMode,
  type DesktopEccMcpPolicy,
  type DesktopEccMcpClientId,
  type AgentLaunch,
  type AgentLaunchSource,
  type DesktopEccMcpStatus,
} from './contracts/eccMcp.ts'
export { buildEccMcpClientSnippet } from './utils/eccMcpConfig.ts'

export { frontendSdcText, type FrontendSdc } from './types/frontendSdc.ts'
export {
  frontendReviewSettings,
  reviewInputError,
  reviewSettingKeys,
  type FrontendReviewSettings,
  type FrontendReviewUpdate,
} from './types/frontendReview.ts'
export {
  frontendInputRoles,
  frontendSourceFolder,
  type FrontendInput,
  type FrontendRtlProject,
  type FrontendRtlRevision,
  type FrontendInputs,
  type FrontendDiskEntry,
  type FrontendSourceChange,
} from './types/frontendInputs.ts'
export type * from './contracts/chipViewerIpc.ts'

export * from './contracts/copilot.ts'
export * from './utils/macroValidation.ts'
export type * from './contracts/aiWorkspace.ts'
export * from './contracts/aiRunner.ts'
export type {
  RuntimeManagementMode,
  EcosupSuite,
  ResourceProvider,
  EcosupTaskOrigin,
  EcosupTaskOperation,
  EcosupTaskPhase,
  EcosupTaskOutcome,
  EcosupPlanComponent,
  EcosupSelection,
  EcosupPlan,
  EcosupComponentProgress,
  EcosupTask,
  EcosupTaskResult,
  EcosupMigrationHint,
  EcosupDiscoveryStatus,
  EcosupUpdateInfo,
  EcosupEvent,
  EcosupRequest,
  EcosupState,
  PdkTier,
  PdkAddition,
} from './contracts/ecosup.ts'
