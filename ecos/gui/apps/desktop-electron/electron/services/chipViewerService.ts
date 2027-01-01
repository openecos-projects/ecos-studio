import { electronLogger } from './logger'
import { ChipViewerSessions } from './chipViewer/chipViewerSessions'
import {
  type EditSnapshot,
  prepareRouteReload,
  snapshotDigest,
} from './chipViewer/routeSnapshot'
import { resolveChipViewerEditDomain } from './chipViewer/chipViewerEditDomain'
import type { ViewerServerFactory } from './chipViewer/chipViewerProcessRegistry'
import {
  execFile as execFileCallback,
  spawn as spawnProcessCallback,
} from 'node:child_process'
import type { RouteSnapshotRequest } from './eccCli/layoutEdits'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  statSync,
  closeSync,
  existsSync,
  openSync,
  type FSWatcher,
  watch as watchFsDirectoryCallback,
} from 'node:fs'
import {
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  eccFlowStepKey,
  type ChipViewerFocusTargetRequest,
  type ChipViewerNotifyUpdatingRequest,
  type ChipViewerOpenRequest,
  type ChipViewerResumeFlowEvent,
  type ChipViewerSelectionEvent,
  type ChipViewerStateEvent,
  type ChipViewerTheme,
  type ChipViewerTargetRef,
  type ChipViewerSetOverlayRequest,
  type ChipViewerVisualFocusTargetRequest,
  type ChipViewerCaptureViewportRequest,
  type ChipViewerSetOverlayResult,
  type ChipViewerVisualFocusTargetResult,
  type ChipViewerCaptureViewportResult,
  type ChipViewerOpenResult,
  type ChipViewerOpenStatus,
  type EccWorkspaceOpenResult,
  type EccWorkspaceUpdateResult,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import { parseMacroLocationTcl } from './chipViewerMacroLocationTcl'
import { buildReplayCatalog } from './replayService'
import { ReplayLoadingSession } from './replayLoadingSession'
import {
  assertContainedPath,
  parseGeometryManifestText,
  resolveManifestPath,
} from './chipViewer/chipViewerManifest'
import {
  ChipViewerVisualIpcError,
  isCaptureDimension,
  readCaptureResult,
  readFocusResult,
  readOverlayResult,
  resolveCapturePath,
  sendVisualCommand,
  type VisualIpcSession,
} from './chipViewerVisualIpc'
import { parseMacroGeometry, R_ORIENTATIONS } from './chipViewer/chipViewerMacroGeometry'
import { readCoreBounds } from './macroCoreBounds'
import { buildMacroStagingManifest, readDefComponents } from './chipViewerMacroStaging'
import {
  ChipViewerSnapshotResolver,
  isDefViewStep,
  snapshotPaths,
  type SnapshotInputs,
} from './chipViewer/chipViewerSnapshotInputs'

const BUILD_HINT =
  'Run bash ecos/scripts/chip-viewer-native-wrapper.sh --build-only from the repository root.'

const VIEWER_STARTUP_HEALTH_CHECK_MS = 800
const STDERR_TAIL_BYTES = 64 * 1024
const MACRO_GEOMETRY_TIMEOUT_MS = 30_000

function executableFile(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function wireStep(step: string): string | undefined {
  const key = eccFlowStepKey(step)
  if (key === 'postfloorplan') return 'post_floorplan'
  if (key === 'routing' || key === 'filler') return key
  return undefined
}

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
type DirectoryWatcher = Pick<FSWatcher, 'close'> & Partial<Pick<FSWatcher, 'on'>>
type ViewerSession = VisualIpcSession & { projectPath: string }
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
  publishRouteSnapshot?(
    request: RouteSnapshotRequest,
  ): Promise<{ workspaceRevision: number; sha256: string }>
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

interface LayoutEditContext extends EditSnapshot {
  bridgeId: string
  dbuPerMicron: number | null
  macroNames: Set<string>
  projectPath: string
  savedMacroOriginsPath?: string
  workspaceSyncOffers?: Map<number, { revision: number; savedOriginsPath: string }>
  lastSavedWorkspaceSyncId?: number
  step: string
}

/** Adopted by the IPC layer to republish a layout-edit revision bump. */
export interface ChipViewerWorkspaceRevisionNotification {
  source?: 'layout.edit.save' | 'copilot.macro.apply'
  projectPath: string
  workspaceHandle: string
  workspaceRevision: number
}

interface NativeSessionControlCommand {
  nativeRoutes?: boolean
  action: 'discard' | 'save' | 'sync'
  command_id: number
  workspaceSyncId?: number
  nativePlacements?: Map<string, LocalMacroPlacement>
  nativeDbuPerMicron?: number
}

export interface ChipViewerServiceOptions {
  createViewerIpcServer?: ViewerServerFactory
  appPath: string
  /**
   * Gives each edit bridge a process-unique idempotency namespace. ECC keeps
   * command-id records across Viewer restarts, so numeric process-local ids
   * alone can collide with a later save.
   */
  bridgeIdFactory?: (sequence: number) => string
  cwd: string
  env?: NodeJS.ProcessEnv
  envProvider?: () => Promise<NodeJS.ProcessEnv>
  execFile?: ExecFileRunner
  ensureDirectory?: EnsureDirectory
  fileExists?: FileExists
  isExecutable?: FileExists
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
    resolveStepInfoForWorkspace?(
      request: { id: 'layout'; step: string },
      path: string,
    ): Promise<WorkspaceStepInfoResult>
    resolveStepInfo(request: {
      id: 'layout'
      step: string
    }): Promise<WorkspaceStepInfoResult>
  }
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
  timeout: number,
  signal?: AbortSignal,
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    execFileCallback(
      file,
      args,
      { encoding: 'utf8', env, timeout, signal, maxBuffer: 16 * 1024 * 1024 },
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
  if (
    parsed.native_routes !== undefined &&
    (parsed.native_routes !== true ||
      parsed.action !== 'save' ||
      Object.keys(parsed).some(
        (key) => !['action', 'command_id', 'native_routes'].includes(key),
      ))
  )
    throw new Error('Invalid native route save payload')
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
    nativeRoutes: parsed.native_routes === true,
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
    ELECTRON_NO_ATTACH_CONSOLE: _electronNoAttachConsole,
    ELECTRON_RUN_AS_NODE: _electronRunAsNode,
    NODE_OPTIONS: _nodeOptions,
    ECOS_CHIP_VIEWER_IPC_TOKEN: _ipcToken,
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
  private readonly isExecutable: FileExists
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
      theme?: ChipViewerTheme
      promise: Promise<ChipViewerOpenResult>
    }
  >()
  private readonly nativeViewers: ChipViewerSessions
  private readonly replayLoadingSessions = new Map<string, ReplayViewerSession>()
  private readonly visualIpcSessions = new Map<string, ViewerSession>()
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
    this.isExecutable = options.isExecutable ?? executableFile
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
    const resources = options.workspaceResourceService
    this.snapshotResolver = new ChipViewerSnapshotResolver({
      resolveStepInfo: (step, workspacePath) =>
        workspacePath && resources.resolveStepInfoForWorkspace
          ? resources.resolveStepInfoForWorkspace({ id: 'layout', step }, workspacePath)
          : resources.resolveStepInfo({ id: 'layout', step }),
      fileExists: this.fileExists,
      readTextFile: this.readTextFile,
      realPath: this.realPath,
    })
    this.onWorkspaceRevisionChanged = options.onWorkspaceRevisionChanged
    this.nativeViewers = new ChipViewerSessions({
      createServer: options.createViewerIpcServer,
      isEditActive: (path) => this.isLayoutEditActive(path),
      isSaving: (path) => this.savingProjectPaths.has(path),
      onState: (event) => this.onStateChanged?.(event),
      onSelection: (event) => this.onSelectionChanged?.(event),
      onResumeFlow: (event) => {
        if (
          !this.disposed &&
          !this.nativeViewers.isRunning(event.workspacePath) &&
          !this.isLayoutEditActive(event.workspacePath)
        )
          this.onResumeFlow?.(event)
      },
      prepareEditReload: async (directory) => {
        const edit = this.layoutEditContexts.get(directory)
        if (!edit) throw new Error('The edit session has closed.')
        if (!wireStep(edit.step)) return
        return prepareRouteReload(edit, () =>
          this.layoutEditRuntime?.workspaceSession?.(edit.workspaceHandle),
        )
      },
      resolveSnapshot: async (path, step, fixedScope) => {
        const inputs = await this.snapshotResolver.resolveEccdb(path, step, fixedScope)
        if (inputs.eccdbDomains)
          throw new Error('Reopen Chip Viewer for a multi-file ECCDB snapshot.')
        return {
          paths: snapshotPaths(inputs),
          result: {
            spawned: false,
            geometryManifestPath: inputs.eccdbPath,
            workspaceStepDirectory: inputs.workspaceStepDirectory,
          },
        }
      },
      launch: (request, mode, fixedScope) =>
        this.openOnce(request.step, request.projectPath, mode, request, fixedScope),
    })
  }

  // AutoClosureService has checked the canonical path against its project mapping.
  // Use view-only mode even for routing snapshots and keep the window's active scope.
  openCandidateLayout(projectPath: string, step: string) {
    if (this.disposed) throw Error('Chip Viewer is shutting down.')
    return this.nativeViewers.run(projectPath, () =>
      this.nativeViewers.open({ projectPath, step, mode: 'view' }, 'view', true),
    )
  }

  onStateChanged?: (event: ChipViewerStateEvent) => void
  onSelectionChanged?: (event: ChipViewerSelectionEvent) => void
  onResumeFlow?: (event: ChipViewerResumeFlowEvent) => void

  focusTarget(request: ChipViewerFocusTargetRequest): Promise<void> {
    const workspacePath = resolve(request.workspacePath)
    return this.nativeViewers.run(workspacePath, () =>
      this.nativeViewers.focusTarget({ ...request, workspacePath }),
    )
  }

  setTheme(theme: ChipViewerTheme): Promise<void> {
    return this.nativeViewers.processes.setTheme(theme)
  }

  isLayoutEditActive(workspacePath: string): boolean {
    const root = resolve(workspacePath)
    return (
      this.savingProjectPaths.has(root) ||
      [...this.openingViewers].some(
        ([key, entry]) => entry.mode === 'edit' && key.startsWith(root + '\u0000'),
      ) ||
      this.nativeViewers.processes.blocksRun(root)
    )
  }

  async beginWorkspaceRun(
    request: ChipViewerNotifyUpdatingRequest,
    guard: () => void,
  ): Promise<() => Promise<void>> {
    const root = await this.realPath(resolve(request.workspacePath))
    return this.nativeViewers.beginRun({ ...request, workspacePath: root }, () => {
      guard()
      if (this.isLayoutEditActive(root) || this.nativeViewers.isRunning(root))
        throw Object.assign(new Error('Workspace is editing or running.'), {
          code: 'WORKSPACE_MUTATION_BUSY',
        })
    })
  }

  async open(request: ChipViewerOpenRequest): Promise<ChipViewerOpenResult> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const projectPath = resolve(request.projectPath)
    const mode = normalizeChipViewerMode(request.mode)
    if (mode === 'edit' && this.nativeViewers.isRunning(projectPath)) {
      throw Object.assign(new Error('Workspace is running.'), {
        code: 'WORKSPACE_MUTATION_BUSY',
      })
    }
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
      if (opening.theme !== request.theme)
        return opening.promise.then(() => this.open(request))
      return opening.promise
    }

    const editDomain = mode === 'edit' ? resolveChipViewerEditDomain(step, mode) : 'none'
    const promise =
      mode === 'replay'
        ? this.openOnce(step, projectPath, mode, request)
        : this.nativeViewers.run(projectPath, () =>
            this.nativeViewers.open({ ...request, projectPath, editDomain }, mode),
          )
    this.openingViewers.set(key, { mode, theme: request.theme, promise })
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
    fixedScope = false,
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
      const release = () => {
        if (this.replayLoadingSessions.get(key) !== session) return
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
    const snapshotInputs = await this.snapshotResolver.resolveEccdb(
      projectPath,
      step,
      fixedScope,
    )
    const { geometryCompanion } = snapshotInputs
    const { viewerPath, env } = await this.prepareViewer()

    const viewerManifestPath = snapshotInputs.eccdbPath
    const sessionId = randomUUID()
    const visualRoot = join(snapshotInputs.workspaceStepDirectory, '.chip-viewer')
    const sessionRoot = join(visualRoot, 'visual-ipc', sessionId)
    const visualSession: ViewerSession = {
      projectPath,
      sessionId,
      commandDir: join(sessionRoot, 'commands'),
      resultDir: join(sessionRoot, 'results'),
      captureDir: join(visualRoot, 'captures', sessionId),
      nextSeq: 1,
      closed: new AbortController(),
    }
    const visualDirectories = [
      visualSession.commandDir,
      visualSession.resultDir,
      visualSession.captureDir,
    ]
    for (const directory of visualDirectories) {
      await assertContainedPath(
        projectPath,
        directory,
        this.realPath,
        'Chip Viewer visual IPC',
      )
    }
    await Promise.all(
      visualDirectories.map((directory) => this.ensureDirectory(directory)),
    )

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
      if (wireStep(step)) {
        if (
          snapshotInputs.eccdbDomains ||
          viewerManifestPath !==
            join(snapshotInputs.workspaceStepDirectory, 'output', 'design.edb')
        ) {
          throw new Error('Route editing requires a self-contained output/design.edb')
        }
        layoutEdit.sourceSha256 = await snapshotDigest(viewerManifestPath)
      } else {
        const saved = await this.prepareNativeMacroOrigins(
          viewerSnapshotInputs,
          layoutEdit,
        )
        if ('path' in saved) macroStagingPath = saved.path
        else macroStagingWarning = saved.warning
      }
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
      viewerArgs.push(
        '--edit-command-dir',
        viewerSnapshotInputs.editCommandDirectory,
        '--edit-result-dir',
        viewerSnapshotInputs.editResultDirectory,
      )
      if (macroStagingPath) {
        viewerArgs.push('--macro-staging-file', macroStagingPath)
      }
    }

    viewerArgs.push(
      '--ipc-command-dir',
      visualSession.commandDir,
      '--ipc-result-dir',
      visualSession.resultDir,
      '--capture-dir',
      visualSession.captureDir,
    )
    const result: ChipViewerOpenResult = {
      ipcSessionId: sessionId,
      captureDirectory: visualSession.captureDir,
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
    let ipc: Awaited<ReturnType<typeof this.nativeViewers.processes.start>> | undefined
    const release = (success = false) => {
      void this.releaseVisualSession(visualSession)
      if (editCommandDirectory) this.stopEditCommandBridge(editCommandDirectory)
      ipc?.release(success)
    }
    try {
      ipc = await this.nativeViewers.processes.start(
        request,
        mode,
        result,
        Boolean(snapshotInputs.eccdbDomains),
      )
      await this.launchViewer(
        viewerPath,
        env,
        [...viewerArgs, ...ipc.args],
        {
          snapshotPath: viewerManifestPath,
          workspaceStepDirectory: snapshotInputs.workspaceStepDirectory,
          viewStep: defView
            ? undefined
            : mode === 'edit'
              ? (wireStep(step) ?? step)
              : step,
          ipcToken: ipc.token,
        },
        release,
      )
      if (this.disposed) throw new Error('Chip Viewer is shutting down.')
      visualSession.closed.signal.throwIfAborted()
      this.visualIpcSessions.set(sessionId, visualSession)
      return result
    } catch (error) {
      await this.releaseVisualSession(visualSession)
      release()
      throw error
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const directory of this.layoutEditContexts.keys())
      this.stopEditCommandBridge(directory)
    await Promise.allSettled([
      ...[...this.visualIpcSessions.values()].map((session) =>
        this.releaseVisualSession(session),
      ),
      this.nativeViewers.dispose(),
      ...[...this.replayLoadingSessions.values()].map((session) =>
        this.stopLoadingReplay(session),
      ),
    ])
  }

  async setOverlay(
    request: ChipViewerSetOverlayRequest,
  ): Promise<ChipViewerSetOverlayResult> {
    const session = this.requireVisualSession(request)
    const data = await sendVisualCommand(this.visualIpcIo(), session, {
      cmd: 'set_overlay',
      kind: request.kind,
      layer: request.layer,
      focus_peak: request.focusPeak ?? false,
    })
    return readOverlayResult(data, request.kind)
  }

  async visualFocusTarget(
    request: ChipViewerVisualFocusTargetRequest,
  ): Promise<ChipViewerVisualFocusTargetResult> {
    const session = this.requireVisualSession(request)
    const data = await sendVisualCommand(this.visualIpcIo(), session, {
      cmd: 'focus_target',
      kind: request.kind,
      target: request.target,
      zoom_padding: request.zoomPadding,
    })
    return readFocusResult(data, request.kind)
  }

  async captureViewport(
    request: ChipViewerCaptureViewportRequest,
  ): Promise<ChipViewerCaptureViewportResult> {
    const session = this.requireVisualSession(request)
    for (const dimension of [request.width, request.height]) {
      if (dimension !== undefined && !isCaptureDimension(dimension)) {
        throw new Error(
          'Chip Viewer capture dimensions must be integers between 64 and 8192.',
        )
      }
    }
    await assertContainedPath(
      resolve(request.projectPath),
      session.captureDir,
      this.realPath,
      'Chip Viewer capture',
    )
    const outputPath = await resolveCapturePath(
      session.captureDir,
      request.outputPath,
      (path) =>
        assertContainedPath(
          session.captureDir,
          path,
          this.realPath,
          'Chip Viewer capture',
        ),
    )
    const data = await sendVisualCommand(this.visualIpcIo(), session, {
      cmd: 'capture_viewport',
      output_path: outputPath,
      width: request.width,
      height: request.height,
      canvas_only: request.canvasOnly,
    })
    return readCaptureResult(data)
  }

  private visualIpcIo() {
    return {
      readTextFile: this.readTextFile,
      renameFile: this.renameFile,
      watchDirectory: this.watchDirectory,
      writeTextFile: this.writeTextFile,
    }
  }

  private requireVisualSession(request: ChipViewerTargetRef): VisualIpcSession {
    // Copilot requests view mode even when the user has only the editor open.
    // Prefer a matching read-only viewer when both windows are available.
    const { projectPath, step, mode } = request
    const path = resolve(projectPath)
    const viewer =
      this.nativeViewers.processes.find(path, mode ?? 'view', step) ??
      (mode !== 'edit'
        ? this.nativeViewers.processes.find(path, 'edit', step)
        : undefined)
    const id = viewer?.result.ipcSessionId
    const session =
      id && !viewer.switchingStep && viewer.status !== 'disconnected'
        ? this.visualIpcSessions.get(id)
        : undefined
    if (!session)
      throw new ChipViewerVisualIpcError('VIEWER_NOT_OPEN', 'Chip Viewer is not open.')
    return session
  }

  private async releaseVisualSession(session: ViewerSession): Promise<void> {
    if (session.closed.signal.aborted) return
    this.visualIpcSessions.delete(session.sessionId)
    session.closed.abort(
      new ChipViewerVisualIpcError(
        'VIEWER_EXITED',
        'Chip Viewer closed before replying.',
      ),
    )
    const root = dirname(session.commandDir)
    try {
      await assertContainedPath(
        session.projectPath,
        root,
        this.realPath,
        'Chip Viewer visual IPC',
      )
      await rm(root, { recursive: true, force: true })
    } catch (error) {
      electronLogger.warn('[chip-viewer] Failed to clean up visual IPC', error)
    }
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
        Boolean(loading) ||
        (request.mode !== 'replay' &&
          this.nativeViewers.processes.hasProcess(workspacePath, request.step)),
      ...(saving ? { saving: true } : {}),
      ...(replayLoading ? { replayLoading } : {}),
    }
  }

  isWorkspaceMutationBusy(workspaceHandle: string): boolean {
    return (this.savingWorkspaceHandles.get(workspaceHandle) ?? 0) > 0
  }

  private viewerKey(projectPath: string, step: string): string {
    return `${resolve(projectPath)}\u0000${step.trim()}`
  }

  private async launchViewer(
    viewerPath: string,
    env: NodeJS.ProcessEnv,
    viewerArgs: string[],
    snapshotInputs: {
      snapshotPath: string
      workspaceStepDirectory: string
      viewStep?: string
      ipcToken?: string
    },
    onExit?: (success: boolean) => void,
    replay?: ReplayViewerSession,
  ): Promise<void> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const viewerEnv = createChipViewerProcessEnv(env)
    if (snapshotInputs.ipcToken)
      viewerEnv.ECOS_CHIP_VIEWER_IPC_TOKEN = snapshotInputs.ipcToken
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
      const startup = this.waitForViewerStartup(child, onExit)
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
          `Chip viewer failed to launch: ${detail}`,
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
      const handle = await open(logPath, 'r')
      try {
        const { size } = await handle.stat()
        const length = Math.min(size, STDERR_TAIL_BYTES)
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, size - length)
        return buffer.toString('utf8', 0, bytesRead).split('\n').slice(-50).join('\n')
      } finally {
        await handle.close()
      }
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
    onViewerExit?: (success: boolean) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let startupResolved = false
      const onExit = (code: number | null, signal: string | null) => {
        clearTimeout(timer)
        if (startupResolved) {
          onViewerExit?.(code === 0 && signal === null)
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
      const timer = setTimeout(
        () => {
          startupResolved = true
          resolve()
        },
        Math.max(0, this.viewerStartupCheckMs),
      )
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
    if (!isMacroPlacementStep(step) && !wireStep(step)) {
      throw new Error(
        'Layout editing requires macro placement, post_floorplan, routing or filler',
      )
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

  async readMacroGeometry(projectPath: string, step: string) {
    const snapshot = await this.snapshotResolver.findEccdb(projectPath, step, true)
    if (snapshot) {
      const { viewerPath, env } = await this.prepareViewer()
      const { stdout } = await this.execFile(
        viewerPath,
        ['--eccdb', snapshot.eccdbPath, '--dump-macro-geometry'],
        createChipViewerProcessEnv(env),
        MACRO_GEOMETRY_TIMEOUT_MS,
      )
      return parseMacroGeometry(stdout)
    }

    const inputs = await this.snapshotResolver.resolveSaved(
      projectPath,
      step,
      'view',
      true,
    )
    const values = parseGeometryManifestText(await this.readTextFile(inputs.manifestPath))
    const sidecar = (key: string) => {
      const value = values.get(key)
      if (!value) throw Error('Missing geometry sidecar: ' + key)
      return resolveManifestPath(inputs.manifestPath, value, this.realPath)
    }
    const defComponents = await readDefComponents(inputs.defPath, readFile)
    const scale = defComponents.dbuPerMicron
    if (!scale || scale <= 0 || !defComponents.dieArea)
      throw Error('Missing DEF scale or die bounds')
    const staging = buildMacroStagingManifest({
      defComponents,
      mastersText: await this.readTextFile(await sidecar('masters')),
    })
    const { lx, ly, hx, hy } = defComponents.dieArea
    const components = new Map(defComponents.components.map((c) => [c.name, c]))
    const inventory = staging.macros.map((m) => {
      const c = components.get(m.name)!
      return {
        instance: m.name,
        orientation: m.orient,
        width: m.widthDbu / scale,
        height: m.heightDbu / scale,
        x: c.x / scale,
        y: c.y / scale,
        placed: c.placed,
      }
    })
    return {
      inventory,
      dbuPerMicron: scale,
      dieArea: { lx: lx / scale, ly: ly / scale, hx: hx / scale, hy: hy / scale },
      coreArea: await readCoreBounds(
        await sidecar('shapes'),
        await sidecar('owners'),
        scale,
      ),
    }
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
        void this.handleEditCommandFile(snapshotInputs, fileName).catch((error) => {
          console.warn('Chip Viewer edit file could not be processed', error)
        })
      },
    )
    watcher.on?.('error', (error) => {
      electronLogger.warn('[chip-viewer] Edit command watcher failed', error)
    })
    this.editBridgeWatchers.set(snapshotInputs.editCommandDirectory, watcher)
  }

  private stopEditCommandBridge(editCommandDirectory: string): void {
    this.editBridgeWatchers.get(editCommandDirectory)?.close()
    this.editBridgeWatchers.delete(editCommandDirectory)
    const context = this.layoutEditContexts.get(editCommandDirectory)
    this.layoutEditContexts.delete(editCommandDirectory)
    if (
      context?.sourceSha256 &&
      !this.savingWorkspaceHandles.has(context.workspaceHandle)
    ) {
      // The viewer may have exited between staging and writing its control file.
      void this.cleanRouteStaging(editCommandDirectory, context).catch(() => undefined)
    }
    for (const commandPath of this.processedEditCommands) {
      if (dirname(commandPath) === editCommandDirectory) {
        this.processedEditCommands.delete(commandPath)
      }
    }
  }

  private async cleanRouteStaging(
    directory: string,
    context: LayoutEditContext,
  ): Promise<void> {
    await assertContainedPath(
      context.projectPath,
      directory,
      this.realPath,
      'Route staging',
    )
    if ((await this.realPath(directory)) !== directory) return
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (this.layoutEditContexts.has(directory)) return
      const partial =
        file.isDirectory() && /^routes-\d+\.edb\.partial-\d+-\d+$/.test(file.name)
      if (partial || (file.isFile() && /^routes-\d+\.edb$/.test(file.name))) {
        await rm(join(directory, file.name), { force: true, recursive: partial })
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
    // Serialize file publications with the editor freeze. A command observed
    // during a run must still be rejected if it waits behind the final reload.
    const duringRun = this.nativeViewers.isRunning(layoutEdit.projectPath)
    await this.nativeViewers.run(layoutEdit.projectPath, async () => {
      await this.handleSessionControlCommand(
        commandPath,
        temporaryResultPath,
        progressPath,
        layoutEdit,
        controlMatch[1] as NativeSessionControlCommand['action'],
        snapshotInputs,
        duringRun,
      )
      await this.ensureDirectory(dirname(temporaryResultPath))
      await this.renameFile(temporaryResultPath, resultPath)
    })
  }

  private async handleSessionControlCommand(
    commandPath: string,
    resultPath: string,
    progressPath: string,
    layoutEdit: LayoutEditContext,
    expectedAction: NativeSessionControlCommand['action'],
    snapshotInputs: SnapshotInputs,
    duringRun: boolean,
  ): Promise<void> {
    let command: NativeSessionControlCommand | undefined
    let saving = false
    try {
      command = parseNativeSessionControlCommand(await this.readTextFile(commandPath))
      if (command.action !== expectedAction) {
        throw new Error('session control action does not match its file name')
      }
      if (!this.layoutEditRuntime) {
        throw new Error('ECC layout edit runtime is not configured')
      }
      const routeStep = wireStep(layoutEdit.step)
      if (
        command.command_id < 0 ||
        basename(commandPath) !== `control-${command.action}-${command.command_id}.json`
      ) {
        throw new Error('Session command ID does not match its file name')
      }
      if (
        (command.action === 'save' &&
          Boolean(routeStep) !== Boolean(command.nativeRoutes)) ||
        (command.action === 'sync' && routeStep)
      ) {
        throw new Error('Edit command does not match this layout domain')
      }
      if (this.layoutEditContexts.get(snapshotInputs.editCommandDirectory) !== layoutEdit)
        throw new Error('The edit session has closed.')
      if (
        this.nativeViewers.processes.blocksPublication(
          layoutEdit.projectPath,
          snapshotInputs.editCommandDirectory,
        )
      )
        throw new Error('The snapshot has expired. Reopen Chip Viewer.')
      if (duringRun || this.nativeViewers.isRunning(layoutEdit.projectPath))
        throw new Error('Cannot change a layout while the workspace is running.')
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
        this.savingWorkspaceHandles.set(
          layoutEdit.workspaceHandle,
          (this.savingWorkspaceHandles.get(layoutEdit.workspaceHandle) ?? 0) + 1,
        )
        const projectPath = resolve(layoutEdit.projectPath)
        this.savingProjectPaths.set(
          projectPath,
          (this.savingProjectPaths.get(projectPath) ?? 0) + 1,
        )
        saving = true
        this.nativeViewers.processes.savingChanged(projectPath, layoutEdit.step)
        if (routeStep) {
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Publishing ECCDB route snapshot',
            percent: 25,
            phase: 'saving',
          })
          const staged = join(
            snapshotInputs.editCommandDirectory,
            `routes-${command.command_id}.edb`,
          )
          await assertContainedPath(
            layoutEdit.projectPath,
            staged,
            this.realPath,
            'Staged route snapshot',
          )
          try {
            if (
              !this.layoutEditRuntime.publishRouteSnapshot ||
              !layoutEdit.sourceSha256
            ) {
              throw new Error('ECC route publication is unavailable')
            }
            const receipt = await this.layoutEditRuntime.publishRouteSnapshot({
              step: routeStep,
              bridgeId: layoutEdit.bridgeId,
              commandId: command.command_id,
              sourceSha256: layoutEdit.sourceSha256,
              stagedSha256: await snapshotDigest(staged, true),
              expectedWorkspaceRevision: layoutEdit.workspaceRevision,
              workspaceHandle: layoutEdit.workspaceHandle,
            })
            layoutEdit.workspaceRevision = receipt.workspaceRevision
            layoutEdit.sourceSha256 = receipt.sha256
            this.notifyWorkspaceRevisionChanged(layoutEdit)
            message = 'ECCDB route edits saved'
          } finally {
            await rm(staged, { force: true }).catch(() => undefined)
          }
        } else {
          const { nativePlacements: placements, nativeDbuPerMicron: dbuPerMicron } =
            command
          if (!placements || dbuPerMicron === undefined) {
            throw new Error('Save requires native placements and a DBU scale')
          }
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
            throw new Error(
              'Save these placements from the synchronized workspace layout.',
            )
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
        }
      } else {
        await this.writeSessionActionProgress(progressPath, command, {
          message: 'Discarding in-memory layout edits',
          percent: 25,
          phase: 'discarding',
        })
        message = routeStep
          ? 'Local route edits discarded'
          : 'local macro placement edits discarded'
        await this.writeSessionActionProgress(progressPath, command, {
          message: routeStep
            ? 'Restored the last committed routes'
            : 'Restored the last committed macro placements',
          percent: 90,
          phase: 'published',
        })
      }

      await this.writeTextFile(
        resultPath,
        `${JSON.stringify(
          {
            accepted: true,
            action: command.action,
            command_id: command.command_id,
            geometry_manifest_path: geometryManifestPath,
            message,
          },
          null,
          2,
        )}\n`,
      )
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
        this.nativeViewers.processes.savingChanged(projectPath, layoutEdit.step)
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
    const input = await this.snapshotResolver.resolveEccdb(
      layoutEdit.projectPath,
      layoutEdit.step,
      true,
    )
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
          companion_path: input.geometryCompanion,
          saved_origins_path: savedOriginsPath,
        },
        message: 'Published layout is ready to load',
      })}\n`,
    )
    layoutEdit.workspaceSyncOffers ??= new Map()
    layoutEdit.workspaceSyncOffers.set(command.command_id, { revision, savedOriginsPath })
  }

  private async writeSessionActionProgress(
    progressPath: string,
    command: NativeSessionControlCommand,
    progress: {
      message: string
      percent: number
      phase: 'saving' | 'discarding' | 'published' | 'reloading_geometry' | 'failed'
    },
  ): Promise<void> {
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
  ): Promise<void> {
    let commandId = 0
    try {
      commandId = parseNativeSessionControlCommand(
        await this.readTextFile(commandPath),
      ).command_id
    } catch {
      // Preserve a machine-readable rejection even if the command is malformed.
    }
    await this.writeTextFile(
      resultPath,
      `${JSON.stringify(
        {
          accepted: false,
          action,
          command_id: commandId,
          message: error instanceof Error ? error.message : String(error),
        },
        null,
        2,
      )}\n`,
    )
  }

  private async prepareViewer() {
    const env = await this.envProvider()
    return { viewerPath: this.resolveViewerBinary(env), env }
  }

  private resolveViewerBinary(env: NodeJS.ProcessEnv): string {
    const command = 'chip-viewer-native'
    if (!this.isPackaged) {
      const repoRoot = this.findRepoRoot()
      const name = executableName(command, this.platform)
      const candidates = [
        env.ECOS_CHIP_VIEWER_BIN?.trim(),
        env.CARGO_TARGET_DIR && resolve(this.cwd, env.CARGO_TARGET_DIR, 'release', name),
        repoRoot && join(repoRoot, 'ecos/chip-viewer/target/release', name),
        this.resourcesPath && join(this.resourcesPath, 'binaries', name),
        ...(!repoRoot
          ? (env.PATH ?? '')
              .split(this.platform === 'win32' ? ';' : ':')
              .filter(Boolean)
              .map((directory) => join(directory, name))
          : []),
      ]
      for (const path of candidates) {
        if (path && this.isExecutable(path)) return path
      }
      throw new Error(
        'No executable Chip Viewer found. Set ECOS_CHIP_VIEWER_BIN. ' + BUILD_HINT,
      )
    }
    const candidates: string[] = []
    if (env.ECOS_CHIP_VIEWER_BIN?.trim()) candidates.push(env.ECOS_CHIP_VIEWER_BIN)
    if (this.resourcesPath) {
      candidates.push(
        join(this.resourcesPath, 'binaries', executableName(command, this.platform)),
      )
    }
    const packaged = candidates.find((path) => this.fileExists(path))
    if (packaged) return packaged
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
}
