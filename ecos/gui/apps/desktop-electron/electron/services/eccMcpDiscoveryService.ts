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
import {
  missingAgentPrerequisites,
  missingOptionalFrontendPrerequisites,
} from './agentPrerequisites'

interface Options extends DiscoveryOptions {
  pdkReady?(): boolean | Promise<boolean>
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
  prerequisitesReady: false,
  missingPrerequisites: ['ecos-agent'],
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
  private pending = new Map<string, Promise<DesktopEccMcpStatus>>()

  constructor(private readonly options: Options) {}

  async getStatus(): Promise<DesktopEccMcpStatus> {
    const projectRoot =
      (await this.options.getProjectRoot?.()) ?? this.options.projectRoot
    let env: NodeJS.ProcessEnv
    try {
      env = (await this.options.getEnv?.()) ?? this.options.env ?? process.env
    } catch {
      return {
        ...unavailable,
        availability: 'error',
        detail: 'Could not load the Studio runtime environment.',
      }
    }
    // Coalesce concurrent requests, but never reuse an earlier verification
    // after a tool has been installed or removed.
    const key = JSON.stringify([
      projectRoot,
      env.PATH,
      env.ECC_PDK_ROOT,
      env.ECOS_AGENT_BIN,
      env.ECOS_ECC_BIN,
      env.ECOS_FE_CLI,
      env.ECOS_SLANG,
      env.ECOS_VERILATOR,
      env.CHIPCOMPILER_OSS_CAD_DIR,
      env.CHIPCOMPILER_KEPLER_FORMAL_ROOT,
      env.CHIPCOMPILER_ECC_PLACEOPT_ROOT,
      env.ECC_PLACEOPT_BINARY,
      env.ECOS_SNAPSHOT_DIGEST,
    ])
    const pending = this.pending.get(key)
    if (pending) return pending
    const result = this.discover({ ...this.options, env, projectRoot })
    this.pending.set(key, result)
    try {
      return await result
    } finally {
      this.pending.delete(key)
    }
  }

  private async discover(
    options: Options & { env: NodeJS.ProcessEnv },
  ): Promise<DesktopEccMcpStatus> {
    try {
      const found = await discoverAgent(options)
      const missingPrerequisites = await missingAgentPrerequisites(
        found,
        options.env,
        options.projectRoot,
        options.pdkReady,
      )
      const missingFrontend = found
        ? await missingOptionalFrontendPrerequisites(
            found,
            options.env,
            options.projectRoot,
          )
        : []
      const prerequisitesReady = Boolean(found) && missingPrerequisites.length === 0
      const frontendNote =
        prerequisitesReady && missingFrontend.length > 0
          ? `Optional frontend tools not installed (${missingFrontend.join(', ')}); backend RTL-to-GDS MCP and Copilot are ready.`
          : null
      const detail = prerequisitesReady
        ? [found?.detail, frontendNote].filter(Boolean).join(' ') || null
        : [
            found?.detail,
            'Missing local components: ' +
              missingPrerequisites.join(', ') +
              '. Select “Install missing components” to set up Studio Agent.',
          ]
            .filter(Boolean)
            .join(' ')
      if (!found) return { ...unavailable, missingPrerequisites, detail }
      const { launch, probe } = found
      return {
        ...unavailable,
        availability: prerequisitesReady ? 'ready' : 'prerequisites_missing',
        prerequisitesReady,
        missingPrerequisites,
        mcpSupported: prerequisitesReady,
        launch,
        detail,
        command: launch.command,
        commandSource: launch.source === 'dev' ? 'dev' : 'durable',
        agentVersion: launch.version,
        contractMajor: launch.contractMajor,
        contractDigest: launch.contractDigest,
        eccVersion: probe.eccVersion ?? null,
        localAvailable: prerequisitesReady,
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
