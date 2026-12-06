import type { EccWorkspacePdkConfigPersist } from './projectEccConfig.ts'
import type { PdkRequirement } from './pdkInventory.ts'

import type { MpcContractVersion } from '../utils/mpcSpec.ts'

export interface EccWorkspaceCreateRequest {
  commandId: string
  targetDirectory: string
  /**
   * Design inputs with role `rtl`/`filelist` on a non-derived create mean
   * "import these sources into the project rtl/ directory" (`ecc rtl import`
   * runs after `ecc init` / before `ecc project apply`, which no longer sets
   * design.rtl). A project that already declares design RTL sends no
   * rtl/filelist inputs; ECC materializes the workspace from ecc.toml.
   */
  workspaceBindings: Record<string, unknown>
  workspaceSpec: Record<string, unknown>
  pdkInstallationId?: string
  pdkRequirement?: PdkRequirement
  projectId?: string
  projectMode?: 'create' | 'select'
  projectName?: string
  projectRoot?: string
  projectMpc?: {
    designIndex?: number
    contractVersion?: MpcContractVersion
    interfaceName?: string
    uid?: string
    cellName?: string
    displayName: string
    resourceId: string
    root: string
    version: string
  }
  deriveFrom?: {
    sourceStep?: string
    workspaceId: string
  }
  /**
   * ecc.toml persistence intent for this create/update. Consumed by the
   * Electron bridge (stripped before the request reaches ECC).
   */
  eccPdkConfig?: EccWorkspacePdkConfigPersist
}

export interface EccWorkspaceOpenRequest {
  directory: string
  workspaceBindings?: Record<string, unknown>
}

export interface EccWorkspaceSpecValidationRequest {
  workspaceSpec: Record<string, unknown>
  workspaceBindings: Record<string, unknown>
}

export interface EccWorkspaceSpecValidationResult {
  issues: Array<{
    code: string
    details: Record<string, unknown>
    path: string
    severity: 'error' | 'warning'
  }>
  resolvedWorkspaceSpec?: Record<string, unknown>
}

/**
 * The request the wizard would submit on Create; `commandId` is not needed
 * because nothing is recorded.
 */
export type EccWorkspaceCreateValidationRequest = Omit<
  EccWorkspaceCreateRequest,
  'commandId'
>

/**
 * Findings from the native preview or a scratch rehearsal. Issue `path` names the ECC command that reported it (`init`,
 * `rtl import`, `project apply`, `workspace create`).
 */
export interface EccWorkspaceCreateValidationResult extends Pick<
  EccWorkspaceSpecValidationResult,
  'issues'
> {
  /**
   * `unavailable`: nothing was checked (unsupported preview, unresolved PDK or
   * MPC selection, or ECC could not run); Create stays enabled.
   */
  availability: 'checked' | 'unavailable'
  /** Steps reported by ECC in the preview or rehearsed flow ledger. */
  plan?: { steps: string[] }
  /** Native preview used the saved configuration before wizard edits take effect. */
  pendingProjectChanges?: boolean
  reason?: string
}

export interface EccWorkspaceUpdateRequest
  extends EccWorkspaceMutationRequest, EccWorkspaceSpecValidationRequest {
  commandId: string
  /**
   * ecc.toml persistence intent for this update. Consumed by the Electron
   * bridge (stripped before the request reaches ECC).
   */
  eccPdkConfig?: EccWorkspacePdkConfigPersist
  /**
   * Keep the replaced Workspace generation as a sibling backup directory.
   * Omitted when false so older ECC runtimes (which reject unknown fields)
   * still accept the update; ECC treats a missing flag as false.
   */
  retainBackup?: boolean
}

export interface EccWorkspaceUpdateResult {
  /** Retained previous-generation directory when the update kept a backup. */
  backupDirectory?: string | null
  directory: string
  executionReadiness?: { ready: boolean; code?: string }
  workspaceId: string
  workspaceRevision: number
}

export interface EccWorkspaceConfigurationUpdateRequest extends EccWorkspaceMutationRequest {
  commandId: string
  configuration: {
    design: Partial<{ name: string; topModule: string; clockPort: string }>
    parameters: Record<string, unknown>
    pdk: Partial<{ familyId: string }>
  }
  pdkRoot?: string
}

export interface EccWorkspaceStepConfigurationUpdateRequest extends EccWorkspaceMutationRequest {
  commandId: string
  /**
   * The caller published the current output of `stepId`; keep that step
   * successful and invalidate only its downstream suffix.
   */
  commitStepOutput?: boolean
  parameters: Record<string, unknown>
  stepId: string
  unsetParameters?: string[]
}

export interface EccWorkspaceStepConfigurationReadRequest extends EccWorkspaceHandleRequest {
  step: string
}

export interface EccWorkspaceParameterRecord {
  applies: string
  choices?: unknown[]
  default: unknown
  description: string
  param: string
  range?: unknown[]
  source?: string
  type: string
  unit?: string
  value: unknown
}

