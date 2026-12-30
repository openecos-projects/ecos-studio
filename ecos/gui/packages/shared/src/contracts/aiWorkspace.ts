import type {
  AiPhasedIntakeReport,
  ClosureRecipe9TId,
  DesignabilityFinding,
  RtlStudioSimulationDiagnostics,
} from '@ecos/ai-core'
import type { FastcheckDiagnostic } from './copilot.ts'
import type { ChipViewerOpenResult } from './desktopApi.ts'
import type { ProjectManifestWorkspaceStatus } from '../utils/projectManifest.ts'
import type { QorReportFeasibility } from './qorReport.ts'

export type LocalRtlImportMode = 'reference' | 'copy'
export interface LocalRtlPickRequest {
  suggestedParent?: string
  kind: 'files' | 'directory' | 'target' | 'pdk'
}
export interface LocalRtlPickResult {
  canceled: boolean
  paths: string[]
}
export interface LocalRtlInspectRequest {
  ppaPreflight?: boolean
  targetFrequencyMhz?: number
  sourcePaths: readonly string[]
  /** Authorized existing project root whose RTL sources are inspected directly. */
  projectRoot?: string
  runVerification?: boolean
  topModule?: string
  mpcContract?: DesktopRtlContract
}
export interface DesktopRtlFastcheck {
  available: boolean
  executed: boolean
  passed: boolean
  summary: string
  diagnostics?: FastcheckDiagnostic[]
}
export interface LocalRtlInspectResult {
  ppa?: import('./timingEstimate.ts').PpaPreflightResult
  report: AiPhasedIntakeReport
  files: { path: string; relativePath: string; sizeBytes: number; testbench: boolean }[]
  topCandidates: string[]
  clockCandidates: string[]
  resetCandidates: string[]
  noClockRecommended: boolean
  mpc66: boolean
  designability: DesignabilityFinding[]
  fastcheck?: DesktopRtlFastcheck
}
export type DesktopRtlContract = 'generic' | 'mpc66_v1'
export interface LocalRtlCreateProjectRequest {
  projectName: string
  /** Selected parent directory. A new projectName child is created exclusively. */
  targetDirectory: string
  /** When set, creates a new workspace inside this authorized existing project instead of initializing a new project. */
  existingProjectRoot?: string
  /** Optional target workspace id when creating inside an existing project. */
  workspaceId?: string
  importMode: LocalRtlImportMode
  sourcePaths: readonly string[]
  topModule: string
  clockPort?: string
  frequencyMhz?: number
  noClock: boolean
  mpcContract: DesktopRtlContract
  pdkRoot?: string
}
export interface LocalRtlCreateProjectResult {
  projectPath: string
  workspaceId: string
}
export interface DesktopDemoCreateProjectRequest {
  templateId: string
  targetDirectory: string
  projectName?: string
  pdkRoot?: string
}
export interface DesktopDemoCreateProjectResult {
  projectPath: string
  workspaceId: string
  workspacePath: string
}
export type DesktopRtlTemplate =
  | 'sync_counter_8bit'
  | 'pwm_generator_8bit'
  | 'comb_priority_enc_4bit'
  | 'mpc66_pwm_breather'
export interface DesktopRtlFile {
  path: string
  content: string
}
export interface DesktopRtlStudioSimulateRequest {
  topModule: string
  files: DesktopRtlFile[]
  testbench: DesktopRtlFile
  testbenchTop: string
}
export interface DesktopRtlStudioFilePreview {
  path: string
  kind: 'rtl' | 'testbench'
  status: 'create' | 'overwrite' | 'unchanged'
  isNew: boolean
  baseSha256: string | null
  unifiedDiff: string
  addedLines: number
  removedLines: number
}
export interface DesktopRtlStudioEccTomlPreview {
  eccTomlSha256?: string | null
  manifestSha256?: string | null
  filelistSha256s?: Record<string, string>
  exists: boolean
  willSync: boolean
  currentTopModule: string | null
  nextTopModule: string | null
  currentRtlFiles: string[]
  nextRtlFiles: string[]
  addedRtlFiles: string[]
  clockPort?: string | null
  noClock?: boolean
}
export interface DesktopRtlStudioProjectContextRequest {
  projectRoot: string
}
export interface DesktopRtlStudioProjectFileSummary {
  path: string
  sizeBytes: number
  sha256: string
  testbench: boolean
  inEccToml: boolean
}
export interface DesktopRtlStudioProjectContextResult extends DesktopRtlStudioProjectContextRequest {
  hasEccToml: boolean
  topModule: string | null
  clockPort: string | null
  noClock: boolean
  rtlFiles: string[]
  files: DesktopRtlStudioProjectFileSummary[]
}
export interface DesktopRtlStudioAttemptSummary {
  round: number
  phase: 'initial' | 'mpc66_repair' | 'fastcheck_repair' | 'simulation_repair'
  fastcheckPassed: boolean
  fastcheckErrorCount: number
  mpc66Passed?: boolean
  simulationRan: boolean
  simulationPassed: boolean | null
  failureKind?: RtlStudioSimulationDiagnostics['failureKind']
  note?: string
}
export interface DesktopRtlStudioProjectSyncConfig {
  expectedEccTomlSha256?: string
  expectedManifestSha256?: string
  expectedFilelistSha256s?: Record<string, string>
  syncEccToml?: boolean
  topModule: string
  testbenchPath?: string
  clockPort?: string | null
  noClock?: boolean
}
export interface DesktopRtlStudioPreviewDraftRequest extends DesktopRtlStudioProjectContextRequest {
  files: DesktopRtlFile[]
  testbenchPath?: string
  syncProjectConfig?: DesktopRtlStudioProjectSyncConfig
}
export interface DesktopRtlStudioPreviewDraftResult {
  filePreviews: DesktopRtlStudioFilePreview[]
  eccTomlPreview?: DesktopRtlStudioEccTomlPreview
}
export type DesktopRtlStudioGenerateRequest = {
  projectRoot?: string
  targetFiles?: string[]
  runSimulation?: boolean
  maxFixRounds?: number
  ppaPreflight?: boolean
  targetFrequencyMhz?: number
  mode: 'generate' | 'refine'
  clockMode: 'auto' | 'clocked' | 'no_clock'
  targetContract: DesktopRtlContract
  draft?: DesktopRtlStudioSimulateRequest
} & (
  | { source: 'llm'; prompt: string }
  | { source: 'offline-template'; template: DesktopRtlTemplate }
  | {
      source: 'offline-template'
      mode: 'refine'
      draft: DesktopRtlStudioSimulateRequest
      template?: never
    }
)
export interface DesktopRtlStudioSimulateResult {
  diagnostics?: RtlStudioSimulationDiagnostics
  vcdOversized?: boolean
  simulatorAvailable: boolean
  available: boolean
  passed: boolean
  summary: string
  output?: string
  vcdTail?: string
}
export interface DesktopRtlStudioDraft extends DesktopRtlStudioSimulateRequest {
  readyToApply?: boolean
  verificationPassed?: boolean
  attempts?: DesktopRtlStudioAttemptSummary[]
  filePreviews?: DesktopRtlStudioFilePreview[]
  eccTomlPreview?: DesktopRtlStudioEccTomlPreview
  ppa?: import('./timingEstimate.ts').PpaPreflightResult
  source: DesktopRtlStudioGenerateRequest['source']
  designability: DesignabilityFinding[]
  fastcheck: DesktopRtlFastcheck
  simulation: DesktopRtlStudioSimulateResult
}
export type DraftProjectSettings = Pick<
  LocalRtlCreateProjectRequest,
  'projectName' | 'topModule' | 'clockPort' | 'noClock' | 'frequencyMhz' | 'mpcContract'
