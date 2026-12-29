import { resolveChipViewerEditDomain } from './chipViewer/chipViewerEditDomain'
import {
  handleWireControl,
  parseNativeSessionControlCommand,
  type NativeSessionControlCommand,
  type WireEditRuntime,
} from './chipViewer/chipViewerWireEdits'
import { eccFlowStepKey } from '@ecos-studio/shared'
import type { ViewerEditHandler } from './chipViewer/chipViewerProcessRegistry'
import { readCoreBounds } from './macroCoreBounds'
import {
  execFile as execFileCallback,
  spawn as spawnProcessCallback,
} from 'node:child_process'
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
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  type ChipViewerFocusTargetRequest,
  type ChipViewerNotifyUpdatingRequest,
  type ChipViewerOpenRequest,
  type ChipViewerReloadSnapshotRequest,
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
  type EccMacroLayoutEditApplyRequest,
  type EccMacroLayoutEditApplyResult,
  type EccLayoutEditBeginRequest,
  type EccLayoutEditBeginResult,
  type EccLayoutEditDiscardRequest,
  type EccLayoutEditDiscardResult,
  type EccLayoutEditSaveRequest,
  type EccLayoutEditSaveResult,
  type EccWorkspaceStepConfigurationUpdateRequest,
  type EccWorkspaceOpenResult,
  type EccWorkspaceUpdateResult,
  type WorkspaceOverviewCore,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import {
  buildMacroStagingManifest,
  readDefComponents,
  type DefComponents,
  type MacroStagingManifest,
  type ReadBinaryFile,
  serializeMacroStagingManifest,
} from './chipViewerMacroStaging'
import { parseMacroLocationTcl } from './chipViewerMacroLocationTcl'
import { buildReplayCatalog } from './replayService'
import { ReplayLoadingSession } from './replayLoadingSession'
import {
  assertContainedPath,
  parseGeometryManifestText,
  resolveManifestPath,
} from './chipViewer/chipViewerManifest'
import {
  ChipViewerSnapshotResolver,
  isDefViewStep,
  snapshotPaths,
  type SnapshotInputs,
} from './chipViewer/chipViewerSnapshotInputs'
import {
  findLatestMaterializableStep,
  materializeArgs,
  WorkspaceMaterializations,
} from './chipViewer/chipViewerMaterialize'
import { electronLogger } from './logger'
import { ChipViewerSessions } from './chipViewer/chipViewerSessions'
import type { ViewerServerFactory } from './chipViewer/chipViewerProcessRegistry'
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

const BUILD_HINT =
  'Run cd ecos/chip-viewer && cargo build --release -p chip-viewer-native from the repository root.'
