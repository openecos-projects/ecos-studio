export const ECC_MCP_DEFAULT_CLOUD_URL = 'https://factory.openecos.com/eda'
export const ECC_MCP_DEFAULT_TOKEN_ENV = 'ECC_API_TOKEN'

export type DesktopEccMcpAvailability =
  | 'ready'
  | 'unsupported_cli'
  | 'missing_cli'
  | 'error'
export type DesktopEccMcpMode = 'local' | 'cloud'
export type DesktopEccMcpPolicy = 'read-only' | 'candidate' | 'workspace-write'
export type DesktopEccMcpClientId = 'claude-code' | 'codex' | 'cursor'

export interface DesktopEccMcpStatus {
  availability: DesktopEccMcpAvailability
  command: string | null
  commandSource: 'shim' | 'durable' | 'dev' | null
  eccVersion: string | null
  mcpSupported: boolean
  detail: string | null
  defaultCloudUrl: typeof ECC_MCP_DEFAULT_CLOUD_URL
  defaultTokenEnv: typeof ECC_MCP_DEFAULT_TOKEN_ENV
}
