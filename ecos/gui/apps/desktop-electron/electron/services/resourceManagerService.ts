import { explicitFrontendDevelopmentRoot } from './frontendDevelopmentRoot'
import {
  createFrontendRootResolver,
  type FrontendRpcLaunchResolverOptions,
} from './frontendRpcRuntime'
import {
  applyResourcePolicy,
  mergeEcosupTools,
  type ToolInventoryEntry,
  type EcosupRuntimeInfo,
  assertRegistryInstallAllowed,
  isEcosupManagedResourceId,
} from './resourceManagementPolicy'
export type { EcosupBoundToolInfo, EcosupRuntimeInfo } from './resourceManagementPolicy'
import { ecosRoots } from './ecosup/paths'
import {
  downloadVerifiedSource,
  parseMirrors,
  sourceDigests,
  type MirrorMetadata,
} from './resourceSources'
import { hasDownloadMirror, isAbortError } from './resourceDownloadPolicy'
import { pdkDownloadSize, pdkVersionSizes } from './resourceSizeAccounting'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path'
import { homedir } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { electronLogger } from './logger'
import { assertEccCapabilities, cacheEccExecutableCheck } from './cliSelfCheck'
import { executableNameFor } from './cliInstallerArtifacts'
import { sha256File } from './cliInstallerAcquisition'
import { isRelativePathOutsideRoot } from './pathScope'
import {
  ResourceInstallCoordinator,
  type ResourceInstallContext,
  type ResourceInstallSubscriber,
} from './resourceInstallCoordinator'
import { ResourceMetadataRestoreError } from './resourceInstallErrors'
import {
  createMirrorFallbackPreference,
  createResourceMirrorSettings,
  type MirrorFallbackPreference,
} from './mirrorFallbackPreference'
import {
  prepareResourceArchive,
  removeCompletedResourceArchive,
} from './resourceArchiveRecovery'
import { canonicalPdkFamilyId, isIcs55Family, isIcs55ReleaseCandidate } from './ics55Pdk'
import {
  PdkInventoryService,
  type PdkInventoryServiceOptions,
} from './pdkInventoryService'
import { fetchGitHubBranchHead, parseGitHubArchiveCommit } from './mpcUpdateProbe'
import { isUpdateCheckStale } from './resourceUpdatePolicy'
import { includeCrossingTools, reconcileFrontendLocks } from './frontendResourceLocks'
import { requiredToolHealthMarkers, type ToolHealthMarkerKind } from './toolHealthPolicy'
import {
  normalizeEccVersion,
  DEFAULT_ICS55_FAMILY_ID,
  EXPECTED_ECC_BUNDLE_VERSION,
  ECOS_AGENT_RESOURCE_ID,
  MPC_SPEC_PATHS,
  validateMpcManifest,
  type MpcContractVersion,
  type ResourceAction,
  type ResourceInfo,
  type ResourceJob,
  type ResourceList,
  type ResourceMirrorMode,
  type MpcSpecReadResult,
  type ResourceOperationResult,
  type ResourceStatus,
  type ResourceUpdateKind,
  type DesignTool,
  type PdkInstallationSnapshot,
} from '@ecos-studio/shared'

const DEFAULT_REGISTRY_URL = 'https://release.openecos.com/tools/registry.json'
const ALL_PLATFORM = 'all-platform'
const COMMAND_ERROR_OUTPUT_LIMIT = 2048
const SURFER_RELEASE_ASSET_URL =
  'https://github.com/openecos-projects/ecos-resource-assets/releases/download/v0.7.0-ecos/surfer-web-assets-0.7.0-ecos.zip'
const PDK_RESOURCE_FILE_EXTENSIONS = ['.lef', '.lib', '.liberty']
const REGISTRY_CACHE_VERSION = 1
const DOWNLOAD_MAX_ATTEMPTS = 3
const DOWNLOAD_RETRY_DELAY_MS = 250
const REGISTRY_BACKGROUND_REFRESH_TIMEOUT_MS = 30_000
const RESOURCE_UPDATE_REQUEST_TIMEOUT_MS = 8_000

type ResourceInventoryEntry = ToolInventoryEntry | PdkInventoryEntry | MpcInventoryEntry
type ArchiveExtractor = (
  archivePath: string,
  destination: string,
  stripPrefix?: string | null,
  signal?: AbortSignal,
) => Promise<void>
type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandRunnerOptions,
) => Promise<void>
type DownloadProgressListener = (progress: DownloadProgress) => void
type Sha256Verifier = (
  filePath: string,
  expected: string,
  signal?: AbortSignal,
) => Promise<boolean>
type ManifestWriter = (filePath: string, content: string) => Promise<void>

interface CommandRunnerOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

interface DownloadProgress {
  downloadedBytes: number
  progress: number
  totalBytes: number | null
}

interface DownloadHooks {
  /** Fired when a failed attempt is about to be retried (attempt = failed attempt). */
  onRetry?: (attempt: number, maxAttempts: number) => void
  /** Fired once when the download falls back to the mirror URL. */
  onMirrorSwitch?: (mirrorUrl: string) => void
}

class DownloadResponseError extends Error {
  readonly status: number

  constructor(status: number, url: string) {
    super(`Download failed with ${status}: ${url}`)
    this.name = 'DownloadResponseError'
    this.status = status
  }
}

class DownloadSizeMismatchError extends Error {
  constructor(url: string, expectedBytes: number, receivedBytes: number) {
    super(
      `Download size mismatch for ${url}: expected ${expectedBytes} bytes, received ${receivedBytes} bytes`,
    )
    this.name = 'DownloadSizeMismatchError'
  }
}

interface PlatformAssetUpdateSource {
  type: 'github_branch'
  branch: string
}

interface PlatformAsset extends MirrorMetadata {
  url: string
  cnb_url?: string | null
  sha256: string
  sha256_url?: string | null
  size: number | null
  metadata_url?: string | null
  strip_prefix?: string | null
  update_source?: PlatformAssetUpdateSource | null
  packages: RegistryPdkPackage[]
  supplemental_assets: RegistrySupplementalAsset[]
  post_install: RegistryPostInstallStep[]
}

interface ResolvedPlatformAsset extends PlatformAsset {
  commit?: string | null
  built_at?: string | null
}

interface ReleaseMetadata {
  sha256: string
  size: number
  commit: string
  built_at: string
}

interface ResourceUpdateCheckItem {
  resource_id: string
  checked_at: string | null
  sha256: string | null
  status: 'checked' | 'skipped' | 'error'
  update_available: boolean
  error: string | null
  commit?: string | null
  built_at?: string | null
}

interface ResourceUpdateSource {
  url: string
}

interface ToolHealthStatus {
  status: 'ok' | 'missing' | 'invalid'
  detail?: string
  path_exists: boolean
  required_markers: string[]
  missing_markers: string[]
}

type ToolHealthByResourceId = Record<string, ToolHealthStatus>

type CachedResourceUpdateCheckItem = ResourceUpdateCheckItem & {
  update_url: string | null
}

interface ResourceUpdateCheckResult {
  status: string
  checked_count: number
  update_count: number
  diagnostics: string[]
  resources: ResourceUpdateCheckItem[]
}

interface ResourceUpdateCheckOptions {
  force?: boolean
  refreshRegistry?: boolean
}

interface ResourceUpdateCheckCache {
  schema_version: 1
  checked_at: string
  resources: Record<string, CachedResourceUpdateCheckItem>
}

interface ResourceUpdateCheckCandidate {
  resourceId: string
  asset: PlatformAsset
  installedSha256: string
}

interface RegistryPostInstallStep {
  command: string[]
  cwd: string
}

interface RegistrySupplementalAsset extends MirrorMetadata {
  cnb_url?: string | null
  path: string
  url: string
  sha256: string
  size: number | null
}

interface RegistryPdkPackage extends RegistrySupplementalAsset {
  cnb_url: string
  dest: string
}

interface RegistryToolVersion {
  version: string
  platforms: Record<string, PlatformAsset>
  requires: string[]
}

interface RegistryTool {
  name: string
  display_name: string
  description: string
  category: string
  homepage: string
  versions: RegistryToolVersion[]
}

interface RegistryPdkVersion {
  version: string
  platforms: Record<string, PlatformAsset>
  requires: string[]
}

interface RegistryPdk {
  id: string
  display_name: string
  description?: string
  category?: string
  homepage?: string
  versions: RegistryPdkVersion[]
}

interface RegistryMpcVersion {
  version: string
  platforms: Record<string, PlatformAsset>
}

interface RegistryMpc {
  id: string
  display_name: string
  description?: string
  category?: string
  homepage?: string
  versions: RegistryMpcVersion[]
}

export interface ResourceRegistry {
  schema_version: number
  tools: RegistryTool[]
  pdks: RegistryPdk[]
  mpcs: RegistryMpc[]
}

const BUILTIN_MPCS: RegistryMpc[] = [
  {
    id: 'mpc-frame',
    display_name: 'MPC Frame',
    description: 'Multi-project chip frame template and reference SoC design.',
    category: 'mpc',
    homepage: 'https://github.com/openecos-projects/mpc-frame',
    versions: [
      {
        version: '0.1.0',
        platforms: {
          [ALL_PLATFORM]: {
            url: 'https://github.com/openecos-projects/mpc-frame/archive/7555b4053816895919fb1d324d623d46d70dec3d.tar.gz',
            sha256: '34c0013bb5b74876351be6b7cc3885fd5fccb66e6edf9afd15519408a52b5113',
            size: 471915,
            strip_prefix: 'mpc-frame-7555b4053816895919fb1d324d623d46d70dec3d',
            update_source: { type: 'github_branch', branch: 'main' },
            packages: [],
            supplemental_assets: [],
            post_install: [],
          },
        },
      },
    ],
  },
  {
    id: 'mpc-user-kit',
    display_name: 'MPC User Kit (mpc66-v1)',
    description: 'RTL template and simulation kit for the mpc66-v1 macro interface.',
    category: 'mpc',
    homepage: 'https://github.com/openecos-projects/mpc-user-kit',
    versions: [
      {
        version: '0.1.0',
        platforms: {
          [ALL_PLATFORM]: {
            url: 'https://github.com/openecos-projects/mpc-user-kit/archive/a82ac5caf8379090b7017780efe69b51349a601a.tar.gz',
            sha256: '6efced9e5bbb57de9ee2d500ef888845c8b86f8a6c59f82116282c94f2afd74f',
            size: 64276,
            strip_prefix: 'mpc-user-kit-a82ac5caf8379090b7017780efe69b51349a601a',
            update_source: { type: 'github_branch', branch: 'main' },
            packages: [],
            supplemental_assets: [],
            post_install: [],
          },
        },
      },
    ],
  },
]

const LEGACY_BUILTIN_MPC_ARCHIVE_URLS = new Set([
  'https://github.com/openecos-projects/mpc-frame/archive/cc47470b72537ba3f0726468f5d5e27d317d9706.tar.gz',
  BUILTIN_MPCS[0].versions[0].platforms[ALL_PLATFORM].url,
])

const ECOSUP_STANDALONE_TOOL_META: Readonly<
  Record<string, { display_name: string; description: string; category: string }>
> = {
  'ecos-agent': {
    display_name: 'ECOS Agent',
    description: 'Local EDA Agent & ECC MCP runtime managed by ecosup.',
    category: 'agent',
  },
  'ecc-placeopt': {
    display_name: 'ECC PlaceOpt',
    description: 'Placement, clock tree synthesis and routing engine managed by ecosup.',
    category: 'backend',
  },
}

interface PdkInventoryEntry {
  type: 'pdk'
  id: string
  name: string
  pdk_id: string
  version: string
  sha256: string
  size?: number
  source: string
  source_url: string
  canonical_path: string
  path: string
  detected_files: string[]
  detected_file_groups: {
    directories: string[]
    files: string[]
  }
  imported_at: string
  active: boolean
  managed: boolean
  health: string
}

interface MpcInventoryEntry {
  type: 'mpc'
  id: string
  name: string
  version: string
  sha256: string
  source: string
  source_url: string
  path: string
  installed_at: string
  managed: boolean
  health: string
}

interface ResourceManifest {
  schema_version: number
  resources_dir: string
  tools_dir: string
  pdks_dir: string
  mpcs_dir: string
  installed: Record<string, ResourceInventoryEntry>
  pdk_references: PdkProjectReference[]
}

interface PdkProjectReference {
  project_path: string
  pdk_root: string
  resource_id: string
}

interface RegistryState {
  registry: ResourceRegistry | null
  diagnostics: string[]
}

interface RegistryCacheResult {
  registry: ResourceRegistry | null
  diagnostics: string[]
}

export interface ResourceManagerServiceOptions {
  frontendLaunchOptions?: FrontendRpcLaunchResolverOptions
  archiveExtractor?: ArchiveExtractor
  cacheDir?: string
  commandRunner?: CommandRunner
  fetchImpl?: typeof fetch
  manifestWriter?: ManifestWriter
  mirrorFallback?: MirrorFallbackPreference
  pdkInventoryWriter?: PdkInventoryServiceOptions['jsonWriter']
  verifyIcs55Root?: PdkInventoryServiceOptions['verifyIcs55Root']
  pdksDir?: string
  mpcsDir?: string
  registryUrl?: string
  resourceInUse?: (resourceId: string) => boolean | Promise<boolean>
  resourcesDir?: string
  sha256Verifier?: Sha256Verifier
  toolsDir?: string
}

export interface RuntimeEnvOptions {
  platform: NodeJS.Platform
  designTool?: DesignTool
}

export interface RegistryAssetDownloadRequest {
  /** Registry resource id; must be a `tool:` id. */
  resourceId: string
  /** Exact registry version to download; there is no latest fallback. */
  version: string
  destinationDir: string
  listener?: (event: ResourceJob) => void
  signal?: AbortSignal
}

export interface RegistryAssetDownloadResult {
  acceptedDigests?: string[]
  version: string
  sha256: string
  size: number | null
}

export class ResourceManagerService {
  private readonly archiveExtractor: ArchiveExtractor
  private readonly cacheDir: string
  private readonly commandRunner: CommandRunner
  private readonly fetchImpl: typeof fetch
  private readonly manifestPath: string
  private readonly manifestWriter: ManifestWriter
  private readonly mirrorFallback: MirrorFallbackPreference
  private readonly mirrorSettings: ReturnType<typeof createResourceMirrorSettings>
  private readonly mpcsDir: string
  private readonly pdksDir: string
  private readonly pdkInventoryService: PdkInventoryService
  private readonly registryUrl: string
  private readonly resourceInUse: (resourceId: string) => boolean | Promise<boolean>
  private readonly resourcesDir: string
  private readonly sha256Verifier: Sha256Verifier
  private readonly toolsDir: string

  private registryMemory: ResourceRegistry | null = null
  private registryRefreshPromise: Promise<void> | null = null
  private registrySyncedAt = 0
  private updateCheckMemory: ResourceUpdateCheckCache | null = null
  private updateCheckPromise: Promise<ResourceUpdateCheckResult> | null = null
  private readonly installCoordinator = new ResourceInstallCoordinator<
    ResourceJob,
    ResourceOperationResult
  >()
  private manifestOperationPromise: Promise<void> = Promise.resolve()
  private parsedManifest?: { mtimeMs: number; size: number; value: ResourceManifest }
  private externalDownloadPromise: Promise<void> = Promise.resolve()
  private readonly manifestChangeListeners = new Set<() => void | Promise<void>>()
  private readonly registryChangeListeners = new Set<() => void>()
  private ecosupEnabled = false
  private ecosupRoots?: ReturnType<typeof ecosRoots>
  private ecosupRuntime: EcosupRuntimeInfo = { tools: {} }

  private readonly frontendRoot: (env: NodeJS.ProcessEnv) => string | undefined

  constructor(options: ResourceManagerServiceOptions = {}) {
    this.frontendRoot = options.frontendLaunchOptions
      ? createFrontendRootResolver(options.frontendLaunchOptions)
      : explicitFrontendDevelopmentRoot
    this.resourcesDir =
      options.resourcesDir ?? join(xdgStateHome(), 'ecos-studio', 'resources')
    this.toolsDir = options.toolsDir ?? join(xdgDataHome(), 'ecos-studio', 'tools')
    this.pdksDir = options.pdksDir ?? join(xdgDataHome(), 'ecos-studio', 'pdks')
    this.mpcsDir = options.mpcsDir ?? join(xdgDataHome(), 'ecos-studio', 'mpcs')
    this.cacheDir = options.cacheDir ?? join(xdgCacheHome(), 'ecos-studio')
    this.manifestPath = join(this.resourcesDir, 'manifest.json')
    this.pdkInventoryService = new PdkInventoryService({
      inventoryPath: join(this.resourcesDir, 'pdk-inventory.json'),
      legacyManifestPath: this.manifestPath,
      managedRoot: this.pdksDir,
      jsonWriter: options.pdkInventoryWriter,
      verifyIcs55Root: options.verifyIcs55Root,
      legacyCleaner: () => this.removeLegacyPdkManifestData(),
    })
    this.registryUrl =
      options.registryUrl ?? process.env.ECOS_REGISTRY_URL ?? DEFAULT_REGISTRY_URL
    this.resourceInUse = options.resourceInUse ?? (() => false)
    this.commandRunner = options.commandRunner ?? runCommand
    this.fetchImpl = options.fetchImpl ?? fetch
    this.archiveExtractor = options.archiveExtractor ?? extractArchive
    this.sha256Verifier = options.sha256Verifier ?? verifySha256
    this.manifestWriter = options.manifestWriter ?? writeFile
    this.mirrorSettings = createResourceMirrorSettings(
      join(this.resourcesDir, 'download-settings.json'),
    )
    this.mirrorFallback = options.mirrorFallback ?? createMirrorFallbackPreference()
  }

  getMirrorPreference(): Promise<ResourceMirrorMode> {
    return this.mirrorSettings.get()
  }

  setMirrorPreference(mode: ResourceMirrorMode): Promise<ResourceMirrorMode> {
    return this.mirrorSettings.set(mode)
  }

  getStorageRoots(): readonly string[] {
    return [
      this.toolsDir,
      this.pdksDir,
      this.mpcsDir,
      this.cacheDir,
      ...(this.ecosupRoots ? [this.ecosupRoots.cache] : []),
    ]
  }

  getSharedDataRoots(): readonly string[] {
    return this.ecosupRoots ? [this.ecosupRoots.data] : []
  }

  setEcosupEnabled(enabled: boolean, env: NodeJS.ProcessEnv = process.env): void {
    this.ecosupEnabled = enabled
    this.ecosupRoots = enabled ? ecosRoots(env) : undefined
  }

  getPdkInventoryService(): PdkInventoryService {
    return this.pdkInventoryService
  }

  setEcosupRuntime(runtime: EcosupRuntimeInfo | null): void {
    const next: EcosupRuntimeInfo = runtime
      ? {
          tools: Object.fromEntries(
            Object.entries(runtime.tools).map(([key, value]) => [key, { ...value }]),
          ),
          ...(runtime.pdkRoot ? { pdkRoot: resolve(runtime.pdkRoot) } : {}),
        }
      : { tools: {} }
    if (JSON.stringify(this.ecosupRuntime) === JSON.stringify(next)) return
    this.pdkInventoryService.setActiveEcosupRoot(next.pdkRoot)
    this.ecosupRuntime = next
    this.notifyRegistryChanged()
  }

  async listResources(): Promise<ResourceList> {
    const state = await this.fetchRegistry()
    return await this.buildResourceList(state)
  }

  async listCachedResources(): Promise<ResourceList> {
    const registry =
      this.registryMemory ??
      (await this.readCachedRegistry(registryCachePath(this.cacheDir, this.registryUrl)))
        .registry
    return await this.buildResourceList({ registry, diagnostics: [] })
  }

  private async buildResourceList(state: RegistryState): Promise<ResourceList> {
    const pdkInstallations = await this.pdkInventoryService.listInstallations()
    const manifest = await this.readManifest()
    const updateChecks = await this.readUpdateCheckCache()
    const installedTools = mergeEcosupTools(
      this.ecosupRuntime,
      getInstalledTools(manifest),
    )
    const toolHealth = await checkInstalledToolHealth(installedTools)
    const installedMpcs = getInstalledMpcs(manifest)
    const resources: ResourceInfo[] = []
    const registry = state.registry

    for (const tool of registry?.tools ?? []) {
      resources.push(
        this.registryToolToResource(
          tool,
          registry,
          installedTools,
          manifest,
          updateChecks,
          toolHealth,
          pdkInstallations,
        ),
      )
    }
    for (const pdk of registry?.pdks ?? []) {
      if (this.ecosupEnabled && isEcosupManagedResourceId('pdk:' + pdk.id)) continue
      resources.push(
        this.registryPdkToResource(pdk, registry, manifest, toolHealth, pdkInstallations),
      )
    }
    for (const installation of pdkInstallations) {
      const pdk = this.findRegistryPdk(registry, installation.familyId)
      resources.push(
        this.pdkResource(
          installation,
          undefined,
          pdk,
          getUpdateCheck(updateChecks, installation.id),
          this.isPdkInstallActive(installation.familyId, pdk),
        ),
      )
    }
    for (const mpc of state.registry?.mpcs ?? []) {
      const local = installedMpcs[mpc.id]
      if (!local) resources.push(this.registryMpcToResource(mpc))
    }
    for (const [name, entry] of Object.entries(installedTools)) {
      if (!resources.some((resource) => resource.id === `tool:${name}`)) {
        resources.push(
          this.installedToolToResource(name, entry, toolHealth[`tool:${name}`]),
        )
      }
    }
    for (const [id, entry] of Object.entries(installedMpcs)) {
      resources.push(
        await this.mpcEntryToResource(
          id,
          entry,
          this.findRegistryMpc(state.registry, id),
          updateChecks,
        ),
      )
    }

    return {
      diagnostics: state.diagnostics,
      resources,
    }
  }

  async getResource(resourceId: string): Promise<ResourceInfo> {
    if (resourceId.startsWith('pdk:')) {
      const installations = await this.pdkInventoryService.listInstallations()
      const pdkId = pdkIdFromResourceId(resourceId)
      const installation =
        installations.find((candidate) => candidate.id === resourceId) ??
        (isPdkRegistryId(resourceId)
          ? (installations.find(
              (item) =>
                item.familyId === pdkId && item.root === this.ecosupRuntime.pdkRoot,
            ) ?? installations.find((candidate) => candidate.familyId === pdkId))
          : undefined)
      if (installation) {
        const state = await this.fetchRegistry()
        const updateChecks = await this.readUpdateCheckCache()
        const pdk = this.findRegistryPdk(state.registry, installation.familyId)
        return this.pdkResource(
          installation,
          undefined,
          pdk,
          getUpdateCheck(updateChecks, installation.id),
          this.isPdkInstallActive(installation.familyId, pdk),
        )
      }
    }
    const resources = (await this.listResources()).resources
    const resource = resources.find((item) => item.id === resourceId)
    if (!resource) {
      throw new Error(`Resource '${resourceId}' not found`)
    }
    return resource
  }

  async readMpcSpec(resourceId: string): Promise<MpcSpecReadResult> {
    const mpcId = resourceNameFromId(resourceId, 'mpc')
    const manifest = await this.readManifest()
    const entry = manifest.installed[resourceId]
    if (!isMpcEntry(entry)) {
      throw new Error(`MPC '${mpcId}' is not installed`)
    }
    if (!entry.managed || entry.health !== 'ok') {
      throw new Error(`MPC '${mpcId}' is not a healthy managed resource`)
    }

    const mpcPath = this.managedMpcPath(mpcId, entry)
    const { specPath, spec, contractVersion } = await readMpcSpecFromDirectory(
      mpcPath,
      this.mpcsDir,
    )

    return {
      resource_id: resourceId,
      installed_version: entry.version,
      spec_path: specPath,
      contract_version: contractVersion,
      mpc_root: mpcPath,
      spec,
    }
  }

  private managedMpcPath(mpcId: string, entry: MpcInventoryEntry): string {
    const expectedPath = resolveInside(this.mpcsDir, join(mpcId, entry.version))
    const mpcPath = resolve(entry.path)
    if (entry.id !== mpcId || mpcPath !== expectedPath) {
      throw new Error(`MPC '${mpcId}' has an invalid managed path`)
    }
    return mpcPath
  }

