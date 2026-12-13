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
  type ChipViewerOpenResult,
  type ChipViewerOpenStatus,
  type EccLayoutEditApplyRequest,
  type EccLayoutEditApplyResult,
  type EccLayoutEditBeginRequest,
  type EccLayoutEditBeginResult,
  type EccLayoutEditDiscardRequest,
  type EccLayoutEditDiscardResult,
  type EccLayoutEditSaveRequest,
  type EccLayoutEditSaveResult,
  type EccWorkspaceStepConfigurationUpdateRequest,
  type EccWorkspaceOpenResult,
  type EccWorkspaceUpdateResult,
  type WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from './pathScope'
import {
  buildMacroStagingManifest,
  isMacroPlacementStep,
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
  findEccdbDomains,
  findEccdbSnapshot,
  resolveSnapshotFile,
  validateEccdbSnapshot,
} from './eccdbSnapshotReader'

const BUILD_HINT =
  'Run bash ecos/scripts/chip-viewer-native-wrapper.sh --build-only from the Studio repository root and install the ECC CLI package.'
const GEOMETRY_SCHEMA_VERSION = 1
const VIEWER_STARTUP_HEALTH_CHECK_MS = 800
const DEF_VIEW_STEP = 'defview'
/** R-notation orientations accepted by the ECC place_instance operation. */
const R_ORIENTATIONS = new Set(['R0', 'R90', 'R180', 'R270', 'MX', 'MY', 'MX90', 'MY90'])
/** Placement status vocabulary accepted by the ECC place_instance operation. */
const PLACEMENT_STATUSES = new Set(['preserve', 'placed', 'fixed', 'unplaced'])
const REQUIRED_GEOMETRY_MANIFEST_FILE_KEYS = [
  'meta',
  'shapes',
  'owners',
  'payload',
  'names',
  'name_index',
  'sidmap',
  'view',
] as const
const OPTIONAL_GEOMETRY_MANIFEST_FILE_KEYS = [
  'delta',
  'layers',
  'sites',
  'masters',
  'vias',
  'grids',
  'connectivity',
  'nets',
  'buses',
  'groups',
  'drc',
] as const
const REQUIRED_GEOMETRY_MANIFEST_NUMBER_KEYS = [
  'shape_count',
  'owner_count',
  'payload_size',
] as const
const OPTIONAL_GEOMETRY_MANIFEST_NUMBER_KEYS = [
  'dirty_lod_tile_count',
  'dirty_lod_rebuild_candidate_count',
  'written_side_file_count',
  'reused_side_file_count',
] as const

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
  resolveEccPath: () => string
  env: NodeJS.ProcessEnv
}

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
  layoutEditApply?(request: EccLayoutEditApplyRequest): Promise<EccLayoutEditApplyResult>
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
  savedMacroOriginsPath?: string
  workspaceSyncOffers?: Map<number, { revision: number; savedOriginsPath: string }>
  lastSavedWorkspaceSyncId?: number
  step: string
  workspaceHandle: string
  workspaceRevision: number
  legacyRpc?: boolean
  macroPlacement?: boolean
  revision?: number
}

/** Adopted by the IPC layer to republish a layout-edit revision bump. */
export interface ChipViewerWorkspaceRevisionNotification {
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
  env?: NodeJS.ProcessEnv
  envProvider?: () => Promise<NodeJS.ProcessEnv>
  execFile?: ExecFileRunner
  ensureDirectory?: EnsureDirectory
  fileExists?: FileExists
  isPackaged: boolean
  layoutEditRuntime?: LayoutEditRuntime
  /** Enables old manifest and RPC paths for comparison fixtures. */
  legacyComparison?: boolean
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
  resourcesPath?: string
  spawnProcess?: SpawnProcess
  closeLogFile?: CloseLogFile
  viewerLogDirectory?: string
  viewerStartupCheckMs?: number
  watchDirectory?: WatchDirectory
  writeTextFile?: WriteTextFile
  workspaceResourceService: {
    resolveStepInfo(request: {
      id: 'layout'
      step: string
    }): Promise<WorkspaceStepInfoResult>
  }
}

