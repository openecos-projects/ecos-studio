import { resolveChipViewerEditDomain } from './chipViewer/chipViewerEditDomain'
import {
  handleWireControl,
  parseNativeSessionControlCommand,
  type NativeSessionControlCommand,
  type WireEditRuntime,
} from './chipViewer/chipViewerWireEdits'
import { eccFlowStepKey } from '@ecos-studio/shared'
import type { ViewerEditHandler } from './chipViewer/chipViewerProcessRegistry'
import {
  execFile as execFileCallback,
  spawn as spawnProcessCallback,
} from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  openSync,
  type FSWatcher,
  watch as watchFsDirectoryCallback,
} from 'node:fs'
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  eccFlowStepKey,
  type ChipViewerOpenRequest,
  type ChipViewerReloadSnapshotRequest,
  type ChipViewerResumeFlowEvent,
  type ChipViewerSelectionEvent,
  type ChipViewerStateEvent,
  type ChipViewerTheme,
  type ChipViewerOpenResult,
  type ChipViewerOpenStatus,
  type EccWorkspaceOpenResult,
  type EccWorkspaceUpdateResult,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from './pathScope'
import { parseMacroLocationTcl } from './chipViewerMacroLocationTcl'
import { buildReplayCatalog } from './replayService'
import { ReplayLoadingSession } from './replayLoadingSession'
import {
  findEccdbDomains,
  findEccdbSnapshot,
  resolveSnapshotFile,
  validateEccdbSnapshot,
} from './eccdbSnapshotReader'

const BUILD_HINT =
  'Run bash ecos/scripts/chip-viewer-native-wrapper.sh --build-only from the Studio repository root and install the ECC CLI package.'
const VIEWER_STARTUP_HEALTH_CHECK_MS = 800
/** R-notation orientations accepted by the ECC place_instance operation. */
const R_ORIENTATIONS = new Set(['R0', 'R90', 'R180', 'R270', 'MX', 'MY', 'MX90', 'MY90'])
function isMacroPlacementStep(step: string): boolean {
  return ['prefloorplan', 'macroplacement'].includes(eccFlowStepKey(step))
}
type FileExists = (path: string) => boolean
type EnsureDirectory = (path: string) => Promise<void>
interface ExecFileResult {
  stdout: string
  stderr: string
}
type ExecFileRunner = typeof defaultExecFile
type ReadTextFile = (path: string) => Promise<string>
type RenameFile = (from: string, to: string) => Promise<void>
type WriteTextFile = (path: string, content: string) => Promise<void>
type OpenLogFile = (path: string, flags: string) => number
type CloseLogFile = (fd: number) => void
type DirectoryWatcher = Pick<FSWatcher, 'close'>
type WatchDirectory = (
  path: string,
  listener: (fileName: string) => void,
) => DirectoryWatcher
interface SpawnedViewerProcess {
  pid?: number
  exitCode: number | null
  signalCode: string | null
  kill(signal: NodeJS.Signals): boolean
  unref(): void
  on(event: 'error', listener: (error: Error) => void): this
  once(
    event: 'exit',
    listener: (code: number | null, signal: string | null) => void,
  ): this
}
interface ReplayViewerSession {
  child?: SpawnedViewerProcess
  finished: Promise<void>
  progress: ReplayLoadingSession
}

type SpawnProcess = (
  file: string,
  args: string[],
  options: {
    detached: boolean
    env: NodeJS.ProcessEnv
    stdio: ['ignore', number, number]
  },
) => SpawnedViewerProcess

const defaultSpawnProcess: SpawnProcess = (file, args, options) =>
  spawnProcessCallback(file, args, options)

interface LayoutEditRuntime {
  importMacroPlacements?(request: {
    commandId: string
    commitStepOutput: boolean
    expectedWorkspaceRevision: number
    tcl: string
    workspaceHandle: string
  }): Promise<EccWorkspaceUpdateResult>
  openWorkspace(request: { directory: string }): Promise<EccWorkspaceOpenResult>
  workspaceSession?(
    workspaceHandle: string,
  ): EccWorkspaceOpenResult | Promise<EccWorkspaceOpenResult>
}

type LocalMacroPlacementStatus = 'placed' | 'fixed' | 'unplaced'

interface LocalMacroPlacement {
  orient: string
  placed: boolean
  placementStatus: LocalMacroPlacementStatus
  xDbu: number
  yDbu: number
}

interface LayoutEditContext {
  bridgeId: string
  geometryManifestPath: string
  dbuPerMicron: number | null
  macroNames: Set<string>
  projectPath: string
  savedMacroOriginsPath?: string
  workspaceSyncOffers?: Map<number, { revision: number; savedOriginsPath: string }>
  lastSavedWorkspaceSyncId?: number
  step: string
  workspaceHandle: string
  workspaceRevision: number
}

/** Adopted by the IPC layer to republish a layout-edit revision bump. */
export interface ChipViewerWorkspaceRevisionNotification {
  projectPath: string
  workspaceHandle: string
  workspaceRevision: number
}

interface NativeSessionControlCommand {
  action: 'discard' | 'save' | 'sync'
  command_id: number
  workspaceSyncId?: number
  nativePlacements?: Map<string, LocalMacroPlacement>
  nativeDbuPerMicron?: number
}

export interface ChipViewerServiceOptions {
  appPath: string
  /**
   * Gives each edit bridge a process-unique idempotency namespace. ECC keeps
   * command-id records across Viewer restarts, so numeric process-local ids
   * alone can collide with a later save.
   */
  bridgeIdFactory?: (sequence: number) => string
  cwd: string
  createViewerIpcServer?: ViewerServerFactory
  env?: NodeJS.ProcessEnv
  envProvider?: () => Promise<NodeJS.ProcessEnv>
  execFile?: ExecFileRunner
  ensureDirectory?: EnsureDirectory
  fileExists?: FileExists
  isPackaged: boolean
  layoutEditRuntime?: LayoutEditRuntime
  /**
   * Called whenever a layout edit session adopts a new Workspace revision
   * (save, macro.placements writeback) so the window can refresh the
   * revision it sends on the next step run.
   */
  onWorkspaceRevisionChanged?: (
    notification: ChipViewerWorkspaceRevisionNotification,
  ) => void
  openLogFile?: OpenLogFile
  platform?: NodeJS.Platform
  readTextFile?: ReadTextFile
  realPath?: (path: string) => Promise<string>
  renameFile?: RenameFile
  resourcesPath?: string
  spawnProcess?: SpawnProcess
  closeLogFile?: CloseLogFile
  viewerLogDirectory?: string
  viewerStartupCheckMs?: number
  watchDirectory?: WatchDirectory
  writeTextFile?: WriteTextFile
  workspaceResourceService: {
    resolveStepInfoForWorkspace(
      request: { id: 'layout'; step: string },
      path: string,
    ): Promise<WorkspaceStepInfoResult>
    resolveStepInfo(request: {
      id: 'layout'
      step: string
    }): Promise<WorkspaceStepInfoResult>
  }
}

interface SnapshotInputs {
  antennaDataPath?: string
  drcDataPath?: string
  drcStatisPath?: string
  eccdbPath: string
  eccdbDomains?: [string, string, string]
  editCommandDirectory: string
  editResultDirectory: string
  lvsDataPath?: string
  manifestPath: string
  mapRootPath?: string
  staFeatureDirPath?: string
  workspaceStepDirectory: string
}

type ChipViewerMode = NonNullable<ChipViewerOpenRequest['mode']>

type MacroStagingResult = { path: string } | { warning: string }

interface ViewerLogPaths {
  stderr: string
  stdout: string
}

interface ViewerLaunchContext {
  args: string[]
  snapshotPath: string
  stderrLogPath: string
  stdoutLogPath: string
  viewerPath: string
}

function defaultExecFile(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    execFileCallback(
      file,
      args,
      { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stderr, stdout }))
          return
        }
        resolve({
          stderr,
          stdout,
        })
      },
    )
  })
}