  async resolveAgentExecutable(): Promise<string | null> {
    const entry = (await this.readRuntimeManifest()).installed[ECOS_AGENT_RESOURCE_ID]
    if (
      !isToolEntry(entry) ||
      !entry.managed ||
      !entry.active ||
      entry.name !== 'ecos-agent'
    )
      return null
    const expected = join(this.toolsDir, 'ecos-agent', entry.version)
    if (
      dirname(expected) !== join(this.toolsDir, 'ecos-agent') ||
      resolve(entry.path) !== expected
    )
      return null
    if ((await checkToolEntryHealth(entry)).status !== 'ok') return null
    const command = await resolveRuntimeExecutable(entry, process.platform, 'ecos-agent')
    if (!command) return null
    const root = await realpath(entry.path)
    if (root !== join(await realpath(this.toolsDir), 'ecos-agent', entry.version))
      return null
    const path = relative(root, await realpath(command))
    return isAbsolute(path) || path.startsWith('..' + sep) ? null : command
  }

  async createRuntimeEnv(
    baseEnv: NodeJS.ProcessEnv,
    options: RuntimeEnvOptions,
  ): Promise<NodeJS.ProcessEnv> {
    const env = { ...baseEnv }
    const manifest = await this.readRuntimeManifest()
    const toolBinDirs: string[] = []
    const preferredToolBinDirs: string[] = []
    let activeYosysRoot: string | null = null
    let activeSurferRoot: string | null = null
    const frontendResourceRoots: string[] = []
    const frontendResourceHashes: string[] = []
    let activeSocRoot: string | null = null
    let standaloneSlang: string | undefined
    let standaloneVerilator: { executable: string; resourceRoot: string } | null = null
    let bundledVerilator: { executable: string; resourceRoot: string } | null = null

    for (const entry of Object.values(manifest.installed)) {
      if (!isToolEntry(entry) || !entry.active) continue
      if (this.ecosupRuntime.tools[entry.name]) continue
      const toolKind = normalizeToolName(entry.name)
      // Discovery controls managed-vs-PATH precedence independently of other tools.
      if (toolKind === 'ecos-agent') continue
      const health = await checkToolEntryHealth(entry)
      if (health.status !== 'ok') {
        electronLogger.debug(
          '[resources] Skipping runtime tool %s: health=%s missing=%s path=%s',
          entry.name,
          health.status,
          health.missing_markers.join(',') || '-',
          entry.path,
        )
        continue
      }

      if (isFrontendResourceTool(toolKind)) {
        frontendResourceRoots.push(entry.path)
        frontendResourceHashes.push(readSha256(entry.sha256) ?? '')
        if (toolKind.startsWith('ecc-fe-soc-')) {
          activeSocRoot = entry.path
        }
        continue
      }

      if (toolKind === 'surfer') {
        if (await isSurferAssetsRoot(entry.path)) {
          activeSurferRoot = entry.path
        } else {
          electronLogger.debug(
            '[resources] Skipping runtime Surfer assets: missing index.html/surfer.js under %s',
            entry.path,
          )
        }
        continue
      }

      const pathExecutable = await resolveRuntimeExecutable(entry, options.platform)
      const capabilities = detectToolCapabilities(entry)
      const runtimeTools = await resolveRuntimeTools(
        entry,
        capabilities,
        options.platform,
      )
      if (!pathExecutable && runtimeTools.size === 0) {
        electronLogger.debug(
          '[resources] Skipping runtime tool %s: no usable executable found under %s',
          entry.name,
          entry.path,
        )
        continue
      }

      if (pathExecutable) {
        toolBinDirs.push(dirname(pathExecutable))
      }
      for (const executable of runtimeTools.values()) {
        toolBinDirs.push(dirname(executable))
      }
      if (runtimeTools.has('yosys')) {
        activeYosysRoot = entry.path
      }
      if (toolKind === 'kepler-formal') {
        env.CHIPCOMPILER_KEPLER_FORMAL_ROOT = entry.path
      }
      if (options.designTool === 'frontend') {
        // ECC-FE resolves these selectors before PATH. Respect explicit selections.
        const selector =
          toolKind === 'clockcross'
            ? 'ECOS_CLOCKCROSS'
            : toolKind === 'rtl-buddy-cdc'
              ? 'ECOS_RTL_BUDDY_CDC'
              : undefined
        if (selector && !env[selector]?.trim()) {
          const executable = await resolveRuntimeExecutable(
            entry,
            options.platform,
            toolKind,
          )
          if (executable) env[selector] = executable
        }
      }
      const slangExecutable = runtimeTools.get('slang')
      if (slangExecutable) {
        env.ECOS_SLANG = slangExecutable
        if (toolKind === 'slang') standaloneSlang = slangExecutable
      }
      const verilatorExecutable = runtimeTools.get('verilator')
      if (verilatorExecutable) {
        const candidate = {
          executable: verilatorExecutable,
          resourceRoot: join(entry.path, 'share', 'verilator'),
        }
        if (toolKind === 'verilator') {
          standaloneVerilator = candidate
          preferredToolBinDirs.push(dirname(verilatorExecutable))
        } else {
          bundledVerilator = candidate
        }
      }
      const eccFeExecutable = runtimeTools.get('ecc-fe')
      if (eccFeExecutable) {
        env.ECOS_FE_CLI = eccFeExecutable
        env.ECOS_FE_COMPILER_ROOT = entry.path
        // Include identity when selecting the compiler for terminal and CLI use too.
        env.ECOS_FE_RUNTIME_SHA256 = readSha256(entry.sha256) ?? ''
      }
      if (runtimeTools.has('riscv-toolchain')) {
        const prefix = detectRiscvPrefix(entry.detected_executables, entry.executable)
        if (prefix) {
          env.RISCV_PREFIX = prefix
        }
        env.RISCV = entry.path
        env.RISCV_TOOLCHAIN = entry.path
      }
    }

    // Use the same frontend in Studio, the integrated terminal and ECC's fe delegate.
    const developmentRoot = this.frontendRoot(env)
    // A same-path compiler update should restart only the frontend sidecar.
    if (options.designTool !== 'frontend') delete env.ECOS_FE_RUNTIME_SHA256
    if (developmentRoot) {
      const command = join(developmentRoot, 'bin', 'ecc-fe')
      if (await isUsableExecutable(command, options.platform)) {
        env.ECOS_FE_CLI = command
        env.ECOS_FE_COMPILER_ROOT = developmentRoot
        delete env.ECOS_FE_RUNTIME_SHA256
        preferredToolBinDirs.unshift(dirname(command))
      }
    }
    if (env.ECOS_FE_COMPILER_ROOT && env.ECOS_FE_CLI) {
      env.CHIPCOMPILER_ECC_FE_ROOT = env.ECOS_FE_COMPILER_ROOT
    }

    if (toolBinDirs.length > 0 || preferredToolBinDirs.length > 0) {
      const pathKey = pathKeyForRuntimeEnv(env)
      env[pathKey] = mergeRuntimePath(
        env[pathKey] ?? '',
        [...preferredToolBinDirs, ...toolBinDirs],
        options.platform,
      )
    }

    // Match ECC-FE's standalone preference even when the suite is listed last.
    if (options.designTool === 'frontend' && standaloneSlang)
      env.ECOS_SLANG = standaloneSlang
    const activeVerilator = standaloneVerilator ?? bundledVerilator
    if (activeVerilator) {
      env.ECOS_VERILATOR = activeVerilator.executable
      env.VERILATOR_ROOT = activeVerilator.resourceRoot
    }

    if (activeYosysRoot) {
      env.CHIPCOMPILER_OSS_CAD_DIR = activeYosysRoot
      env.ECOS_ELECTRON_OSS_CAD_DIR = activeYosysRoot
    }
    if (activeSurferRoot) {
      env.ECOS_SURFER_ASSETS_PATH = activeSurferRoot
    }
    if (frontendResourceRoots.length > 0) {
      if (options.designTool === 'frontend') {
        // The sidecar compares its launch environment, even for in-place updates.
        env.ECOS_FE_RESOURCE_SHA256S = frontendResourceHashes.join(',')
      }
      env.ECOS_FE_RESOURCE_ROOTS = mergePathList(
        env.ECOS_FE_RESOURCE_ROOTS ?? '',
        frontendResourceRoots,
        options.platform,
      )
    }
    if (activeSocRoot) {
      env.ECOS_FE_SOC_ROOT = activeSocRoot
    }

    return env
  }

  async installResource(
    resourceId: string,
    version?: string,
    listener?: (event: ResourceJob) => void,
    mirrorMode?: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    return await this.runRootInstall(resourceId, version, 'install', listener, mirrorMode)
  }