interface SnapshotInputs {
  antennaDataPath?: string
  dbPath: string
  defPath: string
  drcDataPath?: string
  drcStatisPath?: string
  eccdbPath?: string
  eccdbDomains?: [string, string, string]
  editCommandDirectory: string
  editResultDirectory: string
  gdsPath: string
  imagePath: string
  lvsDataPath?: string
  manifestPath: string
  mapRootPath?: string
  viewStep?: string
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

function cloneMacroPlacements(
  placements: ReadonlyMap<string, LocalMacroPlacement>,
): Map<string, LocalMacroPlacement> {
  return new Map([...placements].map(([name, placement]) => [name, { ...placement }]))
}

function serializeMacroLocationTcl(
  dbuPerMicron: number | null,
  placements: ReadonlyMap<string, LocalMacroPlacement>,
): string {
  if (
    typeof dbuPerMicron !== 'number' ||
    !Number.isFinite(dbuPerMicron) ||
    dbuPerMicron <= 0
  ) {
    throw new Error('macro placement DEF does not declare a valid DBU-per-micron scale')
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

function parseGeometryManifestText(raw: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of raw.split(/\r?\n/)) {
    const separatorIndex = line.indexOf('=')
    if (separatorIndex < 0) {
      continue
    }
    const key = line.slice(0, separatorIndex).trim()
    const value = line.slice(separatorIndex + 1).trim()
    if (key) {
      values.set(key, value)
    }
  }
  return values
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

async function resolveManifestPath(
  manifestPath: string,
  value: string,
  realPath: (path: string) => Promise<string>,
): Promise<string> {
  const directory = dirname(manifestPath)
  if (isAbsolute(value) || value.split(/[/\\]/).includes('..')) {
    throw new Error(`manifest sidecar is outside ${directory}: ${value}`)
  }
  const path = join(directory, value)
  await assertContainedPath(directory, path, realPath, 'manifest sidecar')
  return path
}

function invalidManifestNumber(values: Map<string, string>, key: string): string | null {
  const raw = values.get(key)
  if (raw === undefined || raw.length === 0) {
    return `manifest is missing ${key}`
  }
  if (!/^[0-9]+$/.test(raw)) {
    return `manifest ${key} is not a non-negative integer: ${raw}`
  }
  return null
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
  private readonly legacyComparison: boolean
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
  private readonly workspaceResourceService: ChipViewerServiceOptions['workspaceResourceService']
  /** See ChipViewerServiceOptions.onWorkspaceRevisionChanged. */
  onWorkspaceRevisionChanged?: ChipViewerServiceOptions['onWorkspaceRevisionChanged']
  private readonly editBridgeWatchers = new Map<string, DirectoryWatcher>()
  private readonly layoutEditContexts = new Map<string, LayoutEditContext>()
  private readonly openingViewers = new Map<
    string,
    { mode: ChipViewerMode; promise: Promise<ChipViewerOpenResult> }
  >()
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
    this.legacyComparison = options.legacyComparison ?? false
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
    this.workspaceResourceService = options.workspaceResourceService
    this.onWorkspaceRevisionChanged = options.onWorkspaceRevisionChanged
  }

  async open(request: ChipViewerOpenRequest): Promise<ChipViewerOpenResult> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const projectPath = resolve(request.projectPath)
    const mode = normalizeChipViewerMode(request.mode)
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
      return opening.promise
    }

    const promise = this.openOnce(step, projectPath, mode)
    this.openingViewers.set(key, { mode, promise })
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
      : await this.resolveSnapshotInputs(projectPath, step, mode)
    await this.requireSavedGeometry(snapshotInputs, step, projectPath)
    const legacyComparison = this.legacyComparison && !snapshotInputs.eccdbPath
    let geometryCompanion: string | undefined
    if (
      snapshotInputs.eccdbPath &&
      snapshotInputs.manifestPath &&
      this.fileExists(snapshotInputs.manifestPath)
    ) {
      geometryCompanion = await resolveSnapshotFile(
        snapshotInputs.manifestPath,
        projectPath,
      )
    }
    const { viewerPath, env, repoRoot } = await this.prepareViewer()

    let viewerManifestPath = snapshotInputs.eccdbPath ?? snapshotInputs.manifestPath
    let editCommandDirectory: string | undefined
    let editResultDirectory: string | undefined
    let layoutEdit: LayoutEditContext | undefined
    let macroStagingPath: string | undefined
    let macroStagingWarning: string | undefined
    let viewerSnapshotInputs = snapshotInputs
    if (mode === 'edit') {
      const eccPath = snapshotInputs.eccdbPath
        ? undefined
        : this.resolveBinary('ecc', env, repoRoot)
      layoutEdit = await this.beginLayoutEdit(
        projectPath,
        step,
        viewerManifestPath,
        legacyComparison,
      )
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
      if (isMacroPlacementStep(step)) {
        if (snapshotInputs.eccdbPath) {
          const saved = await this.prepareNativeMacroOrigins(
            viewerSnapshotInputs,
            layoutEdit,
          )
          if ('path' in saved) macroStagingPath = saved.path
          else macroStagingWarning = saved.warning
        } else {
          const staging = await this.prepareMacroStaging(viewerSnapshotInputs, layoutEdit)
          if ('path' in staging) macroStagingPath = staging.path
          else macroStagingWarning = staging.warning
        }
      }
      this.startEditCommandBridge(
        {
          resolveEccPath: () => eccPath ?? this.resolveBinary('ecc', env, repoRoot),
          env,
        },
        viewerSnapshotInputs,
        layoutEdit,
      )
    }

    const viewerArgs = snapshotInputs.eccdbDomains
      ? ['--native-canvas-binary', ...snapshotInputs.eccdbDomains, '--mode', mode]
      : [
          snapshotInputs.eccdbPath ? '--eccdb' : '--manifest',
          viewerManifestPath,
          '--mode',
          mode,
        ]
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
      if (layoutEdit?.dirty) {
        viewerArgs.push('--edit-dirty')
      }
      if (macroStagingPath) {
        viewerArgs.push('--macro-staging-file', macroStagingPath)
      }
    }