async function defaultReadTextFile(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

async function defaultWriteTextFile(path: string, content: string): Promise<void> {
  await writeFile(path, content, 'utf8')
}

async function defaultEnsureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

function defaultWatchDirectory(
  path: string,
  listener: (fileName: string) => void,
): DirectoryWatcher {
  return watchFsDirectoryCallback(path, (_eventType, fileName) => {
    if (typeof fileName === 'string' && fileName.length > 0) {
      listener(fileName)
    }
  })
}

function executableName(baseName: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${baseName}.exe` : baseName
}

function ancestorPaths(startPath: string, maxDepth = 12): string[] {
  const paths: string[] = []
  let current = startPath
  for (let i = 0; i < maxDepth; i += 1) {
    paths.push(current)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return paths
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`invalid native edit command field: ${field}`)
  }
  return value
}

function parseNativeSessionControlCommand(raw: string): NativeSessionControlCommand {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('native session control command is not valid JSON')
  }
  if (
    !isRecord(parsed) ||
    (parsed.action !== 'save' && parsed.action !== 'discard' && parsed.action !== 'sync')
  ) {
    throw new Error('native session control command has an invalid action')
  }
  const placements = parsed.native_placements
  const workspaceSyncId =
    parsed.workspace_sync_id === undefined
      ? undefined
      : requireInteger(parsed.workspace_sync_id, 'workspace_sync_id')
  if (
    workspaceSyncId !== undefined &&
    (parsed.action !== 'save' || placements === undefined)
  ) {
    throw new Error('native workspace sync requires a placement save')
  }
  const nativeDbuPerMicron =
    parsed.native_dbu_per_micron === undefined
      ? undefined
      : requireInteger(parsed.native_dbu_per_micron, 'native_dbu_per_micron')
  if (
    nativeDbuPerMicron !== undefined &&
    (placements === undefined ||
      nativeDbuPerMicron <= 0 ||
      nativeDbuPerMicron > 0xffff_ffff)
  ) {
    throw new Error('invalid native placement DBU scale')
  }
  let nativePlacements: Map<string, LocalMacroPlacement> | undefined
  if (placements !== undefined) {
    if (parsed.action !== 'save' || !Array.isArray(placements)) {
      throw new Error('invalid native placement save payload')
    }
    nativePlacements = new Map()
    for (const item of placements as unknown[]) {
      if (
        !isRecord(item) ||
        typeof item.name !== 'string' ||
        !item.name ||
        typeof item.orient !== 'string' ||
        !R_ORIENTATIONS.has(item.orient) ||
        (item.status !== 'placed' &&
          item.status !== 'fixed' &&
          item.status !== 'unplaced') ||
        nativePlacements.has(item.name)
      ) {
        throw new Error('invalid or duplicate instance in native placement save payload')
      }
      const xDbu = requireInteger(item.x_dbu, 'x_dbu')
      const yDbu = requireInteger(item.y_dbu, 'y_dbu')
      if ([xDbu, yDbu].some((value) => value < -0x8000_0000 || value > 0x7fff_ffff)) {
        throw new Error('native placement exceeds the DBU coordinate range')
      }
      nativePlacements.set(item.name, {
        orient: item.orient,
        placed: item.status !== 'unplaced',
        placementStatus: item.status,
        xDbu,
        yDbu,
      })
    }
  }
  return {
    action: parsed.action,
    command_id: requireInteger(parsed.command_id, 'command_id'),
    workspaceSyncId,
    nativePlacements,
    nativeDbuPerMicron,
  }
}

function serializeMacroLocationTcl(
  dbuPerMicron: number,
  placements: ReadonlyMap<string, LocalMacroPlacement>,
): string {
  if (!Number.isSafeInteger(dbuPerMicron) || dbuPerMicron <= 0) {
    throw new Error('invalid native placement DBU-per-micron scale')
  }
  if (placements.size === 0) {
    throw new Error('macro placement inventory is empty')
  }
  const unplaced = [...placements]
    .filter(([, placement]) => !placement.placed)
    .map(([name]) => name)
  if (unplaced.length > 0) {
    throw new Error(
      `all hard macros must be placed before saving: ${unplaced.join(', ')}`,
    )
  }
  const lines = ['# Generated by ECOS Studio']
  for (const [name, placement] of [...placements].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (/\s/.test(name)) {
      throw new Error(
        `macro instance name cannot be represented by macro import: ${name}`,
      )
    }
    lines.push(
      `placeInstance ${name} ${placement.xDbu / dbuPerMicron} ${
        placement.yDbu / dbuPerMicron
      } ${placement.orient}`,
      `setInstancePlacementStatus -status ${placement.placementStatus} -name ${name}`,
    )
  }
  return `${lines.join('\n')}\n`
}

function isPathInside(rootPath: string, targetPath: string): boolean {
  return isPathWithinRoot(targetPath, rootPath)
}

async function hasStepMapData(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.some((entry) =>
    entry.isDirectory()
      ? entry.name.toLowerCase().endsWith('_map')
      : entry.isFile() && ['ir_drop.json', 'layout.csv'].includes(entry.name),
  )
}

function readStringInfo(result: WorkspaceStepInfoResult, key: string): string | null {
  const value = result.info[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function workspaceStepDetails(result: WorkspaceStepInfoResult): string {
  const details = [
    ...result.message,
    ...(result.missing.length > 0 ? [`Missing: ${result.missing.join(', ')}`] : []),
  ]
  return details.length > 0 ? ` ${details.join(' ')}` : ''
}

async function assertContainedPath(
  root: string,
  path: string,
  realPath: (path: string) => Promise<string>,
  label: string,
): Promise<void> {
  const outside = () => new Error(`${label} is outside ${root}: ${path}`)
  if (!isAbsolute(path) || !isPathInside(root, path)) throw outside()

  const canonicalRoot = await realPath(root)
  let candidate = root
  for (const segment of relative(root, path).split(sep).filter(Boolean)) {
    candidate = join(candidate, segment)
    try {
      const canonical = await realPath(candidate)
      if (!isPathInside(canonicalRoot, canonical)) throw outside()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const entry = await lstat(candidate).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== 'ENOENT') throw cause
      })
      // A dangling symlink is different from an output that has yet to be written.
      if (entry) throw outside()
      return
    }
  }
}

function stripStepNumberPrefix(value: string): string {
  return value.replace(/^\d+_/, '')
}

function isDrcWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'drc' || normalized === 'drc_ecc' || normalized.startsWith('drc_')
    )
  })
}

function isLvsWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'lvs' || normalized === 'lvs_ecc' || normalized.startsWith('lvs_')
    )
  })
}

function isStaWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'sta' || normalized === 'sta_ecc' || normalized.startsWith('sta_')
    )
  })
}

function isAntennaWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  return [step, stepLabel, basename(stepDirectory)].some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate.trim().toLowerCase())
      .replace(/_ecc$/, '')
      .replace(/[\s_]/g, '')
    return normalized === 'antennacheck' || normalized === 'antenna'
  })
}

function isDefViewStep(step: unknown): boolean {
  return typeof step === 'string' && step.trim().toLowerCase() === DEF_VIEW_STEP
}

function normalizeChipViewerMode(mode: unknown): ChipViewerMode {
  if (mode === undefined || mode === 'view') {
    return 'view'
  }
  if (mode === 'edit' || mode === 'replay') {
    return mode
  }
  throw new Error(`Unsupported chip viewer mode: ${String(mode)}`)
}

function sanitizeLogSegment(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '')
  return sanitized || 'step'
}

function createViewerLogPaths(logDirectory: string, step: string): ViewerLogPaths {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const baseName = `${timestamp}-${sanitizeLogSegment(step)}-${process.pid}`
  return {
    stderr: join(logDirectory, `${baseName}.stderr.log`),
    stdout: join(logDirectory, `${baseName}.stdout.log`),
  }
}

function createChipViewerProcessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {
    ECOS_CHIP_VIEWER_IPC_TOKEN: _ipcToken,
    ELECTRON_NO_ATTACH_CONSOLE: _electronNoAttachConsole,
    ELECTRON_RUN_AS_NODE: _electronRunAsNode,
    NODE_OPTIONS: _nodeOptions,
    ...viewerEnv
  } = env
  return viewerEnv
}

function hasLinuxDisplayEnvironment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.WAYLAND_SOCKET)
}

function viewerLaunchFailureMessage(
  summary: string,
  context: ViewerLaunchContext,
  stderrContent: string = '',
): string {
  const lines = [summary]
  if (stderrContent.includes('libxkbcommon-x11')) {
    lines.push(
      '',
      'Diagnostic: Missing required system library "libxkbcommon-x11.so.0".',
      'Alternatively, run ECOS Studio inside a Wayland kiosk compositor:',
      '    cage -- ./ECOS-Studio... --no-sandbox',
    )
  }
  lines.push(
    `Viewer binary: ${context.viewerPath}`,
    `Arguments: ${context.args.join(' ')}`,
    `Snapshot: ${context.snapshotPath}`,
    `stdout log: ${context.stdoutLogPath}`,
    `stderr log: ${context.stderrLogPath}`,
  )
  return lines.join('\n')
}

export class ChipViewerService {
  private readonly savingWorkspaceHandles = new Map<string, number>()
  private readonly savingProjectPaths = new Map<string, number>()
  private readonly appPath: string
  private readonly bridgeIdFactory: (sequence: number) => string
  private readonly cwd: string
  private readonly envProvider: () => Promise<NodeJS.ProcessEnv>
  private readonly closeLogFile: CloseLogFile
  private readonly ensureDirectory: EnsureDirectory
  private readonly execFile: ExecFileRunner
  private readonly fileExists: FileExists
  private readonly isPackaged: boolean
  private readonly layoutEditRuntime?: LayoutEditRuntime
  private readonly openLogFile: OpenLogFile
  private readonly platform: NodeJS.Platform
  private readonly realPath: (path: string) => Promise<string>
  private readonly readTextFile: ReadTextFile
  private readonly renameFile: RenameFile
  private readonly resourcesPath?: string
  private readonly spawnProcess: SpawnProcess
  private readonly viewerLogDirectory: string
  private readonly viewerStartupCheckMs: number
  private readonly watchDirectory: WatchDirectory
  private readonly writeTextFile: WriteTextFile
  private readonly snapshotResolver: ChipViewerSnapshotResolver
  /** See ChipViewerServiceOptions.onWorkspaceRevisionChanged. */
  onWorkspaceRevisionChanged?: ChipViewerServiceOptions['onWorkspaceRevisionChanged']
  private readonly editBridgeWatchers = new Map<string, DirectoryWatcher>()
  private readonly layoutEditContexts = new Map<string, LayoutEditContext>()
  private readonly openingViewers = new Map<
    string,
    {
      mode: ChipViewerMode
      request: ChipViewerOpenRequest
      promise: Promise<ChipViewerOpenResult>
    }
  >()
  private readonly nativeViewers: ChipViewerSessions
  onStateChanged?: (event: ChipViewerStateEvent) => void
  onSelectionChanged?: (event: ChipViewerSelectionEvent) => void
  onResumeFlow?: (event: ChipViewerResumeFlowEvent) => void
  private readonly openViewerCounts = new Map<string, number>()
  private readonly replayLoadingSessions = new Map<string, ReplayViewerSession>()
  private disposed = false
  private readonly processedEditCommands = new Set<string>()
  private nextEditBridgeId = 1

  constructor(options: ChipViewerServiceOptions) {
    this.appPath = options.appPath
    this.bridgeIdFactory =
      options.bridgeIdFactory ?? ((sequence) => `bridge-${randomUUID()}-${sequence}`)
    this.cwd = options.cwd
    this.envProvider = options.envProvider ?? (async () => options.env ?? process.env)
    this.closeLogFile = options.closeLogFile ?? closeSync
    this.ensureDirectory = options.ensureDirectory ?? defaultEnsureDirectory
    this.execFile = options.execFile ?? defaultExecFile
    this.fileExists = options.fileExists ?? existsSync
    this.isPackaged = options.isPackaged
    this.layoutEditRuntime = options.layoutEditRuntime
    this.openLogFile = options.openLogFile ?? openSync
    this.platform = options.platform ?? process.platform
    this.realPath = options.realPath ?? realpath
    this.readTextFile = options.readTextFile ?? defaultReadTextFile
    this.renameFile = options.renameFile ?? rename
    this.resourcesPath = options.resourcesPath
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess
    this.viewerLogDirectory =
      options.viewerLogDirectory ?? join(this.cwd, 'chip-viewer-logs')
    this.viewerStartupCheckMs =
      options.viewerStartupCheckMs ?? VIEWER_STARTUP_HEALTH_CHECK_MS
    this.watchDirectory = options.watchDirectory ?? defaultWatchDirectory
    this.writeTextFile = options.writeTextFile ?? defaultWriteTextFile
    this.snapshotResolver = new ChipViewerSnapshotResolver({
      resolveStepInfo: (step, workspacePath) =>
        workspacePath
          ? options.workspaceResourceService.resolveStepInfoForWorkspace(
              { id: 'layout', step },
              workspacePath,
            )
          : options.workspaceResourceService.resolveStepInfo({ id: 'layout', step }),
      fileExists: this.fileExists,
      realPath: this.realPath,
      readTextFile: this.readTextFile,
    })
    this.onWorkspaceRevisionChanged = options.onWorkspaceRevisionChanged
    this.nativeViewers = new ChipViewerSessions({
      createServer: options.createViewerIpcServer,
      isEditActive: (path) => this.isLayoutEditActive(path),
      isSaving: (path) => this.savingProjectPaths.has(path),
      onState: (event) => this.onStateChanged?.(event),
      onSelection: (event) => this.onSelectionChanged?.(event),
      onResumeFlow: (event) => this.onResumeFlow?.(event),
      onSnapshotReloaded: async (_workspacePath, _step, editCommandDirectory) => {
        if (!editCommandDirectory) return
        const context = this.layoutEditContexts.get(editCommandDirectory)
        if (!context || context.dirty) return
        const session = await this.layoutEditRuntime?.workspaceSession?.(
          context.workspaceHandle,
        )
        if (typeof session?.workspaceRevision === 'number')
          context.workspaceRevision = session.workspaceRevision
      },
      resolveSnapshot: async (path, step, fixedScope) => {
        const inputs = await this.snapshotResolver.resolveSaved(
          path,
          step,
          'view',
          fixedScope,
        )
        return {
          paths: snapshotPaths(inputs),
          result: {
            spawned: false,
            geometryManifestPath: inputs.manifestPath,
            workspaceStepDirectory: inputs.workspaceStepDirectory,
          },
        }
      },
      launch: (request, mode) =>
        this.openOnce(request.step, request.projectPath, mode, request),
    })
  }

  async open(request: ChipViewerOpenRequest): Promise<ChipViewerOpenResult> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const projectPath = resolve(request.projectPath)
    const requestedMode = normalizeChipViewerMode(request.mode)
    const editDomain = resolveChipViewerEditDomain(request.step, requestedMode)
    const mode =
      requestedMode === 'replay' ? 'replay' : editDomain === 'none' ? 'view' : 'edit'
    const step = mode === 'replay' ? 'replay' : request.step
    const key = this.viewerKey(projectPath, step)
    const opening = this.openingViewers.get(key)
    if (mode === 'replay' && (opening || this.replayLoadingSessions.has(key))) {
      throw new Error(
        'Replay is already opening or open for this workspace. Close the Chip Viewer window before starting another Replay.',
      )
    }
    if (opening) {
      if (opening.mode !== mode) {
        return Promise.reject(
          new Error(`Chip Viewer is already opening this step in ${opening.mode} mode.`),
        )
      }
      if (opening.request.theme !== request.theme) {
        return opening.promise.then(() => this.open(request))
      }
      return opening.promise
    }

    const promise =
      mode === 'replay'
        ? this.openOnce(step, projectPath, mode, request)
        : this.nativeViewers.run(projectPath, () =>
            this.nativeViewers.open({ ...request, projectPath, editDomain }, mode),
          )
    this.openingViewers.set(key, { mode, request, promise })
    void promise.then(
      () => this.openingViewers.delete(key),
      () => this.openingViewers.delete(key),
    )
    return promise
  }

  private async openOnce(
    step: string,
    projectPath: string,
    mode: ChipViewerMode,
    request: ChipViewerOpenRequest,
  ): Promise<ChipViewerOpenResult> {
    if (mode === 'replay') {
      const manifestPath = await buildReplayCatalog(projectPath)
      const snapshotInputs = {
        snapshotPath: manifestPath,
        workspaceStepDirectory: projectPath,
      }
      const { viewerPath, env } = await this.prepareViewer()
      const progress = await ReplayLoadingSession.create()
      let finish!: () => void
      const finished = new Promise<void>((resolve) => {
        finish = resolve
      })
      const session: ReplayViewerSession = { finished, progress }
      const key = this.viewerKey(projectPath, step)
      this.replayLoadingSessions.set(key, session)
      const releaseViewer = this.trackOpenViewer(projectPath, step)
      const release = () => {
        if (this.replayLoadingSessions.get(key) !== session) return
        releaseViewer()
        this.replayLoadingSessions.delete(key)
        void progress.dispose().finally(finish)
      }
      try {
        await this.launchViewer(
          viewerPath,
          env,
          ['--replay', manifestPath, '--replay-progress-file', progress.path],
          snapshotInputs,
          release,
          session,
        )
      } catch (error) {
        release()
        await finished
        throw error
      }
      return {
        geometryManifestPath: manifestPath,
        workspaceStepDirectory: projectPath,
        spawned: true,
      }
    }
    const defView = isDefViewStep(step)
    if (defView && mode === 'edit') {
      throw new Error('DEF View is read-only and cannot be opened in edit mode.')
    }
    const snapshotInputs = defView
      ? await this.resolveDefViewSnapshotInputs(projectPath)
      : await this.resolveSnapshotInputs(projectPath, step)
    await this.requireSavedGeometry(snapshotInputs, step, projectPath)
    let geometryCompanion: string | undefined
    if (snapshotInputs.manifestPath && this.fileExists(snapshotInputs.manifestPath)) {
      geometryCompanion = await resolveSnapshotFile(
        snapshotInputs.manifestPath,
        projectPath,
      )
    }
    const { viewerPath, env } = await this.prepareViewer()

    const viewerManifestPath = snapshotInputs.eccdbPath
    let editCommandDirectory: string | undefined
    let editResultDirectory: string | undefined
    let macroStagingPath: string | undefined
    let macroStagingWarning: string | undefined
    let viewerSnapshotInputs = snapshotInputs
    if (mode === 'edit') {
      const layoutEdit = await this.beginLayoutEdit(projectPath, step, viewerManifestPath)
      viewerSnapshotInputs = {
        ...snapshotInputs,
        editCommandDirectory: join(
          snapshotInputs.editCommandDirectory,
          layoutEdit.bridgeId,
        ),
        editResultDirectory: join(
          snapshotInputs.editResultDirectory,
          layoutEdit.bridgeId,
        ),
      }
      for (const directory of [
        viewerSnapshotInputs.editCommandDirectory,
        viewerSnapshotInputs.editResultDirectory,
      ]) {
        await assertContainedPath(
          projectPath,
          directory,
          this.realPath,
          'Layout edit bridge',
        )
      }
      // Bridge directories can survive crashes or reuse deterministic ids in
      // tests, so remove stale commands/results before starting the watcher.
      await rm(viewerSnapshotInputs.editCommandDirectory, {
        force: true,
        recursive: true,
      })
      await rm(viewerSnapshotInputs.editResultDirectory, { force: true, recursive: true })
      await this.ensureDirectory(viewerSnapshotInputs.editCommandDirectory)
      await this.ensureDirectory(viewerSnapshotInputs.editResultDirectory)
      editCommandDirectory = viewerSnapshotInputs.editCommandDirectory
      editResultDirectory = viewerSnapshotInputs.editResultDirectory
      const saved = await this.prepareNativeMacroOrigins(viewerSnapshotInputs, layoutEdit)
      if ('path' in saved) macroStagingPath = saved.path
      else macroStagingWarning = saved.warning
      this.startEditCommandBridge(viewerSnapshotInputs, layoutEdit)
    }

    const viewerArgs = snapshotInputs.eccdbDomains
      ? ['--native-canvas-binary', ...snapshotInputs.eccdbDomains, '--mode', mode]
      : ['--eccdb', viewerManifestPath, '--mode', mode]
    if (geometryCompanion) viewerArgs.push('--geometry-companion', geometryCompanion)
    if (snapshotInputs.drcDataPath) {
      viewerArgs.push('--drc-data', snapshotInputs.drcDataPath)
    }
    if (snapshotInputs.drcStatisPath) {
      viewerArgs.push('--drc-statis', snapshotInputs.drcStatisPath)
    }
    if (snapshotInputs.antennaDataPath) {
      viewerArgs.push('--antenna-data', snapshotInputs.antennaDataPath)
    }
    if (snapshotInputs.antennaStatisPath) {
      viewerArgs.push('--antenna-statis', snapshotInputs.antennaStatisPath)
    }
    if (snapshotInputs.mapRootPath) {
      viewerArgs.push('--map-root', snapshotInputs.mapRootPath)
    }
    if (snapshotInputs.staFeatureDirPath) {
      viewerArgs.push('--sta-feature-dir', snapshotInputs.staFeatureDirPath)
    }
    if (snapshotInputs.lvsDataPath) {
      viewerArgs.push('--lvs-data', snapshotInputs.lvsDataPath)
    }
    if (mode === 'edit') {
      if (this.nativeViewers.isRunning(projectPath))
        viewerArgs.push('--readonly-while-running')
      viewerArgs.push(
        '--edit-domain',
        editDomain,
        '--edit-command-dir',
        viewerSnapshotInputs.editCommandDirectory,
        '--edit-result-dir',
        viewerSnapshotInputs.editResultDirectory,
      )
      if (macroStagingPath) {
        viewerArgs.push('--macro-staging-file', macroStagingPath)
      }
    }

    const result: ChipViewerOpenResult = {
      editCommandDirectory,
      editResultDirectory,
      geometryManifestPath: viewerManifestPath,
      ...(mode === 'edit' && editDomain === 'macro'
        ? {
            macroStaging: macroStagingPath
              ? { enabled: true }
              : {
                  enabled: false,
                  warning:
                    macroStagingWarning ??
                    'Macro placement data could not be prepared; the viewer opened in move-only mode.',
                },
          }
        : {}),
      spawned: true,
      workspaceStepDirectory: snapshotInputs.workspaceStepDirectory,
    }
    let ipc: Awaited<ReturnType<ChipViewerSessions['processes']['start']>> | undefined
    try {
      ipc = await this.nativeViewers.processes.start(
        { ...request, projectPath, step, editDomain },
        mode,
        result,
        snapshotPaths(snapshotInputs),
        layoutEdit?.dirty,
        handleEdit,
      )
      await this.launchViewer(
        viewerPath,
        env,
        [...viewerArgs, ...ipc.args],
        {
          snapshotPath: viewerManifestPath,
          workspaceStepDirectory: snapshotInputs.workspaceStepDirectory,
          viewStep: mode === 'view' && !defView ? step : undefined,
        },
        () => {
          releaseViewer()
          if (mode === 'edit' && editCommandDirectory) {
            this.stopEditCommandBridge(editCommandDirectory)
          }
        },
        undefined,
        ipc,
      )
    } catch (error) {
      releaseViewer()
      if (mode === 'edit' && editCommandDirectory) {
        this.stopEditCommandBridge(editCommandDirectory)
      }
      throw error
    }
    return result
  }

    return {
      editCommandDirectory,
      editResultDirectory,
      geometryManifestPath: viewerManifestPath,
      ...(mode === 'edit' && isMacroPlacementStep(step)
        ? {
            macroStaging:
              macroStagingPath || snapshotInputs.eccdbDomains
                ? { enabled: true }
                : {
                    enabled: false,
                    warning:
                      macroStagingWarning ??
                      'Macro placement data could not be prepared; the viewer opened in move-only mode.',
                  },
          }
        : {}),
      spawned: true,
      workspaceStepDirectory: snapshotInputs.workspaceStepDirectory,
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const directory of this.layoutEditContexts.keys())
      this.stopEditCommandBridge(directory)
    await Promise.allSettled(
      [...this.replayLoadingSessions.values()].map((session) =>
        this.stopLoadingReplay(session),
      ),
    )
  }

  private async stopLoadingReplay(session: ReplayViewerSession): Promise<void> {
    const { child, progress, finished } = session
    if (!child || (await progress.read()).state === 'ready') return
    if (child.exitCode === null && child.signalCode === null && !child.kill('SIGKILL')) {
      return
    }
    // The exit handler owns cleanup. If killing the child fails or the exit
    // event is delayed, leave the directory available to the detached process.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        finished,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async isOpen(request: ChipViewerOpenRequest): Promise<ChipViewerOpenStatus> {
    const workspacePath = resolve(request.projectPath)
    const saving = this.savingProjectPaths.has(workspacePath)
    if (request.includeWorkspaceState) {
      const status = this.nativeViewers.processes.status(
        workspacePath,
        request.step === 'Home' ? undefined : request.step,
      )
      return { workspacePath, open: status.state?.open ?? false, saving, ...status }
    }
    const key = this.viewerKey(
      request.projectPath,
      normalizeChipViewerMode(request.mode) === 'replay' ? 'replay' : request.step,
    )
    const loading = this.replayLoadingSessions.get(key)
    const replayLoading = loading ? await loading.progress.read() : undefined
    return {
      open:
        this.openingViewers.has(key) ||
        (this.openViewerCounts.get(key) ?? 0) > 0 ||
        (request.mode !== 'replay' &&
          this.nativeViewers.processes.hasProcess(workspacePath, request.step)),
      ...(saving ? { saving: true } : {}),
      ...(replayLoading ? { replayLoading } : {}),
    }
  }

  beginWorkspaceRun(
    request: ChipViewerNotifyUpdatingRequest,
    guard: () => void,
  ): Promise<() => Promise<void>> {
    const workspacePath = resolve(request.workspacePath)
    return this.nativeViewers.beginRun({ ...request, workspacePath }, () => {
      guard()
      if (this.savingProjectPaths.has(workspacePath)) {
        throw Object.assign(new Error('Chip Viewer is saving layout edits.'), {
          code: 'WORKSPACE_MUTATION_BUSY',
        })
      }
    })
  }

  isLayoutEditActive(workspacePath: string): boolean {
    const root = resolve(workspacePath)
    return (
      this.savingProjectPaths.has(root) ||
      this.nativeViewers.processes.hasDirtyProcess(root) ||
      [...this.layoutEditContexts.values()].some(
        (context) => context.projectPath === root && context.dirty,
      )
    )
  }

  isWorkspaceMutationBusy(workspaceHandle: string): boolean {
    return (this.savingWorkspaceHandles.get(workspaceHandle) ?? 0) > 0
  }

  private trackOpenViewer(projectPath: string, step: string): () => void {
    const key = this.viewerKey(projectPath, step)
    this.openViewerCounts.set(key, (this.openViewerCounts.get(key) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const count = this.openViewerCounts.get(key) ?? 0
      if (count <= 1) {
        this.openViewerCounts.delete(key)
      } else {
        this.openViewerCounts.set(key, count - 1)
      }
    }
  }

  private viewerKey(projectPath: string, step: string): string {
    return `${resolve(projectPath)}\u0000${step.trim()}`
  }

  private async resolveSnapshotInputs(
    projectPath: string,
    step: string,
  ): Promise<SnapshotInputs> {
    const layoutInfo = await this.workspaceResourceService.resolveStepInfo({
      id: 'layout',
      step,
    })
    const dbPath = readStringInfo(layoutInfo, 'db')
    const defPath = readStringInfo(layoutInfo, 'def')
    const gdsPath = readStringInfo(layoutInfo, 'gds')
    const imagePath = readStringInfo(layoutInfo, 'image')
    const stepLabel = layoutInfo.step || step
    if (layoutInfo.response === 'error') {
      throw new Error(
        `Workspace step ${stepLabel} layout resources are unavailable.${workspaceStepDetails(layoutInfo)}`,
      )
    }
    const declaredManifest = readStringInfo(layoutInfo, 'geometryManifest')
    const outputFile = defPath || imagePath || gdsPath || dbPath
    const declaredEccdb = declaredManifest?.toLowerCase().endsWith('.edb')
      ? declaredManifest
      : undefined
    const manifestPath = declaredEccdb
      ? join(dirname(declaredEccdb), 'geometry', 'geometry.manifest')
      : declaredManifest ||
        (outputFile && join(dirname(outputFile), 'geometry', 'geometry.manifest'))
    if (manifestPath) {
      await assertContainedPath(
        projectPath,
        manifestPath,
        this.realPath,
        'Geometry manifest',
      )
    }
    const savedManifest =
      manifestPath && this.fileExists(manifestPath) ? manifestPath : null

    const outputDirectory = declaredEccdb
      ? dirname(declaredEccdb)
      : savedManifest
        ? dirname(dirname(savedManifest))
        : outputFile && dirname(outputFile)
    const workspaceStepDirectory = outputDirectory ? dirname(outputDirectory) : undefined
    if (workspaceStepDirectory) {
      await assertContainedPath(
        projectPath,
        workspaceStepDirectory,
        this.realPath,
        'Workspace step directory',
      )
    }
    const eccdbPath =
      declaredEccdb && this.fileExists(declaredEccdb)
        ? await resolveSnapshotFile(declaredEccdb, projectPath)
        : outputDirectory
          ? await findEccdbSnapshot(outputDirectory, projectPath)
          : undefined
    if (!eccdbPath) {
      throw new Error(
        `Workspace step ${stepLabel} has no authoritative ECCDB design. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }
    for (const [label, path] of [
      ['DEF', defPath],
      ['DB', dbPath],
      ['GDS', gdsPath],
      ['image', imagePath],
    ] as const) {
      if (path) {
        await assertContainedPath(
          projectPath,
          path,
          this.realPath,
          `Workspace step ${label}`,
        )
      }
    }

    if (!workspaceStepDirectory)
      throw new Error(`Workspace step ${step} has no output directory.`)
    // Geometry is atomically replaced by ECC flow step runs. Keep the live
    // command/result transport outside that published artifact tree.
    const editDirectory = join(workspaceStepDirectory, '.chip-viewer', 'layout-edit')
    const drcStatisPath = join(workspaceStepDirectory, 'analysis', 'drc_statis.csv')
    const mapRootPath = join(workspaceStepDirectory, 'feature')
    await assertContainedPath(
      projectPath,
      mapRootPath,
      this.realPath,
      'Step feature directory',
    )
    const isAntennaStep = isAntennaWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const antennaDataPath = isAntennaStep
      ? ([
          readStringInfo(layoutInfo, 'antenna'),
          join(mapRootPath, 'antenna_check.step.json'),
          join(mapRootPath, 'antennaCheck.step.json'),
        ].find(
          (candidate) =>
            candidate &&
            isPathInside(projectPath, candidate) &&
            this.fileExists(candidate),
        ) ?? undefined)
      : undefined
    const isDrcStep = isDrcWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const lvsDataPath = join(workspaceStepDirectory, 'feature', 'lvs.step.json')
    const isLvsStep = isLvsWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const staFeatureDirPath = join(workspaceStepDirectory, 'feature')
    const isStaStep = isStaWorkspaceStep(step, stepLabel, workspaceStepDirectory)

    return {
      antennaDataPath,
      eccdbPath,
      drcStatisPath:
        isDrcStep && this.fileExists(drcStatisPath) ? drcStatisPath : undefined,
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      lvsDataPath: isLvsStep && this.fileExists(lvsDataPath) ? lvsDataPath : undefined,
      manifestPath: manifestPath!,
      mapRootPath: (await hasStepMapData(mapRootPath)) ? mapRootPath : undefined,
      staFeatureDirPath:
        isStaStep && this.fileExists(staFeatureDirPath) ? staFeatureDirPath : undefined,
      workspaceStepDirectory,
    }
  }

  private async resolveDefViewSnapshotInputs(
    projectPath: string,
  ): Promise<SnapshotInputs> {
    const workspaceStepDirectory = join(projectPath, DEF_VIEW_STEP)
    const outputDirectory = join(workspaceStepDirectory, 'output')
    const eccdbPath = await findEccdbSnapshot(outputDirectory, projectPath)
    if (!eccdbPath) {
      throw new Error(
        'No authoritative ECCDB design is available for DEF View. Run DEF View again.',
      )
    }
    const editDirectory = join(workspaceStepDirectory, '.chip-viewer', 'layout-edit')
    return {
      eccdbPath,
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      manifestPath: join(outputDirectory, 'geometry', 'geometry.manifest'),
      workspaceStepDirectory,
    }
  }

  private async launchViewer(
    viewerPath: string,
    env: NodeJS.ProcessEnv,
    viewerArgs: string[],
    snapshotInputs: {
      snapshotPath: string
      workspaceStepDirectory: string
      viewStep?: string
    },
    onExit?: () => void,
    replay?: ReplayViewerSession,
    ipc?: { ready: Promise<boolean>; token: string },
  ): Promise<void> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const viewerEnv = createChipViewerProcessEnv(env)
    if (ipc) viewerEnv.ECOS_CHIP_VIEWER_IPC_TOKEN = ipc.token
    if (snapshotInputs.viewStep) viewerEnv.ECOS_CHIP_VIEWER_STEP = snapshotInputs.viewStep
    else delete viewerEnv.ECOS_CHIP_VIEWER_STEP
    const { snapshotPath } = snapshotInputs
    if (this.platform === 'linux' && !hasLinuxDisplayEnvironment(viewerEnv)) {
      throw new Error(
        [
          'Chip viewer cannot start because no Linux display environment is available.',
          'Set DISPLAY, WAYLAND_DISPLAY, or WAYLAND_SOCKET before launching ECOS Studio.',
          `Snapshot: ${snapshotPath}`,
        ].join('\n'),
      )
    }

    await this.ensureDirectory(this.viewerLogDirectory)
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const logPaths = createViewerLogPaths(
      this.viewerLogDirectory,
      basename(snapshotInputs.workspaceStepDirectory),
    )
    const launchContext: ViewerLaunchContext = {
      args: viewerArgs,
      snapshotPath,
      stderrLogPath: logPaths.stderr,
      stdoutLogPath: logPaths.stdout,
      viewerPath,
    }

    let stdoutFd: number | null = null
    let stderrFd: number | null = null
    try {
      stdoutFd = this.openLogFile(logPaths.stdout, 'a')
      stderrFd = this.openLogFile(logPaths.stderr, 'a')
      const child = this.spawnProcess(viewerPath, viewerArgs, {
        detached: true,
        env: viewerEnv,
        stdio: ['ignore', stdoutFd, stderrFd],
      })
      const startup = this.waitForViewerStartup(child, onExit, ipc?.ready)
      if (replay) replay.child = child
      this.closeOpenLogFile(stdoutFd)
      stdoutFd = null
      this.closeOpenLogFile(stderrFd)
      stderrFd = null

      await startup
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error('native viewer exited as startup completed')
      }
      child.unref()
    } catch (error) {
      this.closeOpenLogFile(stdoutFd)
      this.closeOpenLogFile(stderrFd)
      const detail = error instanceof Error ? error.message : String(error)
      const stderrContent = await this.readStderrTail(launchContext.stderrLogPath)
      throw new Error(
        viewerLaunchFailureMessage(
          `Chip viewer failed to launch: ${ipc ? detail.replaceAll(ipc.token, '[redacted]') : detail}`,
          launchContext,
          stderrContent,
        ),
      )
    }
  }

  private async readStderrTail(logPath: string): Promise<string> {
    if (!this.fileExists(logPath)) {
      return ''
    }
    try {
      const content = await this.readTextFile(logPath)
      const lines = content.split('\n')
      return lines.slice(-50).join('\n')
    } catch {
      return ''
    }
  }

  private closeOpenLogFile(fd: number | null): void {
    if (fd === null) {
      return
    }
    try {
      this.closeLogFile(fd)
    } catch {
      // Launch diagnostics must not fail because the parent copy of a log fd
      // could not be closed after spawning the viewer.
    }
  }

  private waitForViewerStartup(
    child: SpawnedViewerProcess,
    onViewerExit?: () => void,
    ipcReady?: Promise<boolean>,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let startupResolved = false
      const onExit = (code: number | null, signal: string | null) => {
        clearTimeout(timer)
        if (startupResolved) {
          onViewerExit?.()
          return
        }
        const codeText = code === null ? 'none' : String(code)
        const signalText = signal ? `, signal: ${signal}` : ''
        reject(
          new Error(
            `native viewer exited during startup (exit code: ${codeText}${signalText})`,
          ),
        )
      }

      child.on('error', (error) => {
        if (!startupResolved) {
          clearTimeout(timer)
          reject(error)
        }
      })
      child.once('exit', onExit)
      const finish = () => {
        clearTimeout(timer)
        startupResolved = true
        resolve()
      }
      const timer = setTimeout(finish, Math.max(0, this.viewerStartupCheckMs))
      void ipcReady?.then((ready) => {
        if (ready && !startupResolved) finish()
      })
    })
  }

  private async beginLayoutEdit(
    projectPath: string,
    step: string,
    geometryManifestPath: string,
  ): Promise<LayoutEditContext> {
    if (!this.layoutEditRuntime) {
      throw new Error('ECC layout edit runtime is not configured')
    }
    if (!isMacroPlacementStep(step)) {
      throw new Error('CLI-backed layout editing is available for macro placement only')
    }
    const workspace = await this.layoutEditRuntime.openWorkspace({
      directory: projectPath,
    })
    if (!Number.isInteger(workspace.workspaceRevision)) {
      throw new Error('ECC Workspace did not return a revision')
    }
    const bridgeId = this.bridgeIdFactory(this.nextEditBridgeId++)
    return {
      bridgeId,
      geometryManifestPath,
      dbuPerMicron: null,
      macroNames: new Set(),
      projectPath,
      step,
      workspaceHandle: workspace.workspaceHandle,
      workspaceRevision: workspace.workspaceRevision!,
    }
  }

  /**
   * Republishes the session's adopted Workspace revision so the owning
   * window refreshes the revision it sends with the next step run; ECC
   * rejects runs whose expected revision predates a layout edit save.
   */
  private notifyWorkspaceRevisionChanged(layoutEdit: LayoutEditContext): void {
    this.onWorkspaceRevisionChanged?.({
      projectPath: layoutEdit.projectPath,
      workspaceHandle: layoutEdit.workspaceHandle,
      workspaceRevision: layoutEdit.workspaceRevision,
    })
  }

  private async prepareNativeMacroOrigins(
    snapshot: SnapshotInputs,
    edit: LayoutEditContext,
  ): Promise<MacroStagingResult> {
    try {
      const macroLocation = join(edit.projectPath, 'config', 'macro_location.tcl')
      const savedMacrosMicrons = this.fileExists(macroLocation)
        ? parseMacroLocationTcl(await this.readTextFile(macroLocation))
        : []
      const path = join(snapshot.editCommandDirectory, 'saved-macro-origins.json')
      await this.writeNativeMacroOrigins(path, savedMacrosMicrons)
      edit.savedMacroOriginsPath = path
      return { path }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`chip viewer saved macro locations unavailable: ${message}`)
      return { warning: message }
    }
  }

  private async writeNativeMacroOrigins(
    path: string,
    savedMacrosMicrons: ReturnType<typeof parseMacroLocationTcl>,
  ): Promise<void> {
    const temporary = `${path}.tmp`
    await this.writeTextFile(
      temporary,
      `${JSON.stringify({ schema: 1, savedMacrosMicrons })}\n`,
    )
    await this.renameFile(temporary, path)
  }

  private editIpcHandler(
    runtime: LayoutImageRuntime,
    inputs: SnapshotInputs,
    context: LayoutEditContext,
  ): ViewerEditHandler {
    const directory = inputs.editCommandDirectory
    return async (event) => {
      if (this.layoutEditContexts.get(directory) !== context)
        throw new Error('Edit session closed')
      const command = event.type === 'edit_command' ? event.command : event.request
      const raw = JSON.stringify(command)
      const control =
        event.type === 'edit_control' ? parseNativeSessionControlCommand(raw) : undefined
      const file = control
        ? `control-${control.action}-${control.command_id}.json`
        : `command-${command.command_id}.json`
      const key = join(directory, file)
      let pending = this.socketEditResults.get(key)
      if (!pending) {
        const saving = control?.action === 'save'
        if (saving) this.changeSaveCount(context, 1)
        pending = (
          control
            ? this.handleSessionControlCommand(
                runtime,
                raw,
                undefined,
                context,
                control.action,
                inputs,
              )
            : this.handleGeometryEditCommand(raw, context)
        ).finally(() => {
          if (saving) this.changeSaveCount(context, -1)
        })
        this.socketEditResults.set(key, pending)
      }
      return {
        type: control ? 'edit_control_result' : 'edit_result',
        result: await pending,
      }
    }
  }

  private readonly socketEditResults = new Map<string, Promise<Record<string, unknown>>>()

  private startEditCommandBridge(
    snapshotInputs: SnapshotInputs,
    layoutEdit: LayoutEditContext,
  ): void {
    this.layoutEditContexts.set(snapshotInputs.editCommandDirectory, layoutEdit)
    if (this.editBridgeWatchers.has(snapshotInputs.editCommandDirectory)) {
      return
    }

    const watcher = this.watchDirectory(
      snapshotInputs.editCommandDirectory,
      (fileName) => {
        void this.handleEditCommandFile(snapshotInputs, fileName)
      },
    )
    this.editBridgeWatchers.set(snapshotInputs.editCommandDirectory, watcher)
  }

  private stopEditCommandBridge(editCommandDirectory: string): void {
    this.editBridgeWatchers.get(editCommandDirectory)?.close()
    this.editBridgeWatchers.delete(editCommandDirectory)
    this.layoutEditContexts.delete(editCommandDirectory)
    for (const key of this.socketEditResults.keys()) {
      if (dirname(key) === editCommandDirectory) this.socketEditResults.delete(key)
    }
    for (const commandPath of this.processedEditCommands) {
      if (dirname(commandPath) === editCommandDirectory) {
        this.processedEditCommands.delete(commandPath)
      }
    }
  }

  private async handleEditCommandFile(
    snapshotInputs: SnapshotInputs,
    fileName: string,
  ): Promise<void> {
    const layoutEdit = this.layoutEditContexts.get(snapshotInputs.editCommandDirectory)
    if (!layoutEdit) {
      return
    }

    const commandPath = join(snapshotInputs.editCommandDirectory, fileName)
    const controlMatch = /^control-(save|discard|sync)-([0-9]+)\.json$/.exec(fileName)
    if (!controlMatch) {
      return
    }
    if (this.processedEditCommands.has(commandPath)) {
      return
    }
    this.processedEditCommands.add(commandPath)

    const resultFileName = `control-result-${controlMatch[1]}-${controlMatch[2]}.json`
    const resultPath = join(snapshotInputs.editResultDirectory, resultFileName)
    const temporaryResultPath = `${resultPath}.tmp`
    const progressPath = join(
      snapshotInputs.editResultDirectory,
      `control-progress-${controlMatch[1]}-${controlMatch[2]}.json`,
    )
    await this.handleSessionControlCommand(
      commandPath,
      temporaryResultPath,
      progressPath,
      layoutEdit,
      controlMatch[1] as NativeSessionControlCommand['action'],
      snapshotInputs,
    )
    await this.ensureDirectory(dirname(temporaryResultPath))
    await this.renameFile(temporaryResultPath, resultPath)
  }

  private async handleSessionControlCommand(
    commandPath: string,
    resultPath: string,
    progressPath: string,
    layoutEdit: LayoutEditContext,
    expectedAction: NativeSessionControlCommand['action'],
    snapshotInputs: SnapshotInputs,
  ): Promise<Record<string, unknown>> {
    let command: NativeSessionControlCommand | undefined
    let saving = false
    try {
      command = parseNativeSessionControlCommand(raw)
      if (command.action !== expectedAction) {
        throw new Error('session control action does not match its file name')
      }
      if (!this.layoutEditRuntime) {
        throw new Error('ECC layout edit runtime is not configured')
      }
      if (command.action === 'sync') {
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Resolving the current published workspace layout',
          percent: 15,
          phase: 'reloading_geometry',
        })
        await this.prepareWorkspaceSync(layoutEdit, snapshotInputs, command, resultPath)
        return
      }

      const geometryManifestPath = layoutEdit.geometryManifestPath
      let message: string
      if (command.action === 'save') {
        const { nativePlacements: placements, nativeDbuPerMicron: dbuPerMicron } = command
        if (!placements || dbuPerMicron === undefined) {
          throw new Error('Save requires native placements and a DBU scale')
        }
        this.savingWorkspaceHandles.set(
          layoutEdit.workspaceHandle,
          (this.savingWorkspaceHandles.get(layoutEdit.workspaceHandle) ?? 0) + 1,
        )
      }
      if (command.edit_kind === 'wire') {
        const target =
          layoutEdit.editCommandDirectory &&
          this.nativeViewers.processes.currentEditTarget(
            layoutEdit.projectPath,
            layoutEdit.editCommandDirectory,
          )
        if (!target)
          throw new Error('The viewer snapshot changed. Reopen the step before editing.')
        const context = {
          ...layoutEdit,
          step: target.step,
          geometryManifestPath: target.manifest,
        }
        if (
          eccFlowStepKey(context.step) !== eccFlowStepKey(layoutEdit.step) ||
          target.manifest !== layoutEdit.geometryManifestPath
        ) {
          const saved = await this.snapshotResolver.resolveSaved(
            layoutEdit.projectPath,
            context.step,
            'view',
            true,
          )
          if (
            !(await this.snapshotResolver.sameManifest(
              saved.manifestPath,
              target.manifest,
            ))
          )
            throw new Error('The displayed geometry does not match this workspace step.')
        }
        if (progressPath)
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Processing wire edits',
            percent: 10,
            phase:
              command.action === 'save'
                ? 'saving'
                : command.action === 'verify'
                  ? 'verifying_artifacts'
                  : 'discarding',
          })
        const result = await handleWireControl(
          command,
          context,
          this.layoutEditRuntime,
          () => {
            layoutEdit.workspaceRevision = context.workspaceRevision
            this.notifyWorkspaceRevisionChanged(layoutEdit)
          },
        )
        saving = true
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Saving macro placements through ECC CLI',
          percent: 15,
          phase: 'saving',
        })
        const importMacroPlacements = this.layoutEditRuntime.importMacroPlacements
        if (!importMacroPlacements) {
          throw new Error('ECC CLI macro import is not configured')
        }
        const syncId = command.workspaceSyncId
        const sync =
          syncId === undefined ? undefined : layoutEdit.workspaceSyncOffers?.get(syncId)
        if (syncId !== undefined && !sync) {
          throw new Error(
            'The workspace sync request no longer exists. Sync again before saving.',
          )
        }
        if (!sync && layoutEdit.lastSavedWorkspaceSyncId !== undefined) {
          throw new Error('Save these placements from the synchronized workspace layout.')
        }
        const expectedWorkspaceRevision = sync?.revision ?? layoutEdit.workspaceRevision
        if (
          !sync &&
          layoutEdit.dbuPerMicron !== null &&
          dbuPerMicron !== layoutEdit.dbuPerMicron
        ) {
          throw new Error('native placement DBU scale changed while editing')
        }
        if (
          !sync &&
          layoutEdit.macroNames.size > 0 &&
          (placements.size !== layoutEdit.macroNames.size ||
            [...placements.keys()].some((name) => !layoutEdit.macroNames.has(name)))
        ) {
          throw new Error('native macro inventory changed while editing')
        }
        const tcl = serializeMacroLocationTcl(dbuPerMicron, placements)
        const updated = await importMacroPlacements.call(this.layoutEditRuntime, {
          commandId: `${layoutEdit.bridgeId}:${command.command_id}`,
          commitStepOutput: eccFlowStepKey(layoutEdit.step) === 'macroplacement',
          expectedWorkspaceRevision,
          tcl,
          workspaceHandle: layoutEdit.workspaceHandle,
        })
        if (!Number.isInteger(updated.workspaceRevision)) {
          throw new Error('ECC CLI did not publish the updated Workspace revision')
        }
        layoutEdit.workspaceRevision = updated.workspaceRevision
        if (sync) {
          layoutEdit.savedMacroOriginsPath = sync.savedOriginsPath
          layoutEdit.lastSavedWorkspaceSyncId = syncId
          // Retain the token so later saves from this Viewer keep proving
          // they are based on the synchronized design.
          sync.revision = layoutEdit.workspaceRevision
        }
        // A successful commit supersedes other offers from the same or an
        // earlier workspace revision. Keep newer offers prepared in parallel.
        for (const [id, offer] of layoutEdit.workspaceSyncOffers ?? []) {
          if (id !== syncId && offer.revision <= expectedWorkspaceRevision) {
            layoutEdit.workspaceSyncOffers?.delete(id)
          }
        }
        layoutEdit.dbuPerMicron = dbuPerMicron
        layoutEdit.macroNames = new Set(placements.keys())
        this.notifyWorkspaceRevisionChanged(layoutEdit)
        message = `macro placements saved (${layoutEdit.macroNames.size} macros)`
        if (layoutEdit.savedMacroOriginsPath) {
          try {
            const published = await this.readTextFile(
              join(layoutEdit.projectPath, 'config', 'macro_location.tcl'),
            )
            await this.writeNativeMacroOrigins(
              layoutEdit.savedMacroOriginsPath,
              parseMacroLocationTcl(published),
            )
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            message += `. Could not refresh saved macro origins for reload (${reason})`
          }
        }
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Macro placements committed',
          percent: 90,
          phase: 'published',
        })
      } else {
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Discarding in-memory layout edits',
          percent: 25,
          phase: 'discarding',
        })
        message = 'local macro placement edits discarded'
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Restored the last committed macro placements',
          percent: 90,
          phase: 'published',
        })
      }

      layoutEdit.dirty = false
      return {
        accepted: true,
        action: command.action,
        command_id: command.command_id,
        geometry_manifest_path: geometryManifestPath,
        message,
      }
    } catch (error) {
      if (command) {
        try {
          await this.writeSessionActionProgress(progressPath, command, {
            message: error instanceof Error ? error.message : String(error),
            percent: 100,
            phase: 'failed',
          })
        } catch {
          // The final rejection result remains the authoritative failure signal.
        }
      }
      await this.ensureDirectory(dirname(resultPath))
      await this.writeRejectedControlResult(
        commandPath,
        resultPath,
        expectedAction,
        error,
      )
    } finally {
      if (saving) {
        const handleCount =
          this.savingWorkspaceHandles.get(layoutEdit.workspaceHandle) ?? 0
        if (handleCount <= 1)
          this.savingWorkspaceHandles.delete(layoutEdit.workspaceHandle)
        else this.savingWorkspaceHandles.set(layoutEdit.workspaceHandle, handleCount - 1)
        const projectPath = resolve(layoutEdit.projectPath)
        const count = this.savingProjectPaths.get(projectPath) ?? 0
        if (count <= 1) this.savingProjectPaths.delete(projectPath)
        else this.savingProjectPaths.set(projectPath, count - 1)
      }
    }
  }

  private async prepareWorkspaceSync(
    layoutEdit: LayoutEditContext,
    bridge: SnapshotInputs,
    command: NativeSessionControlCommand,
    resultPath: string,
  ): Promise<void> {
    const runtime = this.layoutEditRuntime
    if (!runtime?.workspaceSession) {
      throw new Error('Workspace sync is unavailable for this layout edit session.')
    }
    const current = await runtime.workspaceSession(layoutEdit.workspaceHandle)
    const revision = current.workspaceRevision
    if (
      current.workspaceHandle !== layoutEdit.workspaceHandle ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision)
    ) {
      throw new Error('ECC did not return the current workspace revision.')
    }
    const input = await this.resolveSnapshotInputs(
      layoutEdit.projectPath,
      layoutEdit.step,
    )
    await this.requireSavedGeometry(input, layoutEdit.step, layoutEdit.projectPath)
    const companion = this.fileExists(input.manifestPath)
      ? await resolveSnapshotFile(input.manifestPath, layoutEdit.projectPath)
      : undefined
    const macroLocation = join(layoutEdit.projectPath, 'config', 'macro_location.tcl')
    const origins = this.fileExists(macroLocation)
      ? parseMacroLocationTcl(await this.readTextFile(macroLocation))
      : []
    const verified = await runtime.workspaceSession(layoutEdit.workspaceHandle)
    if (
      verified.workspaceRevision !== revision ||
      verified.workspaceHandle !== current.workspaceHandle
    ) {
      throw new Error(
        'The workspace changed while preparing the published layout. Sync again.',
      )
    }
    const savedOriginsPath = join(
      bridge.editCommandDirectory,
      `synced-macro-origins-${command.command_id}.json`,
    )
    await this.writeNativeMacroOrigins(savedOriginsPath, origins)
    await this.writeTextFile(
      resultPath,
      `${JSON.stringify({
        accepted: true,
        action: command.action,
        command_id: command.command_id,
        workspace_sync: {
          design_path: input.eccdbPath,
          companion_path: companion,
          saved_origins_path: savedOriginsPath,
        },
        message: 'Published layout is ready to load',
      })}\n`,
    )
    layoutEdit.workspaceSyncOffers ??= new Map()
    layoutEdit.workspaceSyncOffers.set(command.command_id, { revision, savedOriginsPath })
  }

  private async writeSessionActionProgress(
    progressPath: string | undefined,
    command: NativeSessionControlCommand,
    progress: {
      message: string
      percent: number
      phase: 'saving' | 'discarding' | 'published' | 'reloading_geometry' | 'failed'
    },
  ): Promise<void> {
    if (!progressPath) return
    const temporaryProgressPath = `${progressPath}.tmp`
    await this.ensureDirectory(dirname(progressPath))
    await this.writeTextFile(
      temporaryProgressPath,
      `${JSON.stringify(
        {
          action: command.action,
          command_id: command.command_id,
          ...progress,
        },
        null,
        2,
      )}\n`,
    )
    await this.renameFile(temporaryProgressPath, progressPath)
  }

  private async writeRejectedControlResult(
    commandPath: string,
    resultPath: string,
    action: NativeSessionControlCommand['action'],
    error: unknown,
  ): Record<string, unknown> {
    let commandId: number | string = 0
    try {
      commandId = parseNativeSessionControlCommand(raw).command_id
    } catch {
      // Preserve a machine-readable rejection even if the command is malformed.
    }
    return {
      accepted: false,
      action,
      command_id: commandId,
      message: error instanceof Error ? error.message : String(error),
    }
  }

  private async prepareViewer() {
    const env = await this.envProvider()
    const repoRoot = this.isPackaged ? null : this.findRepoRoot()
    const viewerPath = this.resolveViewer(env, repoRoot)
    if (repoRoot) {
      try {
        await this.execFile(viewerPath, ['--build-only'], env)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`Chip Viewer development build failed: ${detail}`)
      }
    }
    return { viewerPath, env }
  }

  private resolveViewer(env: NodeJS.ProcessEnv, repoRoot: string | null): string {
    const command = 'chip-viewer-native'
    if (repoRoot) {
      const wrapper = join(repoRoot, 'ecos/scripts', `${command}-wrapper.sh`)
      if (this.fileExists(wrapper)) return wrapper
      throw new Error(`Missing development wrapper: ${wrapper}. ${BUILD_HINT}`)
    }

    const candidates: string[] = []
    if (this.isPackaged) {
      if (env.ECOS_CHIP_VIEWER_BIN?.trim()) {
        candidates.push(env.ECOS_CHIP_VIEWER_BIN)
      }
      if (this.resourcesPath) {
        const binaryDir = join(this.resourcesPath, 'binaries')
        candidates.push(join(binaryDir, executableName(command, this.platform)))
      }
      const packaged = candidates.find((path) => this.fileExists(path))
      if (packaged) {
        return packaged
      }
    }
    const fromPath = this.resolveCommandFromPath(command, env)
    if (fromPath) return fromPath

    const missing = candidates.length ? ` Missing: ${candidates.join(', ')}.` : ''
    const hint = 'Set ECOS_CHIP_VIEWER_BIN or add chip-viewer-native to PATH.'
    throw new Error(
      `Cannot resolve ${command}.${missing} ${command} was not found on PATH. ${hint}`,
    )
  }

  private resolveCommandFromPath(command: string, env: NodeJS.ProcessEnv): string | null {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path')
    const pathValue = pathKey ? (env[pathKey] ?? '') : ''
    const separator = this.platform === 'win32' ? ';' : ':'

    for (const directory of pathValue.split(separator).filter(Boolean)) {
      const commandPath = join(directory, executableName(command, this.platform))
      if (this.fileExists(commandPath)) return commandPath
    }
    return null
  }

  private findRepoRoot(): string | null {
    for (const startPath of [this.appPath, this.cwd]) {
      for (const candidate of ancestorPaths(startPath)) {
        if (this.fileExists(join(candidate, 'ecos/chip-viewer/Cargo.toml'))) {
          return candidate
        }
      }
    }

    return null
  }

  private async requireSavedGeometry(
    snapshotInputs: SnapshotInputs,
    step: string,
    projectPath: string,
  ): Promise<void> {
    const unavailable = (reason: string): never => {
      throw new Error(
        `No saved layout data is available for ${step}: ${reason}. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }

    const requireDrc = isDrcWorkspaceStep(
      step,
      step,
      snapshotInputs.workspaceStepDirectory,
    )
    const source = snapshotInputs.eccdbPath
    const hasDrc = await (async () => {
      snapshotInputs.eccdbDomains = await findEccdbDomains(source, projectPath)
      if (snapshotInputs.eccdbDomains) return false
      return (await validateEccdbSnapshot(source)).hasDrc
    })().catch((error: unknown) =>
      unavailable(error instanceof Error ? error.message : String(error)),
    )
    if (requireDrc && !hasDrc) {
      const sidecar = join(
        snapshotInputs.workspaceStepDirectory,
        'feature',
        'drc.step.json',
      )
      if (this.fileExists(sidecar)) {
        snapshotInputs.drcDataPath = await resolveSnapshotFile(sidecar, projectPath)
      }
    }
  }
}
