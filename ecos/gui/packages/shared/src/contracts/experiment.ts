import type { CliInstallStatus } from './cliInstaller.ts'
import type { PdkReadiness } from './pdkInventory.ts'

export interface ExperimentScope {
  activeSteps: string[]
  skippedSteps: string[]
  missingChecks: string[]
  emir: 'synthetic' | 'reported' | 'exploratory' | 'unverified' | 'excluded'
}

export interface ExperimentReadiness extends ExperimentScope {
  resumeStep?: string
  cores: number
  freeRamBytes: number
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
