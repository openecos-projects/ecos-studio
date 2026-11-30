import type {
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
} from './eccRuntime.ts'
import type { PdkInstallationSnapshot } from './pdkInventory.ts'

export interface WorkspaceCreationModelRequest {
  explicitParameters?: Record<string, unknown>
  flowId?: string
  inputMode?: 'rtl' | 'postSynthesis'
  mpc?: Record<string, unknown> | null
  pdk?: {
    familyId: string
    mode: 'default' | 'manual'
    version?: string | null
  } | null
  projectPresetParameters?: Record<string, unknown>
}

export interface WorkspaceCreationParameter {
  definition: Record<string, unknown> & { id: string }
  state: 'explicit' | 'defaulted' | 'inapplicable'
  source?: 'catalogDefault' | 'projectPreset' | 'user'
  value?: unknown
  inapplicableReason?: string
}

export interface WorkspaceCreationModel {
  controls: {
    flowBoundaries: true
    manualPdkFiles: true
    mpc: true
    pdkVersion: true
  }
  discovery: Record<string, unknown>
  context: Pick<WorkspaceCreationModelRequest, 'flowId' | 'inputMode' | 'mpc' | 'pdk'>
  parameters: WorkspaceCreationParameter[]
  pdkInstallations: PdkInstallationSnapshot[]
}

export interface WorkspaceCreationModelApi {
  get(request?: WorkspaceCreationModelRequest): Promise<WorkspaceCreationModel>
  /**
   * Run Create's ECC commands on a temporary copy of the Project; the real
   * Project is not changed.
   */
  validate(
    request: EccWorkspaceCreateValidationRequest,
  ): Promise<EccWorkspaceCreateValidationResult>
}