  private async runRootInstall(
    resourceId: string,
    version: string | undefined,
    action: ResourceAction,
    listener: ((event: ResourceJob) => void) | undefined,
    mirrorMode?: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    assertRegistryInstallAllowed(resourceId, this.ecosupEnabled)
    const mode = mirrorMode ?? (await this.getMirrorPreference())
    if (this.installCoordinator.hasActiveRoot(resourceId)) {
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'waiting_for_active_job',
        progress: 0,
        message: `Waiting for active job: ${resourceNameFromAnyId(resourceId)}...`,
      })
    }
    return await this.installCoordinator.runRoot(
      resourceId,
      listener,
      async (rootSubscriber) => {
        try {
          return await this.installResourceWithDependencies(
            resourceId,
            version,
            action,
            new Set(),
            rootSubscriber,
            mode,
          )
        } catch (error) {
          if (error instanceof ResourceMetadataRestoreError) throw error
          if (!rootSubscriber.signal.aborted) throw error

          const originalMessage = error instanceof Error ? error.message : String(error)
          if (
            originalMessage === `Cancelled download for ${resourceId}` ||
            originalMessage === `Cancelled installation for ${resourceId}`
          ) {
            throw error
          }

          const cancelMessage = `Cancelled installation for ${resourceId}`
          this.publish(rootSubscriber.publish, {
            resource_id: resourceId,
            action,
            phase: 'cancelled',
            progress: 0,
            message: cancelMessage,
            error: cancelMessage,
          })
          throw new Error(cancelMessage, { cause: error })
        }
      },
      mode,
    )
  }

  private async installResourceWithDependencies(
    resourceId: string,
    version: string | undefined,
    action: ResourceAction,
    visiting: Set<string>,
    subscriber: ResourceInstallSubscriber<ResourceJob>,
    mirrorMode: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    if (visiting.has(resourceId)) {
      throw new Error(`Resource dependency cycle detected at ${resourceId}`)
    }

    const operation = await this.resolveInstallOperation(
      resourceId,
      version,
      subscriber.signal,
    )

    assertRegistryInstallAllowed(operation.resourceId, this.ecosupEnabled)
    if (this.installCoordinator.hasActiveOperation(operation.resourceId)) {
      this.publish(subscriber.publish, {
        resource_id: resourceId,
        action,
        phase: 'waiting_for_active_job',
        progress: 0,
        message: `Waiting for active job: ${resourceNameFromAnyId(resourceId)}...`,
      })
    }

    return await this.installCoordinator.runShared(
      operation.resourceId,
      subscriber,
      async (operationContext) =>
        await this.runInstallResourceWithDependencies(
          resourceId,
          operation.version,
          action,
          visiting,
          operationContext,
          mirrorMode,
        ),
      mirrorMode,
    )
  }

  private async resolveInstallOperation(
    resourceId: string,
    requestedVersion?: string,
    signal?: AbortSignal,
  ): Promise<{ resourceId: string; version: string | undefined }> {
    if (!resourceId.startsWith('pdk:')) {
      return { resourceId, version: requestedVersion }
    }

    const pdkId = pdkIdFromResourceId(resourceId)
    if (requestedVersion) {
      return {
        resourceId: managedPdkResourceId(pdkId, requestedVersion),
        version: requestedVersion,
      }
    }

    const state = await this.fetchRegistry(false, signal)
    const pdk = state.registry?.pdks.find((candidate) => candidate.id === pdkId)
    const selectedVersion = selectRegistryVersion(pdk?.versions)?.version
    return {
      resourceId: selectedVersion
        ? managedPdkResourceId(pdkId, selectedVersion)
        : `pdk:${pdkId}`,
      version: selectedVersion,
    }
  }

  private async runInstallResourceWithDependencies(
    resourceId: string,
    version: string | undefined,
    action: ResourceAction,
    visiting: Set<string>,
    context: ResourceInstallContext<ResourceJob>,
    mirrorMode: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    const listener = context.publish
    assertRegistryInstallAllowed(resourceId, this.ecosupEnabled)
    visiting.add(resourceId)
    try {
      throwIfAborted(context.signal)
      const state = await this.fetchRegistry(false, context.signal)
      throwIfAborted(context.signal)
      const manifest = await this.readManifest()
      const toolHealth = await checkInstalledToolHealth(
        mergeEcosupTools(this.ecosupRuntime, getInstalledTools(manifest)),
      )
      const pdkInstallations = await this.pdkInventoryService.listInstallations()
      const dependencies = this.registryRequiresForResource(
        state.registry,
        resourceId,
        version,
      )
      const unsatisfiedDependencies = dependencies.filter((dependencyId) => {
        return !resourceMatchesRegistryLock(
          state.registry,
          manifest,
          dependencyId,
          toolHealth,
          pdkInstallations,
          this.ecosupRuntime,
        )
      })

      if (unsatisfiedDependencies.length > 0) {
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'resolving_dependencies',
          progress: 0,
          message: `Installing or updating ${unsatisfiedDependencies.length} required resource${unsatisfiedDependencies.length === 1 ? '' : 's'}...`,
        })
      }

      for (const [index, dependencyId] of unsatisfiedDependencies.entries()) {
        throwIfAborted(context.signal)
        const latestManifest = await this.readManifest()
        const latestToolHealth = await checkInstalledToolHealth(
          mergeEcosupTools(this.ecosupRuntime, getInstalledTools(latestManifest)),
        )
        const latestPdkInstallations = await this.pdkInventoryService.listInstallations()
        if (
          resourceMatchesRegistryLock(
            state.registry,
            latestManifest,
            dependencyId,
            latestToolHealth,
            latestPdkInstallations,
            this.ecosupRuntime,
          )
        ) {
          continue
        }
        assertRegistryInstallAllowed(dependencyId, this.ecosupEnabled)
        const hasInstalledDependency = dependencyId.startsWith('pdk:')
          ? latestPdkInstallations.some(
              (installation) =>
                installation.familyId === pdkIdFromResourceId(dependencyId),
            )
          : Boolean(latestManifest.installed[dependencyId])
        const dependencyAction: ResourceAction = hasInstalledDependency
          ? 'update'
          : 'install'
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'installing_dependency',
          progress: Math.min(
            0.2,
            (index / Math.max(unsatisfiedDependencies.length, 1)) * 0.2,
          ),
          message: `${dependencyAction === 'update' ? 'Updating' : 'Installing'} required resource ${index + 1}/${unsatisfiedDependencies.length}: ${resourceNameFromAnyId(dependencyId)}`,
        })
        await this.installResourceWithDependencies(
          dependencyId,
          undefined,
          dependencyAction,
          visiting,
          context,
          mirrorMode,
        )
        throwIfAborted(context.signal)
      }

      throwIfAborted(context.signal)
      if (resourceId.startsWith('tool:')) {
        return await this.installTool(
          resourceId.slice('tool:'.length),
          version,
          action,
          listener,
          context,
          mirrorMode,
        )
      }
      if (resourceId.startsWith('pdk:')) {
        return await this.installPdk(
          pdkIdFromResourceId(resourceId),
          version,
          action,
          listener,
          context,
          mirrorMode,
          resourceId,
        )
      }
      if (resourceId.startsWith('mpc:')) {
        return await this.installMpc(
          resourceId.slice('mpc:'.length),
          version,
          action,
          listener,
          context,
          mirrorMode,
        )
      }
      throw new Error(`Install is not implemented for ${resourceId}`)
    } finally {
      visiting.delete(resourceId)
    }
  }

  async updateResource(
    resourceId: string,
    listener?: (event: ResourceJob) => void,
  ): Promise<ResourceOperationResult> {
    return await this.runRootInstall(resourceId, undefined, 'update', listener)
  }

  private registryRequiresForResource(
    registry: ResourceRegistry | null,
    resourceId: string,
    requestedVersion?: string,
  ): string[] {
    if (resourceId.startsWith('tool:')) {
      const toolName = resourceId.slice('tool:'.length)
      const tool = registry?.tools.find((candidate) => candidate.name === toolName)
      const version = selectRegistryVersion(tool?.versions, requestedVersion, toolName)
      return version?.requires ?? []
    }
    if (resourceId.startsWith('pdk:')) {
      const pdkId = pdkIdFromResourceId(resourceId)
      const pdk = registry?.pdks.find((candidate) => candidate.id === pdkId)
      const version = selectRegistryVersion(pdk?.versions, requestedVersion)
      return version?.requires ?? []
    }
    return []
  }

  async cancelResource(resourceId: string): Promise<ResourceOperationResult> {
    let outcome = await this.installCoordinator.cancelAndWait(resourceId)
    if (outcome === 'not_found') {
      const operation = await this.resolveInstallOperation(resourceId)
      if (operation.resourceId !== resourceId) {
        outcome = await this.installCoordinator.cancelAndWait(operation.resourceId)
      }
    }
    if (outcome === 'too_late') {
      throw new Error(`Resource installation has already committed for ${resourceId}`)
    }
    if (outcome === 'not_found') {
      throw new Error(`No active job for ${resourceId}`)
    }
    return { status: 'cancelled', resource_id: resourceId }
  }

  async uninstallResource(resourceId: string): Promise<ResourceOperationResult> {
    if (await this.resourceInUse(resourceId)) {
      throw new Error(`Resource '${resourceId}' is in use by an active ECC run`)
    }
    if (!resourceId.startsWith('tool:')) {
      if (resourceId.startsWith('pdk:')) {
        await this.pdkInventoryService.removeInstallation(resourceId)
        return { status: 'uninstalled', resource_id: resourceId }
      }
      if (resourceId.startsWith('mpc:')) {
        await this.removeManagedMpc(resourceId.slice('mpc:'.length))
        return { status: 'uninstalled', resource_id: resourceId }
      }
      throw new Error(`Unsupported resource id: ${resourceId}`)
    }

    const name = resourceId.slice('tool:'.length)
    let removedReference = false
    await this.mutateManifest(async (manifest) => {
      const entry = manifest.installed[resourceId]
      if (!isToolEntry(entry)) {
        throw new Error(`Tool '${name}' is not installed`)
      }
      if (!entry.managed) {
        delete manifest.installed[resourceId]
        removedReference = true
        return
      }
      await rm(entry.path, { force: true, recursive: true })
      delete manifest.installed[resourceId]
    })
    return {
      status: removedReference ? 'removed' : 'uninstalled',
      resource_id: resourceId,
    }
  }

  /**
   * Subscribe to changes of the active-state resource manifest. Fired after
   * a successful manifest commit (tool installs, updates, uninstalls) — the
   * mutations that change the shared runtime env (tool PATH entries, OSS CAD
   * roots, RISCV vars, ...). PDK inventory changes do not affect the runtime
   * env and do not fire this hook. Returns an unsubscribe function;
   * Promise-returning listeners have rejections observed (and logged), but
   * are not awaited by the caller.
   */
  onManifestChanged(listener: () => void | Promise<void>): () => void {
    this.manifestChangeListeners.add(listener)
    return () => {
      this.manifestChangeListeners.delete(listener)
    }
  }

  /**
   * Subscribe to registry updates applied by the cache-first background
   * refresh. Fired only when the refreshed registry actually differs from
   * the data previously served, so listings rendered from the cache can be
   * re-fetched without a forced refresh. Returns an unsubscribe function.
   */
  onRegistryChanged(listener: () => void): () => void {
    this.registryChangeListeners.add(listener)
    return () => {
      this.registryChangeListeners.delete(listener)
    }
  }

  /**
   * Resolve the registry identity (version, sha256, size) for a tool asset
   * without downloading it. Throws when the tool or requested version is
   * missing from the registry.
   */
  async resolveRegistryToolAsset(
    resourceId: string,
    version?: string,
  ): Promise<RegistryAssetDownloadResult> {
    const name = resourceNameFromId(resourceId, 'tool')
    const state = await this.fetchRegistry(false)
    const tool = state.registry?.tools.find((candidate) => candidate.name === name)
    if (!tool) throw new Error(`Tool '${name}' not found in registry`)
    const versionEntry = version
      ? findToolVersion(name, tool.versions, version)
      : tool.versions[0]
    if (!versionEntry) {
      throw new Error(
        version
          ? `Version ${version} of tool '${name}' not found in registry`
          : `Tool '${name}' has no published versions`,
      )
    }
    const { asset } = selectPlatformAsset(versionEntry)
    if (!asset?.sha256) throw new Error(`Missing SHA256 checksum for ${name}`)
    return {
      version: versionEntry.version,
      acceptedDigests: sourceDigests(asset),
      sha256: asset.sha256,
      size: asset.size && asset.size > 0 ? asset.size : null,
    }
  }

  private notifyManifestChanged(): void {
    for (const listener of this.manifestChangeListeners) {
      try {
        const result = listener()
        if (result instanceof Promise) {
          result.catch((error: unknown) => {
            electronLogger.warn(
              '[resources] Manifest change listener failed: %s',
              error instanceof Error ? error.message : String(error),
            )
          })
        }
      } catch (error) {
        electronLogger.warn(
          '[resources] Manifest change listener failed: %s',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }

  private notifyRegistryChanged(): void {
    for (const listener of this.registryChangeListeners) {
      try {
        listener()
      } catch (error) {
        electronLogger.warn(
          '[resources] Registry change listener failed: %s',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }

  /** Serialize external archive downloads so concurrent calls never
   * interleave their staging paths or progress streams. */
  private async withExternalDownloadLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.externalDownloadPromise
    let release!: () => void
    this.externalDownloadPromise = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
    }
  }

  /**
   * Download a registry tool archive and extract its contents into
   * `destinationDir` without touching the install manifest, tool health
   * policy, or executable detection. Used by consumers that manage their own
   * on-disk layout (e.g. the ECC bundle home).
   *
   * The archive is staged at a unique per-call path next to the destination,
   * so downloads never race on the resumable per-resource `.part` files used
   * by installTool. On failure the destination directory content is
   * unspecified and the caller is expected to discard it.
   */
  async downloadRegistryAssetToDirectory(
    request: RegistryAssetDownloadRequest,
  ): Promise<RegistryAssetDownloadResult> {
    return await this.withExternalDownloadLock(async () => {
      const resourceId = request.resourceId
      const name = resourceNameFromId(resourceId, 'tool')
      const signal = request.signal ?? new AbortController().signal
      const listener = request.listener
      const action: ResourceAction = 'install'
      const archivePath = join(
        dirname(request.destinationDir),
        `.${basename(request.destinationDir)}.archive-${randomUUID()}`,
      )

      try {
        const state = await this.fetchRegistry(false, signal)
        const tool = state.registry?.tools.find((candidate) => candidate.name === name)
        if (!tool) throw new Error(`Tool '${name}' not found in registry`)
        const versionEntry = findToolVersion(name, tool.versions, request.version)
        if (!versionEntry) {
          throw new Error(
            `Version ${request.version} of tool '${name}' not found in registry`,
          )
        }
        const { platform, asset } = selectPlatformAsset(versionEntry)
        if (!asset) throw new Error(`No asset for ${name} on ${platform}`)
        const resolvedAsset = await this.resolvePlatformAsset(asset)
        if (!resolvedAsset.sha256) {
          throw new Error(`Missing SHA256 checksum for ${name}`)
        }
        const version = versionEntry.version

        electronLogger.info(
          '[resources] Downloading %s v%s for external install on %s',
          resourceId,
          version,
          platform,
        )
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'downloading',
          progress: 0,
          message: `Downloading ${name} v${version}...`,
        })
        await mkdir(dirname(archivePath), { recursive: true })
        const selected = await downloadAssetWithMirror(
          resolvedAsset,
          archivePath,
          this.fetchImpl,
          this.sha256Verifier,
          name,
          (progress) => {
            const totalLabel =
              progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
            this.publish(listener, {
              resource_id: resourceId,
              action,
              phase: 'downloading',
              progress: progress.progress,
              message: `Downloading ${name} v${version} (${formatBytes(progress.downloadedBytes)} / ${totalLabel})...`,
            })
          },
          signal,
          undefined,
          this.mirrorFallback,
          await this.getMirrorPreference(),
        )
        throwIfAborted(signal)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'verifying',
          progress: 0,
          message: 'Verifying SHA256...',
        })
        throwIfAborted(signal)
        await mkdir(request.destinationDir, { recursive: true })
        await this.withExtractProgress(
          resourceId,
          action,
          name,
          listener,
          signal,
          async () => {
            await this.archiveExtractor(
              archivePath,
              request.destinationDir,
              selected.strip_prefix,
              signal,
            )
          },
        )
        throwIfAborted(signal)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'done',
          progress: 1,
          message: `${name} v${version} downloaded successfully`,
        })
        electronLogger.info(
          '[resources] Downloaded %s v%s into %s',
          resourceId,
          version,
          request.destinationDir,
        )
        return {
          version,
          sha256: selected.sha256,
          size: selected.size && selected.size > 0 ? selected.size : null,
        }
      } catch (error) {
        if (isAbortError(error) || signal.aborted) {
          const cancelMessage = `Cancelled download for ${resourceId}`
          electronLogger.info('[resources] Cancelled %s download', resourceId)
          this.publish(listener, {
            resource_id: resourceId,
            action,
            phase: 'cancelled',
            progress: 0,
            message: cancelMessage,
            error: cancelMessage,
          })
          throw new Error(cancelMessage, { cause: error })
        }
        const message = error instanceof Error ? error.message : String(error)
        electronLogger.error('[resources] Failed to download %s: %s', resourceId, message)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'error',
          progress: 0,
          message,
          error: message,
        })
        throw error
      } finally {
        await rm(archivePath, { force: true, recursive: true }).catch(() => undefined)
      }
    })
  }

  async validatePdk(
    resourceId: string,
  ): Promise<{ resource_id: string; health: { status: string } }> {
    const installation = (await this.pdkInventoryService.listInstallations()).find(
      (candidate) => candidate.id === resourceId,
    )
    if (!installation) throw new Error(`PDK '${resourceId}' not found in inventory`)
    const health =
      installation.readiness === 'ready' || installation.readiness === 'unverified'
        ? 'ok'
        : installation.readiness
    return { resource_id: resourceId, health: { status: health } }
  }

  async removePdkReference(resourceId: string): Promise<ResourceOperationResult> {
    await this.pdkInventoryService.removeInstallation(resourceId)
    return { status: 'removed', resource_id: resourceId }
  }

  async importPdkPath(path: string): Promise<ResourceInfo> {
    const scanned = await scanPdkDirectory(path)
    const installation = await this.pdkInventoryService.importInstallation({
      familyId: scanned.pdkId,
      displayName: scanned.name,
      root: scanned.canonicalPath,
    })
    const resource = this.pdkResource(installation, scanned.detectedFiles)
    return { ...resource, description: resource.description || scanned.description }
  }

  async importLocalPath(resourceId: string, path: string): Promise<ResourceInfo> {
    if (resourceId.startsWith('tool:')) {
      return await this.importToolPath(resourceNameFromId(resourceId, 'tool'), path)
    }
    if (resourceId.startsWith('pdk:')) {
      return await this.importPdkPathForResource(resourceId, path)
    }
    throw new Error(`Unsupported resource id: ${resourceId}`)
  }

  async refreshRegistry(): Promise<{ status: string; tools_count: number }> {
    const state = await this.fetchRegistry(true)
    return {
      status: state.registry ? 'refreshed' : 'degraded',
      tools_count: state.registry?.tools.length ?? 0,
    }
  }

  async checkResourceUpdates(
    options: ResourceUpdateCheckOptions = {},
  ): Promise<ResourceUpdateCheckResult> {
    if (this.updateCheckPromise && !options.force) {
      return await this.updateCheckPromise
    }

    const task = this.runResourceUpdateCheck(options)
    this.updateCheckPromise = task
    try {
      return await task
    } finally {
      if (this.updateCheckPromise === task) {
        this.updateCheckPromise = null
      }
    }
  }

  /**
   * True when the persisted update-check cache is missing, unreadable, or
   * older than the TTL — i.e. an automatic check is due.
   */
  async isUpdateCheckCacheStale(now = Date.now()): Promise<boolean> {
    const cache = await this.readUpdateCheckCache()
    return isUpdateCheckStale(cache?.checked_at ?? null, now)
  }

  private async runResourceUpdateCheck(
    options: ResourceUpdateCheckOptions,
  ): Promise<ResourceUpdateCheckResult> {
    const state = await this.fetchRegistry(
      options.refreshRegistry === true,
      AbortSignal.timeout(REGISTRY_BACKGROUND_REFRESH_TIMEOUT_MS),
    )
    const diagnostics = [...state.diagnostics]
    if (!state.registry) {
      return {
        status: 'degraded',
        checked_count: 0,
        update_count: 0,
        diagnostics: diagnostics.length ? diagnostics : ['Registry unavailable'],
        resources: [],
      }
    }

    const pdkInstallations = await this.pdkInventoryService.listInstallations()
    const manifest = await this.readManifest()
    const checkedAt = utcNowIso()
    const resources: ResourceUpdateCheckItem[] = []
    const cacheResources: ResourceUpdateCheckCache['resources'] = {}

    for (const candidate of collectUpdateCheckCandidates(
      state.registry,
      manifest,
      pdkInstallations,
      this.ecosupEnabled,
    )) {
      if (
        candidate.resourceId.startsWith('mpc:') &&
        candidate.asset.update_source?.type === 'github_branch'
      ) {
        const item = await this.checkMpcBranchUpdate(candidate, manifest, checkedAt)
        resources.push(item)
        cacheResources[candidate.resourceId] = { ...item, update_url: null }
        continue
      }

      const updateSource = getAssetUpdateSource(candidate.asset)
      if (!updateSource) {
        const registrySha256 = readSha256(candidate.asset.sha256)
        const item: ResourceUpdateCheckItem = registrySha256
          ? {
              resource_id: candidate.resourceId,
              checked_at: checkedAt,
              sha256: registrySha256,
              status: 'checked',
              update_available: registrySha256 !== candidate.installedSha256,
              error: null,
            }
          : {
              resource_id: candidate.resourceId,
              checked_at: checkedAt,
              sha256: null,
              status: 'skipped',
              update_available: false,
              error: 'No sha256 in registry asset',
            }
        resources.push(item)
        cacheResources[candidate.resourceId] = { ...item, update_url: null }
        continue
      }

      const provenance = await this.fetchAssetUpdateProvenance(candidate.asset)
      if (!provenance) {
        const item: ResourceUpdateCheckItem = {
          resource_id: candidate.resourceId,
          checked_at: checkedAt,
          sha256: null,
          status: 'error',
          update_available: false,
          error: `Unable to fetch update checksum from ${updateSource.url}`,
        }
        resources.push(item)
        cacheResources[candidate.resourceId] = { ...item, update_url: updateSource.url }
        continue
      }

      const registrySha256 = readSha256(candidate.asset.sha256)
      if (provenance.sha256 !== registrySha256) {
        const item: ResourceUpdateCheckItem = {
          resource_id: candidate.resourceId,
          checked_at: checkedAt,
          sha256: provenance.sha256,
          status: 'skipped',
          update_available: false,
          error: 'Registry lock has not caught up with the published asset',
          commit: provenance.commit,
          built_at: provenance.built_at,
        }
        resources.push(item)
        cacheResources[candidate.resourceId] = { ...item, update_url: updateSource.url }
        continue
      }

      const item: ResourceUpdateCheckItem = {
        resource_id: candidate.resourceId,
        checked_at: checkedAt,
        sha256: provenance.sha256,
        status: 'checked',
        update_available: provenance.sha256 !== candidate.installedSha256,
        error: null,
        commit: provenance.commit,
        built_at: provenance.built_at,
      }
      resources.push(item)
      cacheResources[candidate.resourceId] = { ...item, update_url: updateSource.url }
    }

    const cache: ResourceUpdateCheckCache = {
      schema_version: 1,
      checked_at: checkedAt,
      resources: cacheResources,
    }
    await this.writeUpdateCheckCache(cache)

    const checkedCount = resources.filter((item) => item.status === 'checked').length
    const updateCount = resources.filter((item) => item.update_available).length
    return {
      status: diagnostics.length ? 'degraded' : 'ok',
      checked_count: checkedCount,
      update_count: updateCount,
      diagnostics,
      resources,
    }
  }

  private async importToolPath(name: string, path: string): Promise<ResourceInfo> {
    const canonicalPath = resolve(path)
    const pathStats = await stat(canonicalPath)
    if (!pathStats.isDirectory()) {
      throw new Error(`Not a directory: ${path}`)
    }

    const expectedExecutable = `bin/${normalizeToolName(name) === 'ecc' ? executableNameFor(process.platform) : name}`
    const expectedPath = join(canonicalPath, ...expectedExecutable.split('/'))
    if (!(await pathExists(expectedPath))) {
      throw new Error(`Expected executable not found for ${name}`)
    }
    const expectedStats = await stat(expectedPath)
    if (!expectedStats.isFile()) {
      throw new Error(`Expected executable is not a file for ${name}`)
    }
    if (!(await isUsableExecutable(expectedPath, process.platform))) {
      throw new Error(`Expected executable is not executable for ${name}`)
    }

    const ecc9tSha256 = await verifyEccTool(name, expectedPath)
    const resourceId = `tool:${name}`
    await this.mutateManifest((manifest) => {
      manifest.installed[resourceId] = {
        type: 'tool',
        name,
        version: '',
        path: canonicalPath,
        installed_at: utcNowIso(),
        sha256: '',
        ecc9tSha256,
        detected_executables: [expectedExecutable],
        executable: expectedExecutable,
        active: true,
        managed: false,
      }
    })
    return await this.getResource(resourceId)
  }

  private async importPdkPathForResource(
    resourceId: string,
    path: string,
  ): Promise<ResourceInfo> {
    const pdkId = pdkIdFromResourceId(resourceId)
    const scanned = await scanPdkDirectory(path)
    if (scanned.pdkId !== pdkId) {
      throw new Error(
        `Selected directory contains PDK '${scanned.pdkId}', expected '${pdkId}'`,
      )
    }

    const installation = await this.pdkInventoryService.importInstallation({
      familyId: pdkId,
      displayName: scanned.name,
      root: scanned.canonicalPath,
    })
    const resource = this.pdkResource(installation, scanned.detectedFiles)
    return { ...resource, description: resource.description || scanned.description }
  }

  private async installTool(
    name: string,
    requestedVersion: string | undefined,
    action: ResourceAction,
    listener: ((event: ResourceJob) => void) | undefined,
    context: ResourceInstallContext<ResourceJob>,
    mirrorMode: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    const resourceId = `tool:${name}`
    const signal = context.signal
    let tempArchive = ''
    let partialArchive = ''
    let tempExtract = ''

    try {
      const state = await this.fetchRegistry(false, signal)
      const tool = state.registry?.tools.find((candidate) => candidate.name === name)
      if (!tool) throw new Error(`Tool '${name}' not found in registry`)
      const versionEntry = requestedVersion
        ? findToolVersion(name, tool.versions, requestedVersion)
        : tool.versions[0]
      if (!versionEntry) throw new Error(`Version not found for ${name}`)
      const { platform, asset } = selectPlatformAsset(versionEntry)
      if (!asset) throw new Error(`No asset for ${name} on ${platform}`)
      const resolvedAsset = await this.resolvePlatformAsset(asset)
      if (!resolvedAsset.sha256) {
        throw new Error(`Missing SHA256 checksum for ${name}`)
      }
      const version = versionEntry.version
      const destination = join(this.toolsDir, name, version)
      tempExtract = join(this.toolsDir, name, `.extract-${version}-${randomUUID()}`)

      electronLogger.info(
        '[resources] %s %s v%s on %s',
        action === 'update' ? 'Updating' : 'Installing',
        resourceId,
        version,
        platform,
      )
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'downloading',
        progress: 0,
        message: `Downloading ${name} v${version}...`,
      })
      const preparedArchive = await prepareResourceArchive({
        expectedSha256: resolvedAsset.sha256,
        resourceId,
        resourcesDir: this.resourcesDir,
        sha256Verifier: this.sha256Verifier,
        signal,
        sourceUrl: resolvedAsset.url,
        version,
      })
      tempArchive = preparedArchive.completedArchivePath
      partialArchive = preparedArchive.partialArchivePath
      electronLogger.debug(
        '[resources] Download source for %s: %s -> %s (%d bytes)',
        resourceId,
        resolvedAsset.url,
        tempArchive,
        resolvedAsset.size,
      )
      const selected = await downloadAssetWithMirror(
        resolvedAsset,
        partialArchive,
        this.fetchImpl,
        this.sha256Verifier,
        name,
        (progress) => {
          const totalLabel =
            progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
          this.publish(listener, {
            resource_id: resourceId,
            action,
            phase: 'downloading',
            progress: progress.progress,
            message: `Downloading ${name} v${version} (${formatBytes(progress.downloadedBytes)} / ${totalLabel})...`,
          })
          electronLogger.debug(
            '[resources] Download progress for %s: %d/%s bytes (%d%%)',
            resourceId,
            progress.downloadedBytes,
            progress.totalBytes ?? '?',
            Math.round(progress.progress * 100),
          )
        },
        signal,
        undefined,
        this.mirrorFallback,
        mirrorMode,
      )
      await rename(partialArchive, tempArchive)
      throwIfAborted(signal)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'verifying',
        progress: 0,
        message: 'Verifying SHA256...',
      })
      throwIfAborted(signal)
      electronLogger.debug('[resources] Extracting %s into %s', resourceId, destination)
      await rm(tempExtract, { force: true, recursive: true })
      await this.withExtractProgress(
        resourceId,
        action,
        name,
        listener,
        signal,
        async () => {
          await this.archiveExtractor(
            tempArchive,
            tempExtract,
            selected.strip_prefix,
            signal,
          )
        },
      )
      throwIfAborted(signal)
      const detected = await detectExecutables(tempExtract)
      const executable = selectToolExecutable(name, detected)
      const ecc9tSha256 = await verifyEccTool(
        name,
        join(tempExtract, executable),
        this.registryUrl === DEFAULT_REGISTRY_URL
          ? EXPECTED_ECC_BUNDLE_VERSION
          : undefined,
      )
      await assertStagedToolHealth(name, tempExtract, detected, executable, ecc9tSha256)
      if (normalizeToolName(name) === 'kepler-formal') {
        // Match ECC's loader environment; verify before replacing a working install.
        const env = { ...process.env }
        delete env.LD_LIBRARY_PATH
        delete env.LD_PRELOAD
        await this.commandRunner(join(tempExtract, executable), ['--version'], {
          env,
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        })
      }
      throwIfAborted(signal)
      const manifestEntry: ToolInventoryEntry = {
        type: 'tool',
        name,
        version,
        path: destination,
        installed_at: utcNowIso(),
        sha256: selected.sha256,
        ecc9tSha256,
        detected_executables: detected,
        executable,
        active: true,
        managed: true,
      }
      if (selected.size && selected.size > 0) {
        manifestEntry.size = selected.size
      }
      await replaceDirectoryWithRollback(
        tempExtract,
        destination,
        async () => {
          await context.commit(async () => {
            await this.mutateManifest((manifest) => {
              manifest.installed[resourceId] = manifestEntry
            }, signal)
          })
        },
        signal,
      )
      tempExtract = ''
      const installedArchive = tempArchive
      tempArchive = ''
      removeCompletedResourceArchive(installedArchive, resourceId)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'done',
        progress: 1,
        message: `${name} v${version} installed successfully`,
      })
      electronLogger.info(
        '[resources] Installed %s v%s at %s',
        resourceId,
        version,
        destination,
      )
      return { status: 'started', resource_id: resourceId, version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        !(error instanceof ResourceMetadataRestoreError) &&
        (isAbortError(error) || signal.aborted)
      ) {
        const cancelMessage = `Cancelled download for ${resourceId}`
        electronLogger.info('[resources] Cancelled %s', resourceId)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'cancelled',
          progress: 0,
          message: cancelMessage,
          error: cancelMessage,
        })
        throw new Error(cancelMessage, { cause: error })
      }
      electronLogger.error('[resources] Failed to install %s: %s', resourceId, message)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'error',
        progress: 0,
        message,
        error: message,
      })
      throw error
    } finally {
      if (tempArchive) await rm(tempArchive, { force: true }).catch(() => undefined)
      if (tempExtract)
        await rm(tempExtract, { force: true, recursive: true }).catch(() => undefined)
    }
  }

  private async installPdk(
    pdkId: string,
    requestedVersion: string | undefined,
    action: ResourceAction,
    listener: ((event: ResourceJob) => void) | undefined,
    context: ResourceInstallContext<ResourceJob>,
    mirrorMode: ResourceMirrorMode,
    installationId?: string,
  ): Promise<ResourceOperationResult> {
    const resourceId = `pdk:${pdkId}`
    const signal = context.signal
    let tempArchive = ''
    let partialArchive = ''
    let tempExtract = ''

    try {
      const state = await this.fetchRegistry(false, signal)
      const pdk = state.registry?.pdks.find((candidate) => candidate.id === pdkId)
      if (!pdk) throw new Error(`PDK '${pdkId}' not found in registry`)
      const versionEntry = requestedVersion
        ? pdk.versions.find((candidate) => candidate.version === requestedVersion)
        : pdk.versions[0]
      if (!versionEntry) throw new Error(`Version not found for ${pdkId}`)
      const { platform, asset } = selectPlatformAsset(versionEntry)
      if (!asset) throw new Error(`No asset for ${pdkId} on ${platform}`)
      const resolvedAsset = await this.resolvePlatformAsset(asset)
      if (!resolvedAsset.sha256) {
        throw new Error(`Missing SHA256 checksum for ${pdkId}`)
      }
      const version = versionEntry.version
      const displayName = pdk.display_name || pdkId
      const destination = join(this.pdksDir, pdkId, version)
      const installations = await this.pdkInventoryService.listInstallations()
      const target =
        installations.find(
          (installation) =>
            installation.id === installationId && installation.version === version,
        ) ??
        installations.find(
          (installation) =>
            installation.familyId === pdkId &&
            installation.version === version &&
            installation.ownership === 'managed',
        )
      const targetInstanceId = target?.id ?? managedPdkResourceId(pdkId, version)
      if (
        action === 'update' &&
        target?.version === version &&
        target?.readiness === 'ready' &&
        sourceDigests(resolvedAsset).includes(target.registrySha256 ?? '') &&
        (await isExistingDirectory(target.root))
      ) {
        await context.commit(async () => undefined)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'done',
          progress: 1,
          message: `${displayName} v${version} is already installed`,
        })
        return { status: 'started', resource_id: resourceId, version }
      }
      tempExtract = join(this.pdksDir, pdkId, `.extract-${version}-${randomUUID()}`)

      electronLogger.info(
        '[resources] %s %s v%s on %s',
        action === 'update' ? 'Updating' : 'Installing',
        resourceId,
        version,
        platform,
      )
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'downloading',
        progress: 0,
        message: `Downloading ${displayName} v${version}...`,
      })
      const preparedArchive = await prepareResourceArchive({
        expectedSha256: resolvedAsset.sha256,
        resourceId,
        resourcesDir: this.resourcesDir,
        sha256Verifier: this.sha256Verifier,
        signal,
        sourceUrl: resolvedAsset.url,
        version,
      })
      tempArchive = preparedArchive.completedArchivePath
      partialArchive = preparedArchive.partialArchivePath
      electronLogger.debug(
        '[resources] Download source for %s: %s -> %s (%d bytes)',
        resourceId,
        resolvedAsset.url,
        tempArchive,
        resolvedAsset.size,
      )
      let archiveFraction = 0
      const selected = await downloadAssetWithMirror(
        resolvedAsset,
        partialArchive,
        this.fetchImpl,
        this.sha256Verifier,
        pdkId,
        (progress) => {
          archiveFraction = progress.progress
          const totalLabel =
            progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
          this.publish(listener, {
            resource_id: resourceId,
            action,
            phase: 'downloading',
            progress: progress.progress,
            message: `Downloading ${displayName} v${version} (${formatBytes(progress.downloadedBytes)} / ${totalLabel})...`,
          })
          electronLogger.debug(
            '[resources] Download progress for %s: %d/%s bytes (%d%%)',
            resourceId,
            progress.downloadedBytes,
            progress.totalBytes ?? '?',
            Math.round(progress.progress * 100),
          )
        },
        signal,
        {
          onRetry: (attempt, maxAttempts) => {
            this.publish(listener, {
              resource_id: resourceId,
              action,
              phase: 'downloading',
              progress: archiveFraction,
              message: `Downloading ${displayName} v${version} (auto-retry ${attempt}/${maxAttempts})...`,
            })
          },
        },
        this.mirrorFallback,
        mirrorMode,
      )
      await rename(partialArchive, tempArchive)
      throwIfAborted(signal)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'verifying',
        progress: 0,
        message: 'Verifying SHA256...',
      })
      throwIfAborted(signal)
      electronLogger.debug('[resources] Extracting %s into %s', resourceId, destination)
      await rm(tempExtract, { force: true, recursive: true })
      await this.withExtractProgress(
        resourceId,
        action,
        displayName,
        listener,
        signal,
        async () => {
          await this.archiveExtractor(
            tempArchive,
            tempExtract,
            selected.strip_prefix,
            signal,
          )
        },
      )
      throwIfAborted(signal)
      await this.installPdkPackages(
        resourceId,
        action,
        displayName,
        tempExtract,
        resolvedAsset.packages,
        listener,
        signal,
        mirrorMode,
      )
      throwIfAborted(signal)
      await this.downloadSupplementalAssets(
        resourceId,
        action,
        displayName,
        tempExtract,
        resolvedAsset.supplemental_assets,
        listener,
        signal,
        mirrorMode,
      )
      throwIfAborted(signal)
      await this.preDownloadPdkReleaseAssets(
        resourceId,
        action,
        displayName,
        tempExtract,
        version,
        resolvedAsset,
        listener,
        signal,
      )
      throwIfAborted(signal)
      await this.runPostInstallSteps(
        resourceId,
        action,
        displayName,
        tempExtract,
        resolvedAsset.post_install,
        listener,
        signal,
      )
      throwIfAborted(signal)

      const scanned = await scanPdkDirectory(tempExtract)
      const health = await this.pdkHealth(pdkId, tempExtract, version)
      throwIfAborted(signal)
      if (health !== 'ok') {
        throw new Error(`PDK validation failed for ${pdkId} v${version}: ${health}`)
      }
      await replaceDirectoryWithRollback(
        tempExtract,
        destination,
        async () => {
          await context.commit(async () => {
            await this.pdkInventoryService.registerManagedInstallation(
              {
                id: targetInstanceId,
                familyId: pdkId,
                displayName: scanned.name || displayName,
                root: destination,
                version,
                registrySha256: selected.sha256,
              },
              signal,
            )
          })
        },
        signal,
      )
      tempExtract = ''
      const installedArchive = tempArchive
      tempArchive = ''
      removeCompletedResourceArchive(installedArchive, resourceId)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'done',
        progress: 1,
        message: `${displayName} v${version} installed successfully`,
      })
      electronLogger.info(
        '[resources] Installed %s v%s at %s',
        resourceId,
        version,
        destination,
      )
      return { status: 'started', resource_id: resourceId, version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        !(error instanceof ResourceMetadataRestoreError) &&
        (isAbortError(error) || signal.aborted)
      ) {
        const cancelMessage = `Cancelled download for ${resourceId}`
        electronLogger.info('[resources] Cancelled %s', resourceId)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'cancelled',
          progress: 0,
          message: cancelMessage,
          error: cancelMessage,
        })
        throw new Error(cancelMessage, { cause: error })
      }
      electronLogger.error('[resources] Failed to install %s: %s', resourceId, message)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'error',
        progress: 0,
        message,
        error: message,
      })
      throw error
    } finally {
      if (tempArchive) await rm(tempArchive, { force: true }).catch(() => undefined)
      if (tempExtract)
        await rm(tempExtract, { force: true, recursive: true }).catch(() => undefined)
    }
  }

  private async installMpc(
    mpcId: string,
    requestedVersion: string | undefined,
    action: ResourceAction,
    listener: ((event: ResourceJob) => void) | undefined,
    context: ResourceInstallContext<ResourceJob>,
    mirrorMode: ResourceMirrorMode,
  ): Promise<ResourceOperationResult> {
    const resourceId = `mpc:${mpcId}`
    const signal = context.signal
    let tempArchive = ''
    let partialArchive = ''
    let tempExtract = ''

    try {
      const state = await this.fetchRegistry(false, signal)
      const mpc = state.registry?.mpcs.find((candidate) => candidate.id === mpcId)
      if (!mpc) throw new Error(`MPC '${mpcId}' not found in registry`)
      const versionEntry = requestedVersion
        ? mpc.versions.find((candidate) => candidate.version === requestedVersion)
        : mpc.versions[0]
      if (!versionEntry) throw new Error(`Version not found for ${mpcId}`)
      const { platform, asset } = selectPlatformAsset(versionEntry)
      if (!asset) throw new Error(`No asset for ${mpcId} on ${platform}`)
      if (!asset.sha256) {
        throw new Error(`Missing SHA256 checksum for ${mpcId}`)
      }
      const version = versionEntry.version
      const displayName = mpc.display_name || mpcId
      const destination = join(this.mpcsDir, mpcId, version)
      tempExtract = join(this.mpcsDir, mpcId, `.extract-${version}-${randomUUID()}`)

      electronLogger.info(
        '[resources] %s %s v%s on %s',
        action === 'update' ? 'Updating' : 'Installing',
        resourceId,
        version,
        platform,
      )
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'downloading',
        progress: 0,
        message: `Downloading ${displayName} v${version}...`,
      })
      const preparedArchive = await prepareResourceArchive({
        expectedSha256: asset.sha256,
        resourceId,
        resourcesDir: this.resourcesDir,
        sha256Verifier: this.sha256Verifier,
        signal,
        sourceUrl: asset.url,
        version,
      })
      tempArchive = preparedArchive.completedArchivePath
      partialArchive = preparedArchive.partialArchivePath
      const selected = await downloadAssetWithMirror(
        asset,
        partialArchive,
        this.fetchImpl,
        this.sha256Verifier,
        mpcId,
        (progress) => {
          const totalLabel =
            progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
          this.publish(listener, {
            resource_id: resourceId,
            action,
            phase: 'downloading',
            progress: progress.progress,
            message: `Downloading ${displayName} v${version} (${formatBytes(progress.downloadedBytes)} / ${totalLabel})...`,
          })
        },
        signal,
        undefined,
        this.mirrorFallback,
        mirrorMode,
      )
      await rename(partialArchive, tempArchive)
      throwIfAborted(signal)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'verifying',
        progress: 0,
        message: 'Verifying SHA256...',
      })
      throwIfAborted(signal)
      await rm(tempExtract, { force: true, recursive: true })
      await this.withExtractProgress(
        resourceId,
        action,
        displayName,
        listener,
        signal,
        async () => {
          await this.archiveExtractor(
            tempArchive,
            tempExtract,
            selected.strip_prefix,
            signal,
          )
        },
      )
      throwIfAborted(signal)
      await readMpcSpecFromDirectory(tempExtract)
      throwIfAborted(signal)
      const manifestEntry: MpcInventoryEntry = {
        type: 'mpc',
        id: mpcId,
        name: displayName,
        version,
        sha256: selected.sha256,
        source: 'registry',
        source_url: selected.url,
        path: destination,
        installed_at: utcNowIso(),
        managed: true,
        health: 'ok',
      }
      await replaceDirectoryWithRollback(
        tempExtract,
        destination,
        async () => {
          await context.commit(async () => {
            await this.mutateManifest((manifest) => {
              manifest.installed[resourceId] = manifestEntry
            }, signal)
          })
        },
        signal,
      )
      tempExtract = ''
      const installedArchive = tempArchive
      tempArchive = ''
      removeCompletedResourceArchive(installedArchive, resourceId)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'done',
        progress: 1,
        message: `${displayName} v${version} installed successfully`,
      })
      electronLogger.info(
        '[resources] Installed %s v%s at %s',
        resourceId,
        version,
        destination,
      )
      return { status: 'started', resource_id: resourceId, version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        !(error instanceof ResourceMetadataRestoreError) &&
        (isAbortError(error) || signal.aborted)
      ) {
        const cancelMessage = `Cancelled download for ${resourceId}`
        electronLogger.info('[resources] Cancelled %s', resourceId)
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'cancelled',
          progress: 0,
          message: cancelMessage,
          error: cancelMessage,
        })
        throw new Error(cancelMessage, { cause: error })
      }
      electronLogger.error('[resources] Failed to install %s: %s', resourceId, message)
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'error',
        progress: 0,
        message,
        error: message,
      })
      throw error
    } finally {
      if (tempArchive) await rm(tempArchive, { force: true }).catch(() => undefined)
      if (tempExtract)
        await rm(tempExtract, { force: true, recursive: true }).catch(() => undefined)
    }
  }

  private async runPostInstallSteps(
    resourceId: string,
    action: ResourceAction,
    name: string,
    destination: string,
    steps: RegistryPostInstallStep[],
    listener?: (event: ResourceJob) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    for (const [index, step] of steps.entries()) {
      throwIfAborted(signal)
      const [command, ...args] = step.command
      if (!command) continue
      const cwd = resolveInside(destination, step.cwd || '.')
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'post_install',
        progress: 0.98,
        message: `Running post-install step ${index + 1}/${steps.length} for ${name}: ${command}`,
      })
      await this.commandRunner(command, args, { cwd, signal })
    }
  }

  private async preDownloadPdkReleaseAssets(
    resourceId: string,
    action: ResourceAction,
    name: string,
    destination: string,
    version: string,
    asset: PlatformAsset,
    listener?: (event: ResourceJob) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const baseUrl = dynamicPdkReleaseDownloadBaseUrl(asset, version)
    if (!baseUrl) return
    const assetNames = await readPdkReleaseAssetNames(destination)

    for (const [index, assetName] of assetNames.entries()) {
      const targetPath = join(destination, assetName)
      if (await pathExists(targetPath)) continue
      const downloadUrl = `${baseUrl}/${encodeURIComponent(assetName)}`
      const label = `${name} release asset ${index + 1}/${assetNames.length}: ${assetName}`
      let assetFraction = 0
      const publishAsset = (detail: string | null = null): void => {
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'downloading',
          progress: (index + assetFraction) / assetNames.length,
          message: `Downloading ${label}${detail ? ` (${detail})` : ''}...`,
        })
      }
      publishAsset()
      await downloadAsset(
        downloadUrl,
        targetPath,
        this.fetchImpl,
        null,
        (progress) => {
          assetFraction = progress.progress
          const totalLabel =
            progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
          publishAsset(`${formatBytes(progress.downloadedBytes)} / ${totalLabel}`)
        },
        signal,
        {
          onRetry: (attempt, maxAttempts) =>
            publishAsset(`auto-retry ${attempt}/${maxAttempts}`),
        },
      )
    }
  }

  private async downloadSupplementalAssets(
    resourceId: string,
    action: ResourceAction,
    name: string,
    destination: string,
    assets: RegistrySupplementalAsset[],
    listener?: (event: ResourceJob) => void,
    signal?: AbortSignal,
    mirrorMode: ResourceMirrorMode = 'auto',
  ): Promise<void> {
    const seenPaths = new Set<string>()
    const targets = assets.map((asset) => {
      validateSupplementalAsset(asset)
      if (seenPaths.has(asset.path)) {
        throw new Error(`Duplicate supplemental asset path: ${asset.path}`)
      }
      seenPaths.add(asset.path)
      return resolveSupplementalAssetTarget(destination, asset.path)
    })

    for (const [index, asset] of assets.entries()) {
      const targetPath = targets[index]
      await mkdir(dirname(targetPath), { recursive: true })
      const temporaryPath = join(
        dirname(targetPath),
        `.${basename(targetPath)}.download-${randomUUID()}`,
      )
      const label = `${name} supplemental asset ${index + 1}/${assets.length}: ${asset.path}`
      let assetFraction = 0
      const publishAsset = (detail: string | null = null): void => {
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'downloading',
          progress: (index + assetFraction) / assets.length,
          message: `Downloading ${label}${detail ? ` (${detail})` : ''}...`,
        })
      }
      publishAsset()
      try {
        const selected = await downloadAssetWithMirror(
          asset,
          temporaryPath,
          this.fetchImpl,
          this.sha256Verifier,
          `supplemental asset ${asset.path}`,
          (progress) => {
            assetFraction = progress.progress
            const totalLabel =
              progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
            publishAsset(`${formatBytes(progress.downloadedBytes)} / ${totalLabel}`)
          },
          signal,
          {
            onRetry: (attempt, maxAttempts) =>
              publishAsset(`auto-retry ${attempt}/${maxAttempts}`),
          },
          this.mirrorFallback,
          mirrorMode,
        )
        const actualSize = await stat(temporaryPath).then((value) => value.size)
        if (selected.size !== null && actualSize !== selected.size) {
          throw new Error(
            `Supplemental asset size mismatch for ${asset.path}: expected ${selected.size}, got ${actualSize}`,
          )
        }
        throwIfAborted(signal)
        await rename(temporaryPath, targetPath)
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined)
      }
    }
  }

  private async installPdkPackages(
    resourceId: string,
    action: ResourceAction,
    name: string,
    destination: string,
    packages: RegistryPdkPackage[],
    listener?: (event: ResourceJob) => void,
    signal?: AbortSignal,
    mirrorMode: ResourceMirrorMode = 'auto',
  ): Promise<void> {
    const seenPaths = new Set<string>()
    const packageDestinations = packages.map((packageAsset) => {
      validateSupplementalAsset(packageAsset)
      if (seenPaths.has(packageAsset.path)) {
        throw new Error(`Duplicate PDK package path: ${packageAsset.path}`)
      }
      seenPaths.add(packageAsset.path)
      resolveRegistryRelativePath(destination, packageAsset.path, 'PDK package path')
      return resolveRegistryRelativePath(
        destination,
        packageAsset.dest,
        'PDK package destination',
      )
    })

    for (const [index, packageAsset] of packages.entries()) {
      const temporaryPath = join(
        destination,
        `.${basename(packageAsset.path)}.download-${randomUUID()}`,
      )
      const label = `${name} package ${index + 1}/${packages.length}: ${packageAsset.path}`
      let packageFraction = 0
      const publishPackage = (detail: string | null = null): void => {
        this.publish(listener, {
          resource_id: resourceId,
          action,
          phase: 'downloading',
          progress: (index + packageFraction) / packages.length,
          message: `Downloading ${label}${detail ? ` (${detail})` : ''}...`,
        })
      }
      publishPackage()
      try {
        const selected = await downloadAssetWithMirror(
          packageAsset,
          temporaryPath,
          this.fetchImpl,
          this.sha256Verifier,
          `PDK package ${packageAsset.path}`,
          (progress) => {
            packageFraction = progress.progress
            const totalLabel =
              progress.totalBytes === null ? '?' : formatBytes(progress.totalBytes)
            publishPackage(`${formatBytes(progress.downloadedBytes)} / ${totalLabel}`)
          },
          signal,
          {
            onRetry: (attempt, maxAttempts) =>
              publishPackage(`auto-retry ${attempt}/${maxAttempts}`),
            onMirrorSwitch: () => {
              packageFraction = 0
              publishPackage('switching to mirror')
            },
          },
          this.mirrorFallback,
          mirrorMode,
        )
        throwIfAborted(signal)
        await this.archiveExtractor(
          temporaryPath,
          packageDestinations[index],
          selected.strip_prefix,
          signal,
        )
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined)
      }
    }
  }

  private async removeManagedMpc(mpcId: string): Promise<void> {
    const manifest = await this.readManifest()
    const entry = manifest.installed[`mpc:${mpcId}`]
    if (!isMpcEntry(entry)) {
      throw new Error(`MPC '${mpcId}' is not installed`)
    }
    if (!entry.managed) {
      throw new Error(`MPC '${mpcId}' is unmanaged and cannot be uninstalled`)
    }
    await rm(entry.path, { force: true, recursive: true })
    delete manifest.installed[`mpc:${mpcId}`]
    await this.writeManifest(manifest)
  }

  private async fetchRegistry(
    force = false,
    signal?: AbortSignal,
  ): Promise<RegistryState> {
    throwIfAborted(signal)
    const cacheFile = registryCachePath(this.cacheDir, this.registryUrl)
    if (this.registryMemory && !force) {
      // Memory hits normally serve as-is, but when this session never
      // completed a remote sync (for example the startup background refresh
      // failed), retry in the background so the listing can still recover.
      if (this.registrySyncedAt === 0) {
        this.refreshRegistryInBackground(cacheFile)
      }
      return { registry: this.registryMemory, diagnostics: [] }
    }

    if (!force) {
      const cached = await this.readCachedRegistry(cacheFile)
      if (cached.registry) {
        this.refreshRegistryInBackground(cacheFile)
        return cached
      }
    }

    const diagnostics: string[] = []
    try {
      const remoteRegistry = await readRegistryFromUrl(
        this.registryUrl,
        this.fetchImpl,
        signal,
      )
      throwIfAborted(signal)
      const registry = withBuiltinResources(remoteRegistry, this.registryUrl)
      await writeTextAtomic(cacheFile, serializeRegistryCache(remoteRegistry))
      this.registryMemory = registry
      this.registrySyncedAt = Date.now()
      return { registry, diagnostics }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error
      diagnostics.push(`Registry unavailable at ${this.registryUrl}`)
    }

    throwIfAborted(signal)
    try {
      const registry = withBuiltinResources(
        parseCachedRegistry(
          JSON.parse(await readFile(cacheFile, 'utf8')),
          this.registryUrl,
        ),
        this.registryUrl,
      )
      this.registryMemory = registry
      diagnostics.push('Using cached registry data (may be outdated)')
      return { registry, diagnostics }
    } catch {
      diagnostics.push('No registry data available')
      return {
        registry: createBuiltInRegistry(this.registryUrl),
        diagnostics,
      }
    }
  }

  private async readCachedRegistry(cacheFile: string): Promise<RegistryCacheResult> {
    try {
      const registry = withBuiltinResources(
        parseCachedRegistry(
          JSON.parse(await readFile(cacheFile, 'utf8')),
          this.registryUrl,
        ),
        this.registryUrl,
      )
      this.registryMemory = registry
      return {
        registry,
        diagnostics: ['Using cached registry data while refreshing in background'],
      }
    } catch {
      return { registry: null, diagnostics: [] }
    }
  }

  private refreshRegistryInBackground(cacheFile: string): void {
    if (this.registryRefreshPromise) return
    this.registryRefreshPromise = (async () => {
      try {
        const remoteRegistry = await readRegistryFromUrl(
          this.registryUrl,
          this.fetchImpl,
          AbortSignal.timeout(REGISTRY_BACKGROUND_REFRESH_TIMEOUT_MS),
        )
        const registry = withBuiltinResources(remoteRegistry, this.registryUrl)
        await writeTextAtomic(cacheFile, serializeRegistryCache(remoteRegistry))
        const changed = JSON.stringify(this.registryMemory) !== JSON.stringify(registry)
        this.registryMemory = registry
        this.registrySyncedAt = Date.now()
        if (changed) this.notifyRegistryChanged()
      } catch (error) {
        electronLogger.warn(
          '[resources] Background registry refresh failed: %s',
          error instanceof Error ? error.message : String(error),
        )
      } finally {
        this.registryRefreshPromise = null
      }
    })()
  }

  private updateCheckCachePath(): string {
    const key = createHash('sha256').update(this.registryUrl).digest('hex').slice(0, 12)
    return join(this.cacheDir, `resource-update-checks-${key}.json`)
  }

  private async readUpdateCheckCache(): Promise<ResourceUpdateCheckCache | null> {
    if (this.updateCheckMemory) {
      return this.updateCheckMemory
    }
    try {
      const cache = parseUpdateCheckCache(
        JSON.parse(await readFile(this.updateCheckCachePath(), 'utf8')),
      )
      this.updateCheckMemory = cache
      return cache
    } catch {
      return null
    }
  }

  private async writeUpdateCheckCache(cache: ResourceUpdateCheckCache): Promise<void> {
    await writeTextAtomic(this.updateCheckCachePath(), JSON.stringify(cache, null, 2))
    this.updateCheckMemory = cache
  }

  private readManifest(): Promise<ResourceManifest> {
    return this.withManifestLock(() => this.readManifestLocked())
  }

  private async readManifestLocked(): Promise<ResourceManifest> {
    try {
      const { mtimeMs, size } = await stat(this.manifestPath)
      if (this.parsedManifest?.mtimeMs === mtimeMs && this.parsedManifest.size === size) {
        return structuredClone(this.parsedManifest.value)
      }
      const manifest = parseManifest(
        JSON.parse(await readFile(this.manifestPath, 'utf8')),
        this.resourcesDir,
        this.toolsDir,
        this.pdksDir,
        this.mpcsDir,
      )
      let changed = false
      if (manifest.schema_version < 3) {
        await this.migratePdkManifest(manifest)
        changed = true
      }
      if (await deduplicatePdkEntries(manifest)) changed = true
      if (changed) await this.writeManifestFile(manifest)
      else this.parsedManifest = { mtimeMs, size, value: structuredClone(manifest) }
      return manifest
    } catch (error) {
      this.parsedManifest = undefined
      if (isFileNotFoundError(error)) return this.emptyManifest()
      electronLogger.warn(
        '[resources] Failed to read manifest at %s: %s',
        this.manifestPath,
        error instanceof Error ? error.message : String(error),
      )
      throw new Error(
        `Resource manifest is invalid and was left unchanged at ${this.manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  private async readRuntimeManifest(): Promise<ResourceManifest> {
    try {
      return await this.readManifest()
    } catch {
      return this.emptyManifest()
    }
  }

  private async mutateManifest(
    mutator: (manifest: ResourceManifest) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.withManifestLock(async () => {
      throwIfAborted(signal)
      const originalManifest = await this.readManifestLocked()
      throwIfAborted(signal)
      const manifest = structuredClone(originalManifest)
      await mutator(manifest)
      throwIfAborted(signal)
      await this.writeManifestFile(manifest)
      if (!signal?.aborted) {
        this.notifyManifestChanged()
        return
      }

      const abortError = new DOMException('The operation was aborted.', 'AbortError')
      try {
        await this.writeManifestFile(originalManifest)
      } catch (rollbackError) {
        throw new ResourceMetadataRestoreError(
          [abortError, rollbackError],
          'Resource installation was cancelled but its manifest could not be restored',
        )
      }
      throw abortError
    })
  }

  private async removeLegacyPdkManifestData(): Promise<void> {
    await this.withManifestLock(async () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(await readFile(this.manifestPath, 'utf8'))
      } catch (error) {
        if (isFileNotFoundError(error)) return
        throw error
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid legacy resource manifest')
      }
      const manifest = parsed as Record<string, unknown>
      const installed = { ...readRecord(manifest.installed) }
      const hasPdk = Object.values(installed).some(
        (value) => readRecord(value).type === 'pdk',
      )
      const hasReferences = Array.isArray(manifest.pdk_references)
        ? manifest.pdk_references.length > 0
        : false
      if (!hasPdk && !hasReferences) return
      for (const [id, value] of Object.entries(installed)) {
        if (readRecord(value).type === 'pdk') delete installed[id]
      }
      await this.writeManifestJson({
        ...manifest,
        schema_version: Math.max(Number(manifest.schema_version) || 1, 3),
        installed,
        pdk_references: [],
      })
    })
  }

  private async withManifestLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.manifestOperationPromise
    let release!: () => void
    this.manifestOperationPromise = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
    }
  }

  private async writeManifestFile(manifest: ResourceManifest): Promise<void> {
    manifest.schema_version = Math.max(manifest.schema_version, 3)
    manifest.resources_dir = this.resourcesDir
    manifest.tools_dir = this.toolsDir
    manifest.pdks_dir = this.pdksDir
    manifest.mpcs_dir = this.mpcsDir
    manifest.pdk_references ??= []
    await this.writeManifestJson(manifest)
  }

  private async writeManifestJson(value: unknown): Promise<void> {
    await writeTextAtomic(
      this.manifestPath,
      JSON.stringify(value, null, 2),
      this.manifestWriter,
    )
    this.parsedManifest = undefined
  }

  private async writeManifest(manifest: ResourceManifest): Promise<void> {
    await this.withManifestLock(async () => {
      await this.writeManifestFile(manifest)
    })
  }

  private emptyManifest(): ResourceManifest {
    return {
      schema_version: 3,
      resources_dir: this.resourcesDir,
      tools_dir: this.toolsDir,
      pdks_dir: this.pdksDir,
      mpcs_dir: this.mpcsDir,
      installed: {},
      pdk_references: [],
    }
  }

  private pdkResource(...args: Parameters<typeof pdkSnapshotToResource>): ResourceInfo {
    return applyResourcePolicy(
      pdkSnapshotToResource(...args),
      this.ecosupEnabled,
      this.ecosupRuntime.pdkRoot,
      args[0],
    )
  }

  private registryToolToResource(
    tool: RegistryTool,
    registry: ResourceRegistry | null,
    installed: Record<string, ToolInventoryEntry>,
    manifest: ResourceManifest,
    updateChecks: ResourceUpdateCheckCache | null,
    toolHealth: ToolHealthByResourceId,
    pdkInstallations: readonly PdkInstallationSnapshot[],
  ): ResourceInfo {
    const versions = tool.versions.map((version) => version.version)
    const latest = tool.versions[0]
    const { platform, asset } = latest
      ? selectPlatformAsset(latest)
      : { platform: currentPlatform(), asset: null }
    const local = installed[tool.name]
    const resourceId = `tool:${tool.name}`
    const localHealth = local
      ? (toolHealth[resourceId] ?? unknownToolHealth(local))
      : null
    const requirements = latest?.requires ?? []
    const requirementState = dependencyStateFor(
      requirements,
      registry,
      manifest,
      toolHealth,
      pdkInstallations,
      this.ecosupRuntime,
    )
    let status: ResourceStatus = 'available'
    const catalogOnly =
      tool.name === 'ecc' && this.registryUrl === DEFAULT_REGISTRY_URL && !asset
    let actions: ResourceAction[] = catalogOnly ? [] : ['install']
    let update: { kind: ResourceUpdateKind } | null = null

    if (this.installCoordinator.isActive(resourceId)) {
      status = 'installing'
      actions = []
    } else if (local?.ecosupManaged) {
      if (localHealth?.status !== 'ok') {
        status = localHealth?.status ?? 'invalid'
        actions = []
      } else {
        status = 'installed'
        actions = []
      }
    } else if (local) {
      if (localHealth?.status !== 'ok') {
        status = localHealth?.status ?? 'invalid'
        actions = local.managed
          ? catalogOnly
            ? ['uninstall']
            : ['update', 'uninstall']
          : ['remove_reference']
      } else {
        update =
          local.managed && !catalogOnly
            ? toolHasUpdate(
                tool.name,
                local,
                versions[0],
                asset,
                getUpdateCheck(updateChecks, resourceId),
              )
            : null
        status = update ? 'update_available' : 'installed'
        actions = local.managed
          ? status === 'update_available'
            ? ['update', 'uninstall']
            : ['uninstall']
          : asset
            ? ['install', 'remove_reference']
            : ['remove_reference']
      }
    }

    const resource: ResourceInfo = {
      id: resourceId,
      type: 'tool',
      name: tool.name,
      display_name: tool.display_name,
      description: tool.description,
      category: tool.category,
      status,
      installed_version: local?.version ?? null,
      available_versions: versions,
      active_version:
        local?.active && localHealth?.status === 'ok' ? local.version : null,
      active: Boolean(local?.active && localHealth?.status === 'ok'),
      path: local?.path ?? null,
      managed_root:
        local && (!local.managed || local.ecosupManaged) ? null : this.toolsDir,
      platform,
      size:
        local?.ecosupManaged && local.size && local.size > 0
          ? local.size
          : (asset?.size ?? null),
      has_mirror: hasDownloadMirror(asset),
      source: local?.ecosupManaged
        ? 'ecosup'
        : local && !local.managed
          ? 'local'
          : 'registry',
      homepage: tool.homepage,
      actions,
      ...(update ? { update_kind: update.kind } : {}),
      ...(!local?.ecosupManaged &&
      local?.managed &&
      localHealth?.status === 'ok' &&
      !readSha256(local.sha256)
        ? { checksum_missing: true }
        : {}),
      health: local
        ? withUpdateCheckHealth(
            toolHealthInfo(local, localHealth),
            getUpdateCheck(updateChecks, resourceId),
          )
        : {},
      error:
        localHealth && localHealth.status !== 'ok' ? toolHealthError(localHealth) : null,
      requires: requirements,
      installed_requires: requirementState.installed,
      missing_requires: requirementState.missing,
    }
    return applyResourcePolicy(resource, this.ecosupEnabled)
  }

  private resolvePlatformAsset(asset: PlatformAsset): ResolvedPlatformAsset
  private resolvePlatformAsset(asset: null): null
  private resolvePlatformAsset(
    asset: PlatformAsset | null,
  ): ResolvedPlatformAsset | null {
    if (asset === null) return null
    return {
      ...asset,
      commit: null,
      built_at: null,
    }
  }

  private async fetchAssetMetadata(
    asset: PlatformAsset,
  ): Promise<ReleaseMetadata | null> {
    if (!asset.metadata_url) return null
    try {
      const response = await this.fetchImpl(asset.metadata_url, {
        signal: AbortSignal.timeout(RESOURCE_UPDATE_REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        electronLogger.debug(
          '[resources] Metadata request failed with %d: %s',
          response.status,
          asset.metadata_url,
        )
        return null
      }
      return parseReleaseMetadata(await response.json())
    } catch (error) {
      electronLogger.debug(
        '[resources] Failed to fetch metadata %s: %s',
        asset.metadata_url,
        error instanceof Error ? error.message : String(error),
      )
      return null
    }
  }

  private async fetchAssetSha256(asset: PlatformAsset): Promise<string | null> {
    if (!asset.sha256_url) return null
    try {
      const response = await this.fetchImpl(asset.sha256_url, {
        signal: AbortSignal.timeout(RESOURCE_UPDATE_REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        electronLogger.debug(
          '[resources] SHA256 request failed with %d: %s',
          response.status,
          asset.sha256_url,
        )
        return null
      }
      return parseSha256Text(await response.text())
    } catch (error) {
      electronLogger.debug(
        '[resources] Failed to fetch SHA256 %s: %s',
        asset.sha256_url,
        error instanceof Error ? error.message : String(error),
      )
      return null
    }
  }

  private async fetchAssetUpdateProvenance(
    asset: PlatformAsset,
  ): Promise<{ sha256: string; commit: string | null; built_at: string | null } | null> {
    const metadata = await this.fetchAssetMetadata(asset)
    if (metadata?.sha256) {
      return {
        sha256: metadata.sha256,
        commit: metadata.commit || null,
        built_at: metadata.built_at || null,
      }
    }
    const sha256 = await this.fetchAssetSha256(asset)
    return sha256 ? { sha256, commit: null, built_at: null } : null
  }

  private async checkMpcBranchUpdate(
    candidate: ResourceUpdateCheckCandidate,
    manifest: ResourceManifest,
    checkedAt: string,
  ): Promise<ResourceUpdateCheckItem> {
    const updateSource = candidate.asset.update_source
    const branch = updateSource?.type === 'github_branch' ? updateSource.branch : null
    const entry = manifest.installed[candidate.resourceId]
    const installed = parseGitHubArchiveCommit(isMpcEntry(entry) ? entry.source_url : '')
    const skipped = (error: string): ResourceUpdateCheckItem => ({
      resource_id: candidate.resourceId,
      checked_at: checkedAt,
      sha256: null,
      status: 'skipped',
      update_available: false,
      error,
      commit: null,
    })
    if (!branch || !installed) {
      return skipped('Unable to resolve the installed MPC source commit')
    }
    const headCommit = await fetchGitHubBranchHead(
      this.fetchImpl,
      installed.owner,
      installed.repo,
      branch,
    )
    if (!headCommit) {
      return skipped('Unable to probe the upstream branch head')
    }
    const registryCommit = parseGitHubArchiveCommit(candidate.asset.url)
    if (!registryCommit) {
      return skipped('Unable to verify registry asset currency')
    }
    if (registryCommit.commit !== headCommit) {
      return {
        ...skipped('Registry lock has not caught up with the published branch'),
        commit: headCommit,
      }
    }
    return {
      resource_id: candidate.resourceId,
      checked_at: checkedAt,
      sha256: null,
      status: 'checked',
      update_available: headCommit !== installed.commit,
      error: null,
      commit: headCommit,
    }
  }

  private installedToolToResource(
    name: string,
    entry: ToolInventoryEntry,
    health: ToolHealthStatus | undefined,
  ): ResourceInfo {
    const resourceId = `tool:${name}`
    const toolHealth = health ?? unknownToolHealth(entry)
    const status: ResourceStatus = this.installCoordinator.isActive(resourceId)
      ? 'installing'
      : toolHealth.status === 'ok'
        ? 'installed'
        : toolHealth.status
    const standaloneMeta = entry.ecosupManaged
      ? ECOSUP_STANDALONE_TOOL_META[name]
      : undefined
    const resource: ResourceInfo = {
      id: resourceId,
      type: 'tool',
      name,
      display_name: standaloneMeta?.display_name ?? name,
      description: standaloneMeta?.description ?? '',
      category: standaloneMeta?.category ?? '',
      status,
      installed_version: entry.version,
      available_versions: [],
      active_version: entry.active && toolHealth.status === 'ok' ? entry.version : null,
      active: entry.active && toolHealth.status === 'ok',
      path: entry.path,
      managed_root: entry.ecosupManaged ? null : this.toolsDir,
      platform: entry.ecosupManaged ? currentPlatform() : null,
      size: entry.size && entry.size > 0 ? entry.size : null,
      source: entry.ecosupManaged ? 'ecosup' : 'local',
      homepage: '',
      actions: entry.ecosupManaged
        ? []
        : entry.managed
          ? ['uninstall']
          : ['remove_reference'],
      ...(!entry.ecosupManaged &&
      entry.managed &&
      toolHealth.status === 'ok' &&
      !readSha256(entry.sha256)
        ? { checksum_missing: true }
        : {}),
      health: toolHealthInfo(entry, toolHealth),
      error: toolHealth.status === 'ok' ? null : toolHealthError(toolHealth),
      requires: [],
      installed_requires: [],
      missing_requires: [],
    }
    return applyResourcePolicy(resource, this.ecosupEnabled)
  }

  private registryPdkToResource(
    pdk: RegistryPdk,
    registry: ResourceRegistry | null,
    manifest: ResourceManifest,
    toolHealth: ToolHealthByResourceId = {},
    pdkInstallations: readonly PdkInstallationSnapshot[] = [],
  ): ResourceInfo {
    const latest = pdk.versions[0]
    const { platform, asset } = latest
      ? selectPlatformAsset(latest)
      : { platform: currentPlatform(), asset: null }
    const resourceId = `pdk:${pdk.id}`
    const isActive = this.isPdkInstallActive(pdk.id, pdk)
    const requirements = latest?.requires ?? []
    const requirementState = dependencyStateFor(
      requirements,
      registry,
      manifest,
      toolHealth,
      pdkInstallations,
      this.ecosupRuntime,
    )
    return {
      id: resourceId,
      type: 'pdk',
      name: pdk.id,
      display_name: pdk.display_name,
      description: pdk.description ?? '',
      category: pdk.category ?? 'pdk',
      status: isActive ? 'installing' : 'available',
      installed_version: null,
      available_versions: pdk.versions.map((version) => version.version),
      active_version: null,
      active: false,
      path: null,
      managed_root: this.pdksDir,
      platform,
      ...pdkDownloadSize(pdkSizeAsset(asset)),
      ...pdkVersionDownloadMetadata(pdk),
      has_mirror: hasDownloadMirror(asset),
      source: 'registry',
      homepage: pdk.homepage ?? '',
      actions: isActive ? [] : ['install'],
      health: {},
      error: null,
      requires: requirements,
      installed_requires: requirementState.installed,
      missing_requires: requirementState.missing,
    }
  }

  private registryMpcToResource(mpc: RegistryMpc): ResourceInfo {
    const latest = mpc.versions[0]
    const { platform, asset } = latest
      ? selectPlatformAsset(latest)
      : { platform: currentPlatform(), asset: null }
    const resourceId = `mpc:${mpc.id}`
    const isActive = this.installCoordinator.isActive(resourceId)
    return {
      id: resourceId,
      type: 'mpc',
      name: mpc.id,
      display_name: mpc.display_name,
      description: mpc.description ?? '',
      category: mpc.category ?? 'mpc',
      status: isActive ? 'installing' : 'available',
      installed_version: null,
      available_versions: mpc.versions.map((version) => version.version),
      active_version: null,
      active: false,
      path: null,
      managed_root: this.mpcsDir,
      platform,
      size: asset?.size ?? null,
      has_mirror: hasDownloadMirror(asset),
      source: 'registry',
      homepage: mpc.homepage ?? '',
      actions: isActive ? [] : ['install'],
      health: {},
      error: null,
    }
  }

  private isPdkInstallActive(pdkId: string, registryPdk?: RegistryPdk): boolean {
    if (this.installCoordinator.isActive(`pdk:${pdkId}`)) return true
    return Boolean(
      registryPdk?.versions.some((version) =>
        this.installCoordinator.isActive(managedPdkResourceId(pdkId, version.version)),
      ),
    )
  }

  private async pdkHealth(
    familyId: string,
    root: string,
    release?: string,
  ): Promise<string> {
    if (!isIcs55Family(familyId)) return 'ok'
    const result = await this.pdkInventoryService.inspectIcs55Root(root, release)
    return result.readiness === 'ready' ? 'ok' : (result.reason ?? 'invalid')
  }

  private async migratePdkManifest(manifest: ResourceManifest): Promise<void> {
    const entries = Object.entries(manifest.installed)
    for (const [resourceId, entry] of entries) {
      if (!isPdkEntry(entry)) continue
      const pdkId = entry.pdk_id || entry.id || pdkIdFromResourceId(resourceId)
      entry.id = pdkId
      entry.pdk_id = pdkId
      entry.canonical_path = entry.canonical_path || entry.path
      if (entry.managed && entry.version) {
        const versionRoot = join(this.pdksDir, pdkId, entry.version)
        if (await isExistingDirectory(versionRoot)) {
          entry.canonical_path = await realpath(versionRoot)
          const scanned = await scanPdkDirectory(entry.canonical_path)
          entry.detected_files = [
            ...scanned.detectedFiles.directories,
            ...scanned.detectedFiles.files,
          ]
          entry.detected_file_groups = scanned.detectedFiles
          entry.health =
            (await this.pdkHealth(pdkId, scanned.canonicalPath, entry.version)) === 'ok'
              ? 'ok'
              : 'invalid'
        } else {
          entry.canonical_path = versionRoot
          entry.detected_files = []
          entry.detected_file_groups = { directories: [], files: [] }
          entry.health = 'missing'
        }
      } else {
        try {
          const scanned = await scanPdkDirectory(entry.canonical_path)
          entry.canonical_path = scanned.canonicalPath
          entry.detected_files = [
            ...scanned.detectedFiles.directories,
            ...scanned.detectedFiles.files,
          ]
          entry.detected_file_groups = scanned.detectedFiles
          entry.health =
            (await this.pdkHealth(pdkId, scanned.canonicalPath)) === 'ok'
              ? 'ok'
              : 'invalid'
        } catch {
          entry.health = 'missing'
        }
      }
      entry.path = entry.canonical_path
      const instanceId = entry.managed
        ? managedPdkResourceId(pdkId, entry.version)
        : localPdkResourceId(pdkId, entry.canonical_path)
      if (resourceId !== instanceId) {
        if (!manifest.installed[instanceId]) manifest.installed[instanceId] = entry
        delete manifest.installed[resourceId]
      }
    }

    try {
      const pdkDirectories = await readdir(this.pdksDir, { withFileTypes: true })
      for (const pdkDirectory of pdkDirectories) {
        if (!pdkDirectory.isDirectory()) continue
        const pdkId = pdkDirectory.name
        const versions = await readdir(join(this.pdksDir, pdkId), { withFileTypes: true })
        for (const versionDirectory of versions) {
          if (
            !versionDirectory.isDirectory() ||
            versionDirectory.name.startsWith('.extract-')
          )
            continue
          const version = versionDirectory.name
          const resourceId = managedPdkResourceId(pdkId, version)
          if (manifest.installed[resourceId]) continue
          const path = join(this.pdksDir, pdkId, version)
          const scanned = await scanPdkDirectory(path)
          manifest.installed[resourceId] = {
            type: 'pdk',
            id: pdkId,
            name: scanned.name,
            pdk_id: pdkId,
            version,
            sha256: '',
            source: 'registry',
            source_url: '',
            canonical_path: scanned.canonicalPath,
            path: scanned.canonicalPath,
            detected_files: [
              ...scanned.detectedFiles.directories,
              ...scanned.detectedFiles.files,
            ],
            detected_file_groups: scanned.detectedFiles,
            imported_at: utcNowIso(),
            active: false,
            managed: true,
            health:
              (await this.pdkHealth(pdkId, path, version)) === 'ok' ? 'ok' : 'invalid',
          }
        }
      }
    } catch (error) {
      if (!isFileNotFoundError(error)) throw error
    }
  }

  private async mpcEntryToResource(
    id: string,
    entry: MpcInventoryEntry,
    registryMpc?: RegistryMpc,
    updateChecks?: ResourceUpdateCheckCache | null,
  ): Promise<ResourceInfo> {
    const resourceId = `mpc:${id}`
    const health = await mpcHealth(entry, () =>
      readMpcSpecFromDirectory(this.managedMpcPath(id, entry), this.mpcsDir),
    )
    const latestVersion = registryMpc?.versions[0]
    const latestAsset = latestVersion ? selectPlatformAsset(latestVersion).asset : null
    const update =
      entry.managed && entry.health === 'ok' && Boolean(entry.version)
        ? mpcHasUpdate(
            entry,
            latestVersion?.version,
            latestAsset,
            getUpdateCheck(updateChecks ?? null, resourceId),
          )
        : null
    const hasUpdate = update !== null
    const status: ResourceStatus = this.installCoordinator.isActive(resourceId)
      ? 'installing'
      : entry.health === 'missing'
        ? 'missing'
        : entry.health === 'invalid'
          ? 'invalid'
          : hasUpdate
            ? 'update_available'
            : 'installed'
    const actions: ResourceAction[] = []
    if (status !== 'installing') {
      if (hasUpdate) actions.push('update')
      actions.push(entry.managed ? 'uninstall' : 'remove_reference')
    }

    return {
      id: resourceId,
      type: 'mpc',
      name: entry.id,
      display_name: entry.name || registryMpc?.display_name || entry.id,
      description: registryMpc?.description ?? '',
      category: registryMpc?.category ?? 'mpc',
      status,
      installed_version: entry.version || null,
      available_versions: registryMpc?.versions.map((version) => version.version) ?? [],
      active_version: null,
      active: false,
      path: entry.path,
      managed_root: entry.managed ? this.mpcsDir : null,
      platform: null,
      size: null,
      has_mirror: entry.managed && hasDownloadMirror(latestAsset),
      source: entry.source || 'local',
      homepage: registryMpc?.homepage ?? '',
      actions,
      ...(update ? { update_kind: update.kind } : {}),
      ...(entry.managed && !readSha256(entry.sha256) ? { checksum_missing: true } : {}),
      health: withUpdateCheckHealth(
        health,
        getUpdateCheck(updateChecks ?? null, resourceId),
      ),
      error: null,
    }
  }

  private findRegistryPdk(
    registry: ResourceRegistry | null,
    pdkId: string,
  ): RegistryPdk | undefined {
    return registry?.pdks.find((pdk) => pdk.id === pdkId)
  }

  private findRegistryMpc(
    registry: ResourceRegistry | null,
    mpcId: string,
  ): RegistryMpc | undefined {
    return registry?.mpcs.find((mpc) => mpc.id === mpcId)
  }

  private async withExtractProgress(
    resourceId: string,
    action: ResourceAction,
    name: string,
    listener: ((event: ResourceJob) => void) | undefined,
    signal: AbortSignal,
    task: () => Promise<void>,
  ): Promise<void> {
    let progress = 0.05
    let timer: NodeJS.Timeout | null = null
    const publishExtracting = (value: number): void => {
      if (signal.aborted) return
      progress = Math.max(progress, Math.min(value, 0.98))
      this.publish(listener, {
        resource_id: resourceId,
        action,
        phase: 'extracting',
        progress,
        message: `Extracting ${name} ${Math.round(progress * 100)}%...`,
      })
    }

    throwIfAborted(signal)
    publishExtracting(progress)
    timer = setInterval(() => {
      if (progress >= 0.95) return
      publishExtracting(progress + 0.03)
    }, 500)

    try {
      await task()
      throwIfAborted(signal)
      publishExtracting(0.98)
    } finally {
      if (timer) clearInterval(timer)
    }
  }

  private publish(
    listener: ((event: ResourceJob) => void) | undefined,
    event: Omit<ResourceJob, 'id' | 'error'> & { error?: string | null },
  ): void {
    listener?.({
      id: randomUUID(),
      error: null,
      ...event,
    })
  }
}

function xdgDataHome(): string {
  return process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
}

function xdgStateHome(): string {
  return process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
}

function xdgCacheHome(): string {
  return process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
}

function registryCachePath(cacheDir: string, registryUrl: string): string {
  if (registryUrl === DEFAULT_REGISTRY_URL) {
    return join(cacheDir, 'resource-registry.json')
  }
  const key = createHash('sha256').update(registryUrl).digest('hex').slice(0, 12)
  return join(cacheDir, `resource-registry-${key}.json`)
}

function serializeRegistryCache(registry: ResourceRegistry): string {
  return JSON.stringify(
    {
      cache_version: REGISTRY_CACHE_VERSION,
      registry,
    },
    null,
    2,
  )
}

function parseCachedRegistry(value: unknown, registryUrl: string): ResourceRegistry {
  const record = readRecord(value)
  if (record.cache_version === REGISTRY_CACHE_VERSION && record.registry) {
    return parseRegistry(record.registry)
  }
  return migrateLegacyBuiltinMpcs(parseRegistry(value), registryUrl)
}

function migrateLegacyBuiltinMpcs(
  registry: ResourceRegistry,
  registryUrl: string,
): ResourceRegistry {
  if (registryUrl !== DEFAULT_REGISTRY_URL) return registry
  return {
    ...registry,
    mpcs: registry.mpcs.filter((mpc) => !isLegacyBuiltinMpcSnapshot(mpc)),
  }
}

function isLegacyBuiltinMpcSnapshot(mpc: RegistryMpc): boolean {
  if (mpc.id !== 'mpc-frame') return false
  return mpc.versions.some((version) =>
    Object.values(version.platforms).some((asset) =>
      LEGACY_BUILTIN_MPC_ARCHIVE_URLS.has(asset.url),
    ),
  )
}

function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function currentPlatform(): string {
  const machine = process.arch === 'x64' ? 'x86_64' : process.arch
  if (process.platform === 'linux') return `linux-${machine}`
  if (process.platform === 'darwin') return `darwin-${machine}`
  return `${process.platform}-${machine}`
}

function selectPlatformAsset(
  version: RegistryToolVersion | RegistryPdkVersion | RegistryMpcVersion,
): {
  platform: string
  asset: PlatformAsset | null
} {
  const platform = currentPlatform()
  const asset = version.platforms[platform] ?? version.platforms[ALL_PLATFORM] ?? null
  return {
    platform: version.platforms[platform] ? platform : asset ? ALL_PLATFORM : platform,
    asset,
  }
}

function selectRegistryVersion<T extends { version: string }>(
  versions: T[] | undefined,
  requestedVersion?: string,
  toolName?: string,
): T | undefined {
  if (!versions || versions.length === 0) return undefined
  if (!requestedVersion) return versions[0]
  return (
    (toolName
      ? findToolVersion(toolName, versions, requestedVersion)
      : versions.find((candidate) => candidate.version === requestedVersion)) ??
    versions[0]
  )
}

function dependencyStateFor(
  dependencies: string[],
  registry: ResourceRegistry | null,
  manifest: ResourceManifest,
  toolHealth: ToolHealthByResourceId = {},
  pdkInstallations: readonly PdkInstallationSnapshot[] = [],
  ecosupRuntime?: EcosupRuntimeInfo,
): { installed: string[]; missing: string[] } {
  const installed: string[] = []
  const missing: string[] = []
  for (const dependencyId of dependencies) {
    if (
      resourceMatchesRegistryLock(
        registry,
        manifest,
        dependencyId,
        toolHealth,
        pdkInstallations,
        ecosupRuntime,
      )
    )
      installed.push(dependencyId)
    else missing.push(dependencyId)
  }
  return { installed, missing }
}

function resourceMatchesRegistryLock(
  registry: ResourceRegistry | null,
  manifest: ResourceManifest,
  resourceId: string,
  toolHealth: ToolHealthByResourceId = {},
  pdkInstallations: readonly PdkInstallationSnapshot[] = [],
  ecosupRuntime?: EcosupRuntimeInfo,
): boolean {
  if (!registry) return false
  if (ecosupRuntime) {
    if (resourceId.startsWith('tool:')) {
      const toolName = resourceId.slice('tool:'.length)
      if (ecosupRuntime.tools[toolName] && toolHealth[resourceId]?.status === 'ok') {
        return true
      }
    } else if (resourceId.startsWith('pdk:')) {
      const pdkId = pdkIdFromResourceId(resourceId)
      if (pdkId === DEFAULT_ICS55_FAMILY_ID && ecosupRuntime.pdkRoot) {
        const expectedRoot = resolve(ecosupRuntime.pdkRoot)
        if (
          pdkInstallations.some(
            (installation) =>
              installation.familyId === pdkId &&
              installation.readiness === 'ready' &&
              resolve(installation.root) === expectedRoot,
          )
        ) {
          return true
        }
      }
    }
  }
  const lock = registryLockForResource(registry, resourceId)
  if (!lock?.asset.sha256) return false
  if (resourceId.startsWith('pdk:')) {
    const pdkId = pdkIdFromResourceId(resourceId)
    return pdkInstallations.some(
      (installation) =>
        installation.familyId === pdkId &&
        installation.version === lock.version &&
        installation.readiness === 'ready' &&
        installation.ownership === 'managed' &&
        sourceDigests(lock.asset).includes(installation.registrySha256 ?? ''),
    )
  }
  if (!isInstalledResource(manifest, resourceId, toolHealth)) return false
  const entry = manifest.installed[resourceId]
  if (!entry) return false
  const versionMatches = resourceId.startsWith('tool:')
    ? toolVersionMatches(resourceId.slice('tool:'.length), entry.version, lock.version)
    : entry.version === lock.version
  return versionMatches && sourceDigests(lock.asset).includes(entry.sha256.toLowerCase())
}

function registryLockForResource(
  registry: ResourceRegistry,
  resourceId: string,
): { version: string; asset: PlatformAsset } | null {
  if (resourceId.startsWith('tool:')) {
    const name = resourceId.slice('tool:'.length)
    const version = registry.tools.find((tool) => tool.name === name)?.versions[0]
    const { asset } = version ? selectPlatformAsset(version) : { asset: null }
    return version && asset ? { version: version.version, asset } : null
  }
  if (resourceId.startsWith('pdk:')) {
    const id = pdkIdFromResourceId(resourceId)
    const version = registry.pdks.find((pdk) => pdk.id === id)?.versions[0]
    const { asset } = version ? selectPlatformAsset(version) : { asset: null }
    return version && asset ? { version: version.version, asset } : null
  }
  return null
}

function isInstalledResource(
  manifest: ResourceManifest,
  resourceId: string,
  toolHealth: ToolHealthByResourceId = {},
): boolean {
  const entry = manifest.installed[resourceId]
  if (isToolEntry(entry)) {
    const health = toolHealth[resourceId]
    return (
      entry.active !== false && Boolean(entry.path) && (!health || health.status === 'ok')
    )
  }
  if (isPdkEntry(entry)) {
    return (
      entry.active === true && entry.health !== 'missing' && entry.health !== 'invalid'
    )
  }
  return false
}

function toolVersionMatches(name: string, candidate: string, requested: string): boolean {
  return name === 'ecc'
    ? normalizeEccVersion(candidate) === normalizeEccVersion(requested)
    : candidate === requested
}

function findToolVersion<T extends { version: string }>(
  name: string,
  versions: T[] | undefined,
  requestedVersion: string,
): T | undefined {
  if (!versions || versions.length === 0) return undefined
  const exact = versions.find((candidate) => candidate.version === requestedVersion)
  if (exact || name !== 'ecc') return exact
  const normalized = normalizeEccVersion(requestedVersion)
  return versions.find(
    (candidate) => normalizeEccVersion(candidate.version) === normalized,
  )
}

function resourceNameFromAnyId(resourceId: string): string {
  return resourceId.replace(/^(tool|pdk):/, '')
}

function parseRegistry(value: unknown): ResourceRegistry {
  const record = readRecord(value)
  if (record.schema_version !== 2) {
    throw new Error(
      `Unsupported registry schema version: ${String(record.schema_version)}`,
    )
  }
  return {
    schema_version: 2,
    tools: Array.isArray(record.tools) ? record.tools.map(parseRegistryTool) : [],
    pdks: Array.isArray(record.pdks)
      ? record.pdks
          .map(parseRegistryPdk)
          .filter((pdk) => pdk.id !== DEFAULT_ICS55_FAMILY_ID || pdk.versions.length > 0)
      : [],
    mpcs: Array.isArray(record.mpcs) ? record.mpcs.map(parseRegistryMpc) : [],
  }
}

function withBuiltinResources(
  registry: ResourceRegistry,
  registryUrl: string,
): ResourceRegistry {
  if (registryUrl !== DEFAULT_REGISTRY_URL) return registry
  // The public registry and the cache can predate this Studio release. Never
  // attach a previous release's asset, size or checksum to the expected version.
  const tools = includeCrossingTools(registry.tools, currentPlatform()).slice()
  const index = tools.findIndex((tool) => tool.name === 'ecc')
  const ecc = tools[index]
  const matching = findToolVersion('ecc', ecc?.versions, EXPECTED_ECC_BUNDLE_VERSION)
  const pinned = {
    ...(ecc ?? {
      name: 'ecc',
      display_name: 'ECOS Chip Compiler',
      description:
        'Backend RTL-to-GDS compiler integrating Yosys, ECC-PlaceOpt, ECC-Tools, and KLayout',
      category: 'backend',
      homepage: '',
    }),
    description: (
      ecc?.description ||
      'Backend RTL-to-GDS compiler integrating Yosys, ECC-PlaceOpt, ECC-Tools, and KLayout'
    ).replace(/\bECC-DreamPlace\b/g, 'ECC-PlaceOpt'),
    versions: [
      matching
        ? { ...matching, version: normalizeEccVersion(matching.version) }
        : { version: EXPECTED_ECC_BUNDLE_VERSION, platforms: {}, requires: [] },
    ],
  }
  if (ecc) tools[index] = pinned
  else tools.unshift(pinned)
  const mpcs = new Map(registry.mpcs.map((mpc) => [mpc.id, mpc]))
  for (const mpc of BUILTIN_MPCS) {
    if (!mpcs.has(mpc.id)) mpcs.set(mpc.id, mpc)
  }
  return {
    ...registry,
    tools,
    mpcs: Array.from(mpcs.values()),
  }
}

function createBuiltInRegistry(registryUrl: string): ResourceRegistry | null {
  if (registryUrl !== DEFAULT_REGISTRY_URL) return null
  return withBuiltinResources(
    {
      schema_version: 2,
      tools: [],
      pdks: [],
      mpcs: [],
    },
    registryUrl,
  )
}

function parseRegistryTool(value: unknown): RegistryTool {
  const record = readRecord(value)
  return {
    name: readString(record.name),
    display_name: readString(record.display_name) || readString(record.name),
    description: readString(record.description),
    category: readString(record.category),
    homepage: readString(record.homepage),
    versions: Array.isArray(record.versions)
      ? record.versions.map(parseRegistryToolVersion)
      : [],
  }
}

function parseRegistryToolVersion(value: unknown): RegistryToolVersion {
  const record = readRecord(value)
  return {
    version: readString(record.version),
    platforms: parsePlatformAssets(record.platforms),
    requires: parseResourceDependencyIds(record.requires),
  }
}

function parseRegistryPdk(value: unknown): RegistryPdk {
  const record = readRecord(value)
  const id = canonicalPdkFamilyId(readString(record.id))
  const versions = Array.isArray(record.versions)
    ? record.versions.map(parseRegistryPdkVersion)
    : []
  return {
    id,
    display_name: readString(record.display_name) || id,
    description: readString(record.description),
    category: readString(record.category) || 'pdk',
    homepage: readString(record.homepage),
    versions:
      id === DEFAULT_ICS55_FAMILY_ID
        ? versions.filter(({ version }) => isIcs55ReleaseCandidate(version))
        : versions,
  }
}

function parseRegistryPdkVersion(value: unknown): RegistryPdkVersion {
  const record = readRecord(value)
  return {
    version: readString(record.version),
    platforms: parsePlatformAssets(record.platforms),
    requires: parseResourceDependencyIds(record.requires),
  }
}

function parseResourceDependencyIds(value: unknown): string[] {
  return readStringArray(value)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.includes(':') ? item : `tool:${item}`))
}

function parseRegistryMpc(value: unknown): RegistryMpc {
  const record = readRecord(value)
  return {
    id: readString(record.id),
    display_name: readString(record.display_name) || readString(record.id),
    description: readString(record.description),
    category: readString(record.category) || 'mpc',
    homepage: readString(record.homepage),
    versions: Array.isArray(record.versions)
      ? record.versions.map(parseRegistryMpcVersion)
      : [],
  }
}

function parseRegistryMpcVersion(value: unknown): RegistryMpcVersion {
  const record = readRecord(value)
  return {
    version: readString(record.version),
    platforms: parsePlatformAssets(record.platforms),
  }
}

function parsePlatformAssets(value: unknown): Record<string, PlatformAsset> {
  const assets: Record<string, PlatformAsset> = {}
  for (const [platform, assetValue] of Object.entries(readRecord(value))) {
    const asset = readRecord(assetValue)
    assets[platform] = {
      url: normalizeRegistryAssetUrl(readString(asset.url)),
      ...parseMirrors(asset),
      cnb_url: readOptionalString(asset.cnb_url),
      sha256: readString(asset.sha256),
      sha256_url: readOptionalString(asset.sha256_url),
      size: readOptionalPositiveNumber(asset.size) ?? null,
      metadata_url: readOptionalString(asset.metadata_url),
      strip_prefix: typeof asset.strip_prefix === 'string' ? asset.strip_prefix : null,
      update_source: parseAssetUpdateSource(asset.update_source),
      packages: parsePdkPackages(asset.packages ?? asset.sub_packages),
      supplemental_assets: parseSupplementalAssets(asset.supplemental_assets),
      post_install: parsePostInstallSteps(asset.post_install),
    }
  }
  return assets
}

function parseAssetUpdateSource(value: unknown): PlatformAssetUpdateSource | null {
  const record = readRecord(value)
  if (record.type !== 'github_branch') return null
  const branch = readOptionalString(record.branch)
  return branch ? { type: 'github_branch', branch } : null
}

function parsePdkPackages(value: unknown): RegistryPdkPackage[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const record = readRecord(item)
    return {
      path: readString(record.path).trim(),
      url: readString(record.url).trim(),
      ...parseMirrors(record),
      cnb_url: readString(record.cnb_url).trim(),
      sha256: readString(record.sha256).trim().toLowerCase(),
      size: record.size == null ? null : readNumber(record.size),
      dest: readString(record.dest).trim(),
    }
  })
}

function parseSupplementalAssets(value: unknown): RegistrySupplementalAsset[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const record = readRecord(item)
    return {
      path: readString(record.path).trim(),
      url: readString(record.url).trim(),
      ...parseMirrors(record),
      cnb_url: readOptionalString(record.cnb_url),
      sha256: readString(record.sha256).trim().toLowerCase(),
      size: record.size == null ? null : readNumber(record.size),
    }
  })
}

function normalizeRegistryAssetUrl(url: string): string {
  if (
    url ===
      'https://raw.githubusercontent.com/Luyoung0001/ecos-registry/main/assets/surfer-web-assets-0.7.0-ecos.zip' ||
    url ===
      'https://raw.githubusercontent.com/Luyoung0001/ecos-registry/master/assets/surfer-web-assets-0.7.0-ecos.zip'
  ) {
    return SURFER_RELEASE_ASSET_URL
  }
  return url
}

function parsePostInstallSteps(value: unknown): RegistryPostInstallStep[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      const record = readRecord(item)
      const command = readStringArray(record.command).filter(Boolean)
      if (command.length === 0) return null
      return {
        command,
        cwd: readString(record.cwd) || '.',
      }
    })
    .filter((step): step is RegistryPostInstallStep => step !== null)
}

function parseManifest(
  value: unknown,
  resourcesDir: string,
  toolsDir: string,
  pdksDir: string,
  mpcsDir: string,
): ResourceManifest {
  const record = readRecord(value)
  const installed: Record<string, ResourceInventoryEntry> = {}
  for (const [resourceId, entry] of Object.entries(readRecord(record.installed))) {
    const parsed = parseInventoryEntry(entry)
    if (parsed) installed[resourceId] = parsed
  }
  return {
    schema_version: readNumber(record.schema_version) || 1,
    resources_dir: readString(record.resources_dir) || resourcesDir,
    tools_dir: readString(record.tools_dir) || toolsDir,
    pdks_dir: readString(record.pdks_dir) || pdksDir,
    mpcs_dir: readString(record.mpcs_dir) || mpcsDir,
    installed,
    pdk_references: Array.isArray(record.pdk_references)
      ? record.pdk_references.flatMap((value) => {
          const reference = readRecord(value)
          const projectPath = readString(reference.project_path)
          const pdkRoot = readString(reference.pdk_root)
          const resourceId = readString(reference.resource_id)
          return projectPath && pdkRoot && resourceId
            ? [{ project_path: projectPath, pdk_root: pdkRoot, resource_id: resourceId }]
            : []
        })
      : [],
  }
}

function parseInventoryEntry(value: unknown): ResourceInventoryEntry | null {
  const record = readRecord(value)
  if (record.type === 'tool') {
    return {
      type: 'tool',
      name: readString(record.name),
      version: readString(record.version),
      path: readString(record.path),
      installed_at: readString(record.installed_at),
      sha256: readString(record.sha256),
      ecc9tSha256: readSha256(record.ecc9tSha256) ?? undefined,
      size: readOptionalPositiveNumber(record.size),
      detected_executables: readStringArray(record.detected_executables),
      executable: readString(record.executable),
      active: record.active !== false,
      managed: record.managed !== false,
    }
  }
  if (record.type === 'pdk') {
    const groups = readRecord(record.detected_file_groups)
    return {
      type: 'pdk',
      id: readString(record.id),
      name: readString(record.name),
      pdk_id: readString(record.pdk_id),
      version: readString(record.version),
      sha256: readString(record.sha256),
      size: readOptionalPositiveNumber(record.size),
      source: readString(record.source),
      source_url: readString(record.source_url),
      canonical_path: readString(record.canonical_path),
      path: readString(record.path),
      detected_files: readStringArray(record.detected_files),
      detected_file_groups: {
        directories: readStringArray(groups.directories),
        files: readStringArray(groups.files),
      },
      imported_at: readString(record.imported_at),
      active: record.active === true,
      managed: record.managed === true,
      health: readString(record.health) || 'ok',
    }
  }
  if (record.type === 'mpc') {
    return {
      type: 'mpc',
      id: readString(record.id),
      name: readString(record.name),
      version: readString(record.version),
      sha256: readString(record.sha256),
      source: readString(record.source),
      source_url: readString(record.source_url),
      path: readString(record.path),
      installed_at: readString(record.installed_at),
      managed: record.managed === true,
      health: readString(record.health) || 'ok',
    }
  }
  return null
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function readOptionalPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : []
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function pathKeyForRuntimeEnv(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function runtimePathSeparator(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':'
}

function splitRuntimePath(value: string, platform: NodeJS.Platform): string[] {
  return value.split(runtimePathSeparator(platform)).filter(Boolean)
}

function mergeRuntimePath(
  basePath: string,
  resourceManagerDirs: string[],
  platform: NodeJS.Platform,
): string {
  const baseEntries = splitRuntimePath(basePath, platform)
  const packagedBin =
    baseEntries[0] && basename(baseEntries[0]).toLowerCase() === 'binaries'
      ? baseEntries[0]
      : null
  const orderedEntries = [
    ...(packagedBin ? [packagedBin] : []),
    ...resourceManagerDirs,
    ...baseEntries.filter((entry) => entry !== packagedBin),
  ]
  const seen = new Set<string>()
  return orderedEntries
    .filter((entry) => {
      if (seen.has(entry)) return false
      seen.add(entry)
      return true
    })
    .join(runtimePathSeparator(platform))
}

function mergePathList(
  basePath: string,
  entries: string[],
  platform: NodeJS.Platform,
): string {
  const seen = new Set<string>()
  return [...entries, ...splitRuntimePath(basePath, platform)]
    .filter((entry) => {
      if (seen.has(entry)) return false
      seen.add(entry)
      return true
    })
    .join(runtimePathSeparator(platform))
}

async function isUsableExecutable(
  path: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function isExistingDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function isExistingFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isValidToolHealthMarker(
  path: string,
  kind: ToolHealthMarkerKind,
): Promise<boolean> {
  if (kind === 'executable') return isUsableExecutable(path, process.platform)
  if (kind === 'directory') return isExistingDirectory(path)
  return isExistingFile(path)
}

async function isSurferAssetsRoot(path: string): Promise<boolean> {
  return (
    (await pathExists(join(path, 'index.html'))) &&
    (await pathExists(join(path, 'integration.js'))) &&
    (await pathExists(join(path, 'surfer.js'))) &&
    (await pathExists(join(path, 'surfer_bg.wasm')))
  )
}

async function readRegistryFromUrl(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ResourceRegistry> {
  throwIfAborted(signal)
  if (url.startsWith('file://')) {
    return parseRegistry(
      JSON.parse(await readFile(new URL(url), { encoding: 'utf8', signal })),
    )
  }
  const response = await fetchImpl(url, { signal })
  if (!response.ok) {
    throw new Error(`Registry request failed with ${response.status}: ${url}`)
  }
  const registry = parseRegistry(await response.json())
  if (url === DEFAULT_REGISTRY_URL) {
    await reconcileFrontendLocks(
      registry,
      currentPlatform(),
      fetchImpl,
      parseRegistry,
      signal,
    )
  }
  return registry
}

function getInstalledTools(
  manifest: ResourceManifest,
): Record<string, ToolInventoryEntry> {
  const entries: Record<string, ToolInventoryEntry> = {}
  for (const [resourceId, entry] of Object.entries(manifest.installed)) {
    if (isToolEntry(entry)) entries[resourceId.replace(/^tool:/, '')] = entry
  }
  return entries
}

async function deduplicatePdkEntries(manifest: ResourceManifest): Promise<boolean> {
  let changed = false
  const groups = new Map<
    string,
    Array<{ resourceId: string; entry: PdkInventoryEntry }>
  >()
  for (const [resourceId, entry] of Object.entries(manifest.installed)) {
    if (!isPdkEntry(entry)) continue
    const path = entry.canonical_path || entry.path
    if (!path) continue
    const canonicalPath = await realpath(resolve(path)).catch(() => null)
    const key = canonicalPath ?? resolve(path)
    if (
      canonicalPath &&
      (entry.canonical_path !== canonicalPath || entry.path !== canonicalPath)
    ) {
      entry.canonical_path = canonicalPath
      entry.path = canonicalPath
      changed = true
    }
    const group = groups.get(key) ?? []
    group.push({ resourceId, entry })
    groups.set(key, group)
  }

  const replacements = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const winner = group.reduce((best, candidate) =>
      pdkEntryScore(candidate) > pdkEntryScore(best) ? candidate : best,
    )
    for (const candidate of group) {
      if (candidate.resourceId === winner.resourceId) continue
      delete manifest.installed[candidate.resourceId]
      replacements.set(candidate.resourceId, winner.resourceId)
    }
  }

  if (replacements.size === 0) return changed
  manifest.pdk_references = manifest.pdk_references.map((reference) => ({
    ...reference,
    resource_id: replacements.get(reference.resource_id) ?? reference.resource_id,
  }))
  return true
}

function pdkEntryScore(candidate: {
  resourceId: string
  entry: PdkInventoryEntry
}): number {
  return (
    (isPdkRegistryId(candidate.resourceId) ? 0 : 4) +
    (candidate.entry.health === 'ok' ? 2 : 0) +
    (candidate.entry.active ? 1 : 0) +
    (candidate.entry.managed ? 1 : 0)
  )
}

function getInstalledMpcs(manifest: ResourceManifest): Record<string, MpcInventoryEntry> {
  const entries: Record<string, MpcInventoryEntry> = {}
  for (const [resourceId, entry] of Object.entries(manifest.installed)) {
    if (isMpcEntry(entry)) entries[resourceId.replace(/^mpc:/, '')] = entry
  }
  return entries
}

function isToolEntry(entry: unknown): entry is ToolInventoryEntry {
  return readRecord(entry).type === 'tool'
}

function isPdkEntry(entry: unknown): entry is PdkInventoryEntry {
  return readRecord(entry).type === 'pdk'
}

function parseUpdateCheckCache(value: unknown): ResourceUpdateCheckCache {
  const record = readRecord(value)
  if (record.schema_version !== 1) {
    throw new Error(
      `Unsupported update check cache schema: ${String(record.schema_version)}`,
    )
  }
  const resources: ResourceUpdateCheckCache['resources'] = {}
  for (const [resourceId, itemValue] of Object.entries(readRecord(record.resources))) {
    const item = readRecord(itemValue)
    const status = readString(item.status)
    const updateUrl =
      readOptionalString(item.update_url) ?? readOptionalString(item.sha256_url)
    const normalizedStatus: ResourceUpdateCheckItem['status'] =
      status === 'checked' || status === 'skipped' || status === 'error'
        ? status
        : 'error'
    resources[resourceId] = {
      resource_id: readString(item.resource_id) || resourceId,
      checked_at: readOptionalString(item.checked_at),
      sha256: readSha256(item.sha256),
      status: normalizedStatus,
      update_available: item.update_available === true,
      error: readOptionalString(item.error),
      update_url: updateUrl,
      commit: readOptionalString(item.commit),
      built_at: readOptionalString(item.built_at),
    }
  }
  return {
    schema_version: 1,
    checked_at: readString(record.checked_at),
    resources,
  }
}

function getUpdateCheck(
  cache: ResourceUpdateCheckCache | null,
  resourceId: string,
): CachedResourceUpdateCheckItem | null {
  return cache?.resources[resourceId] ?? null
}

function collectUpdateCheckCandidates(
  registry: ResourceRegistry,
  manifest: ResourceManifest,
  pdkInstallations: readonly PdkInstallationSnapshot[],
  ecosupEnabled: boolean,
): ResourceUpdateCheckCandidate[] {
  const candidates: ResourceUpdateCheckCandidate[] = []

  for (const tool of registry.tools) {
    if (ecosupEnabled && isEcosupManagedResourceId('tool:' + tool.name)) continue
    const latest = tool.versions[0]
    const entry = manifest.installed[`tool:${tool.name}`]
    if (
      !latest ||
      !isToolEntry(entry) ||
      !entry.managed ||
      !readSha256(entry.sha256) ||
      !toolVersionMatches(tool.name, entry.version, latest.version)
    ) {
      continue
    }
    const { asset } = selectPlatformAsset(latest)
    if (!asset) {
      continue
    }
    candidates.push({
      resourceId: `tool:${tool.name}`,
      asset,
      installedSha256: entry.sha256,
    })
  }

  for (const pdk of registry.pdks) {
    if (ecosupEnabled && isEcosupManagedResourceId('pdk:' + pdk.id)) continue
    const latest = pdk.versions[0]
    if (!latest) continue
    const { asset } = selectPlatformAsset(latest)
    if (!asset) continue
    for (const installation of pdkInstallations) {
      const installedSha256 = readSha256(installation.registrySha256)
      if (
        installation.familyId !== pdk.id ||
        installation.ownership !== 'managed' ||
        installation.version !== latest.version ||
        !installedSha256
      )
        continue
      candidates.push({ resourceId: installation.id, asset, installedSha256 })
    }
  }

  for (const mpc of registry.mpcs) {
    const latest = mpc.versions[0]
    const entry = manifest.installed[`mpc:${mpc.id}`]
    if (
      !latest ||
      !isMpcEntry(entry) ||
      !entry.managed ||
      !readSha256(entry.sha256) ||
      entry.health !== 'ok' ||
      latest.version !== entry.version
    ) {
      continue
    }
    const { asset } = selectPlatformAsset(latest)
    if (!asset || asset.update_source?.type !== 'github_branch') {
      continue
    }
    candidates.push({
      resourceId: `mpc:${mpc.id}`,
      asset,
      installedSha256: entry.sha256,
    })
  }

  return candidates
}

function parseReleaseMetadata(value: unknown): ReleaseMetadata | null {
  const record = readRecord(value)
  const sha256 = readSha256(record.sha256)
  const size = readOptionalPositiveNumber(record.size)
  if (!sha256 || !size) return null
  return {
    sha256,
    size,
    commit: readString(record.commit),
    built_at: readString(record.built_at),
  }
}

function parseSha256Text(value: string): string | null {
  return readSha256(value.trim().split(/\s+/)[0] ?? '')
}

function getAssetUpdateSource(asset: PlatformAsset | null): ResourceUpdateSource | null {
  if (!asset) return null
  if (asset.metadata_url) {
    return { url: asset.metadata_url }
  }
  if (asset.sha256_url) {
    return { url: asset.sha256_url }
  }
  return null
}

function readSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return /^[a-f0-9]{64}$/.test(normalized) ? normalized : null
}

export function assetShaDrift(
  installedSha256: string | null | undefined,
  assetSha256: unknown,
): boolean {
  const installed = readSha256(installedSha256)
  const published = readSha256(assetSha256)
  return installed !== null && published !== null && installed !== published
}

function toolHasUpdate(
  toolName: string,
  entry: ToolInventoryEntry,
  latestVersion: string | undefined,
  latestAsset: PlatformAsset | null,
  updateCheck: CachedResourceUpdateCheckItem | null,
): { kind: ResourceUpdateKind } | null {
  if (!latestVersion) return null
  if (!toolVersionMatches(toolName, entry.version, latestVersion)) {
    return { kind: 'version' }
  }
  const updateSource = getAssetUpdateSource(latestAsset)
  if (updateSource) {
    if (latestVersion === 'latest' && updateCheck?.status === 'checked') {
      if (updateCheck.update_url && updateCheck.update_url !== updateSource.url)
        return null
      return assetShaDrift(entry.sha256, updateCheck.sha256) ? { kind: 'rebuild' } : null
    }
    return null
  }
  return assetShaDrift(entry.sha256, latestAsset?.sha256) ? { kind: 'rebuild' } : null
}

function pdkHasUpdate(
  entry: { version: string | null; sha256: string | null },
  latestVersion: string | undefined,
  latestAsset: PlatformAsset | null,
  updateCheck: CachedResourceUpdateCheckItem | null,
): { kind: ResourceUpdateKind } | null {
  if (!latestVersion) return null
  if (latestVersion !== entry.version) return { kind: 'version' }
  const updateSource = getAssetUpdateSource(latestAsset)
  if (updateSource) {
    if (latestVersion === 'latest' && updateCheck?.status === 'checked') {
      if (updateCheck.update_url && updateCheck.update_url !== updateSource.url)
        return null
      return assetShaDrift(entry.sha256, updateCheck.sha256) ? { kind: 'rebuild' } : null
    }
    return null
  }
  return assetShaDrift(entry.sha256, latestAsset?.sha256) ? { kind: 'rebuild' } : null
}

function mpcHasUpdate(
  entry: MpcInventoryEntry,
  latestVersion: string | undefined,
  latestAsset: PlatformAsset | null,
  updateCheck: CachedResourceUpdateCheckItem | null,
): { kind: ResourceUpdateKind } | null {
  if (!latestVersion) return null
  if (latestVersion !== entry.version) return { kind: 'version' }
  if (latestAsset?.update_source?.type === 'github_branch') {
    const publishedCommit = parseGitHubArchiveCommit(latestAsset.url)?.commit
    if (
      updateCheck?.status !== 'checked' ||
      !updateCheck.update_available ||
      updateCheck.commit !== publishedCommit
    )
      return null
  }
  return assetShaDrift(entry.sha256, latestAsset?.sha256) ? { kind: 'rebuild' } : null
}

function normalizeToolName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
}

function selectToolExecutable(name: string, detected: string[]): string {
  const normalized = normalizeToolName(name)
  if (normalized === 'surfer') {
    return 'index.html'
  }
  const preferred = preferredExecutableNames(normalized)
  for (const candidate of preferred) {
    const match =
      detected.find((entry) => entry === candidate) ??
      detected.find((entry) => entry.endsWith(`/${candidate}`))
    if (match) return match
  }
  return detected[0] ?? ''
}

function detectToolCapabilities(entry: ToolInventoryEntry): Set<string> {
  const capabilities = new Set<string>()
  const normalized = normalizeToolName(entry.name)
  if (normalized === 'yosys' || normalized === 'oss-cad-suite') {
    capabilities.add('yosys')
    capabilities.add('verilator')
  }
  if (normalized === 'slang') capabilities.add('slang')
  if (normalized === 'verilator') capabilities.add('verilator')
  if (normalized === 'riscv-toolchain') capabilities.add('riscv-toolchain')
  if (normalized === 'ecc-fe') capabilities.add('ecc-fe')

  for (const executable of [entry.executable, ...entry.detected_executables]) {
    const name = basename(executable)
    if (name === 'yosys') capabilities.add('yosys')
    if (name === 'slang') capabilities.add('slang')
    if (name === 'verilator') capabilities.add('verilator')
    if (name === 'ecc-fe') capabilities.add('ecc-fe')
    if (name.endsWith('gcc') && detectRiscvPrefix([executable], '')) {
      capabilities.add('riscv-toolchain')
    }
  }
  return capabilities
}

async function resolveRuntimeTools(
  entry: ToolInventoryEntry,
  capabilities: Set<string>,
  platform: NodeJS.Platform,
): Promise<Map<string, string>> {
  const tools = new Map<string, string>()
  for (const capability of capabilities) {
    const executable = await resolveRuntimeExecutable(entry, platform, capability)
    if (executable) {
      tools.set(capability, executable)
    }
  }
  return tools
}

function isFrontendResourceTool(normalizedName: string): boolean {
  return (
    normalizedName.startsWith('ecc-fe-soc-') ||
    normalizedName === 'ecc-fe-examples' ||
    normalizedName.startsWith('ecc-fe-cpu-') ||
    normalizedName.startsWith('ecc-fe-test-') ||
    normalizedName === 'ecc-fe-difftest-ref'
  )
}

async function checkInstalledToolHealth(
  installed: Record<string, ToolInventoryEntry>,
): Promise<ToolHealthByResourceId> {
  const entries = await Promise.all(
    Object.entries(installed).map(async ([name, entry]) => {
      return [`tool:${name}`, await checkToolEntryHealth(entry)] as const
    }),
  )
  return Object.fromEntries(entries)
}

const eccExecutableDigest = cacheEccExecutableCheck(sha256File)

async function verifyEccTool(
  name: string,
  path: string,
  expectedVersion?: string,
): Promise<string | undefined> {
  if (normalizeToolName(name) !== 'ecc') return
  if (basename(path).toLowerCase() !== executableNameFor(process.platform))
    throw new Error('Missing ECC executable')
  const digest = await eccExecutableDigest(path)
  await assertEccCapabilities(path, process.env, { expectedVersion })
  return digest
}

async function assertStagedToolHealth(
  name: string,
  path: string,
  detectedExecutables: string[],
  executable: string,
  ecc9tSha256?: string,
): Promise<void> {
  const health = await checkToolEntryHealth({
    type: 'tool',
    name,
    version: '',
    path,
    installed_at: '',
    sha256: '',
    ecc9tSha256,
    detected_executables: detectedExecutables,
    executable,
    active: true,
    managed: true,
  })
  if (health.status === 'ok') return
  const missing =
    health.missing_markers.length > 0 ? `: ${health.missing_markers.join(', ')}` : ''
  throw new Error(`Extracted ${name} archive failed health validation${missing}`)
}

async function checkToolEntryHealth(
  entry: ToolInventoryEntry,
): Promise<ToolHealthStatus> {
  if (entry.ecosupManaged) {
    const rootExists = await isExistingDirectory(entry.path)
    if (!rootExists) {
      return {
        status: 'missing',
        path_exists: false,
        required_markers: entry.executable ? [entry.executable] : [],
        missing_markers: entry.executable ? [entry.executable] : [],
      }
    }
    if (entry.executable) {
      try {
        await access(entry.executable, constants.X_OK)
      } catch {
        return {
          status: 'invalid',
          path_exists: true,
          required_markers: [entry.executable],
          missing_markers: [entry.executable],
        }
      }
    }
    return {
      status: 'ok',
      path_exists: true,
      required_markers: entry.executable ? [entry.executable] : [],
      missing_markers: [],
    }
  }
  const normalizedName = normalizeToolName(entry.name)
  const markerDefinitions = requiredToolHealthMarkers(normalizedName)
  const requiredMarkers = markerDefinitions.map((marker) => marker.path)
  const rootExists = await isExistingDirectory(entry.path)
  if (!rootExists) {
    return {
      status: 'missing',
      path_exists: false,
      required_markers: requiredMarkers,
      missing_markers: requiredMarkers,
    }
  }

  const missingMarkers: string[] = []
  for (const marker of markerDefinitions) {
    const markerPath = join(entry.path, marker.path)
    const isValid = await isValidToolHealthMarker(markerPath, marker.kind)
    if (!isValid) {
      missingMarkers.push(marker.path)
    }
  }

  if (missingMarkers.length > 0) {
    return {
      status: 'invalid',
      path_exists: true,
      required_markers: requiredMarkers,
      missing_markers: missingMarkers,
    }
  }

  // Never execute an unverified historical manifest entry during discovery.
  // Reinstalling or explicitly importing the tool verifies the new executable.
  const executable =
    requiredMarkers.length === 0 || normalizedName === 'ecc'
      ? await resolveRuntimeExecutable(entry, process.platform)
      : null
  if (requiredMarkers.length === 0 && !executable) {
    return {
      status: 'invalid',
      path_exists: true,
      required_markers: executableHealthMarkers(entry),
      missing_markers: executableHealthMarkers(entry),
    }
  }
  if (
    normalizedName === 'ecc' &&
    (!executable ||
      !entry.ecc9tSha256 ||
      (await eccExecutableDigest(executable).catch(() => null)) !== entry.ecc9tSha256)
  ) {
    return {
      status: 'invalid',
      detail: 'Reinstall or re-import ECC to verify its ICS55 9T support.',
      path_exists: true,
      required_markers: executableHealthMarkers(entry),
      missing_markers: [],
    }
  }

  return {
    status: 'ok',
    path_exists: true,
    required_markers: requiredMarkers,
    missing_markers: [],
  }
}

function executableHealthMarkers(entry: ToolInventoryEntry): string[] {
  const normalized = normalizeToolName(entry.name)
  const markers = [
    entry.executable,
    ...entry.detected_executables,
    ...preferredExecutableNames(normalized),
  ]
    .map((item) => item.trim())
    .filter(Boolean)
  return [...new Set(markers)]
}

function unknownToolHealth(entry: ToolInventoryEntry): ToolHealthStatus {
  return {
    status: entry.path ? 'ok' : 'missing',
    path_exists: Boolean(entry.path),
    required_markers: [],
    missing_markers: [],
  }
}

async function resolveRuntimeExecutable(
  entry: ToolInventoryEntry,
  platform: NodeJS.Platform,
  capability?: string,
): Promise<string | null> {
  const normalized = normalizeToolName(capability ?? entry.name)
  const preferred = preferredExecutableNames(normalized)
  // Older Kepler entries record bin/kepler-formal, bypassing bundled libraries.
  const usePreferred = Boolean(capability) || normalized === 'kepler-formal'
  const candidates = usePreferred
    ? [
        ...preferred,
        ...entry.detected_executables.filter((executable) => {
          const name = basename(executable)
          return preferred.some((candidate) => {
            return (
              executable === candidate ||
              executable.endsWith(`/${candidate}`) ||
              name === basename(candidate)
            )
          })
        }),
      ].filter(Boolean)
    : [
        entry.executable,
        ...entry.detected_executables,
        ...preferred,
        `bin/${entry.name}`,
        entry.name,
      ].filter(Boolean)
  const seen = new Set<string>()

  for (const candidate of candidates) {
    const relativePath = candidate.replace(/\\/g, '/')
    if (seen.has(relativePath)) continue
    seen.add(relativePath)

    const absolutePath = join(entry.path, relativePath)
    if (await isUsableExecutable(absolutePath, platform)) {
      return absolutePath
    }
  }

  return null
}

function preferredExecutableNames(normalizedName: string): string[] {
  if (normalizedName === 'ecc') {
    const name = executableNameFor(process.platform)
    return ['bin/' + name, name]
  }
  if (normalizedName === 'ecos-agent') {
    const name = process.platform === 'win32' ? 'ecos-agent.exe' : 'ecos-agent'
    return [name, 'bin/' + name]
  }
  if (normalizedName === 'kepler-formal') {
    return ['kepler-formal', 'bin/kepler-formal']
  }
  if (normalizedName === 'slang') {
    return ['bin/slang', 'slang']
  }
  if (normalizedName === 'verilator') {
    return ['bin/verilator', 'verilator']
  }
  if (normalizedName === 'yosys' || normalizedName === 'oss-cad-suite') {
    return ['bin/yosys', 'yosys']
  }
  if (normalizedName === 'riscv-toolchain') {
    return [
      'bin/riscv32-unknown-elf-gcc',
      'riscv32-unknown-elf-gcc',
      'bin/riscv64-unknown-elf-gcc',
      'riscv64-unknown-elf-gcc',
      'bin/riscv64-none-elf-gcc',
      'riscv64-none-elf-gcc',
      'bin/riscv-none-elf-gcc',
      'riscv-none-elf-gcc',
    ]
  }
  if (normalizedName === 'surfer') {
    return ['index.html']
  }
  if (normalizedName === 'ecc-fe') {
    return ['bin/ecc-fe', 'ecc-fe']
  }
  return [`bin/${normalizedName}`, normalizedName]
}

function detectRiscvPrefix(detected: string[], executable: string): string {
  const candidates = [executable, ...detected]
  for (const candidate of candidates) {
    const basenameOnly = basename(candidate)
    const match =
      /^(riscv(?:32|64)?-[^-]+-[^-]+-)gcc$/.exec(basenameOnly) ??
      /^(riscv(?:32|64)?-[^-]+-)gcc$/.exec(basenameOnly)
    if (match?.[1]) return match[1]
  }
  return ''
}

function isMpcEntry(entry: unknown): entry is MpcInventoryEntry {
  return readRecord(entry).type === 'mpc'
}

function resourceNameFromId(resourceId: string, prefix: 'tool' | 'pdk' | 'mpc'): string {
  const expectedPrefix = `${prefix}:`
  if (!resourceId.startsWith(expectedPrefix)) {
    throw new Error(`Expected ${prefix} resource id, got ${resourceId}`)
  }
  return resourceId.slice(expectedPrefix.length)
}

function isPdkRegistryId(resourceId: string): boolean {
  return /^pdk:[^:]+$/.test(resourceId)
}

function pdkIdFromResourceId(resourceId: string): string {
  const value = resourceNameFromId(resourceId, 'pdk')
  return canonicalPdkFamilyId(value.split(':', 1)[0])
}

function managedPdkResourceId(pdkId: string, version: string): string {
  return `pdk:${pdkId}:managed:${version}`
}

function localPdkResourceId(pdkId: string, canonicalPath: string): string {
  const pathHash = createHash('sha256').update(canonicalPath).digest('hex').slice(0, 12)
  return `pdk:${pdkId}:local:${pathHash}`
}

function toolHealthInfo(
  entry: ToolInventoryEntry,
  health: ToolHealthStatus | null | undefined,
): Record<string, unknown> {
  return {
    detected_executables: entry.detected_executables,
    installed_at: entry.installed_at,
    managed: entry.managed,
    sha256: entry.sha256,
    executable: entry.executable,
    status: health?.status ?? 'unknown',
    path_exists: health?.path_exists ?? Boolean(entry.path),
    required_markers: health?.required_markers ?? [],
    missing_markers: health?.missing_markers ?? [],
  }
}

function toolHealthError(health: ToolHealthStatus): string {
  if (health.detail) return health.detail
  if (health.status === 'missing') {
    return 'Installed resource path is missing'
  }
  if (health.missing_markers.length > 0) {
    return `Installed resource is missing required files: ${health.missing_markers.join(', ')}`
  }
  return 'Installed resource is invalid'
}

function pdkSnapshotToResource(
  installation: PdkInstallationSnapshot,
  detectedFiles: { directories: string[]; files: string[] } = {
    directories: [],
    files: [],
  },
  registryPdk?: RegistryPdk,
  updateCheck: CachedResourceUpdateCheckItem | null = null,
  installing = false,
): ResourceInfo {
  const latestVersion = registryPdk?.versions[0]
  const { asset } = latestVersion ? selectPlatformAsset(latestVersion) : { asset: null }
  const update =
    !installing &&
    installation.ownership === 'managed' &&
    Boolean(installation.version) &&
    (installation.readiness === 'ready' || installation.readiness === 'unverified')
      ? pdkHasUpdate(
          { version: installation.version, sha256: installation.registrySha256 },
          latestVersion?.version,
          asset,
          updateCheck,
        )
      : null
  const status: ResourceStatus = installing
    ? 'installing'
    : update
      ? 'update_available'
      : installation.readiness === 'ready' || installation.readiness === 'unverified'
        ? 'installed'
        : installation.readiness
  return {
    id: installation.id,
    type: 'pdk',
    name: installation.familyId,
    display_name: installation.displayName,
    description: installation.reason ?? '',
    category: 'pdk',
    status,
    installed_version: installation.version,
    available_versions: registryPdk?.versions.map((version) => version.version) ?? [],
    active_version: null,
    active: false,
    path: installation.root,
    managed_root: installation.ownership === 'managed' ? installation.root : null,
    platform: null,
    size: null,
    ...(installation.ownership === 'managed'
      ? {
          ...pdkVersionDownloadMetadata(registryPdk),
          has_mirror: hasDownloadMirror(asset),
        }
      : {}),
    source: installation.ownership === 'managed' ? 'registry' : 'local',
    homepage: '',
    actions: installing
      ? []
      : [
          'validate',
          ...(update ? ['update' as const] : []),
          installation.ownership === 'managed' ? 'uninstall' : 'remove_reference',
        ],
    ...(installation.ownership === 'managed' && !readSha256(installation.registrySha256)
      ? { checksum_missing: true }
      : {}),
    ...(update ? { update_kind: update.kind } : {}),
    health: withUpdateCheckHealth(
      {
        detected_file_groups: detectedFiles,
        known_layout: installation.familyId === 'ics55',
        managed: installation.ownership === 'managed',
        status:
          installation.readiness === 'ready' || installation.readiness === 'unverified'
            ? 'ok'
            : installation.readiness,
        readiness: installation.readiness,
      },
      updateCheck,
    ),
    error: installation.reason,
  }
}

function withUpdateCheckHealth(
  health: Record<string, unknown>,
  updateCheck: CachedResourceUpdateCheckItem | null,
): Record<string, unknown> {
  if (!updateCheck) {
    return health
  }
  return {
    ...health,
    update_check: {
      checked_at: updateCheck.checked_at,
      sha256: updateCheck.sha256,
      update_url: updateCheck.update_url ?? null,
      status: updateCheck.status,
      update_available: updateCheck.update_available,
      error: updateCheck.error,
      commit: updateCheck.commit ?? null,
      built_at: updateCheck.built_at ?? null,
      stale: isUpdateCheckStale(updateCheck.checked_at, Date.now()),
    },
  }
}

async function mpcHealth(
  entry: MpcInventoryEntry,
  readSpec: () => ReturnType<typeof readMpcSpecFromDirectory>,
): Promise<Record<string, unknown>> {
  const manifest =
    entry.managed && entry.health === 'ok' ? await readSpec().catch(() => null) : null
  return {
    status: entry.health,
    ...(manifest
      ? {
          contract_version: manifest.contractVersion,
          spec_path: manifest.specPath,
        }
      : {}),
    installed_at: entry.installed_at,
    managed: entry.managed,
    version: entry.version,
    sha256: entry.sha256,
    source: entry.source,
    source_url: entry.source_url,
  }
}

async function scanPdkDirectory(path: string): Promise<{
  canonicalPath: string
  name: string
  description: string
  techNode: string
  pdkId: string
  detectedFiles: { directories: string[]; files: string[] }
}> {
  const canonicalPath = await realpath(resolve(path))
  const pathStats = await stat(canonicalPath)
  if (!pathStats.isDirectory()) {
    throw new Error(`Not a directory: ${path}`)
  }
  const { directories, files } = await scanPdkResourceEntries(canonicalPath)
  let name =
    canonicalPath
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .pop() || 'Unknown PDK'
  let description = ''
  let techNode = ''
  let pdkId = canonicalPdkFamilyId(name.toLowerCase().replace(/[^a-z0-9]+/g, '_'))

  if (directories.includes('prtech') && directories.includes('IP')) {
    name = DEFAULT_ICS55_FAMILY_ID
    description = 'ICSPROUT 55nm 9T process library (ICS55 9T)'
    techNode = '55nm'
    pdkId = DEFAULT_ICS55_FAMILY_ID
  } else if (directories.some((directory) => directory.startsWith('sky130'))) {
    name = 'SkyWater SKY130 PDK'
    description = 'SkyWater 130nm open-source PDK (auto-detected)'
    techNode = '130nm'
    pdkId = 'sky130'
  } else if (files.some((file) => isPdkResourceFile(file))) {
    description = 'Process library files detected'
  }

  return {
    canonicalPath,
    name,
    description,
    techNode,
    pdkId,
    detectedFiles: { directories, files },
  }
}

async function scanPdkResourceEntries(
  rootPath: string,
): Promise<{ directories: string[]; files: string[] }> {
  const directories: string[] = []
  const files: string[] = []

  async function walk(currentPath: string, relativeDirectory = ''): Promise<void> {
    const entries = await readdir(currentPath, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))

    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name
      const entryPath = join(currentPath, entry.name)
      if (entry.isDirectory()) {
        directories.push(relativePath)
        await walk(entryPath, relativePath)
        continue
      }
      if (entry.isFile() && isPdkResourceFile(entry.name)) {
        files.push(relativePath)
      }
    }
  }

  await walk(rootPath)
  return {
    directories: directories.sort((left, right) => left.localeCompare(right)),
    files: files.sort((left, right) => left.localeCompare(right)),
  }
}

function isPdkResourceFile(path: string): boolean {
  const lower = path.toLowerCase()
  return PDK_RESOURCE_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

function readContentLength(value: string | null): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${bytes} B`
}

function pdkVersionDownloadMetadata(pdk?: RegistryPdk) {
  const versions = (pdk?.versions ?? []).map((version) => ({
    version: version.version,
    asset: pdkSizeAsset(selectPlatformAsset(version).asset),
  }))
  return {
    ...pdkVersionSizes(versions),
    mirror_available_versions: versions
      .filter(({ asset }) => hasDownloadMirror(asset))
      .map(({ version }) => version),
  }
}

function pdkSizeAsset(asset: PlatformAsset | null) {
  return (
    asset && {
      ...asset,
      hasDynamicPostInstallDownloads: asset.post_install.length > 0,
    }
  )
}

async function downloadAssetWithMirror(
  asset: PlatformAsset | RegistrySupplementalAsset,
  destination: string,
  fetchImpl: typeof fetch,
  verify: Sha256Verifier,
  label: string,
  onProgress: DownloadProgressListener,
  signal: AbortSignal | undefined,
  hooks: DownloadHooks | undefined,
  mirrorFallback: MirrorFallbackPreference,
  mode: ResourceMirrorMode,
) {
  return downloadVerifiedSource(
    asset,
    destination,
    (source) =>
      downloadAsset(
        source.url,
        destination,
        fetchImpl,
        source.size,
        onProgress,
        signal,
        hooks,
      ),
    verify,
    label,
    mirrorFallback,
    mode,
    signal,
    hooks?.onMirrorSwitch,
  )
}

async function writeTextAtomic(
  path: string,
  contents: string,
  writer: ManifestWriter = writeFile,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writer(temporary, contents)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function downloadAsset(
  url: string,
  destination: string,
  fetchImpl: typeof fetch,
  expectedSize: number | null,
  onProgress?: DownloadProgressListener,
  signal?: AbortSignal,
  hooks?: DownloadHooks,
): Promise<void> {
  throwIfAborted(signal)
  if (url.startsWith('file://')) {
    const fileUrl = new URL(url)
    await copyLocalAsset(fileUrl, destination, onProgress, signal)
    return
  }
  let lastError: unknown = null
  for (let attempt = 1; attempt <= DOWNLOAD_MAX_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal)
    let existingBytes = await fileSize(destination)
    if (expectedSize !== null && expectedSize > 0 && existingBytes > expectedSize) {
      await writeFile(destination, Buffer.alloc(0))
      existingBytes = 0
    }
    let response: Response | undefined
    try {
      const rangeRequested = existingBytes > 0
      try {
        response = await fetchImpl(url, {
          signal,
          ...(rangeRequested ? { headers: { Range: `bytes=${existingBytes}-` } } : {}),
        })
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw error
        const fallbackUrl = githubCodeloadArchiveUrl(url)
        if (!fallbackUrl) throw error
        response = await fetchImpl(fallbackUrl, {
          signal,
          ...(rangeRequested ? { headers: { Range: `bytes=${existingBytes}-` } } : {}),
        })
      }

      throwIfAborted(signal)
      if (response.status === 416 && rangeRequested) {
        await response.body?.cancel().catch(() => undefined)
        const totalBytes =
          parseUnsatisfiedContentRangeTotal(response.headers.get('content-range')) ??
          parseContentRange(response.headers.get('content-range'))?.total ??
          expectedSize
        if (totalBytes !== null && totalBytes === existingBytes) {
          onProgress?.({
            downloadedBytes: existingBytes,
            progress: 1,
            totalBytes,
          })
          return
        }
        throw new DownloadResponseError(response.status, url)
      }
      if (!response.ok) throw new DownloadResponseError(response.status, url)

      const contentRange = parseContentRange(response.headers.get('content-range'))
      const append = rangeRequested && response.status === 206
      const startingBytes = append ? existingBytes : 0
      const contentLength = readContentLength(response.headers.get('content-length'))
      const totalBytes =
        (expectedSize && expectedSize > 0 ? expectedSize : null) ??
        contentRange?.total ??
        (contentLength === null
          ? null
          : append
            ? startingBytes + contentLength
            : contentLength)

      if (append && !contentRange) {
        throw new Error(`Download response omitted Content-Range for ${url}`)
      }
      if (append && contentRange && contentRange.start !== existingBytes) {
        throw new Error(
          `Download range mismatch for ${url}: requested ${existingBytes}, received ${contentRange.start}`,
        )
      }

      const publishProgress = createDownloadProgressPublisher(
        onProgress,
        totalBytes,
        startingBytes,
      )
      if (!response.body) {
        const data = Buffer.from(await response.arrayBuffer())
        await writeFile(destination, data, { flag: append ? 'a' : 'w' })
        const downloadedBytes = startingBytes + data.byteLength
        assertDownloadSize(url, totalBytes, expectedSize, downloadedBytes)
        publishProgress(downloadedBytes, true)
        return
      }

      const reader = response.body.getReader()
      const cancel = () => {
        void reader.cancel().catch(() => undefined)
      }
      signal?.addEventListener('abort', cancel, { once: true })
      let file: Awaited<ReturnType<typeof open>> | undefined
      let downloadedBytes = startingBytes
      try {
        file = await open(destination, append ? 'a' : 'w')
        while (true) {
          throwIfAborted(signal)
          let result: ReadableStreamReadResult<Uint8Array>
          try {
            result = await reader.read()
          } catch (error) {
            if (isAbortError(error) || signal?.aborted) throw error
            throw new Error('Response stream interrupted', { cause: error })
          }
          const { done, value } = result
          throwIfAborted(signal)
          if (done) break
          if (!value) continue
          await file.write(value)
          downloadedBytes += value.byteLength
          publishProgress(downloadedBytes, false)
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined)
        throw error
      } finally {
        signal?.removeEventListener('abort', cancel)
        reader.releaseLock()
        await file?.close()
      }
      assertDownloadSize(url, totalBytes, expectedSize, downloadedBytes)
      publishProgress(downloadedBytes, true)
      return
    } catch (error) {
      if (response?.body && !response.bodyUsed)
        await response.body.cancel().catch(() => undefined)
      if (isAbortError(error) || signal?.aborted) throw error
      lastError = error
      const receivedBytes = await fileSize(destination)
      const retryable = isRetryableDownloadError(error)
      if (!retryable || attempt === DOWNLOAD_MAX_ATTEMPTS) {
        throw new Error(
          `Failed to download ${url}: ${formatDownloadError(error)} (after ${attempt} attempts; received ${formatBytes(receivedBytes)})`,
          { cause: error },
        )
      }
      electronLogger.warn(
        '[resources] Download attempt %d/%d failed for %s after %s; retrying: %s',
        attempt,
        DOWNLOAD_MAX_ATTEMPTS,
        url,
        formatBytes(receivedBytes),
        formatDownloadError(error),
      )
      hooks?.onRetry?.(attempt, DOWNLOAD_MAX_ATTEMPTS)
      await waitForDownloadRetry(DOWNLOAD_RETRY_DELAY_MS, signal)
    }
  }

  throw new Error(`Failed to download ${url}: ${formatDownloadError(lastError)}`, {
    cause: lastError,
  })
}

async function copyLocalAsset(
  sourcePath: URL,
  destination: string,
  onProgress?: DownloadProgressListener,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const totalBytes = await stat(sourcePath).then((value) => value.size)
  const publishProgress = createDownloadProgressPublisher(onProgress, totalBytes, 0)
  const source = await open(sourcePath, 'r')
  let downloadedBytes = 0

  try {
    const target = await open(destination, 'w')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    try {
      while (downloadedBytes < totalBytes) {
        throwIfAborted(signal)
        const { bytesRead } = await source.read(
          buffer,
          0,
          Math.min(buffer.byteLength, totalBytes - downloadedBytes),
          downloadedBytes,
        )
        throwIfAborted(signal)
        if (bytesRead === 0) break

        let writtenBytes = 0
        while (writtenBytes < bytesRead) {
          throwIfAborted(signal)
          const result = await target.write(
            buffer,
            writtenBytes,
            bytesRead - writtenBytes,
            downloadedBytes + writtenBytes,
          )
          if (result.bytesWritten === 0) {
            throw new Error(`Unable to copy local asset to ${destination}`)
          }
          writtenBytes += result.bytesWritten
        }
        downloadedBytes += bytesRead
        publishProgress(downloadedBytes, downloadedBytes === totalBytes)
      }
    } finally {
      await target.close()
    }
  } finally {
    await source.close()
  }

  throwIfAborted(signal)
  if (downloadedBytes !== totalBytes) {
    throw new Error(
      `Local asset copy ended early: expected ${totalBytes} bytes, received ${downloadedBytes} bytes`,
    )
  }
  if (totalBytes === 0) {
    onProgress?.({ downloadedBytes: 0, progress: 1, totalBytes: 0 })
  }
}

function createDownloadProgressPublisher(
  listener: DownloadProgressListener | undefined,
  totalBytes: number | null,
  startingBytes: number,
): (downloadedBytes: number, complete: boolean) => void {
  let lastPublishedBytes = startingBytes
  let lastPublishedProgress = 0
  return (downloadedBytes, complete) => {
    const rawProgress = totalBytes === null ? 0 : downloadedBytes / totalBytes
    if (!complete && rawProgress >= 1) return
    const progress = complete ? 1 : Math.min(rawProgress, 1)
    const shouldPublishKnownTotal =
      totalBytes !== null &&
      (progress - lastPublishedProgress >= 0.01 || (complete && progress === 1))
    const shouldPublishUnknownTotal =
      totalBytes === null && downloadedBytes - lastPublishedBytes >= 1024 * 1024
    if (!complete && !shouldPublishKnownTotal && !shouldPublishUnknownTotal) return
    if (downloadedBytes === lastPublishedBytes && progress === lastPublishedProgress)
      return
    lastPublishedBytes = downloadedBytes
    lastPublishedProgress = progress
    listener?.({ downloadedBytes, progress, totalBytes })
  }
}

function assertDownloadSize(
  url: string,
  totalBytes: number | null,
  expectedSize: number | null,
  downloadedBytes: number,
): void {
  const requiredSize =
    totalBytes ?? (expectedSize && expectedSize > 0 ? expectedSize : null)
  if (requiredSize !== null && downloadedBytes !== requiredSize) {
    throw new DownloadSizeMismatchError(url, requiredSize, downloadedBytes)
  }
}

function githubCodeloadArchiveUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.hostname !== 'github.com') return null
  const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/archive\/(.+)\.tar\.gz$/)
  if (!match) return null
  return `https://codeload.github.com/${match[1]}/${match[2]}/tar.gz/${match[3]}`
}

