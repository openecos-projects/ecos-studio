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
export type DesktopRtlStudioGenerateRequest = {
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
  diagnostics?: Pick<RtlStudioSimulationDiagnostics, 'failureKind' | 'failedChecks'>
  simulatorAvailable: boolean
  available: boolean
  passed: boolean
  summary: string
  output?: string
  vcdTail?: string
}
export interface DesktopRtlStudioDraft extends DesktopRtlStudioSimulateRequest {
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
  /** With newProject, projectRoot must be the parent selected in the native target picker. */
  newProject?: DraftProjectSettings
  projectRoot: string
  files: (DesktopRtlFile & { expectedBaseSha256?: string })[]
}
export interface DesktopRtlStudioApplyResult {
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