const VIEWER_STARTUP_HEALTH_CHECK_MS = 800
/** R-notation orientations accepted by the ECC place_instance operation. */
const R_ORIENTATIONS = new Set(['R0', 'R90', 'R180', 'R270', 'MX', 'MY', 'MX90', 'MY90'])
/** Placement status vocabulary accepted by the ECC place_instance operation. */
const PLACEMENT_STATUSES = new Set(['preserve', 'placed', 'fixed', 'unplaced'])
function executableFile(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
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

interface LayoutImageRuntime {
  eccPath: string
  env: NodeJS.ProcessEnv
}

interface LayoutEditRuntime extends WireEditRuntime {
  importMacroPlacements?(request: {
    commandId: string
    expectedWorkspaceRevision: number
    tcl: string
    workspaceHandle: string
  }): Promise<EccWorkspaceUpdateResult>
  openWorkspace(request: { directory: string }): Promise<EccWorkspaceOpenResult>
  workspaceSession?(
    workspaceHandle: string,
  ): EccWorkspaceOpenResult | Promise<EccWorkspaceOpenResult>
  layoutEditApply?(
    request: EccMacroLayoutEditApplyRequest,
  ): Promise<EccMacroLayoutEditApplyResult>
  layoutEditBegin?(request: EccLayoutEditBeginRequest): Promise<EccLayoutEditBeginResult>
  layoutEditDiscard?(
    request: EccLayoutEditDiscardRequest,
  ): Promise<EccLayoutEditDiscardResult>
  layoutEditSave?(request: EccLayoutEditSaveRequest): Promise<EccLayoutEditSaveResult>
  updateWorkspaceStepConfiguration?(
    request: EccWorkspaceStepConfigurationUpdateRequest,
  ): Promise<EccWorkspaceUpdateResult>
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
  canonicalWorkspace: string
  editCommandDirectory?: string
  dirty: boolean
  editSessionId: string
  geometryManifestPath: string
  dbuPerMicron: number | null
  initialPlacements: Map<string, LocalMacroPlacement>
  placements: Map<string, LocalMacroPlacement>
  projectPath: string
  sourceShapeVersions: Map<number, number>
  /** Monotonic revision for uncommitted local staging commands in this session. */
  stagingRevision: number
  step: string
  workspaceHandle: string
  workspaceRevision: number
  legacyRpc?: boolean
  macroPlacement?: boolean
  revision?: number
}

/** Adopted by the IPC layer to republish a layout-edit revision bump. */
export interface ChipViewerWorkspaceRevisionNotification {
  source?: 'layout.edit.save' | 'copilot.macro.apply'
  projectPath: string
  workspaceHandle: string
  workspaceRevision: number
}

interface NativeGeometryEditCommand {
  command_id: number
  expected_version: number
  instance_name?: string
  op: string
  /** R-notation orientation; empty when the viewer wants to preserve it. */
  orient?: string
  placement_status?: string
  requested_bbox: {
    hx: number
    hy: number
    lx: number
    ly: number
  }
  shape_id: number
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
  readBinaryFile?: ReadBinaryFile
  readTextFile?: ReadTextFile
  realPath?: (path: string) => Promise<string>
  renameFile?: RenameFile
  resolveEccExecutable?: () => string | null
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

type ChipViewerMode = NonNullable<ChipViewerOpenRequest['mode']>

type MacroStagingResult = { path: string } | { warning: string }

interface ViewerLogPaths {
  stderr: string
  stdout: string
}

interface ViewerLaunchContext {
  args: string[]
  manifestPath: string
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

function packagedRuntimePayloadPaths(
  binaryDir: string,
  platform: NodeJS.Platform,
): string[] {
  if (platform !== 'linux') {
    return []
  }
  const eccToolsPackageDir = join(binaryDir, '_internal', 'ecc_tools_bin')
  return [eccToolsPackageDir, join(eccToolsPackageDir, 'lib')]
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

function requireShapeVersion(value: unknown, field: string): number {
  const version = requireInteger(value, field)
  if (version < 0 || version > 0xffff_ffff) {
    throw new Error(
      `invalid native edit command field: ${field} must be an unsigned 32-bit integer`,
    )
  }
  return version
}

function parseNativeGeometryEditCommand(raw: string): NativeGeometryEditCommand {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('native edit command is not valid JSON')
  }
  if (!isRecord(parsed) || !isRecord(parsed.requested_bbox)) {
    throw new Error('native edit command is missing requested_bbox')
  }
  const instanceName = parsed.instance_name
  if (instanceName !== undefined && typeof instanceName !== 'string') {
    throw new Error('native edit command instance_name must be a string')
  }
  if (typeof parsed.op !== 'string') {
    throw new Error('native edit command is missing op')
  }
  const orient = parsed.orient
  if (orient !== undefined && typeof orient !== 'string') {
    throw new Error('native edit command orient must be a string')
  }
  if (orient !== undefined && orient !== '' && !R_ORIENTATIONS.has(orient)) {
    throw new Error(`native edit command orient is not an R-notation value: ${orient}`)
  }
  const placementStatus = parsed.placement_status
  if (placementStatus !== undefined && typeof placementStatus !== 'string') {
    throw new Error('native edit command placement_status must be a string')
  }
  if (
    placementStatus !== undefined &&
    placementStatus !== '' &&
    !PLACEMENT_STATUSES.has(placementStatus)
  ) {
    throw new Error(`native edit command placement_status is invalid: ${placementStatus}`)
  }
  return {
    command_id: requireInteger(parsed.command_id, 'command_id'),
    expected_version: requireShapeVersion(parsed.expected_version, 'expected_version'),
    ...(instanceName?.trim() ? { instance_name: instanceName.trim() } : {}),
    ...(orient ? { orient } : {}),
    ...(placementStatus ? { placement_status: placementStatus } : {}),
    op: parsed.op,
    requested_bbox: {
      hx: requireInteger(parsed.requested_bbox.hx, 'requested_bbox.hx'),
      hy: requireInteger(parsed.requested_bbox.hy, 'requested_bbox.hy'),
      lx: requireInteger(parsed.requested_bbox.lx, 'requested_bbox.lx'),
      ly: requireInteger(parsed.requested_bbox.ly, 'requested_bbox.ly'),
    },
    shape_id: requireInteger(parsed.shape_id, 'shape_id'),
  }
}

function cloneMacroPlacements(
  placements: ReadonlyMap<string, LocalMacroPlacement>,
): Map<string, LocalMacroPlacement> {
  return new Map([...placements].map(([name, placement]) => [name, { ...placement }]))
}

function serializeMacroLocationTcl(layoutEdit: LayoutEditContext): string {
  const dbuPerMicron = layoutEdit.dbuPerMicron
  if (
    typeof dbuPerMicron !== 'number' ||
    !Number.isFinite(dbuPerMicron) ||
    dbuPerMicron <= 0
  ) {
    throw new Error('macro placement DEF does not declare a valid DBU-per-micron scale')
  }
  if (layoutEdit.placements.size === 0) {
    throw new Error('macro placement inventory is empty')
  }
  const unplaced = [...layoutEdit.placements]
    .filter(([, placement]) => !placement.placed)
    .map(([name]) => name)
  if (unplaced.length > 0) {
    throw new Error(
      `all hard macros must be placed before saving: ${unplaced.join(', ')}`,
    )
  }
  const lines = ['# Generated by ECOS Studio']
  for (const [name, placement] of [...layoutEdit.placements].sort(([left], [right]) =>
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

function geometryDeltaShapeVersion(
  geometryDelta: Record<string, unknown>,
  shapeId: number,
  expectedVersion: number,
): number {
  const events = geometryDelta.events
  if (!Array.isArray(events)) return expectedVersion
  const matchingEvent = events.find(
    (event) =>
      isRecord(event) &&
      event.shapeId === shapeId &&
      typeof event.newVersion === 'number' &&
      Number.isSafeInteger(event.newVersion),
  )
  return isRecord(matchingEvent) && typeof matchingEvent.newVersion === 'number'
    ? matchingEvent.newVersion
    : expectedVersion
}

function geometryDeltaMessage(geometryDelta: Record<string, unknown>): string {
  const updated = geometryDelta.updatedShapeCount
  const inserted = geometryDelta.insertedShapeCount
  const deleted = geometryDelta.deletedShapeCount
  return [updated, inserted, deleted].every(
    (value) => typeof value === 'number' && Number.isSafeInteger(value),
  )
    ? `geometry updated: ${updated} updated, ${inserted} inserted, ${deleted} deleted`
    : 'geometry updated'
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
    `Manifest: ${context.manifestPath}`,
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
  private readonly readBinaryFile: ReadBinaryFile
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
  private readonly visualIpcSessions = new Map<string, VisualIpcSession>()
  private readonly materializations = new WorkspaceMaterializations()
  private activePrewarm = false
  private disposed = false
  private readonly processedEditCommands = new Set<string>()
  private nextEditBridgeId = 1

  constructor(private readonly options: ChipViewerServiceOptions) {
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
    this.readBinaryFile = options.readBinaryFile ?? readFile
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
      materialize: (workspace, step) => this.materializeStep(workspace, step),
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
        const inputs = await this.resolveSavedSnapshot(path, step, fixedScope)
        return {
          paths: snapshotPaths(inputs),
          result: {
            spawned: false,
            geometryManifestPath: inputs.manifestPath,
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

  private async resolveSavedSnapshot(
    projectPath: string,
    step: string,
    fixedScope = false,
  ) {
    if (this.activePrewarm) {
      const pending = this.materializations.pending(
        await this.realPath(projectPath),
        step,
      )
      if (pending) {
        await pending
        // The active tab may have changed while ECC published the manifest.
        fixedScope = true
      }
    }
    return this.snapshotResolver.resolveSaved(projectPath, step, 'view', fixedScope)
  }

  private materializeStep(canonical: string, step: string): Promise<void> {
    return this.materializations.run(canonical, step, () =>
      this.runMaterialization(canonical, step),
    )
  }

  private async runMaterialization(workspace: string, step: string): Promise<void> {
    const args = await materializeArgs(workspace, step)
    const ecc = this.options.resolveEccExecutable?.()
    if (!ecc) throw new Error('Cannot resolve ECC. Install ECC with Resource Manager.')
    const env = await this.envProvider()
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    if (this.nativeViewers.isRunning(workspace) || this.isLayoutEditActive(workspace))
      throw new Error('Cannot materialize geometry during a flow run or layout edit.')
    const { stdout } = await this.execFile(ecc, args, env)
    // Never use a returned path as authorization; the resolver reopens the published manifest.
    const result: unknown = JSON.parse(stdout)
    if (!Array.isArray(result) || result.length !== 1 || !result[0]?.manifest)
      throw new Error(`Invalid ECC materialization result for ${step}`)
  }

  prewarmLatestMaterializableStep(
    workspaceRoot: string,
    overview: WorkspaceOverviewCore,
  ): void {
    const step = findLatestMaterializableStep(overview)
    if (!step) return
    void this.prewarmStep(workspaceRoot, step).catch((error) => {
      electronLogger.debug('[chip-viewer] background materialization failed', error)
    })
  }

  private prewarmBlocked(workspace: string): boolean {
    return (
      this.disposed ||
      this.nativeViewers.isRunning(workspace) ||
      this.isLayoutEditActive(workspace)
    )
  }

  private async prewarmStep(workspace: string, step: string): Promise<void> {
    if (
      this.activePrewarm ||
      process.env.ECOS_DISABLE_CHIP_VIEWER_PREWARM === '1' ||
      this.options.env?.ECOS_DISABLE_CHIP_VIEWER_PREWARM === '1' ||
      this.prewarmBlocked(workspace) ||
      !this.options.resolveEccExecutable?.()
    )
      return
    this.activePrewarm = true
    try {
      const candidate = await this.snapshotResolver.prewarmCandidate(workspace, step)
      if (!candidate || this.prewarmBlocked(candidate.workspace)) return
      await this.materializeStep(candidate.workspace, candidate.step)
    } finally {
      this.activePrewarm = false
    }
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
    fixedScope = false,
  ): Promise<ChipViewerOpenResult> {
    if (mode === 'replay') {
      const manifestPath = await buildReplayCatalog(projectPath)
      const snapshotInputs: SnapshotInputs = {
        manifestPath,
        workspaceStepDirectory: projectPath,
        defPath: '',
        dbPath: '',
        gdsPath: '',
        imagePath: '',
        editCommandDirectory: '',
        editResultDirectory: '',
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
          [
            '--manifest',
            manifestPath,
            '--mode',
            'replay',
            '--theme',
            request.theme ?? this.nativeViewers.processes.currentTheme,
            '--replay-progress-file',
            progress.path,
          ],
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
    const editDomain = mode === 'view' ? 'none' : resolveChipViewerEditDomain(step, mode)
    const snapshotInputs = await this.resolveSavedSnapshot(projectPath, step, fixedScope)
    const { viewerPath, env, repoRoot } = await this.prepareViewer()

    let handleEdit: ViewerEditHandler | undefined
    const sessionId = randomUUID()
    const visualRoot = join(snapshotInputs.workspaceStepDirectory, '.chip-viewer')
    const sessionRoot = join(visualRoot, 'visual-ipc', sessionId)
    const visualSession: VisualIpcSession = {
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

    let viewerManifestPath = snapshotInputs.manifestPath
    let editCommandDirectory: string | undefined
    let editResultDirectory: string | undefined
    let layoutEdit: LayoutEditContext | undefined
    let macroStagingPath: string | undefined
    let macroStagingWarning: string | undefined
    let viewerSnapshotInputs = snapshotInputs
    if (mode === 'edit') {
      layoutEdit = await this.beginLayoutEdit(
        projectPath,
        step,
        snapshotInputs.manifestPath,
      )
      // Only the legacy placement RPC invokes layout-image directly.
      const eccPath = layoutEdit.legacyRpc ? this.resolveBinary('ecc', env, repoRoot) : ''
      viewerManifestPath = layoutEdit.geometryManifestPath
      viewerSnapshotInputs = {
        ...snapshotInputs,
        editCommandDirectory: join(
          snapshotInputs.editCommandDirectory,
          layoutEdit.editSessionId,
          layoutEdit.bridgeId,
        ),
        editResultDirectory: join(
          snapshotInputs.editResultDirectory,
          layoutEdit.editSessionId,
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
      if (editDomain === 'macro') {
        const staging = await this.prepareMacroStaging(viewerSnapshotInputs, layoutEdit)
        if ('path' in staging) macroStagingPath = staging.path
        else macroStagingWarning = staging.warning
      }
      layoutEdit.editCommandDirectory = editCommandDirectory
      this.startEditCommandBridge({ eccPath, env }, viewerSnapshotInputs, layoutEdit)
      handleEdit = this.editIpcHandler({ eccPath, env }, viewerSnapshotInputs, layoutEdit)
    }

    const viewerArgs = ['--manifest', viewerManifestPath, '--mode', mode]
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
      if (layoutEdit?.dirty) {
        viewerArgs.push('--edit-dirty')
      }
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
    const releaseVisualSession = () => {
      this.closeVisualSession(visualSession)
      this.visualIpcSessions.delete(sessionId)
    }
    const result: ChipViewerOpenResult = {
      ipcSessionId: sessionId,
      captureDirectory: visualSession.captureDir,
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
          ...viewerSnapshotInputs,
          manifestPath: viewerManifestPath,
          viewStep: mode === 'view' && !defView ? step : undefined,
        },
        () => {
          releaseVisualSession()
          ipc?.release()
          if (editCommandDirectory)
            this.releaseLayoutEditBridgeAfterViewerExit(editCommandDirectory)
        },
        undefined,
        ipc,
      )
      if (this.disposed) throw new Error('Chip Viewer is shutting down.')
      visualSession.closed.signal.throwIfAborted()
      this.visualIpcSessions.set(sessionId, visualSession)
    } catch (error) {
      releaseVisualSession()
      ipc?.release()
      if (editCommandDirectory) {
        await this.releaseLayoutEditBridge(editCommandDirectory).catch(() => undefined)
      }
      throw error
    }
    return result
  }

  focusTarget(request: ChipViewerFocusTargetRequest): Promise<void> {
    return this.nativeViewers.run(request.workspacePath, () =>
      this.nativeViewers.focusTarget(request),
    )
  }

  setTheme(theme: ChipViewerTheme): Promise<void> {
    return this.nativeViewers.processes.setTheme(theme)
  }

  notifySnapshotUpdating(request: ChipViewerNotifyUpdatingRequest): Promise<void> {
    return this.nativeViewers.run(request.workspacePath, () =>
      this.nativeViewers.notifySnapshotUpdating(request),
    )
  }

  reloadSnapshot(request: ChipViewerReloadSnapshotRequest): Promise<void> {
    return this.nativeViewers.run(request.workspacePath, () =>
      this.nativeViewers.reloadSnapshot(request),
    )
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const session of this.visualIpcSessions.values())
      this.closeVisualSession(session)
    this.visualIpcSessions.clear()
    await Promise.allSettled([
      this.nativeViewers.dispose(),
      ...[...this.layoutEditContexts.keys()].map((directory) =>
        this.releaseLayoutEditBridge(directory),
      ),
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
    // Studio reuses a process across steps and opens editable steps in edit mode.
    const { projectPath, step, mode } = request
    const actualMode =
      resolveChipViewerEditDomain(step, mode) === 'none' ? (mode ?? 'view') : 'edit'
    const viewer = this.nativeViewers.processes.find(
      resolve(projectPath),
      actualMode,
      step,
    )
    const id = viewer?.launchResult.ipcSessionId
    const session =
      id && !viewer.switchingStep && viewer.status !== 'disconnected'
        ? this.visualIpcSessions.get(id)
        : undefined
    if (!session)
      throw new ChipViewerVisualIpcError('VIEWER_NOT_OPEN', 'Chip Viewer is not open.')
    return session
  }

  private closeVisualSession(session: VisualIpcSession): void {
    session.closed.abort(
      new ChipViewerVisualIpcError(
        'VIEWER_EXITED',
        'Chip Viewer closed before replying.',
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

  async beginWorkspaceRun(
    request: ChipViewerNotifyUpdatingRequest,
    guard: () => void,
  ): Promise<() => Promise<void>> {
    const workspacePath = await this.realPath(resolve(request.workspacePath))
    const finish = await this.nativeViewers.beginRun(
      { ...request, workspacePath },
      () => {
        guard()
        if (this.savingProjectPaths.has(workspacePath)) {
          throw Object.assign(new Error('Chip Viewer is saving layout edits.'), {
            code: 'WORKSPACE_MUTATION_BUSY',
          })
        }
      },
    )
    // beginRun keeps isRunning true through the terminal callback, including this wait.
    await this.materializations.drain(workspacePath)
    return finish
  }

  isLayoutEditActive(workspacePath: string): boolean {
    const root = resolve(workspacePath)
    return (
      this.savingProjectPaths.has(root) ||
      this.nativeViewers.processes.hasDirtyProcess(root) ||
      [...this.layoutEditContexts.values()].some(
        (context) =>
          (context.projectPath === root || context.canonicalWorkspace === root) &&
          context.dirty,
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

  private async launchViewer(
    viewerPath: string,
    env: NodeJS.ProcessEnv,
    viewerArgs: string[],
    snapshotInputs: SnapshotInputs,
    onExit?: () => void,
    replay?: ReplayViewerSession,
    ipc?: { ready: Promise<boolean>; token: string },
  ): Promise<void> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const viewerEnv = createChipViewerProcessEnv(env)
    if (ipc) viewerEnv.ECOS_CHIP_VIEWER_IPC_TOKEN = ipc.token
    if (snapshotInputs.viewStep) viewerEnv.ECOS_CHIP_VIEWER_STEP = snapshotInputs.viewStep
    else delete viewerEnv.ECOS_CHIP_VIEWER_STEP
    if (this.platform === 'linux' && !hasLinuxDisplayEnvironment(viewerEnv)) {
      throw new Error(
        [
          'Chip viewer cannot start because no Linux display environment is available.',
          'Set DISPLAY, WAYLAND_DISPLAY, or WAYLAND_SOCKET before launching ECOS Studio.',
          `Manifest: ${snapshotInputs.manifestPath}`,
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
      manifestPath: snapshotInputs.manifestPath,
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
    const canonicalWorkspace = await this.realPath(projectPath)
    const workspace = await this.layoutEditRuntime.openWorkspace({
      directory: projectPath,
    })
    const legacyBegin = this.layoutEditRuntime.layoutEditBegin
    if (legacyBegin && resolveChipViewerEditDomain(step) === 'macro') {
      const editSession = await legacyBegin({
        step,
        workspaceHandle: workspace.workspaceHandle,
      })
      if (!editSession.geometryManifestPath) {
        throw new Error('ECC layout edit session did not return a geometry manifest')
      }
      if (!Number.isInteger(workspace.workspaceRevision)) {
        throw new Error('ECC layout edit session did not return a Workspace revision')
      }
      return {
        bridgeId: this.bridgeIdFactory(this.nextEditBridgeId++),
        canonicalWorkspace,
        dirty: editSession.dirty,
        editSessionId: editSession.editSessionId,
        geometryManifestPath: editSession.geometryManifestPath,
        dbuPerMicron: null,
        initialPlacements: new Map(),
        placements: new Map(),
        projectPath,
        sourceShapeVersions: new Map(),
        stagingRevision: 0,
        step,
        workspaceHandle: workspace.workspaceHandle,
        workspaceRevision: workspace.workspaceRevision!,
        legacyRpc: true,
        macroPlacement: false,
        revision: editSession.revision,
      }
    }
    if (!Number.isInteger(workspace.workspaceRevision)) {
      throw new Error('ECC Workspace did not return a revision')
    }
    const bridgeId = this.bridgeIdFactory(this.nextEditBridgeId++)
    return {
      bridgeId,
      canonicalWorkspace,
      dirty: false,
      editSessionId: bridgeId,
      geometryManifestPath,
      dbuPerMicron: null,
      initialPlacements: new Map(),
      placements: new Map(),
      projectPath,
      sourceShapeVersions: new Map(),
      stagingRevision: 0,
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
    const inputs = await this.snapshotResolver.resolveSaved(projectPath, step, 'view')
    const values = parseGeometryManifestText(await this.readTextFile(inputs.manifestPath))
    const sidecar = (key: string) => {
      const value = values.get(key)
      if (!value) throw Error('Missing geometry sidecar: ' + key)
      return resolveManifestPath(inputs.manifestPath, value, this.realPath)
    }
    const defComponents = await readDefComponents(inputs.defPath, this.readBinaryFile)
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

  /**
   * Builds the macro staging manifest for a macro-placement edit session and
   * publishes it into the bridge command directory. A staging failure keeps
   * the viewer usable in move-only edit mode while returning the reason to the
   * renderer for an explicit warning.
   */
  private async prepareMacroStaging(
    snapshotInputs: SnapshotInputs,
    layoutEdit: LayoutEditContext,
  ): Promise<MacroStagingResult> {
    try {
      await assertContainedPath(
        layoutEdit.projectPath,
        layoutEdit.geometryManifestPath,
        this.realPath,
        'Geometry manifest',
      )
      const manifestValues = parseGeometryManifestText(
        await this.readTextFile(layoutEdit.geometryManifestPath),
      )
      const mastersKey = manifestValues.get('masters')
      if (!mastersKey) {
        throw new Error('geometry manifest is missing the masters side file')
      }
      const mastersPath = await resolveManifestPath(
        layoutEdit.geometryManifestPath,
        mastersKey,
        this.realPath,
      )
      const defComponents = await readDefComponents(
        snapshotInputs.defPath,
        this.readBinaryFile,
      )
      const macroLocationPath = join(
        layoutEdit.projectPath,
        'config',
        'macro_location.tcl',
      )
      const savedPlacements = this.fileExists(macroLocationPath)
        ? parseMacroLocationTcl(await this.readTextFile(macroLocationPath))
        : []
      const manifest = buildMacroStagingManifest({
        defComponents,
        mastersText: await this.readTextFile(mastersPath),
        savedPlacements,
      })
      const stagingPath = join(snapshotInputs.editCommandDirectory, 'macro-staging.json')
      const temporaryPath = `${stagingPath}.tmp`
      await this.writeTextFile(temporaryPath, serializeMacroStagingManifest(manifest))
      await this.renameFile(temporaryPath, stagingPath)
      this.initializeMacroPlacements(layoutEdit, defComponents, manifest)
      return { path: stagingPath }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`chip viewer macro staging unavailable: ${message}`)
      return {
        warning: `Macro placement data could not be prepared (${message}); the viewer opened in move-only mode.`,
      }
    }
  }

  private initializeMacroPlacements(
    layoutEdit: LayoutEditContext,
    defComponents: DefComponents,
    manifest: MacroStagingManifest,
  ): void {
    const components = new Map(
      defComponents.components.map((component) => [component.name, component]),
    )
    const placements = new Map<string, LocalMacroPlacement>()
    for (const macro of manifest.macros) {
      const component = components.get(macro.name)
      const savedPlacement = macro.savedPlacement
      const placed = Boolean(component?.placed) || savedPlacement !== undefined
      placements.set(macro.name, {
        orient: macro.orient,
        placed,
        placementStatus: placed ? 'fixed' : 'unplaced',
        xDbu: savedPlacement?.xDbu ?? component?.x ?? 0,
        yDbu: savedPlacement?.yDbu ?? component?.y ?? 0,
      })
    }
    layoutEdit.dbuPerMicron = manifest.dbuPerMicron
    layoutEdit.initialPlacements = cloneMacroPlacements(placements)
    layoutEdit.placements = placements
    layoutEdit.macroPlacement = true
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
    runtime: LayoutImageRuntime,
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
        void this.handleEditCommandFile(runtime, snapshotInputs, fileName).catch(
          (error) => {
            console.warn('Chip Viewer edit file could not be processed', error)
          },
        )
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

  private releaseLayoutEditBridgeAfterViewerExit(editCommandDirectory: string): void {
    const layoutEdit = this.layoutEditContexts.get(editCommandDirectory)
    if (layoutEdit?.legacyRpc) {
      void this.releaseLayoutEditBridge(editCommandDirectory).catch(() => undefined)
      return
    }
    this.stopEditCommandBridge(editCommandDirectory)
  }

  private async releaseLayoutEditBridge(editCommandDirectory: string): Promise<void> {
    const layoutEdit = this.layoutEditContexts.get(editCommandDirectory)
    this.stopEditCommandBridge(editCommandDirectory)
    if (layoutEdit?.legacyRpc && this.layoutEditRuntime?.layoutEditDiscard) {
      await this.layoutEditRuntime.layoutEditDiscard({
        editSessionId: layoutEdit.editSessionId,
        workspaceHandle: layoutEdit.workspaceHandle,
      })
    }
  }

  private async handleEditCommandFile(
    runtime: LayoutImageRuntime,
    snapshotInputs: SnapshotInputs,
    fileName: string,
  ): Promise<void> {
    const layoutEdit = this.layoutEditContexts.get(snapshotInputs.editCommandDirectory)
    if (!layoutEdit) {
      return
    }

    const commandPath = join(snapshotInputs.editCommandDirectory, fileName)
    const editMatch = /^command-([0-9]+)\.json$/.exec(fileName)
    const controlMatch =
      /^control-(save|verify|discard)-([A-Za-z0-9_-]{1,128})\.json$/.exec(fileName)
    if (!editMatch && !controlMatch) {
      return
    }
    if (this.processedEditCommands.has(commandPath)) {
      return
    }
    this.processedEditCommands.add(commandPath)

    const resultFileName = editMatch
      ? fileName.replace(/^command-/, 'result-')
      : `control-result-${controlMatch![1]}-${controlMatch![2]}.json`
    const resultPath = join(snapshotInputs.editResultDirectory, resultFileName)
    const temporaryResultPath = `${resultPath}.tmp`
    const progressPath = controlMatch
      ? join(
          snapshotInputs.editResultDirectory,
          `control-progress-${controlMatch[1]}-${controlMatch[2]}.json`,
        )
      : undefined

    const replay = this.socketEditResults.get(commandPath)
    const saving = !replay && controlMatch?.[1] === 'save'
    try {
      if (saving) this.changeSaveCount(layoutEdit, 1)
      let result: Record<string, unknown>
      if (replay) {
        // The socket may have closed after Studio started a long save. Acknowledge
        // the fallback request so the viewer keeps waiting for its original result.
        if (controlMatch && progressPath) {
          const original = parseNativeSessionControlCommand(
            await this.readTextFile(commandPath),
          )
          const action = original.action
          await this.writeSessionActionProgress(progressPath, original, {
            phase: action === 'save' ? 'saving' : 'discarding',
            percent: 0,
            message: 'Waiting for the original edit request to finish',
          })
        }
        result = await replay
      } else {
        const raw = await this.readTextFile(commandPath).catch(() => '')
        result = editMatch
          ? await this.handleGeometryEditCommand(raw, layoutEdit)
          : await this.handleSessionControlCommand(
              runtime,
              raw,
              progressPath,
              layoutEdit,
              controlMatch![1] as NativeSessionControlCommand['action'],
              snapshotInputs,
            )
      }
      await this.ensureDirectory(dirname(temporaryResultPath))
      await this.writeTextFile(
        temporaryResultPath,
        `${JSON.stringify(result, null, 2)}\n`,
      )
      await this.renameFile(temporaryResultPath, resultPath)
    } finally {
      if (saving) this.changeSaveCount(layoutEdit, -1)
    }
  }

  private changeSaveCount(layoutEdit: LayoutEditContext, delta: 1 | -1): void {
    const { workspaceHandle, step, canonicalWorkspace } = layoutEdit
    const projectPath = resolve(layoutEdit.projectPath)
    const update = (counts: Map<string, number>, key: string) => {
      const count = (counts.get(key) ?? 0) + delta
      if (count > 0) counts.set(key, count)
      else counts.delete(key)
    }
    update(this.savingWorkspaceHandles, workspaceHandle)
    update(this.savingProjectPaths, projectPath)
    if (canonicalWorkspace !== projectPath)
      update(this.savingProjectPaths, canonicalWorkspace)
    this.nativeViewers.processes.savingChanged(projectPath, step)
  }

  private async handleGeometryEditCommand(
    raw: string,
    layoutEdit: LayoutEditContext,
  ): Promise<Record<string, unknown>> {
    try {
      if (
        layoutEdit.editCommandDirectory &&
        !this.nativeViewers.processes.isEditSnapshotCurrent(
          layoutEdit.projectPath,
          layoutEdit.step,
          layoutEdit.editCommandDirectory,
        )
      )
        throw new Error('Open this step in Chip Viewer before editing its snapshot.')
      if (
        this.nativeViewers.isRunning(layoutEdit.projectPath) ||
        resolveChipViewerEditDomain(layoutEdit.step) !== 'macro'
      )
        throw new Error('Macro editing is unavailable for this snapshot.')
      const command = parseNativeGeometryEditCommand(raw)
      if (command.op !== 'move_shape') {
        throw new Error('only instance move is supported by the layout edit session')
      }
      if (!command.instance_name) {
        throw new Error('selected shape does not identify an instance')
      }
      if (!this.layoutEditRuntime) {
        throw new Error('ECC layout edit runtime is not configured')
      }
      if (layoutEdit.legacyRpc && this.layoutEditRuntime.layoutEditApply) {
        const applied = await this.layoutEditRuntime.layoutEditApply({
          baseRevision: layoutEdit.revision ?? 0,
          commandId: `${layoutEdit.bridgeId}:${command.command_id}`,
          editSessionId: layoutEdit.editSessionId,
          operation: {
            cellmaster: '',
            createIfMissing: false,
            instName: command.instance_name,
            kind: 'place_instance',
            llx: command.requested_bbox.lx,
            lly: command.requested_bbox.ly,
            orient: command.orient ?? '',
            placementStatus: command.placement_status ?? 'preserve',
            source: '',
          },
          workspaceHandle: layoutEdit.workspaceHandle,
        })
        const newVersion = geometryDeltaShapeVersion(
          applied.geometryDelta,
          command.shape_id,
          command.expected_version,
        )
        layoutEdit.revision = applied.revision
        layoutEdit.geometryManifestPath = applied.geometryManifestPath
        return {
          command_id: command.command_id,
          committed_bbox: command.requested_bbox,
          geometry_manifest_path: applied.geometryManifestPath,
          message: geometryDeltaMessage(applied.geometryDelta),
          new_version: newVersion,
          source_version: newVersion,
          shape_id: command.shape_id,
          status: 'accepted',
        }
      }
      const current = layoutEdit.placements.get(command.instance_name)
      if (!current) {
        throw new Error(
          `selected instance is not a staged hard macro: ${command.instance_name}`,
        )
      }
      const sourceVersion = layoutEdit.sourceShapeVersions.get(command.shape_id)
      // Local staging does not mutate geometry. Anchor the source version on
      // the first command and accept repeats against that immutable snapshot;
      // a different version means the source advanced and requires a fresh
      // edit session rather than silently rebasing uncommitted placements.
      if (sourceVersion !== undefined && command.expected_version !== sourceVersion) {
        const reason =
          command.expected_version < sourceVersion
            ? 'stale shape version'
            : 'shape source version changed while editing'
        throw new Error(
          `${reason}: expected ${sourceVersion}, received ${command.expected_version}; discard and reopen the edit session`,
        )
      }
      const acceptedSourceVersion = sourceVersion ?? command.expected_version
      const orient = command.orient?.trim() || current.orient
      if (!R_ORIENTATIONS.has(orient)) {
        throw new Error(`unsupported macro orientation: ${orient}`)
      }
      const placementStatus = command.placement_status ?? 'preserve'
      if (!PLACEMENT_STATUSES.has(placementStatus)) {
        throw new Error(`unsupported placement status: ${placementStatus}`)
      }
      const resolvedPlacementStatus: LocalMacroPlacementStatus =
        placementStatus === 'preserve'
          ? current.placementStatus
          : (placementStatus as LocalMacroPlacementStatus)
      layoutEdit.sourceShapeVersions.set(command.shape_id, acceptedSourceVersion)
      layoutEdit.stagingRevision += 1
      layoutEdit.placements.set(command.instance_name, {
        orient,
        placed: resolvedPlacementStatus !== 'unplaced',
        placementStatus: resolvedPlacementStatus,
        xDbu: command.requested_bbox.lx,
        yDbu: command.requested_bbox.ly,
      })
      layoutEdit.dirty = true
      return {
        command_id: command.command_id,
        committed_bbox: command.requested_bbox,
        geometry_manifest_path: layoutEdit.geometryManifestPath,
        message: 'macro placement staged locally',
        new_version: acceptedSourceVersion,
        source_version: acceptedSourceVersion,
        staging_revision: layoutEdit.stagingRevision,
        shape_id: command.shape_id,
        status: 'accepted',
      }
    } catch (error) {
      return this.rejectedEditResult(raw, error)
    }
  }

  private async writeMacroPlacementParams(
    layoutEdit: LayoutEditContext,
    macroLocationPath: string,
    commandId: string,
  ): Promise<string> {
    try {
      const entries = parseMacroLocationTcl(await this.readTextFile(macroLocationPath))
      const update = this.layoutEditRuntime?.updateWorkspaceStepConfiguration
      if (!update) throw new Error('Workspace parameter update is unavailable')
      const updated = await update({
        commandId,
        commitStepOutput: true,
        expectedWorkspaceRevision: layoutEdit.workspaceRevision,
        parameters: { 'macro.placements': entries },
        stepId: 'macroPlacement',
        workspaceHandle: layoutEdit.workspaceHandle,
      })
      if (typeof updated.workspaceRevision === 'number') {
        layoutEdit.workspaceRevision = updated.workspaceRevision
      }
      return `; macro_location.tcl exported and macro.placements recorded (${entries.length} macros)`
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return `; WARNING: macro.placements writeback failed: ${reason} — macro_location.tcl may be overwritten by the next parameter refresh or DreamPlace run`
    }
  }

  private async layoutEditSaveWithMacroFallback(layoutEdit: LayoutEditContext): Promise<{
    saved: EccLayoutEditSaveResult
    skippedMacroLocation: boolean
  }> {
    const runtime = this.layoutEditRuntime
    if (!runtime?.layoutEditSave) {
      throw new Error('ECC layout edit runtime is not configured')
    }
    const request = (writeMacroLocation: boolean): EccLayoutEditSaveRequest => ({
      editSessionId: layoutEdit.editSessionId,
      expectedRevision: layoutEdit.revision ?? 0,
      workspaceHandle: layoutEdit.workspaceHandle,
      expectedWorkspaceRevision: layoutEdit.workspaceRevision,
      ...(writeMacroLocation ? { writeMacroLocation: true } : {}),
    })
    if (!layoutEdit.macroPlacement) {
      return {
        saved: await runtime.layoutEditSave(request(false)),
        skippedMacroLocation: false,
      }
    }
    try {
      return {
        saved: await runtime.layoutEditSave(request(true)),
        skippedMacroLocation: false,
      }
    } catch (error) {
      if (
        !/unknown field: write_?macro_?location/i.test(
          error instanceof Error ? error.message : String(error),
        )
      ) {
        throw error
      }
      return {
        saved: await runtime.layoutEditSave(request(false)),
        skippedMacroLocation: true,
      }
    }
  }

  private async handleSessionControlCommand(
    imageRuntime: LayoutImageRuntime,
    raw: string,
    progressPath: string | undefined,
    layoutEdit: LayoutEditContext,
    expectedAction: NativeSessionControlCommand['action'],
    snapshotInputs: SnapshotInputs,
  ): Promise<Record<string, unknown>> {
    let command: NativeSessionControlCommand | undefined
    try {
      command = parseNativeSessionControlCommand(raw)
      if (command.action !== expectedAction) {
        throw new Error('session control action does not match its file name')
      }
      if (!this.layoutEditRuntime) {
        throw new Error('ECC layout edit runtime is not configured')
      }

      if (
        command.action !== 'discard' &&
        this.nativeViewers.isRunning(layoutEdit.canonicalWorkspace)
      ) {
        throw new Error(
          'Flow running. Layout edits are read-only until the run finishes.',
        )
      }
      // Both IPC and file transports increment the save count before entering here.
      if (command.action === 'save')
        await this.materializations.drain(layoutEdit.canonicalWorkspace)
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
        if (
          result.accepted &&
          result.dirty === false &&
          layoutEdit.editCommandDirectory
        ) {
          this.nativeViewers.processes.clearWireDirty(
            layoutEdit.projectPath,
            layoutEdit.editCommandDirectory,
          )
        }
        return result
      }
      if (
        layoutEdit.editCommandDirectory &&
        !this.nativeViewers.processes.isEditSnapshotCurrent(
          layoutEdit.projectPath,
          layoutEdit.step,
          layoutEdit.editCommandDirectory,
        )
      )
        throw new Error('Open this step in Chip Viewer before editing its snapshot.')
      if (
        resolveChipViewerEditDomain(layoutEdit.step) !== 'macro' ||
        command.action === 'verify'
      ) {
        throw new Error('This session cannot process a macro edit request.')
      }
      let geometryManifestPath = layoutEdit.geometryManifestPath
      let message: string
      if (command.action === 'save') {
        if (layoutEdit.legacyRpc) {
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Saving layout edits in ECC',
            percent: 15,
            phase: 'saving',
          })
          const { saved, skippedMacroLocation } =
            await this.layoutEditSaveWithMacroFallback(layoutEdit)
          if (!saved.saved || saved.dirty) {
            throw new Error('ECC did not confirm that dirty layout edits were published')
          }
          await this.verifyPublishedLayoutArtifacts(saved, layoutEdit.projectPath)
          layoutEdit.revision = saved.revision
          let revisionNotificationRequired = false
          if (typeof saved.workspaceRevision === 'number') {
            layoutEdit.workspaceRevision = saved.workspaceRevision
            revisionNotificationRequired = true
          }
          geometryManifestPath = saved.artifacts.geometryManifestPath
          layoutEdit.geometryManifestPath = geometryManifestPath
          message = 'layout edit saved; verified DEF, IDB, GDS, and geometry manifest'
          if (skippedMacroLocation)
            message += '; macro_location.tcl export skipped (ECC runtime too old)'
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Refreshing layout image',
            percent: 65,
            phase: 'refreshing_layout_image',
          })
          try {
            await this.refreshLayoutImage(imageRuntime, snapshotInputs)
          } catch (imageError) {
            message += `; layout image refresh failed: ${
              imageError instanceof Error ? imageError.message : String(imageError)
            }`
          }
          if (layoutEdit.macroPlacement && saved.macroLocationPath) {
            const beforeMacroWritebackRevision = layoutEdit.workspaceRevision
            await this.writeSessionActionProgress(progressPath, command, {
              message: 'Recording macro placements in workspace parameters',
              percent: 75,
              phase: 'recording_macro_placements',
            })
            message += await this.writeMacroPlacementParams(
              layoutEdit,
              saved.macroLocationPath,
              `${layoutEdit.bridgeId}:${command.command_id}:macro-params`,
            )
            revisionNotificationRequired ||=
              layoutEdit.workspaceRevision !== beforeMacroWritebackRevision
          }
          const currentSession = await this.layoutEditRuntime.workspaceSession?.(
            layoutEdit.workspaceHandle,
          )
          if (typeof currentSession?.workspaceRevision === 'number') {
            revisionNotificationRequired ||=
              currentSession.workspaceRevision !== layoutEdit.workspaceRevision
            layoutEdit.workspaceRevision = currentSession.workspaceRevision
          }
          if (revisionNotificationRequired) {
            this.notifyWorkspaceRevisionChanged(layoutEdit)
          }
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Published layout artifacts verified',
            percent: 90,
            phase: 'published',
          })
        } else {
          await this.writeSessionActionProgress(progressPath, command, {
            message: 'Saving macro placements through ECC CLI',
            percent: 15,
            phase: 'saving',
          })
          const importMacroPlacements = this.layoutEditRuntime.importMacroPlacements
          if (!importMacroPlacements) {
            throw new Error('ECC CLI macro import is not configured')
          }
          const updated = await importMacroPlacements.call(this.layoutEditRuntime, {
            commandId: `${layoutEdit.bridgeId}:${command.command_id}`,
            expectedWorkspaceRevision: layoutEdit.workspaceRevision,
            tcl: serializeMacroLocationTcl(layoutEdit),
            workspaceHandle: layoutEdit.workspaceHandle,
          })
          if (!Number.isInteger(updated.workspaceRevision)) {
            throw new Error('ECC CLI did not publish the updated Workspace revision')
          }
          layoutEdit.workspaceRevision = updated.workspaceRevision
          layoutEdit.initialPlacements = cloneMacroPlacements(layoutEdit.placements)
          layoutEdit.sourceShapeVersions.clear()
          layoutEdit.stagingRevision = 0
          layoutEdit.dirty = false
          this.notifyWorkspaceRevisionChanged(layoutEdit)
          message = `macro placements saved (${layoutEdit.placements.size} macros)`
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
        if (layoutEdit.legacyRpc && this.layoutEditRuntime.layoutEditDiscard) {
          await this.layoutEditRuntime.layoutEditDiscard({
            editSessionId: layoutEdit.editSessionId,
            workspaceHandle: layoutEdit.workspaceHandle,
          })
          const reset = await this.layoutEditRuntime.layoutEditBegin?.({
            step: layoutEdit.step,
            workspaceHandle: layoutEdit.workspaceHandle,
          })
          if (!reset) throw new Error('ECC did not start a clean layout edit session')
          layoutEdit.editSessionId = reset.editSessionId
          layoutEdit.geometryManifestPath = reset.geometryManifestPath
          layoutEdit.revision = reset.revision
          geometryManifestPath = reset.geometryManifestPath
          message = 'layout edit discarded'
        } else {
          layoutEdit.placements = cloneMacroPlacements(layoutEdit.initialPlacements)
          layoutEdit.sourceShapeVersions.clear()
          layoutEdit.stagingRevision = 0
          layoutEdit.dirty = false
          message = 'local macro placement edits discarded'
        }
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
      return this.rejectedControlResult(raw, expectedAction, error)
    }
  }

  private async writeSessionActionProgress(
    progressPath: string | undefined,
    command: NativeSessionControlCommand,
    progress: {
      message: string
      percent: number
      phase:
        | 'saving'
        | 'discarding'
        | 'verifying_artifacts'
        | 'recording_macro_placements'
        | 'refreshing_layout_image'
        | 'published'
        | 'failed'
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

  private async verifyPublishedLayoutArtifacts(
    saved: EccLayoutEditSaveResult,
    projectPath: string,
  ): Promise<void> {
    const artifacts = [
      ['DEF', saved.artifacts.defPath],
      ['IDB', saved.artifacts.dbPath],
      ['GDS', saved.artifacts.gdsPath],
      ['geometry manifest', saved.artifacts.geometryManifestPath],
    ]
    for (const [label, path] of artifacts) {
      if (path.trim()) await assertContainedPath(projectPath, path, this.realPath, label)
    }
    const missing = artifacts
      .filter(([, path]) => !path.trim() || !this.fileExists(path))
      .map(([label]) => label)
    if (missing.length > 0) {
      throw new Error(`layout save did not publish: ${missing.join(', ')}`)
    }
    const invalidManifest = await this.snapshotResolver.findInvalidSnapshotManifest(
      saved.artifacts.geometryManifestPath,
    )
    if (invalidManifest) {
      throw new Error(`published geometry manifest is invalid: ${invalidManifest}`)
    }
  }

  private async refreshLayoutImage(
    runtime: LayoutImageRuntime,
    snapshotInputs: SnapshotInputs,
  ): Promise<void> {
    await this.ensureDirectory(dirname(snapshotInputs.imagePath))
    await this.execFile(
      runtime.eccPath,
      [
        'layout-image',
        '--gds',
        snapshotInputs.gdsPath,
        '--image',
        snapshotInputs.imagePath,
      ],
      runtime.env,
    )
  }

  private rejectedEditResult(raw: string, error: unknown): Record<string, unknown> {
    let command: { command_id?: unknown; shape_id?: unknown } = {}
    try {
      command = JSON.parse(raw) as typeof command
    } catch {
      command = {}
    }

    const commandId = typeof command.command_id === 'number' ? command.command_id : 0
    const shapeId = typeof command.shape_id === 'number' ? command.shape_id : 0
    return {
      command_id: commandId,
      shape_id: shapeId,
      new_version: 0,
      status: 'rejected',
      committed_bbox: {
        hx: 0,
        hy: 0,
        lx: 0,
        ly: 0,
      },
      message: error instanceof Error ? error.message : String(error),
    }
  }

  private rejectedControlResult(
    raw: string,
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
    const viewerPath = this.resolveBinary('chip-viewer-native', env, repoRoot)
    return { viewerPath, env, repoRoot }
  }

  private resolveBinary(
    command: 'ecc' | 'chip-viewer-native',
    env: NodeJS.ProcessEnv,
    repoRoot: string | null,
  ): string {
    if (!this.isPackaged && command === 'chip-viewer-native') {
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
    if (repoRoot) {
      const wrapper = join(repoRoot, 'ecos/scripts', `${command}-wrapper.sh`)
      if (this.fileExists(wrapper)) return wrapper
      throw new Error(`Missing development wrapper: ${wrapper}. ${BUILD_HINT}`)
    }

    const candidates: string[] = []
    if (this.isPackaged) {
      if (command === 'chip-viewer-native' && env.ECOS_CHIP_VIEWER_BIN?.trim()) {
        candidates.push(env.ECOS_CHIP_VIEWER_BIN)
      }
      if (this.resourcesPath) {
        const binaryDir = join(this.resourcesPath, 'binaries')
        candidates.push(join(binaryDir, executableName(command, this.platform)))
      }
      const packaged = candidates.find((path) => this.fileExists(path))
      if (packaged) {
        if (command === 'ecc') {
          const missing = packagedRuntimePayloadPaths(
            dirname(packaged),
            this.platform,
          ).filter((path) => !this.fileExists(path))
          if (missing.length) {
            throw new Error(
              `Incomplete packaged ECC runtime. Missing: ${missing.join(', ')}. Reinstall ECOS Studio.`,
            )
          }
        }
        return packaged
      }
    }
    const fromPath = this.resolveCommandFromPath(command, env)
    if (fromPath) return fromPath

    const missing = candidates.length ? ` Missing: ${candidates.join(', ')}.` : ''
    const hint =
      command === 'ecc'
        ? 'Install ECC with Resource Manager.'
        : 'Set ECOS_CHIP_VIEWER_BIN or add chip-viewer-native to PATH.'
    throw new Error(
      `Cannot resolve ${command}.${missing} ${command} was not found on PATH. ${hint}`,
    )
  }

  private resolveCommandFromPath(command: string, env: NodeJS.ProcessEnv): string | null {
    const pathValue = env.PATH ?? ''
    const separator = this.platform === 'win32' ? ';' : ':'

    for (const directory of pathValue.split(separator).filter(Boolean)) {
      const commandPath = join(directory, executableName(command, this.platform))
      if (this.fileExists(commandPath)) {
        return commandPath
      }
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