    const releaseViewer = this.trackOpenViewer(projectPath, step)
    try {
      await this.launchViewer(
        viewerPath,
        env,
        viewerArgs,
        {
          ...viewerSnapshotInputs,
          manifestPath: viewerManifestPath,
          viewStep: mode === 'view' && !defView ? step : undefined,
        },
        () => {
          releaseViewer()
          if (mode === 'edit' && editCommandDirectory) {
            void this.releaseLayoutEditBridgeAfterViewerExit(editCommandDirectory)
          }
        },
      )
    } catch (error) {
      releaseViewer()
      if (mode === 'edit' && editCommandDirectory) {
        await this.releaseLayoutEditBridge(editCommandDirectory).catch(() => undefined)
      }
      throw error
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
    await Promise.allSettled([
      ...[...this.layoutEditContexts.keys()].map((directory) =>
        this.releaseLayoutEditBridge(directory),
      ),
      ...[...this.replayLoadingSessions.values()].map((session) =>
        this.stopLoadingReplay(session),
      ),
    ])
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
    const saving = (this.savingProjectPaths.get(resolve(request.projectPath)) ?? 0) > 0
    const key = this.viewerKey(
      request.projectPath,
      normalizeChipViewerMode(request.mode) === 'replay' ? 'replay' : request.step,
    )
    const loading = this.replayLoadingSessions.get(key)
    const replayLoading = loading ? await loading.progress.read() : undefined
    return {
      open: this.openingViewers.has(key) || (this.openViewerCounts.get(key) ?? 0) > 0,
      ...(saving ? { saving: true } : {}),
      ...(replayLoading ? { replayLoading } : {}),
    }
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
    mode: ChipViewerMode,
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
    const viewManifest = mode === 'view' ? savedManifest : null
    const outputManifest = this.legacyComparison ? viewManifest : savedManifest

    const outputDirectory = declaredEccdb
      ? dirname(declaredEccdb)
      : outputManifest
        ? dirname(dirname(outputManifest))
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
    if (!eccdbPath && !this.legacyComparison) {
      throw new Error(
        `Workspace step ${stepLabel} has no authoritative ECCDB design. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }
    if (
      !eccdbPath &&
      layoutInfo.response === 'missing' &&
      !viewManifest &&
      (!defPath || layoutInfo.missing.includes(defPath))
    ) {
      throw new Error(
        `Workspace step ${stepLabel} layout resources are missing.${workspaceStepDetails(layoutInfo)}`,
      )
    }

    if (!defPath && !viewManifest && !eccdbPath) {
      throw new Error(`Workspace step ${step} does not expose an output DEF.`)
    }
    if (!dbPath && !viewManifest && !eccdbPath) {
      throw new Error(`Workspace step ${step} does not expose an output DB path.`)
    }
    if (!gdsPath && !viewManifest && !eccdbPath) {
      throw new Error(`Workspace step ${step} does not expose an output GDS path.`)
    }
    if (!imagePath && !viewManifest && !eccdbPath) {
      throw new Error(`Workspace step ${step} does not expose an output image path.`)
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
    if (!eccdbPath && !viewManifest && defPath && !this.fileExists(defPath)) {
      throw new Error(`Workspace step DEF does not exist: ${defPath}`)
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
      dbPath: dbPath ?? '',
      defPath: defPath ?? '',
      eccdbPath,
      drcStatisPath:
        isDrcStep && this.fileExists(drcStatisPath) ? drcStatisPath : undefined,
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      gdsPath: gdsPath ?? '',
      imagePath: imagePath ?? '',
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
      dbPath: join(outputDirectory, 'defview_db'),
      defPath: join(outputDirectory, 'defview.def'),
      eccdbPath,
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      gdsPath: join(outputDirectory, 'defview.gds'),
      imagePath: join(outputDirectory, 'defview.png'),
      manifestPath: join(outputDirectory, 'geometry', 'geometry.manifest'),
      workspaceStepDirectory,
    }
  }

  private async launchViewer(
    viewerPath: string,
    env: NodeJS.ProcessEnv,
    viewerArgs: string[],
    snapshotInputs: SnapshotInputs,
    onExit?: () => void,
    replay?: ReplayViewerSession,
  ): Promise<void> {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const viewerEnv = createChipViewerProcessEnv(env)
    if (snapshotInputs.viewStep) viewerEnv.ECOS_CHIP_VIEWER_STEP = snapshotInputs.viewStep
    else delete viewerEnv.ECOS_CHIP_VIEWER_STEP
    const snapshotPath = snapshotInputs.eccdbPath ?? snapshotInputs.manifestPath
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
    allowLegacyRpc: boolean,
  ): Promise<LayoutEditContext> {
    if (!this.layoutEditRuntime) {
      throw new Error('ECC layout edit runtime is not configured')
    }
    const workspace = await this.layoutEditRuntime.openWorkspace({
      directory: projectPath,
    })
    const legacyBegin = this.layoutEditRuntime.layoutEditBegin
    if (allowLegacyRpc && legacyBegin) {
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
    if (!isMacroPlacementStep(step)) {
      throw new Error('CLI-backed layout editing is available for macro placement only')
    }
    const bridgeId = this.bridgeIdFactory(this.nextEditBridgeId++)
    return {
      bridgeId,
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
      const { defComponents, manifest } = await this.readMacroStaging(
        snapshotInputs,
        layoutEdit,
      )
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

  private async readMacroStaging(snapshot: SnapshotInputs, edit: LayoutEditContext) {
    const macroLocationPath = join(edit.projectPath, 'config', 'macro_location.tcl')
    const savedPlacements = this.fileExists(macroLocationPath)
      ? parseMacroLocationTcl(await this.readTextFile(macroLocationPath))
      : []
    const manifestPath = edit.geometryManifestPath
    await assertContainedPath(
      edit.projectPath,
      manifestPath,
      this.realPath,
      'Geometry manifest',
    )
    const manifestValues = parseGeometryManifestText(
      await this.readTextFile(manifestPath),
    )
    const mastersKey = manifestValues.get('masters')
    if (!mastersKey) throw new Error('geometry manifest is missing the masters side file')
    const mastersPath = await resolveManifestPath(manifestPath, mastersKey, this.realPath)
    const defComponents = await readDefComponents(snapshot.defPath, this.readBinaryFile)
    return {
      defComponents,
      manifest: buildMacroStagingManifest({
        defComponents,
        mastersText: await this.readTextFile(mastersPath),
        savedPlacements,
      }),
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
        void this.handleEditCommandFile(runtime, snapshotInputs, fileName)
      },
    )
    this.editBridgeWatchers.set(snapshotInputs.editCommandDirectory, watcher)
  }

  private stopEditCommandBridge(editCommandDirectory: string): void {
    this.editBridgeWatchers.get(editCommandDirectory)?.close()
    this.editBridgeWatchers.delete(editCommandDirectory)
    this.layoutEditContexts.delete(editCommandDirectory)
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
    const controlMatch = /^control-(save|discard|sync)-([0-9]+)\.json$/.exec(fileName)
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

    if (editMatch) {
      await this.handleGeometryEditCommand(commandPath, temporaryResultPath, layoutEdit)
    } else if (controlMatch) {
      await this.handleSessionControlCommand(
        runtime,
        commandPath,
        temporaryResultPath,
        progressPath!,
        layoutEdit,
        controlMatch[1] as NativeSessionControlCommand['action'],
        snapshotInputs,
      )
    }
    await this.ensureDirectory(dirname(temporaryResultPath))
    await this.renameFile(temporaryResultPath, resultPath)
  }

  private async handleGeometryEditCommand(
    commandPath: string,
    resultPath: string,
    layoutEdit: LayoutEditContext,
  ): Promise<void> {
    try {
      const command = parseNativeGeometryEditCommand(await this.readTextFile(commandPath))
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
        await this.writeTextFile(
          resultPath,
          `${JSON.stringify(
            {
              command_id: command.command_id,
              committed_bbox: command.requested_bbox,
              geometry_manifest_path: applied.geometryManifestPath,
              message: geometryDeltaMessage(applied.geometryDelta),
              new_version: newVersion,
              source_version: newVersion,
              shape_id: command.shape_id,
              status: 'accepted',
            },
            null,
            2,
          )}\n`,
        )
        return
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
      await this.writeTextFile(
        resultPath,
        `${JSON.stringify(
          {
            command_id: command.command_id,
            committed_bbox: command.requested_bbox,
            geometry_manifest_path: layoutEdit.geometryManifestPath,
            message: 'macro placement staged locally',
            new_version: acceptedSourceVersion,
            source_version: acceptedSourceVersion,
            staging_revision: layoutEdit.stagingRevision,
            shape_id: command.shape_id,
            status: 'accepted',
          },
          null,
          2,
        )}\n`,
      )
    } catch (error) {
      await this.writeRejectedEditResult(commandPath, resultPath, error)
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
    commandPath: string,
    resultPath: string,
    progressPath: string,
    layoutEdit: LayoutEditContext,
    expectedAction: NativeSessionControlCommand['action'],
    snapshotInputs: SnapshotInputs,
  ): Promise<void> {
    let command: NativeSessionControlCommand | undefined
    try {
      command = parseNativeSessionControlCommand(await this.readTextFile(commandPath))
      if (command.action !== expectedAction) {
        throw new Error('session control action does not match its file name')
      }
      if (command.nativePlacements && layoutEdit.legacyRpc) {
        throw new Error(
          'native placement publication requires a workspace macro import session',
        )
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
          const placements = command.nativePlacements ?? layoutEdit.placements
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
          const dbuPerMicron = command.nativeDbuPerMicron ?? layoutEdit.dbuPerMicron
          if (
            !sync &&
            layoutEdit.dbuPerMicron !== null &&
            dbuPerMicron !== layoutEdit.dbuPerMicron
          ) {
            throw new Error('native placement DBU scale changed while editing')
          }
          if (
            !sync &&
            command.nativePlacements &&
            layoutEdit.placements.size > 0 &&
            (placements.size !== layoutEdit.placements.size ||
              [...placements.keys()].some((name) => !layoutEdit.placements.has(name)))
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
          layoutEdit.placements = cloneMacroPlacements(placements)
          layoutEdit.initialPlacements = cloneMacroPlacements(layoutEdit.placements)
          layoutEdit.sourceShapeVersions.clear()
          layoutEdit.stagingRevision = 0
          layoutEdit.dirty = false
          this.notifyWorkspaceRevisionChanged(layoutEdit)
          message = `macro placements saved (${layoutEdit.placements.size} macros)`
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
      if (command?.action === 'save') {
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
    if (layoutEdit.legacyRpc || !runtime?.workspaceSession) {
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
      'edit',
    )
    await this.requireSavedGeometry(input, layoutEdit.step, layoutEdit.projectPath)
    if (!input.eccdbPath) {
      throw new Error('The current workspace layout has no native ECCDB design.')
    }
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
    progressPath: string,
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
        | 'reloading_geometry'
        | 'failed'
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
    const invalidManifest = await this.findInvalidSnapshotManifest(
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
      runtime.resolveEccPath(),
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

  private async writeRejectedEditResult(
    commandPath: string,
    resultPath: string,
    error: unknown,
  ): Promise<void> {
    let command: { command_id?: unknown; shape_id?: unknown } = {}
    try {
      command = JSON.parse(await this.readTextFile(commandPath)) as typeof command
    } catch {
      command = {}
    }

    const commandId = typeof command.command_id === 'number' ? command.command_id : 0
    const shapeId = typeof command.shape_id === 'number' ? command.shape_id : 0
    await this.writeTextFile(
      resultPath,
      `${JSON.stringify(
        {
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
        },
        null,
        2,
      )}\n`,
    )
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
    const repoRoot = this.isPackaged ? null : this.findRepoRoot()
    const viewerPath = this.resolveBinary('chip-viewer-native', env, repoRoot)
    if (repoRoot) {
      try {
        await this.execFile(viewerPath, ['--build-only'], env)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`Chip Viewer development build failed: ${detail}`)
      }
    }
    return { viewerPath, env, repoRoot }
  }

  private resolveBinary(
    command: 'ecc' | 'chip-viewer-native',
    env: NodeJS.ProcessEnv,
    repoRoot: string | null,
  ): string {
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

  private async findInvalidSnapshotManifest(
    manifestPath: string,
    requireDrc: boolean = false,
  ): Promise<string | null> {
    let values: Map<string, string>
    try {
      values = parseGeometryManifestText(await this.readTextFile(manifestPath))
    } catch (error) {
      return `manifest cannot be read: ${
        error instanceof Error ? error.message : String(error)
      }`
    }

    if (values.size === 0) {
      return `manifest has no key/value entries: ${manifestPath}`
    }

    const schemaVersion = values.get('schema_version')
    if (schemaVersion === undefined || schemaVersion.length === 0) {
      return 'manifest is missing schema_version'
    }
    if (!/^[0-9]+$/.test(schemaVersion)) {
      return `manifest schema_version is not a non-negative integer: ${schemaVersion}`
    }
    if (Number(schemaVersion) !== GEOMETRY_SCHEMA_VERSION) {
      return `manifest schema_version ${schemaVersion} is unsupported; expected ${GEOMETRY_SCHEMA_VERSION}`
    }

    if (requireDrc && !values.get('drc')) {
      return 'manifest is missing drc'
    }

    for (const key of REQUIRED_GEOMETRY_MANIFEST_NUMBER_KEYS) {
      const invalidNumber = invalidManifestNumber(values, key)
      if (invalidNumber) {
        return invalidNumber
      }
    }
    for (const key of OPTIONAL_GEOMETRY_MANIFEST_NUMBER_KEYS) {
      if (!values.has(key)) {
        continue
      }
      const invalidNumber = invalidManifestNumber(values, key)
      if (invalidNumber) {
        return invalidNumber
      }
    }

    for (const key of [
      ...REQUIRED_GEOMETRY_MANIFEST_FILE_KEYS,
      ...OPTIONAL_GEOMETRY_MANIFEST_FILE_KEYS,
    ]) {
      const value = values.get(key)
      if (!value) {
        if (REQUIRED_GEOMETRY_MANIFEST_FILE_KEYS.some((required) => required === key)) {
          return `manifest is missing ${key}`
        }
        continue
      }
      try {
        const path = await resolveManifestPath(manifestPath, value, this.realPath)
        if (!this.fileExists(path)) {
          return `manifest ${key} file does not exist: ${path}`
        }
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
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
    if (snapshotInputs.eccdbPath) {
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
      return
    }

    await assertContainedPath(
      projectPath,
      snapshotInputs.manifestPath,
      this.realPath,
      'Geometry manifest',
    )
    if (!this.fileExists(snapshotInputs.manifestPath)) {
      unavailable('geometry manifest is missing')
    }

    const invalidManifest = await this.findInvalidSnapshotManifest(
      snapshotInputs.manifestPath,
      requireDrc,
    )
    if (invalidManifest) {
      unavailable(invalidManifest)
    }
  }
}