function isRetryableDownloadError(error: unknown): boolean {
  if (!(error instanceof DownloadResponseError)) return true
  return error.status === 408 || error.status === 429 || error.status >= 500
}

async function waitForDownloadRetry(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, delayMs)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      rejectPromise(new DOMException('The operation was aborted.', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function parseContentRange(value: string | null): {
  start: number
  end: number
  total: number | null
} | null {
  if (!value) return null
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim())
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === '*' ? null : Number(match[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null
  if (total !== null && !Number.isSafeInteger(total)) return null
  return { start, end, total }
}

function parseUnsatisfiedContentRangeTotal(value: string | null): number | null {
  if (!value) return null
  const match = /^bytes\s+\*\/(\d+)$/i.exec(value.trim())
  if (!match) return null
  const total = Number(match[1])
  return Number.isSafeInteger(total) && total >= 0 ? total : null
}

async function fileSize(path: string): Promise<number> {
  return stat(path)
    .then((value) => value.size)
    .catch(() => 0)
}

function formatDownloadError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)

  const cause = error.cause
  if (cause instanceof Error) {
    const code =
      typeof (cause as NodeJS.ErrnoException).code === 'string'
        ? `${(cause as NodeJS.ErrnoException).code}: `
        : ''
    return `${error.message} (${code}${cause.message})`
  }

  return error.message
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw new DOMException('The operation was aborted.', 'AbortError')
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function readPdkReleaseAssetNames(destination: string): Promise<string[]> {
  const makefilePath = join(destination, 'Makefile')
  const makefile = await readFile(makefilePath, 'utf8').catch(() => '')
  if (!makefile) return []
  return parseMakefileReleaseAssetNames(makefile)
}

function parseMakefileReleaseAssetNames(makefile: string): string[] {
  const variables = new Map<string, string[]>()
  const assignmentPattern = /^([A-Za-z0-9_]+)\s*(?::=|=)\s*(.*)$/
  const lines = makefile.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].replace(/#.*$/, '').trimEnd()
    if (!assignmentPattern.test(line.trimStart())) continue
    while (line.endsWith('\\') && index + 1 < lines.length) {
      line = `${line.slice(0, -1)} ${lines[index + 1].replace(/#.*$/, '').trim()}`
      index += 1
    }
    const match = line.trim().match(assignmentPattern)
    if (!match) continue
    const [, name, rawValue] = match
    variables.set(name, expandMakefileWords(rawValue, variables))
  }

  const releaseFiles =
    variables.get('RELEASE_FILE') ??
    Array.from(variables.entries())
      .filter(([name]) => name.startsWith('RELEASE_FILE'))
      .flatMap(([, value]) => value)
  return Array.from(new Set(releaseFiles.filter(isDownloadableReleaseAssetName)))
}

function expandMakefileWords(
  rawValue: string,
  variables: Map<string, string[]>,
): string[] {
  const words: string[] = []
  for (const token of rawValue.split(/\s+/).filter(Boolean)) {
    const variableMatch = token.match(/^\$\(([^)]+)\)$/)
    if (variableMatch) {
      words.push(...(variables.get(variableMatch[1]) ?? []))
      continue
    }
    words.push(token)
  }
  return words
}

