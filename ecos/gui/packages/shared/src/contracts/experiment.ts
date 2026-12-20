import type { CliInstallStatus } from './cliInstaller.ts'
import type { PdkReadiness } from './pdkInventory.ts'

export interface ExperimentScope {
  activeSteps: string[]
  skippedSteps: string[]
  missingChecks: string[]
  emir: 'synthetic' | 'reported' | 'exploratory' | 'unverified' | 'excluded'
}

export interface WorkspaceSlimPreview {
  previewId: string
  reclaimableBytes: number
  targetPaths: string[]
  preservedSummary: { files: number }
}

export interface WorkspaceSlimResult {
  freedBytes: number
  preservedFiles: string[]
}

export interface ExperimentReadiness extends ExperimentScope {
  resumeStep?: string
  cores: number
  freeRamBytes: number
  diskWatermark: 'green' | 'yellow' | 'red' | null
  diskUsedPercent: number | null
  slimCandidates: { id: string; name: string }[]
  freeDiskBytes: number | null
  cells: number | null
  fixedFrame: boolean
  gateEquivalents: number | null
  largeDesignHint: boolean
  hardMacros: boolean
  ecc: CliInstallStatus | 'unknown'
  pdk: PdkReadiness
}

export interface ExperimentApi {
  experimentReadiness(workspaceHandle: string): Promise<ExperimentReadiness>
  exportReceipt(workspaceHandle: string): Promise<{ markdown: string; json: string }>
}
