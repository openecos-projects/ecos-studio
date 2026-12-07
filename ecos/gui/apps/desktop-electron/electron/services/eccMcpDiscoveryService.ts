import { spawn } from 'node:child_process'
import {
  ECC_MCP_DEFAULT_CLOUD_URL,
  ECC_MCP_DEFAULT_TOKEN_ENV,
  type CliInstallState,
  type DesktopEccMcpStatus,
} from '@ecos-studio/shared'
import { parseVersionFromSelfCheckDetail, type CliSpawnLike } from './cliSelfCheck'

const PROBE_TIMEOUT_MS = 5000
const MAX_PROBE_OUTPUT = 16_384
const UNSUPPORTED_MCP =
  /(?:no such command|unknown (?:command|subcommand)|invalid choice|unrecognized (?:command|arguments?)):\s*['"]?mcp\b|(?:no such command|unknown (?:command|subcommand))\s+['"]?mcp\b/i

interface EccMcpDiscoveryServiceOptions {
  cliInstallerService: {
    status(): Promise<Pick<CliInstallState, 'shimPath' | 'installedVersion'>>
  }
  resolveDurableEccExecutable(): string | null
  resolveEccExecutable(): string | null
  spawn?: CliSpawnLike
}

interface ProbeResult {
  code: number | null
  output: string
  failure?: 'missing' | 'timeout' | 'process'
}

export class EccMcpDiscoveryService {
  private readonly spawnImpl: CliSpawnLike

  constructor(private readonly options: EccMcpDiscoveryServiceOptions) {
    this.spawnImpl =
      options.spawn ??
      ((command, args, options) =>
        spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }))
  }

  async getStatus(): Promise<DesktopEccMcpStatus> {
    const status: DesktopEccMcpStatus = {
      availability: 'missing_cli',
      command: null,
      commandSource: null,
      eccVersion: null,
      mcpSupported: false,
      detail: null,
      defaultCloudUrl: ECC_MCP_DEFAULT_CLOUD_URL,
      defaultTokenEnv: ECC_MCP_DEFAULT_TOKEN_ENV,
    }

    try {
      const install = await this.options.cliInstallerService.status()
      const shim = install.shimPath
      const durable = shim ? null : this.options.resolveDurableEccExecutable()
      const command = shim ?? durable ?? this.options.resolveEccExecutable()
      if (!command) return { ...status, detail: 'ECC CLI could not be found.' }

      status.command = command
      status.commandSource = shim ? 'shim' : durable ? 'durable' : 'dev'
      status.eccVersion = install.installedVersion
      const [help, version] = await Promise.all([
        this.probe(command, ['mcp', '--help']),
        status.eccVersion ? null : this.probe(command, ['--version']),
      ])
      if (version?.code === 0)
        status.eccVersion = parseVersionFromSelfCheckDetail(version.output)

      if (help.code === 0) {
        return { ...status, availability: 'ready', mcpSupported: true }
      }
      if (help.failure === 'missing') {
        return { ...status, detail: 'The resolved ECC CLI could not be found.' }
      }
      if (UNSUPPORTED_MCP.test(help.output)) {
        return {
          ...status,
          availability: 'unsupported_cli',
          detail: 'This ECC CLI does not support the mcp command.',
        }
      }
      return {
        ...status,
        availability: 'error',
        detail:
          help.failure === 'timeout'
            ? 'The ECC MCP help check timed out after 5 seconds.'
            : 'The ECC MCP help check failed.',
      }
    } catch {
      return { ...status, availability: 'error', detail: 'ECC CLI discovery failed.' }
    }
  }

  private probe(command: string, args: string[]): Promise<ProbeResult> {
    return new Promise((resolve) => {
      let output = ''
      const finish = (result: ProbeResult): void => {
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(
        () => finish({ code: null, output: '', failure: 'timeout' }),
        PROBE_TIMEOUT_MS,
      )
      const onError = (error: NodeJS.ErrnoException): void =>
        finish({
          code: null,
          output: '',
          failure: error.code === 'ENOENT' ? 'missing' : 'process',
        })

      try {
        const child = this.spawnImpl(command, args, {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: PROBE_TIMEOUT_MS,
          killSignal: 'SIGKILL',
        })
        const capture = (chunk: Buffer): void => {
          if (output.length < MAX_PROBE_OUTPUT) {
            output += chunk.toString().slice(0, MAX_PROBE_OUTPUT - output.length)
          }
        }
        child.stdout.on('data', capture)
        child.stderr.on('data', capture)
        child.on('error', onError)
        child.on('close', (code) => finish({ code, output }))
      } catch {
        finish({ code: null, output: '', failure: 'process' })
      }
    })
  }
}