function isDownloadableReleaseAssetName(name: string): boolean {
  return /^[A-Za-z0-9._+-]+\.tar\.bz2$/.test(name)
}

function dynamicPdkReleaseDownloadBaseUrl(
  asset: PlatformAsset,
  version: string,
): string | null {
  if (asset.supplemental_assets.length || !asset.post_install.length) return null
  const parsed = parseGithubArchiveUrl(asset.url)
  if (!parsed) return null
  return `https://github.com/${parsed.owner}/${parsed.repo}/releases/download/${parsed.tag || `v${version}`}`
}

function parseGithubArchiveUrl(
  sourceUrl: string,
): { owner: string; repo: string; tag: string | null } | null {
  let url: URL
  try {
    url = new URL(sourceUrl)
  } catch {
    return null
  }
  if (url.hostname !== 'github.com') return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, repo] = parts
  const refsIndex = parts.findIndex(
    (part, index) => part === 'refs' && parts[index + 1] === 'tags',
  )
  const tag =
    refsIndex >= 0
      ? (parts[refsIndex + 2]?.replace(/\.tar\.gz$|\.zip$/, '') ?? null)
      : null
  return { owner, repo, tag }
}

function validateSupplementalAsset(asset: RegistrySupplementalAsset): void {
  if (!asset.url) {
    throw new Error(`Missing URL for supplemental asset ${asset.path || '(unknown)'}`)
  }
  if (!/^[0-9a-f]{64}$/.test(asset.sha256)) {
    throw new Error(
      `Invalid SHA256 checksum for supplemental asset ${asset.path || '(unknown)'}`,
    )
  }
  if (asset.size !== null && (!Number.isSafeInteger(asset.size) || asset.size <= 0)) {
    throw new Error(`Invalid size for supplemental asset ${asset.path || '(unknown)'}`)
  }
}