export type EccWorkspaceStepConfigurationReadResult =
  | {
      parameters: EccWorkspaceParameterRecord[]
      status: 'available'
      step: string
      stepId: string
      workspaceId: string
      workspaceRevision: number
    }
  | {
      parameters?: EccWorkspaceParameterRecord[]
      reason: string
      status: 'missing' | 'unavailable'
      step: string
      stepId?: string
      workspaceId?: string
      workspaceRevision?: number
    }

export interface EccWorkspaceHandleRequest {
  workspaceHandle: string
  expectedWorkspaceRevision?: number
}

export interface EccWorkspaceRefreshConfigRequest extends EccWorkspaceHandleRequest {
  force?: boolean
}

export interface EccWorkspaceStepOutputArtifact {
  exists: boolean
  path: string
}

export interface EccWorkspaceStepOutputEntry {
  def: EccWorkspaceStepOutputArtifact | null
  state: string
  step: string
  tool: string
  verilog: EccWorkspaceStepOutputArtifact | null
}

export interface EccWorkspaceStepOutputsResult {
  design: string
  directory: string
  sdc: EccWorkspaceStepOutputArtifact | null
  steps: EccWorkspaceStepOutputEntry[]
}

export interface EccWorkspaceMutationRequest extends EccWorkspaceHandleRequest {
  expectedWorkspaceRevision: number
}

export interface EccWorkspaceInfoRequest extends EccWorkspaceHandleRequest {
  id: string
  step: string
}

export interface SignoffAdditionalFile {
  archivePath: string
  content: string
}

export interface EccWorkspaceExportSignoffRequest extends EccWorkspaceHandleRequest {
  additionalFiles?: SignoffAdditionalFile[]
  outputPath: string
}

export type EccSignoffReviewStatus = 'ready' | 'attention' | 'blocked'

export interface EccSignoffReviewGroup {
  id: 'initial' | 'config' | 'harden' | 'final_design' | 'sta' | 'spef' | 'reports'
  label: string
  status: EccSignoffReviewStatus
  available: number
  expected: number
  summary: string
}

export type EccSignoffReviewDetailKind =
  | 'flow'
  | 'artifact'
  | 'configuration'
  | 'provenance'
  | 'quality_gate'
  | 'report'
  | 'freshness'

export interface EccSignoffReviewEvidence {
  destination?: string
  kind: string
  path: string
  selector?: string
}

export interface EccSignoffReviewDetail {
  kind: EccSignoffReviewDetailKind
  label: string
  location: string
  reason: string
  owner: 'qor' | 'checklist'
  policy: 'block' | 'warn'
  state: 'pass' | 'failed' | 'warning' | 'unavailable'
  evidence: EccSignoffReviewEvidence[]
}

export interface EccSignoffReviewRisk {
  details: EccSignoffReviewDetail[]
  severity: 'blocked' | 'warning'
  title: string
  summary: string
}

export interface EccWorkspaceOpenResult {
  directory: string
  reused?: boolean
  workspaceId?: string
  workspaceHandle: string
  workspaceRevision?: number
}

export interface EccWorkspaceCreateResult extends EccWorkspaceOpenResult {
  creationId?: string
}

export interface EccWorkspaceCloseResult {
  ok: boolean
  retained?: boolean
}

export interface EccWorkspaceInfoResult {
  id: string
  info: unknown
  step: string
}

export interface EccWorkspaceRefreshConfigResult {
  directory: string
  refreshed: boolean
  workspaceRevision?: number
}

export interface EccWorkspaceResetFlowResult {
  directory: string
  workspaceRevision?: number
}

export interface EccWorkspaceDefViewRequest {
  defPath: string
  workspaceHandle: string
}

export interface EccWorkspaceDefViewResult {
  defPath: string
  directory: string
  geometryManifestPath: string
  workspaceHandle: string
}

export interface EccWorkspaceExportSignoffResult {
  outputPath: string
}

export type EccSignoffPackageScope =
  | 'full_rtl2gds'
  | 'continued_from_step'
  | 'bounded_with_lineage'
  | 'post_synthesis_handoff'
  | 'def_handoff'

export interface EccSignoffLineageHop {
  workspaceId: string
  branchStep?: string
  mode?: string
  verified?: string
}

export interface EccSignoffResolvedStep {
  workspace_id: string
  directory: string
  state: string
}

export interface EccSignoffProvenance {
  packageScope: EccSignoffPackageScope | string
  workspaceId: string
  sourceWorkspaceId?: string
  branchStep?: string
  lineage: EccSignoffLineageHop[]
  inheritedSteps: string[]
  resolvedSteps: Record<string, EccSignoffResolvedStep>
  resolvedFromLineage: boolean
}

export interface EccWorkspaceInspectSignoffResult {
  status: EccSignoffReviewStatus
  groups: EccSignoffReviewGroup[]
  risks: EccSignoffReviewRisk[]
  provenance?: EccSignoffProvenance
}
