import {
  ECC_MCP_DEFAULT_CLOUD_URL,
  ECC_MCP_DEFAULT_TOKEN_ENV,
  type DesktopEccMcpStatus,
} from '@ecos-studio/shared'
import {
  discoverAgent,
  IncompatibleContract,
  type DiscoveryOptions,
} from './agentDiscovery'

interface Options extends DiscoveryOptions {
  getEnv?(): Promise<NodeJS.ProcessEnv>
  getProjectRoot?(): Promise<string | undefined>
}

const unavailable: DesktopEccMcpStatus = {
  availability: 'missing_cli',
  command: null,
  commandSource: null,
  eccVersion: null,
  mcpSupported: false,
  agentVersion: null,
  contractMajor: null,
  contractDigest: null,
  launch: null,
  localAvailable: false,
  cloudProxyAvailable: false,
  backendAvailable: false,
  frontendAvailable: false,
  missingCapabilities: ['ecos-agent'],
  detail: 'Install tool:ecos-agent in Resource Manager or set ECOS_AGENT_BIN.',
  defaultCloudUrl: ECC_MCP_DEFAULT_CLOUD_URL,
  defaultTokenEnv: ECC_MCP_DEFAULT_TOKEN_ENV,
}

export class EcosAgentDiscoveryService {
  private cache?: { key: string; until: number; result: Promise<DesktopEccMcpStatus> }

  constructor(private readonly options: Options) {}

  async getStatus(): Promise<DesktopEccMcpStatus> {
    const projectRoot =
      (await this.options.getProjectRoot?.()) ?? this.options.projectRoot
    const env =
      (await this.options.getEnv?.().catch(() => undefined)) ??
      this.options.env ??
      process.env
    const key = JSON.stringify([
      projectRoot,
      env.ECOS_AGENT_BIN,
      env.PATH,
      env.ECOS_ECC_BIN,
      env.ECOS_FE_CLI,
      env.ECOS_SLANG,
      env.CHIPCOMPILER_OSS_CAD_DIR,
    ])
    if (this.cache?.key === key && this.cache.until > Date.now()) return this.cache.result
    const result = this.discover({ ...this.options, env, projectRoot })
    this.cache = { key, until: Infinity, result }
    const status = await result
    if (this.cache?.result === result)
      this.cache.until = status.launch ? Date.now() + 5000 : 0
    return status
  }

  private async discover(options: DiscoveryOptions): Promise<DesktopEccMcpStatus> {
    try {
      const found = await discoverAgent(options)
      if (!found) return { ...unavailable }
      const { launch, probe, detail } = found
      return {
        ...unavailable,
        availability: 'ready',
        mcpSupported: true,
        launch,
        detail,
        command: launch.command,
        commandSource: launch.source === 'dev' ? 'dev' : 'durable',
        agentVersion: launch.version,
        contractMajor: launch.contractMajor,
        contractDigest: launch.contractDigest,
        eccVersion: probe.eccVersion ?? null,
        // Standalone local RTL and waveform tools remain available without ECC.
        localAvailable: true,
        cloudProxyAvailable: probe.cloudProxyAvailable,
        backendAvailable: probe.backendAvailable,
        frontendAvailable: probe.frontendAvailable,
        missingCapabilities: probe.missingCapabilities,
      }
    } catch (error) {
      return {
        ...unavailable,
        availability: error instanceof IncompatibleContract ? 'unsupported_cli' : 'error',
        detail: error instanceof Error ? error.message : 'ecos-agent discovery failed.',
      }
    }
  }
}

export { EcosAgentDiscoveryService as EccMcpDiscoveryService }
