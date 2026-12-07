import { spawn as spawnChild, type SpawnOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import {
  DESKTOP_CODEX_BIN_SETTING_KEY,
  type DesktopCodexAuthState,
  type DesktopCodexDependencyStatus,
  type DesktopCodexInstallProgressEvent,
  type DesktopSettingsValue,
} from '@ecos-studio/shared'
import type { ModelProfileService } from './modelProfileService'

type SpawnLike = typeof spawnChild
type FetchLike = typeof fetch

export interface CodexDependencySettingsStore {
  delete(key: string): Promise<void>
  get<T extends DesktopSettingsValue = DesktopSettingsValue>(
    key: string,
  ): Promise<T | null>
  set(key: string, value: DesktopSettingsValue): Promise<void>
}

export interface CodexDependencyServiceOptions {
  env?: NodeJS.ProcessEnv
  fetchImpl?: FetchLike
  installRoot?: string
  platform?: NodeJS.Platform
  arch?: string
  profileService: ModelProfileService
  settingsStore: CodexDependencySettingsStore
  spawn?: SpawnLike
  homedir?: () => string
}

const GITHUB_LATEST_DOWNLOAD_BASE =
  'https://github.com/openai/codex/releases/latest/download'
const OPENAI_RELEASES_BASE = 'https://releases.openai.com/codex'

export class CodexDependencyService {
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: FetchLike
  private readonly installRoot: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly profileService: ModelProfileService
  private readonly settingsStore: CodexDependencySettingsStore
  private readonly spawnImpl: SpawnLike
  private readonly resolveHomedir: () => string
  private installPromise: Promise<DesktopCodexDependencyStatus> | null = null
  private progressListeners = new Set<(event: DesktopCodexInstallProgressEvent) => void>()
  private lastProgress: DesktopCodexInstallProgressEvent | null = null

  constructor(options: CodexDependencyServiceOptions) {
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? fetch
    this.installRoot =
      options.installRoot ??
      join(homedir(), '.local', 'share', 'ecos-studio', 'codex-cli')
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.profileService = options.profileService
    this.settingsStore = options.settingsStore
    this.spawnImpl = options.spawn ?? spawnChild
    this.resolveHomedir = options.homedir ?? homedir
  }

  onProgress(listener: (event: DesktopCodexInstallProgressEvent) => void): () => void {
    this.progressListeners.add(listener)
    if (this.lastProgress) listener(this.lastProgress)
    return () => {
      this.progressListeners.delete(listener)
    }
  }

  platformSupportsInstall(): boolean {
    return this.platform === 'linux' && (this.arch === 'x64' || this.arch === 'arm64')
  }

  async getStatus(): Promise<DesktopCodexDependencyStatus> {
    if (this.installPromise) {
      return {
        authState: 'unknown',
        message: this.lastProgress?.message ?? 'Installing Codex CLI…',
        platformSupportsInstall: this.platformSupportsInstall(),
        progressMessage: this.lastProgress?.message,
        progressPhase: this.lastProgress?.phase,
        progressRatio: this.lastProgress?.progress,
        state: 'installing',
      }
    }
    return await this.probeStatus()
  }

  private async probeStatus(): Promise<DesktopCodexDependencyStatus> {
    const profile = await this.profileService.activeProfile()
    const hasApiKey = Boolean(await this.profileService.getApiKey(profile.id))
    const profileStatus = {
      activeProfileId: profile.id,
      hasApiKey,
      apiKeyConfigured: hasApiKey,
    }
    const resolved = await this.resolveBinPath()
    if (!resolved) {
      return {
        authState: 'unknown',
        ...profileStatus,
        message: this.platformSupportsInstall()
          ? 'Codex CLI was not found. Install it in the managed directory or select a local executable.'
          : 'Codex CLI was not found. Install it, then select the local executable.',
        platformSupportsInstall: this.platformSupportsInstall(),
        state: 'missing',
      }
    }

    const version = await this.readVersion(resolved)
    if (!version) {
      return {
        authState: 'unknown',
        ...profileStatus,
        binPath: resolved,
        message:
          'The Codex executable could not run. Reinstall Codex CLI or select a different executable.',
        platformSupportsInstall: this.platformSupportsInstall(),
        state: 'error',
      }
    }

    const authState: DesktopCodexAuthState = hasApiKey
      ? 'authenticated'
      : 'unauthenticated'
    return {
      ...profileStatus,
      authState,
      binPath: resolved,
      message: hasApiKey
        ? `${profile.name} API Key 已配置，Codex CLI 已就绪。`
        : `已选择 ${profile.name}。请填入 API Key 后使用 Agent。`,
      platformSupportsInstall: this.platformSupportsInstall(),
      state: authState === 'authenticated' ? 'ready' : 'needs_api_key',
      version,
    }
  }

  async recheck(): Promise<DesktopCodexDependencyStatus> {
    return await this.getStatus()
  }

  async setBinPath(pathValue: string): Promise<DesktopCodexDependencyStatus> {
    const trimmed = pathValue.trim()
    if (!trimmed) {
      throw new Error('Enter the Codex CLI path')
    }
    const resolved = await this.validateExecutable(
      expandUserPath(trimmed, this.resolveHomedir),
    )
    if (!resolved) {
      throw new Error('The selected path is not an executable Codex CLI')
    }
    await this.settingsStore.set(DESKTOP_CODEX_BIN_SETTING_KEY, resolved)
    return await this.getStatus()
  }

  async resolveEnvironmentForAgent(): Promise<Record<string, string | undefined>> {
    const binPath = await this.resolveBinPath()
    if (!binPath) return {}
    const profile = await this.profileService.activeProfile()
    const apiKey = await this.profileService.getApiKey(profile.id)
    // Managed Codex config contains no key; saved keys live in Studio settings
    // and reach the process through the environment.
    const overrides: Record<string, string | undefined> = {
      ECOS_AGENT_CODEX_BIN: binPath,
      // Reload the provider when a profile changes but CODEX_HOME stays the same.
      ECOS_AGENT_CODEX_PROFILE_REVISION: createHash('sha256')
        .update(JSON.stringify(profile))
        .digest('hex'),
      CODEX_HOME: profile.baseUrl
        ? this.profileService.configHomeFor(profile.id)
        : undefined,
      PATH: prependPath(dirname(binPath), this.env.PATH),
    }
    // Clear stale keys from other profiles; leave the active key untouched when
    // unconfigured so a shell-provided value still works.
    for (const envKey of await this.profileService.knownEnvKeys()) {
      if (envKey !== profile.envKey) overrides[envKey] = undefined
    }
    if (apiKey) overrides[profile.envKey] = apiKey
    return overrides
  }

  async install(): Promise<DesktopCodexDependencyStatus> {
    if (!this.platformSupportsInstall()) {
      throw new Error('This platform does not support installing Codex CLI from Studio')
    }
    if (this.installPromise) {
      return await this.installPromise
    }
    this.installPromise = this.runInstall().finally(() => {
      this.installPromise = null
    })
    return await this.installPromise
  }

  async login(): Promise<DesktopCodexDependencyStatus> {
    const bin = await this.resolveBinPath()
    if (!bin) {
      throw new Error('Install or select Codex CLI first')
    }
    await this.runCommand(bin, ['login'], {
      env: this.commandEnv(bin),
      stdio: 'ignore',
      detached: true,
    }).catch(() => {
      // Browser login may keep the process attached; launching is best-effort.
    })
    // Detached spawn returns immediately; give auth files a brief chance to appear
    // only if the user already completed login in another session.
    return await this.getStatus()
  }

  private async runInstall(): Promise<DesktopCodexDependencyStatus> {
    const assetName = linuxAssetName(this.arch)
    if (!assetName) {
      throw new Error(`Unsupported Linux architecture: ${this.arch}`)
    }

    const downloadsDir = join(this.installRoot, 'downloads')
    const binDir = join(this.installRoot, 'bin')
    const archivePath = join(downloadsDir, assetName)
    const targetBin = join(binDir, 'codex')

    await mkdir(downloadsDir, { recursive: true })
    await mkdir(binDir, { recursive: true })

    this.emitProgress({
      phase: 'downloading',
      message: 'Downloading Codex CLI…',
      progress: 0,
    })

    try {
      await this.downloadCodexArchive(assetName, archivePath, (progress) => {
        this.emitProgress({
          phase: 'downloading',
          message: `Downloading Codex CLI… ${Math.round(progress * 100)}%`,
          progress,
        })
      })
    } catch (error) {
      this.emitProgress({
        phase: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
      throw error
    }

    this.emitProgress({
      phase: 'extracting',
      message: 'Extracting Codex CLI…',
      progress: 0.9,
    })

    const extractDir = await mkdtemp(join(tmpdir(), 'ecos-codex-'))
    try {
      await this.runTarExtract(archivePath, extractDir)
      const extractedBinary = await findExtractedCodexBinary(extractDir)
      if (!extractedBinary) {
        throw new Error('The archive does not contain a Codex executable')
      }
      await mkdir(dirname(targetBin), { recursive: true })
      await rm(targetBin, { force: true })
      await copyFile(extractedBinary, targetBin)
      await chmod(targetBin, 0o755)
    } finally {
      await rm(extractDir, { force: true, recursive: true })
    }

    this.emitProgress({
      phase: 'verifying',
      message: 'Verifying Codex CLI…',
      progress: 0.97,
    })

    const version = await this.readVersion(targetBin)
    if (!version) {
      const error = new Error('Installed Codex CLI could not run')
      this.emitProgress({ phase: 'error', message: error.message })
      throw error
    }

    await this.settingsStore.set(DESKTOP_CODEX_BIN_SETTING_KEY, targetBin)
    this.emitProgress({
      phase: 'done',
      message: `Codex CLI ${version} installed`,
      progress: 1,
    })
    // Avoid getStatus()'s in-flight install short-circuit while installPromise is set.
    return await this.probeStatus()
  }

  private async downloadCodexArchive(
    assetName: string,
    destination: string,
    onProgress: (progress: number) => void,
  ): Promise<void> {
    const urls = [
      `${OPENAI_RELEASES_BASE}/${assetName}`,
      `${GITHUB_LATEST_DOWNLOAD_BASE}/${assetName}`,
    ]
    let lastError: unknown
    for (const url of urls) {
      try {
        await downloadToFile(url, destination, this.fetchImpl, onProgress)
        return
      } catch (error) {
        lastError = error
      }
    }
    throw new Error(
      `Could not download Codex CLI: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    )
  }

  private async resolveBinPath(): Promise<string | null> {
    // Profiles with a managed CODEX_HOME must not run a user-selected codex
    // wrapper that exports its own CODEX_HOME — that would silently defeat the
    // managed config — so the settings-level binary override only applies to
    // the built-in codex profile (no managed config home).
    if ((await this.profileService.activeProfile()).baseUrl === null) {
      const fromSettings = await this.settingsStore.get<string>(
        DESKTOP_CODEX_BIN_SETTING_KEY,
      )
      if (typeof fromSettings === 'string' && fromSettings.trim()) {
        const validated = await this.validateExecutable(
          expandUserPath(fromSettings.trim(), this.resolveHomedir),
        )
        if (validated) return validated
      }
    }

    const fromEnv = this.env.ECOS_AGENT_CODEX_BIN
    if (typeof fromEnv === 'string' && fromEnv.trim()) {
      const validated = await this.validateExecutable(
        expandUserPath(fromEnv.trim(), this.resolveHomedir),
      )
      if (validated) return validated
    }

    const managed = join(this.installRoot, 'bin', 'codex')
    const managedValidated = await this.validateExecutable(managed)
    if (managedValidated) return managedValidated

    const wellKnown = await this.findCodexInDirectories(await this.wellKnownCodexDirs())
    if (wellKnown) return wellKnown

    return await this.whichCodex()
  }

  private async wellKnownCodexDirs(): Promise<string[]> {
    const home = this.resolveHomedir()
    const directories = [
      join(home, '.npm-global', 'bin'),
      join(home, '.volta', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, '.local', 'share', 'pnpm'),
      join(home, '.local', 'bin'),
    ]

    if (this.platform !== 'win32') {
      directories.push('/usr/local/bin', '/opt/homebrew/bin')
    }

    const nvmRoot = join(home, '.nvm', 'versions', 'node')
    try {
      const entries = await readdir(nvmRoot, { withFileTypes: true })
      directories.splice(
        1,
        0,
        ...entries
          .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
          .sort((left, right) =>
            right.name.localeCompare(left.name, undefined, { numeric: true }),
          )
          .map((entry) => join(nvmRoot, entry.name, 'bin')),
      )
    } catch {
      // NVM is optional and its directory may not exist.
    }

    return directories
  }

  private async findCodexInDirectories(
    directories: readonly string[],
  ): Promise<string | null> {
    for (const directory of directories) {
      const validated = await this.validateExecutable(join(directory, 'codex'))
      if (validated) return validated
    }
    return null
  }

  private async whichCodex(): Promise<string | null> {
    const pathValue = this.env.PATH ?? ''
    for (const entry of pathValue.split(delimiter)) {
      if (!entry) continue
      const candidate = join(entry, 'codex')
      const validated = await this.validateExecutable(candidate)
      if (validated) return validated
    }
    return null
  }

  private async validateExecutable(pathValue: string): Promise<string | null> {
    try {
      await access(pathValue)
      const info = await stat(pathValue)
      if (!info.isFile()) return null
      // Best-effort execute bit check; still verify with --version later.
      if ((info.mode & 0o111) === 0) return null
      return pathValue
    } catch {
      return null
    }
  }

  private async readVersion(bin: string): Promise<string | null> {
    try {
      const { stdout } = await this.runCommandCapture(bin, ['--version'], {
        env: this.commandEnv(bin),
        timeoutMs: 8_000,
      })
      const line = stdout.trim().split(/\r?\n/)[0]?.trim()
      return line || null
    } catch {
      return null
    }
  }

  private emitProgress(event: DesktopCodexInstallProgressEvent): void {
    this.lastProgress = event
    for (const listener of this.progressListeners) {
      listener(event)
    }
  }

  private commandEnv(bin: string): NodeJS.ProcessEnv {
    return { ...this.env, PATH: prependPath(dirname(bin), this.env.PATH) }
  }

  private async runTarExtract(archivePath: string, destination: string): Promise<void> {
    await mkdir(destination, { recursive: true })
    await new Promise<void>((resolve, reject) => {
      const child = this.spawnImpl('tar', ['-xf', archivePath, '-C', destination], {
        stdio: 'pipe',
      })
      let stderr = ''
      child.stderr?.on('data', (chunk) => {
        stderr += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`tar failed: ${stderr.trim() || `exit ${code}`}`))
      })
    })
  }

  private runCommand(
    command: string,
    args: string[],
    options: SpawnOptions,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(command, args, {
        ...options,
        env: options.env ?? this.env,
      })
      child.on('error', reject)
      if (options.detached) {
        child.unref()
        resolve()
        return
      }
      child.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`${command} exited with code ${code ?? 'unknown'}`))
      })
    })
  }

  private runCommandCapture(
    command: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(command, args, {
        env: options.env ?? this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const timer =
        options.timeoutMs && options.timeoutMs > 0
          ? setTimeout(() => {
              child.kill()
              reject(new Error(`${command} timed out`))
            }, options.timeoutMs)
          : null
      child.stdout?.on('data', (chunk) => {
        stdout += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      })
      child.stderr?.on('data', (chunk) => {
        stderr += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      })
      child.on('error', (error) => {
        if (timer) clearTimeout(timer)
        reject(error)
      })
      child.on('close', (code) => {
        if (timer) clearTimeout(timer)
        resolve({ code, stdout, stderr })
      })
    })
  }
}

function linuxAssetName(arch: string): string | null {
  if (arch === 'x64') return 'codex-x86_64-unknown-linux-musl.tar.gz'
  if (arch === 'arm64') return 'codex-aarch64-unknown-linux-musl.tar.gz'
  return null
}

function expandUserPath(pathValue: string, resolveHome: () => string): string {
  if (pathValue === '~') return resolveHome()
  if (pathValue.startsWith('~/') || pathValue.startsWith('~\\')) {
    return join(resolveHome(), pathValue.slice(2))
  }
  return pathValue
}

function prependPath(directory: string, pathValue: string | undefined): string {
  const entries =
    pathValue?.split(delimiter).filter((entry) => entry && entry !== directory) ?? []
  return [directory, ...entries].join(delimiter)
}

async function downloadToFile(
  url: string,
  destination: string,
  fetchImpl: FetchLike,
  onProgress: (progress: number) => void,
): Promise<void> {
  const response = await fetchImpl(url, { redirect: 'follow' })
  if (!response.ok) {
    throw new Error(`Download failed with ${response.status}: ${url}`)
  }
  await mkdir(dirname(destination), { recursive: true })
  const totalHeader = response.headers.get('content-length')
  const totalBytes = totalHeader ? Number(totalHeader) : NaN
  if (!response.body) {
    const data = Buffer.from(await response.arrayBuffer())
    await writeFile(destination, data)
    onProgress(1)
    return
  }

  const nodeStream = Readable.fromWeb(
    response.body as import('node:stream/web').ReadableStream,
  )
  const file = createWriteStream(destination)
  let downloaded = 0
  nodeStream.on('data', (chunk: Buffer | string) => {
    downloaded += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk)
    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      onProgress(Math.min(downloaded / totalBytes, 0.99))
    }
  })
  await pipeline(nodeStream, file)
  onProgress(1)
}

async function findExtractedCodexBinary(root: string): Promise<string | null> {
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(root, entry.name)
    if (entry.isFile() && (entry.name === 'codex' || entry.name.startsWith('codex-'))) {
      return fullPath
    }
    if (entry.isDirectory()) {
      const nested = await findExtractedCodexBinary(fullPath)
      if (nested) return nested
    }
  }
  return null
}