function resolveSupplementalAssetTarget(root: string, assetPath: string): string {
  return resolveRegistryRelativePath(root, assetPath, 'supplemental asset path')
}

function resolveRegistryRelativePath(root: string, value: string, label: string): string {
  const normalized = value.trim()
  const parts = normalized.split('/')
  if (
    !normalized ||
    normalized.includes('\\') ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    parts.some((part) => {
      return (
        !part ||
        part === '.' ||
        part === '..' ||
        part.includes(':') ||
        [...part].some(
          (char) =>
            /\s/.test(char) || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
        )
      )
    })
  ) {
    throw new Error(`Invalid ${label}: ${value || '(empty)'}`)
  }
  return resolveInside(root, normalized)
}

async function readMpcSpecFromDirectory(
  mpcPath: string,
  managedRoot?: string,
): Promise<{ specPath: string; spec: unknown; contractVersion: MpcContractVersion }> {
  const canonicalRoot = await realpath(mpcPath).catch((error) => {
    throw new Error(`Unable to read MPC spec below ${mpcPath}`, { cause: error })
  })
  if (managedRoot) {
    assertPathInside(await realpath(managedRoot), canonicalRoot, mpcPath)
  }
  for (const contractVersion of ['legacy_spec_v0', 'mpc66_v1'] as const) {
    for (const filename of MPC_SPEC_PATHS[contractVersion]) {
      const specPath = resolveInside(mpcPath, filename)
      try {
        const canonicalCandidate = resolveInside(canonicalRoot, filename)
        const specStats = await lstat(canonicalCandidate).catch((error) => {
          if (isFileNotFoundError(error)) return null
          throw error
        })
        if (!specStats) continue
        if (!specStats.isFile()) throw new Error('MPC spec must be a regular file')
        const canonicalSpecPath = await realpath(canonicalCandidate)
        assertPathInside(canonicalRoot, canonicalSpecPath, filename)
        const spec = JSON.parse(await readFile(canonicalSpecPath, 'utf8')) as unknown
        validateMpcManifest(spec, contractVersion)
        return { specPath, spec, contractVersion }
      } catch (error) {
        throw new Error(`Unable to read MPC spec at ${specPath}`, { cause: error })
      }
    }
  }
  throw new Error(`Unable to read MPC spec below ${mpcPath}: no supported manifest found`)
}

