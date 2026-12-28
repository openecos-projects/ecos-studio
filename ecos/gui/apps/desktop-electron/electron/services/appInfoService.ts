import { spawn as spawnChild } from 'node:child_process'
import type { VersionInfo } from '@ecos-studio/shared'

type SpawnLike = typeof spawnChild
type EccComponentVersions = Pick<
  VersionInfo,
  'runtime' | 'ecc' | 'placeopt' | 'dreamplace' | 'eccTools'
>

export interface AppInfoServiceOptions {
  appVersionProvider: () => string
  command?: string
  env?: NodeJS.ProcessEnv
  envProvider?: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  resolveCommand?: () => string | null | Promise<string | null>
  spawn?: SpawnLike
}

const UNKNOWN_VERSION = 'unknown'
const DEFAULT_RUNTIME = 'ECC CLI'

function dataToString(data: unknown): string {
  return Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function parseLegacyEccVersion(stdout: string): string {
  const version = stdout.trim()
  return version.startsWith('ecc ') ? version.slice(4).trim() : version
}

export class AppInfoService {
  private readonly appVersionProvider: () => string
  private readonly command: string
  private readonly env: NodeJS.ProcessEnv
  private readonly envProvider:
    | (() => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>)
    | null
  private readonly resolveCommand: (() => string | null | Promise<string | null>) | null
  private readonly spawnImpl: SpawnLike

  constructor(options: AppInfoServiceOptions) {
    this.appVersionProvider = options.appVersionProvider
    this.command = options.command ?? 'ecc'
    this.env = { ...(options.env ?? process.env) }
    this.envProvider = options.envProvider ?? null
    this.resolveCommand = options.resolveCommand ?? null
    this.spawnImpl = options.spawn ?? spawnChild
  }

  async getVersions(): Promise<VersionInfo> {
    const eccVersions = await this.getEccVersions()

    return {
      ...eccVersions,
      gui: this.appVersionProvider(),
    }
  }

  private async getEccVersions(): Promise<EccComponentVersions> {
    const structuredVersions = await this.getStructuredEccVersions()
    if (structuredVersions !== null) {
      return structuredVersions
    }

    return {
      ecc: await this.getLegacyEccVersion(),
      eccTools: UNKNOWN_VERSION,
      runtime: DEFAULT_RUNTIME,
    }
  }

  private async versionPayload() {
    const stdout = await this.runEccCommand(['version', '--json'])
    if (stdout === null || !stdout.trim()) {
      return null
    }

    let payload: unknown
    try {
      payload = JSON.parse(stdout)
    } catch {
      return null
    }

    if (!isRecord(payload)) {
      return null
    }

    return payload
  }

  async priorsFingerprint() {
    const payload = await this.versionPayload()
    return {
      eccVersion: stringValue(payload?.version ?? payload?.ecc, ''),
      buildCommit: stringValue(payload?.commit ?? payload?.build_commit, ''),
    }
  }

  private async getStructuredEccVersions(): Promise<EccComponentVersions | null> {
    const payload = await this.versionPayload()
    if (!payload) return null
    const placeopt = stringValue(payload.placeopt, '')
    const dreamplace = stringValue(payload.dreamplace, '')
    return {
      ...(placeopt && { placeopt }),
      ...(dreamplace && { dreamplace }),
      ecc: stringValue(payload.version ?? payload.ecc, UNKNOWN_VERSION),
      eccTools: stringValue(payload.ecc_tools, UNKNOWN_VERSION),
      runtime: DEFAULT_RUNTIME,
    }
  }

  private async getLegacyEccVersion(): Promise<string> {
    const stdout = await this.runEccCommand(['--version'])
    if (stdout === null) {
      return UNKNOWN_VERSION
    }

    return parseLegacyEccVersion(stdout) || UNKNOWN_VERSION
  }

  private async runEccCommand(args: string[]): Promise<string | null> {
    let command = this.command
    let env = this.env
    try {
      if (this.resolveCommand) {
        const resolved = await this.resolveCommand()
        if (!resolved) return null
        command = resolved
      }
      if (this.envProvider) env = { ...(await this.envProvider()) }
    } catch {
      return null
    }

    return await new Promise((resolve) => {
      let stdout = ''
      const child = this.spawnImpl(command, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      child.stdout?.on('data', (data) => {
        stdout += dataToString(data)
      })

      child.once('error', () => {
        resolve(null)
      })

      child.once('close', (code) => {
        resolve(code === 0 ? stdout : null)
      })
    })
  }
}
