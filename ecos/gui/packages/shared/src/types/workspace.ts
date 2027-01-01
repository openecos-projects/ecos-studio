import type { ProjectManifestMpc, ProjectManifestType } from '../utils/projectManifest'
import type { PdkRequirement } from '../contracts/pdkInventory'
import type { FrontendDesignKind } from '../utils/frontendDesign'
import type { DesignSpecTargets } from '../contracts/studioMeta'

export type WorkspaceStatus =
  | 'success'
  | 'warning'
  | 'failed'
  | 'cancelled'
  | 'running'
  | 'in_progress'
  | 'not_started'

export type DesignTool = ProjectManifestType

export interface WorkspaceSummary {
  id: string
  name: string
  path: string
  lastOpened: string
  designTool?: DesignTool
  workspaceRecognized?: boolean
  pdk?: string
  topModule?: string
  frequencyTarget?: number
  coreUtilization?: number
  status?: WorkspaceStatus
  totalSteps?: number
  completedSteps?: number
  currentStep?: string
  totalRuntime?: string
  cellCount?: number
  frequency?: number
  committedWorkspaceId?: string
  committedRevision?: number
  committedVerifiedAt?: string
  committedFreshness?: 'last-verified' | 'stale'
}

export type GeometryMode = 'eager' | 'lazy' | 'off'

export interface WorkspaceParameters {
  frontend_design_kind?: FrontendDesignKind
  design: string
  description?: string
  top_module: string
  clock: string
  frequency_max: number
  core_utilization: number
  target_density: number
  max_fanout: number
  /** Historical timing optimizer input, retained for workspace reads. */
  hold_margin?: number
  sta_max_parallel_corners?: number
  // 'utilitization' / 'utilitization_margin' are the legacy misspelled forms;
  // keep reading them for at least one release cycle.
  die_area_mode?: 'width_height' | 'utilization_margin' | 'utilitization_margin'
  die_width?: number
  die_height?: number
  utilization?: number
  utilitization?: number
  margin?: number
  manual_macro_placement?: boolean
  geometry_mode?: GeometryMode
  geometry_snapshot?: boolean
  clock_tree?: boolean
  replay_enabled?: boolean
}

export interface WorkspaceConfig {
  directory: string
  designTool?: DesignTool
  frontend_design_kind?: FrontendDesignKind
  cpu_rtl_files?: string[]
  pdk: string
  pdk_root: string
  pdk_installation_id?: string
  pdk_requirement?: PdkRequirement
  parameters: Partial<WorkspaceParameters> & Record<string, unknown>
  origin_def: string
  origin_verilog: string
  rtl_list: string[]
  rtl_import_mode?: 'link' | 'copy'
  rtl_preserve_structure?: boolean
  filelist?: string
  /** ECC-FE handoff manifest (or its directory) for `ecc rtl import --from-fe`. */
  fe_handoff?: string
  design_input_mode?: 'rtl' | 'post_synthesis' | 'def'
  sdc?: string
  pdk_config_mode?: 'default' | 'manual'
  /** External PDK directories (macro LEF/lib pools) declared in ecc.toml. */
  pdk_external_paths?: string[]
  flow_config?: {
    start_step: string
    end_step: string
    steps: string[]
    /** Workspace-local option stored in home/flow.json. */
    step_subprocess?: boolean
  }
  pdk_config?: {
    mode?: 'default' | 'manual'
    tech_lef: string[]
    cell_lef: string[]
    liberty: string[]
  }
  /** Transient complete file set for a Default UI backed by ecc.toml overrides. */
  pdk_effective_resources?: {
    tech_lef: string[]
    cell_lef: string[]
    liberty: string[]
  }
  pdk_json?: string
  mpc?: ProjectManifestMpc | null
  replaceExistingWorkspace?: boolean
  keepReplacementBackup?: boolean
  project_context?: {
    mode: 'select' | 'create'
    project_name: string
    project_root: string
    project_json_path: string
    project_id?: string
  }
  /** Optional project-level Design Spec targets configured when creating a new project. */
  project_spec_targets?: DesignSpecTargets | null
  source_context?: {
    projectName?: string
    projectRoot?: string
    workspaceId?: string
    workspaceName?: string
    workspacePath?: string
    step?: string
    outputPath?: string
    outputType?: string
    startStep?: string
  }
  source_config?: Partial<WorkspaceConfig>
}