function assertPathInside(root: string, path: string, label: string): void {
  const relativePath = relative(root, path)
  if (
    isAbsolute(relativePath) ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw new Error(`Path escapes resource directory: ${label}`)
  }
}

async function verifySha256(
  filePath: string,
  expected: string,
  signal?: AbortSignal,
): Promise<boolean> {
  throwIfAborted(signal)
  if (!expected) return false
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  const abort = (): void => {
    stream.destroy(abortError())
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal)
      hash.update(chunk)
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    stream.destroy()
  }
  throwIfAborted(signal)
  return hash.digest('hex') === expected.toLowerCase()
}

async function isZipArchive(archivePath: string): Promise<boolean> {
  if (archivePath.toLowerCase().endsWith('.zip')) return true
  const handle = await open(archivePath, 'r')
  try {
    const header = Buffer.alloc(4)
    const { bytesRead } = await handle.read(header, 0, 4, 0)
    return bytesRead >= 2 && header[0] === 0x50 && header[1] === 0x4b
  } finally {
    await handle.close()
  }
}

function linkTargetOutsideExtractRootMessage(target: string): string {
  return `Archive link target is outside the extract root: ${target}`
}

function posixArchivePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '')
}

function isAbsoluteArchiveTarget(target: string): boolean {
  return (
    posix.isAbsolute(target) || target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)
  )
}

