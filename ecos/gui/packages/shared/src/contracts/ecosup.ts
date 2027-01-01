export type PdkTier = 'lite' | 'standard' | 'full'
export type PdkAddition = PdkTier | 'ccs' | 'extra'
export type RuntimeManagementMode =
  | 'detecting'
  | 'ecosup'
  | 'legacy'
  | 'external'
  | 'incompatible'
  | 'unavailable'
export type EcosupSuite = 'backend' | 'agent' | 'cpu-sim' | 'pdk'
export type ResourceProvider = 'ecosup' | 'registry' | 'external'
export type EcosupTaskOrigin =
  | 'pdk'
  | 'agent'
  | 'copilot'
  | 'missing-corner'
  | 'suite'
  | 'migration'
export type EcosupTaskOperation =
  | 'resolve'
  | 'install'
  | 'add'
  | 'doctor'
  | 'checkUpdates'
export type EcosupTaskPhase =
  | 'resolving'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'materializing'
  | 'self_check'
  | 'activating'
  | 'binding'
  | 'cancelling'
export type EcosupTaskOutcome = 'succeeded' | 'cancelled' | 'failed' | 'needs_recovery'
export interface EcosupPlanComponent {
  id: string
  action: 'download' | 'reuse'
  bytes: number
}
export interface EcosupSelection {
  tier?: PdkTier
  withAgent: boolean
  withCpuSim: boolean
  ccs: string[]
  eccOnly: boolean
}
export interface EcosupPlan {
  planId: string
  snapshotDigest: string
  selection: EcosupSelection
  components: EcosupPlanComponent[]
  downloadBytes: number
  reusedBytes: number
  requiredDiskBytes: number
  availableDiskBytes: number
  cacheAvailableBytes?: number
  diskOk: boolean
}
export interface EcosupComponentProgress {
  id: string
  action: 'download' | 'reuse'
  status: 'pending' | 'downloading' | 'verifying' | 'extracting' | 'reused' | 'done'
  downloadedBytes: number
  totalBytes: number
  speedBps?: number
  mirrorId?: string
}
export interface EcosupTask {
  taskId: string
  revision: number
  operation: EcosupTaskOperation
  origin: EcosupTaskOrigin
  phase: EcosupTaskPhase
  plan?: EcosupPlan
  currentComponent?: string
  components: Record<string, EcosupComponentProgress>
  downloadedBytes: number
  totalBytes: number
  speedBps?: number
  mirrorId?: string
  cancellable: boolean
}
type PreviousActiveState = 'preserved' | 'replaced' | 'restored' | 'absent' | 'unknown'

export interface EcosupTaskResult {
  taskId: string
  operation: EcosupTaskOperation
  outcome: EcosupTaskOutcome
  message?: string
  code?: string
  previousActivePreserved?: boolean
  previousActiveState?: PreviousActiveState
  taxonomyCode?: string
  completedAt: string
}
export interface EcosupMigrationHint extends EcosupSelection {
  previousProfile: string
  previousVersion?: string
  ownership: 'managed' | 'imported' | 'shared-readonly'
  externalPdkRoot?: string
}
export interface EcosupDiscoveryStatus {
  kind:
    | 'detecting'
    | 'ready'
    | 'missing'
    | 'migration_required'
    | 'cli_incompatible'
    | 'error'
  detail?: string
  cliVersion?: string
}
export interface EcosupUpdateInfo {
  status:
    | 'up_to_date'
    | 'update_available'
    | 'incompatible_available'
    | 'channel_older'
    | 'error'
  checkedAt: string
  currentVersion: string
  latestTag?: string
  latestVersion?: string
  latestSnapshotDigest?: string
  detail?: string
}

export type EcosupRequest =
  | {
      action: 'resolve' | 'install'
      tier?: PdkTier
      withAgent?: boolean
      withCpuSim?: boolean
      planId?: string
      origin?: EcosupTaskOrigin
      preservePdk?: boolean
    }
  | { action: 'add'; tier: PdkAddition; origin?: EcosupTaskOrigin }
  | { action: 'status' | 'doctor' | 'list' | 'checkUpdates' }
  | { action: 'cancel'; taskId?: string }

export interface EcosupState {
  /** A host override is configured. This does not attest to PDK readiness. */
  hostPdkConfigured?: boolean
  mode?: RuntimeManagementMode
  selection?: EcosupSelection
  activeTask?: EcosupTask
  preview?: EcosupPlan
  lastResult?: EcosupTaskResult
  discovery?: EcosupDiscoveryStatus
  migration?: EcosupMigrationHint
  updateInfo?: EcosupUpdateInfo
  revision?: number
  available: boolean
  platform?: string
  dataRoot: string
  profile?: string
  snapshot?: string
  tier?: PdkTier
  ccs?: boolean
  agentExecutable?: string | null
  missing?: PdkAddition
  missingFiles?: string[]
}

export type EcosupEvent = { protocol_version: 1 } & (
  | {
      event: 'plan'
      components?: EcosupPlanComponent[]
      disk_ok?: boolean
      cache_available_bytes?: number
      snapshot_digest: string
      download_bytes: number
      reused_bytes: number
      required_disk_bytes: number
      available_disk_bytes: number
    }
  | {
      event: 'download_progress'
      component_id: string
      mirror_id: string
      downloaded_bytes: number
      total_bytes: number
      speed_bps: number
      resumed: boolean
    }
  | { event: 'stage'; component_id: string; phase: string }
  | {
      event: 'mirror_switch'
      from_mirror: string
      to_mirror: string
      reason: string
      component_id: string
    }
  | {
      event: 'error'
      message: string
      code: string
      recoverable: boolean
      previous_active_preserved: boolean
      previous_active_state?: PreviousActiveState
      taxonomy_code?: string
    }
  | {
      event: 'complete'
      ok: boolean
      profile?: string
      snapshot_digest?: string
      pdk_profile?: string
      pdk_root?: string
      trees?: Record<string, string>
      env?: Record<string, string>
    }
  | { event: 'state'; state: EcosupState }
  | { event: 'missing'; tier: PdkAddition; files: string[] }
)