> & { testbenchPath: string }
export interface DesktopRtlStudioApplyRequest {
  syncProjectConfig?: DesktopRtlStudioProjectSyncConfig
  /** With newProject, projectRoot must be the parent selected in the native target picker. */
  newProject?: DraftProjectSettings
  projectRoot: string
  files: (DesktopRtlFile & { expectedBaseSha256?: string })[]
}
export interface DesktopRtlStudioApplyResult {
  eccTomlSynced?: boolean
  syncedTopModule?: string
  syncedRtlFiles?: string[]
  project?: LocalRtlCreateProjectResult
  written: { path: string; sha256: string }[]
}

export interface DesktopAutoClosureRequest {
  projectRoot: string
}
export type DesktopClosureRecipe = ClosureRecipe9TId | 'balanced' | 'relaxed' | 'compact'
export interface DesktopAutoClosureLaunchRequest extends DesktopAutoClosureRequest {
  /** Inherit the registered source's floorplan and reuse its completed prefix. */
  sourceWorkspaceId?: string
  prefix: string
  policy: 'candidate' | 'workspace-write'
  recipes?: DesktopClosureRecipe[]
  coreUtil?: number | null
}
export interface DesktopAutoClosureCandidateRequest extends DesktopAutoClosureRequest {
  workspaceId: string
}
export interface DesktopClosureCandidate {
  workspaceId: string
  recipe: DesktopClosureRecipe
  status: ProjectManifestWorkspaceStatus | 'missing'
  score: number | null
  feasibility: QorReportFeasibility['status'] | null
  feasibilityVerdict?: QorReportFeasibility['verdict'] | null
  closureGap?: string | null
  qualityPotentialScore?: number | null
  wns: number | null
  drcCount?: number | null
  area: number | null
  powerUw: number | null
}
export interface DesktopAutoClosureStatusResult {
  candidates: DesktopClosureCandidate[]
  bestWorkspaceId: string | null
  baselineWorkspaceId: string | null
}
export interface AiWorkspaceApi {
  pickLocalRtl(input: LocalRtlPickRequest): Promise<LocalRtlPickResult>
  inspectLocalRtl(input: LocalRtlInspectRequest): Promise<LocalRtlInspectResult>
  createProjectFromIntake(
    input: LocalRtlCreateProjectRequest,
  ): Promise<LocalRtlCreateProjectResult>
  createDemoProject(
    input: DesktopDemoCreateProjectRequest,
  ): Promise<DesktopDemoCreateProjectResult>
  loadProjectRtlContext(
    input: DesktopRtlStudioProjectContextRequest,
  ): Promise<DesktopRtlStudioProjectContextResult>
  previewDraft(
    input: DesktopRtlStudioPreviewDraftRequest,
  ): Promise<DesktopRtlStudioPreviewDraftResult>
  generateDraft(input: DesktopRtlStudioGenerateRequest): Promise<DesktopRtlStudioDraft>
  simulateDraft(
    input: DesktopRtlStudioSimulateRequest,
  ): Promise<DesktopRtlStudioSimulateResult>
  applyDraft(input: DesktopRtlStudioApplyRequest): Promise<DesktopRtlStudioApplyResult>
  launchAutoClosure(
    input: DesktopAutoClosureLaunchRequest,
  ): Promise<DesktopAutoClosureStatusResult>
  autoClosureStatus(
    input: DesktopAutoClosureRequest,
  ): Promise<DesktopAutoClosureStatusResult>
  selectBaseline(
    input: DesktopAutoClosureCandidateRequest,
  ): Promise<DesktopAutoClosureStatusResult>
  openCandidate(input: DesktopAutoClosureCandidateRequest): Promise<ChipViewerOpenResult>
}