function stripArchivePrefix(
  memberPath: string,
  stripPrefix?: string | null,
): string | null {
  const normalized = posixArchivePath(memberPath)
  if (!normalized || normalized === '.') return null
  if (!stripPrefix) return normalized
  const prefix = posixArchivePath(stripPrefix)
  if (!prefix) return normalized
  if (normalized === prefix) return null
  if (normalized.startsWith(`${prefix}/`)) {
    const stripped = normalized.slice(prefix.length + 1)
    return stripped || null
  }
  return normalized
}

function lexicalPathInsideExtractRoot(relativePath: string): boolean {
  if (!relativePath) return true
  if (isAbsoluteArchiveTarget(relativePath)) return false
  const normalized = posix.normalize(relativePath)
  return normalized !== '..' && !normalized.startsWith('../')
}

function assertMemberPathInsideExtractRoot(
  memberPath: string,
  stripPrefix?: string | null,
): string | null {
  const stripped = stripArchivePrefix(memberPath, stripPrefix)
  if (stripped === null) return null
  if (!lexicalPathInsideExtractRoot(stripped)) {
    throw new Error(`Archive entry escapes destination: ${memberPath}`)
  }
  return stripped
}

function resolveArchiveLinkTarget(
  memberPath: string,
  target: string,
  stripPrefix?: string | null,
  targetKind: 'symlink' | 'hardlink' = 'symlink',
): string {
  if (isAbsoluteArchiveTarget(target)) return target
  if (targetKind === 'hardlink') {
    const strippedTarget = stripArchivePrefix(target, stripPrefix)
    return strippedTarget ?? posix.normalize(target)
  }
  return posix.normalize(posix.join(posix.dirname(memberPath), target))
}

function assertLinkTargetInsideExtractRoot(
  memberPath: string,
  target: string,
  stripPrefix?: string | null,
  targetKind: 'symlink' | 'hardlink' = 'symlink',
): void {
  const strippedMember = assertMemberPathInsideExtractRoot(memberPath, stripPrefix)
  if (strippedMember === null) {
    throw new Error(linkTargetOutsideExtractRootMessage(target))
  }
  const resolved = resolveArchiveLinkTarget(
    strippedMember,
    target,
    stripPrefix,
    targetKind,
  )
  if (!lexicalPathInsideExtractRoot(resolved)) {
    throw new Error(linkTargetOutsideExtractRootMessage(target))
  }
}

function parseTarVerboseLink(
  line: string,
): { memberPath: string; target: string; kind: 'symlink' | 'hardlink' } | null {
  const kind = line[0]
  if (kind !== 'l' && kind !== 'h') return null
  const separator = kind === 'l' ? ' -> ' : ' link to '
  const separatorIndex = line.lastIndexOf(separator)
  if (separatorIndex < 0) return null
  const target = line.slice(separatorIndex + separator.length)
  if (!target) return null
  const metaAndName = line.slice(0, separatorIndex)
  const match = metaAndName.match(
    /\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\s+(.+)$/,
  )
  const memberPath = match?.[1]?.trim()
  if (!memberPath) return null
  return { memberPath, target, kind: kind === 'h' ? 'hardlink' : 'symlink' }
}

function parseZipInfoSymlinkName(line: string): string | null {
  if (!line.startsWith('l')) return null
  const match = line.match(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/)
  return match?.[1] ?? null
}

async function assertSafeTarArchive(
  archivePath: string,
  stripPrefix?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  const entries = await runCommandOutput('tar', ['-tf', archivePath], { signal })
  for (const entry of entries.split(/\r?\n/)) {
    if (!entry) continue
    assertMemberPathInsideExtractRoot(entry, stripPrefix)
  }

  const verboseEntries = await runCommandOutput('tar', ['-tvf', archivePath], {
    signal,
  })
  for (const line of verboseEntries.split(/\r?\n/)) {
    if (!line) continue
    const link = parseTarVerboseLink(line)
    if (!link) continue
    assertLinkTargetInsideExtractRoot(
      link.memberPath,
      link.target,
      stripPrefix,
      link.kind,
    )
  }
}

async function assertSafeZipArchive(
  archivePath: string,
  stripPrefix?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  const listing = await runCommandOutput('unzip', ['-Z', '-1', archivePath], {
    signal,
  })
  for (const entry of listing.split(/\r?\n/)) {
    if (!entry) continue
    assertMemberPathInsideExtractRoot(entry, stripPrefix)
  }

  const verboseListing = await runCommandOutput('unzip', ['-Z', archivePath], {
    signal,
  })
  const symlinkNames: string[] = []
  for (const line of verboseListing.split(/\r?\n/)) {
    if (!line) continue
    const memberPath = parseZipInfoSymlinkName(line)
    if (memberPath) symlinkNames.push(memberPath)
  }
  for (const memberPath of symlinkNames) {
    const target = (
      await runCommandOutput('unzip', ['-p', archivePath, memberPath], { signal })
    ).replace(/\r?\n$/, '')
    assertLinkTargetInsideExtractRoot(memberPath, target, stripPrefix)
  }
}

async function extractZipArchive(
  archivePath: string,
  destination: string,
  stripPrefix?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  if (!stripPrefix) {
    await runCommand('unzip', ['-q', archivePath, '-d', destination], { signal })
    return
  }
  const tempDestination = `${destination}.zip-${randomUUID()}`
  await mkdir(tempDestination, { recursive: true })
  try {
    await runCommand('unzip', ['-q', archivePath, '-d', tempDestination], { signal })
    throwIfAborted(signal)
    await moveStrippedPrefix(tempDestination, destination, stripPrefix)
  } finally {
    await rm(tempDestination, { force: true, recursive: true })
  }
}

async function extractArchive(
  archivePath: string,
  destination: string,
  stripPrefix?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const zipArchive = await isZipArchive(archivePath)
  if (zipArchive) {
    await assertSafeZipArchive(archivePath, stripPrefix, signal)
  } else {
    await assertSafeTarArchive(archivePath, stripPrefix, signal)
  }
  throwIfAborted(signal)
  await mkdir(destination, { recursive: true })
  if (zipArchive) {
    await extractZipArchive(archivePath, destination, stripPrefix, signal)
    throwIfAborted(signal)
    await assertExtractedLinksStayInsideRoot(destination, '', signal)
    return
  }
  const args = ['-xf', archivePath, '-C', destination]
  if (stripPrefix) {
    args.push('--strip-components', '1')
  }
  await runCommand('tar', args, { signal })
  throwIfAborted(signal)
  await assertExtractedLinksStayInsideRoot(destination, '', signal)
}

async function replaceDirectoryWithRollback(
  stagedPath: string,
  destination: string,
  commit: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const backupPath = join(
    dirname(destination),
    `.backup-${basename(destination)}-${randomUUID()}`,
  )
  const hadPrevious = await pathExists(destination)
  throwIfAborted(signal)
  await mkdir(dirname(destination), { recursive: true })
  await rm(backupPath, { force: true, recursive: true })
  throwIfAborted(signal)

  let previousMoved = false
  let stagedInstalled = false
  try {
    if (hadPrevious) {
      await rename(destination, backupPath)
      previousMoved = true
      throwIfAborted(signal)
    }
    await rename(stagedPath, destination)
    stagedInstalled = true
    throwIfAborted(signal)
    await commit()
  } catch (error) {
    if (error instanceof ResourceMetadataRestoreError) {
      if (previousMoved) {
        await rm(backupPath, { force: true, recursive: true }).catch((cleanupError) => {
          electronLogger.warn(
            '[resources] Preserved the new installation at %s but failed to remove backup %s: %s',
            destination,
            backupPath,
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          )
        })
      }
      throw error
    }
    try {
      if (stagedInstalled) {
        await rm(destination, { force: true, recursive: true })
      }
      if (previousMoved && (await pathExists(backupPath))) {
        await rename(backupPath, destination)
      }
    } catch (rollbackError) {
      throw new Error(
        `Resource update failed and rollback could not restore ${destination}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        { cause: error },
      )
    }
    throw error
  }

  if (previousMoved) {
    void rm(backupPath, { force: true, recursive: true }).catch((error) => {
      electronLogger.warn(
        '[resources] Installed %s but failed to remove backup %s: %s',
        destination,
        backupPath,
        error instanceof Error ? error.message : String(error),
      )
    })
  }
}

async function assertExtractedLinksStayInsideRoot(
  root: string,
  relativeDirectory = '',
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    throwIfAborted(signal)
    const relativePath = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name
    const path = join(root, entry.name)
    const stats = await lstat(path)
    if (stats.isSymbolicLink()) {
      assertLinkTargetInsideExtractRoot(relativePath, await readlink(path))
      continue
    }
    if (stats.isDirectory()) {
      await assertExtractedLinksStayInsideRoot(path, relativePath, signal)
    }
  }
}

async function moveStrippedPrefix(
  sourceRoot: string,
  destination: string,
  stripPrefix: string,
): Promise<void> {
  const source = resolveInside(sourceRoot, stripPrefix)
  const sourceStats = await stat(source)
  if (!sourceStats.isDirectory()) {
    throw new Error(`Archive strip_prefix is not a directory: ${stripPrefix}`)
  }
  await rm(destination, { force: true, recursive: true })
  await mkdir(dirname(destination), { recursive: true })
  await rename(source, destination)
}

function resolveInside(root: string, child: string): string {
  const resolved = resolve(root, child || '.')
  const relativePath = relative(root, resolved)
  if (isAbsolute(relativePath) || isRelativePathOutsideRoot(relativePath)) {
    throw new Error(`Path escapes resource directory: ${child}`)
  }
  return resolved
}

async function runCommand(
  command: string,
  args: string[],
  options?: CommandRunnerOptions,
): Promise<void> {
  await runChildProcess(command, args, options, false)
}

async function runCommandOutput(
  command: string,
  args: string[],
  options?: CommandRunnerOptions,
): Promise<string> {
  return await runChildProcess(command, args, options, true)
}

async function runChildProcess(
  command: string,
  args: string[],
  options: CommandRunnerOptions | undefined,
  captureStdout: boolean,
): Promise<string> {
  throwIfAborted(options?.signal)
  return await new Promise<string>((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      env: options?.env,
      detached: process.platform !== 'win32',
      stdio: 'pipe',
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let killTimer: NodeJS.Timeout | null = null
    let killEscalation: Promise<void> | null = null
    let resolveKillEscalation: (() => void) | null = null
    let windowsTermination: Promise<void> | null = null
    let abortStarted = false
    let settled = false
    const cancelKillEscalation = (): void => {
      if (killTimer) clearTimeout(killTimer)
      killTimer = null
      resolveKillEscalation?.()
      resolveKillEscalation = null
    }
    const cleanup = (): void => {
      cancelKillEscalation()
      options?.signal?.removeEventListener('abort', abort)
    }
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      callback()
    }
    const abort = (): void => {
      if (abortStarted) return
      abortStarted = true
      if (process.platform === 'win32') {
        windowsTermination = terminateWindowsProcessTree(child)
        return
      }
      terminateChildProcess(child, 'SIGTERM')
      killEscalation = new Promise<void>((resolveEscalation) => {
        resolveKillEscalation = resolveEscalation
        killTimer = setTimeout(() => {
          killTimer = null
          resolveKillEscalation = null
          terminateChildProcess(child, 'SIGKILL')
          resolveEscalation()
        }, 1000)
        killTimer.unref()
      })
    }
    const rejectAfterAbort = (): void => {
      if (windowsTermination) {
        void windowsTermination.then(() => finish(() => reject(abortError())))
        return
      }
      if (!hasRunningProcessGroup(child)) {
        finish(() => reject(abortError()))
        return
      }
      const escalation = killEscalation
      if (!escalation) {
        finish(() => reject(abortError()))
        return
      }
      void escalation.then(() => finish(() => reject(abortError())))
    }

    child.stdout?.on('data', (chunk) => {
      if (captureStdout) {
        stdout += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)}`
      if (stderr.length > COMMAND_ERROR_OUTPUT_LIMIT) {
        stderr = stderr.slice(-COMMAND_ERROR_OUTPUT_LIMIT)
      }
    })
    child.once('error', (error) => {
      if (options?.signal?.aborted) {
        rejectAfterAbort()
        return
      }
      finish(() => reject(error))
    })
    child.once('close', (code) => {
      if (options?.signal?.aborted) {
        rejectAfterAbort()
        return
      }
      if (code === 0) {
        finish(() => resolvePromise(stdout))
      } else {
        const details = stderr.trim()
        finish(() =>
          reject(
            new Error(
              `${command} failed with exit code ${code}${details ? `: ${details}` : ''}`,
            ),
          ),
        )
      }
    })

    options?.signal?.addEventListener('abort', abort, { once: true })
    if (options?.signal?.aborted) abort()
  })
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function terminateChildProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid
  if (!pid) return

  try {
    process.kill(-pid, signal)
  } catch {
    child.kill(signal)
  }
}

async function terminateWindowsProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (!pid) return
  await new Promise<void>((resolvePromise) => {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolvePromise()
    }
    killer.once('error', () => {
      child.kill('SIGKILL')
      finish()
    })
    killer.once('close', finish)
  })
}

function hasRunningProcessGroup(child: ChildProcess): boolean {
  const pid = child.pid
  if (!pid || process.platform === 'win32') return false
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function detectExecutables(root: string): Promise<string[]> {
  const results: string[] = []
  await collectExecutableFiles(root, root, results)
  return results.sort()
}

async function collectExecutableFiles(
  root: string,
  directory: string,
  results: string[],
): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => null)
  if (!entries) return

  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await collectExecutableFiles(root, path, results)
    } else if (entry.isFile()) {
      try {
        await access(path, constants.X_OK)
        results.push(path.slice(root.length + 1).replace(/\\/g, '/'))
      } catch {
        // Non-executable files are ignored.
      }
    }
  }
}
