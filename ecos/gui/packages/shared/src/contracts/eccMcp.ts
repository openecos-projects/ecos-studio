export const ECOS_AGENT_RESOURCE_ID = 'tool:ecos-agent'
export const ECC_MCP_DEFAULT_CLOUD_URL = 'https://factory.openecos.com/eda'
export const ECC_MCP_DEFAULT_TOKEN_ENV = 'ECC_API_TOKEN'

export type DesktopEccMcpAvailability =
  | 'ready'
  | 'unsupported_cli'
  | 'missing_cli'
  | 'prerequisites_missing'
  | 'error'
export type DesktopEccMcpMode = 'local' | 'cloud'
export type DesktopEccMcpPolicy = 'read-only' | 'candidate' | 'workspace-write'
export type DesktopEccMcpClientId = 'claude-code' | 'codex' | 'cursor'

export type AgentLaunchSource =
  | 'override'
  | 'managed'
  | 'zipapp'
  | 'path'
  | 'dev'
  | 'legacy-alias'

export interface AgentLaunch {
  command: string
  prefixArgs: string[]
  source: AgentLaunchSource
  version: string
  contractMajor: number
  contractDigest: string
}

export interface DesktopEccMcpStatus {
  agentVersion?: string | null
  contractMajor?: number | null
  contractDigest?: string | null
  launch?: AgentLaunch | null
  prerequisitesReady: boolean
  missingPrerequisites: string[]
  localAvailable?: boolean
  cloudProxyAvailable?: boolean
  backendAvailable?: boolean
  frontendAvailable?: boolean
  missingCapabilities?: string[]
  availability: DesktopEccMcpAvailability
  command: string | null
  commandSource: 'shim' | 'durable' | 'dev' | null
  eccVersion: string | null
  mcpSupported: boolean
  detail: string | null
  defaultCloudUrl: typeof ECC_MCP_DEFAULT_CLOUD_URL
  defaultTokenEnv: typeof ECC_MCP_DEFAULT_TOKEN_ENV
}
