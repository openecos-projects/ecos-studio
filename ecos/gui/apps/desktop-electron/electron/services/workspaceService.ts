import { openRegularFile, readBoundedHandle } from './boundedFileRead'
import { readProjectManifest } from './eccCli/persistedState'
import { applyRtlPatch } from './rtlPatch'
import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  type FileHandle,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  FrontendReviewUpdate,
  DesktopProjectTextFileChunk,
  DesktopProjectTextFileTail,
  HdlModuleDiscoveryRequest,
  HdlModuleDiscoveryResult,
  ScannedPdkDirectory,
  ScannedRtlDirectory,
  WorkspaceDirectoryReplacement,
} from '@ecos-studio/shared'
import { isFixedReviewRun, saveReviewSettings } from './frontendReviewSettings'
import { isPathWithinRoot } from './pathScope'
import { scanRtlDirectory as scanRtlDirectoryFiles } from './rtlDirectoryScanner'
import { discoverHdlModules as discoverHdlModulesFromSources } from './hdlModuleDiscovery'
import {
  addWorkspaceDesignFiles,
  getWorkspaceFilelistPath,
  listWorkspaceDesignFiles,
  removeWorkspaceDesignFile,
} from './designFileService'
import type {
  WorkspaceDesignFileAddResult,
  WorkspaceDesignFileEntry,
} from '@ecos-studio/shared'

export interface ProjectScopeProvider {
  approvePendingExternalReadRoots?(
    expectedProjectRoot: string,
    expectedRoots: string[],
  ): Promise<string[]>
  clearProjectRoot(): Promise<void>
  getProjectRoot(): Promise<string>
  isProjectDirectory(path: string): Promise<boolean>
  listPendingExternalReadRoots?(): Promise<string[]>
  requestProjectPathAccess(path: string): Promise<string>
  requestWritableProjectPathAccess(path: string): Promise<string>
  registerProjectManagementReadRoot(path: string): Promise<string>
  authorizeProjectManagementReadRoot(path: string): Promise<string>
  managedWorkspaceRoots?(): string[]
  windowGeneration?(): number
  recordManagedWorkspaceRoots?(ownerRoot: string, workspaceRoots: readonly string[]): void
  managedWorkspaceScope?(): { projectRoot: string; workspacePath: string } | null
  registerProjectReadRoot(path: string): Promise<string>
  registerProjectRoot(path: string): Promise<string>
  scanPdkDirectory(path: string): Promise<ScannedPdkDirectory>
}

export interface WorkspaceServiceOptions {
  projectScopeProvider: ProjectScopeProvider
  replacementJournalDirectory: string
  runtimeMutationGuard?: RuntimeMutationGuard
}

export interface RuntimeMutationGuard {
  writeLegacyEccDb?(directory: string, content: string): Promise<void>
  isWorkspaceRuntimeActive(projectRoot: string): boolean | Promise<boolean>
}

interface DirectoryReplacementRecord {
  backupPath: string
  journalPath: string
  projectRoot: string
  recoveryMode: DirectoryReplacementRecoveryMode
  targetPath: string
}

type DirectoryReplacementJournalState =
  | 'preparing'
  | 'prepared'
  | 'committed'
  | 'retained'
type DirectoryReplacementRecoveryMode = 'delete' | 'retain' | 'rollback'

interface DirectoryReplacementJournalRecord {
  backupPath: string
  id: string
  projectRoot: string
  recoveryMode: DirectoryReplacementRecoveryMode
  state: DirectoryReplacementJournalState
  targetPath: string
  version: 1
}

const UTF8_MAX_BYTES_PER_CODE_UNIT = 4
const MAX_MACRO_LOCATION_BYTES = 4 * 1024 * 1024
const MAX_PROJECT_TEXT_FILE_BYTES = 16 * 1024 * 1024
const MACRO_LOCATION_TARGET = 'config/macro_location.tcl'
const WORKSPACE_RUNTIME_MUTATION_BLOCKED_MESSAGE =
  'Cannot save workspace configuration while the workspace flow is running. Wait for it to finish before editing parameters or step config.'
const WORKSPACE_CONFIGURATION_WRITE_BLOCKED_MESSAGE =
  'Backend Workspace configuration must be changed through an ECC configuration command.'
const WORKSPACE_REPLACEMENT_BLOCKED_MESSAGE =
  'Cannot replace a workspace while its flow is running. Wait for it to finish before deleting or replacing the workspace.'

function isDirectoryReplacementJournalRecord(
  value: unknown,
): value is DirectoryReplacementJournalRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    record.version === 1 &&
    typeof record.id === 'string' &&
    typeof record.projectRoot === 'string' &&
    typeof record.targetPath === 'string' &&
    typeof record.backupPath === 'string' &&
    (record.recoveryMode === 'delete' ||
      record.recoveryMode === 'retain' ||
      record.recoveryMode === 'rollback') &&
    (record.state === 'preparing' ||
      record.state === 'prepared' ||
      record.state === 'committed' ||
      record.state === 'retained')
  )
}

function boundedTextCharCount(maxChars: number): number {
  return Math.max(1, Math.min(Math.floor(maxChars), 2 * 1024 * 1024))
}

const MAX_PROJECT_TEXT_CHUNK_BYTES = 256 * 1024

function boundedTextChunkBytes(maxBytes: number): number {
  const requestedBytes = Number.isFinite(maxBytes)
    ? Math.floor(maxBytes)
    : MAX_PROJECT_TEXT_CHUNK_BYTES
  return Math.max(4, Math.min(requestedBytes, MAX_PROJECT_TEXT_CHUNK_BYTES))
}

function completeUtf8PrefixLength(buffer: Buffer): number {
  const end = buffer.length
  if (end === 0) return 0

  let continuationBytes = 0
  while (
    continuationBytes < end &&
    (buffer[end - continuationBytes - 1]! & 0b1100_0000) === 0b1000_0000
  ) {
    continuationBytes += 1
  }
  const start = end - continuationBytes - 1
  if (start < 0) return end

  const leadingByte = buffer[start]!
  const expectedLength =
    (leadingByte & 0b1000_0000) === 0
      ? 1
      : (leadingByte & 0b1110_0000) === 0b1100_0000
        ? 2
        : (leadingByte & 0b1111_0000) === 0b1110_0000
          ? 3
          : (leadingByte & 0b1111_1000) === 0b1111_0000
            ? 4
            : 1
  return end - start < expectedLength ? start : end
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === code
  )
}

function isSamePath(path: string, otherPath: string): boolean {
  return relative(path, otherPath) === ''
}

function normalizeRelativePathForMatch(path: string): string {
  return path.replace(/\\/g, '/')
}

function normalizePathForMatch(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/g, '')
}

async function readManifestReplacementReferences(
  projectRoot: string,
  targetPath: string,
  backupPath: string,
): Promise<
  | { status: 'ok'; backupReferenced: boolean; targetReferenced: boolean }
  | { status: 'missing' }
  | { status: 'unreadable' }
> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(projectRoot, 'project.json'), 'utf8'),
    )
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('workspaces' in parsed) ||
      !Array.isArray(parsed.workspaces)
    ) {
      return { status: 'unreadable' }
    }

    const normalizedTargetPath = normalizePathForMatch(targetPath)
    const normalizedBackupPath = normalizePathForMatch(backupPath)
    let backupReferenced = false
    let targetReferenced = false
    for (const workspace of parsed.workspaces) {
      if (
        typeof workspace !== 'object' ||
        workspace === null ||
        !('workspace_path' in workspace) ||
        typeof workspace.workspace_path !== 'string'
      ) {
        return { status: 'unreadable' }
      }
      const workspacePath = normalizePathForMatch(workspace.workspace_path)
      backupReferenced ||= workspacePath === normalizedBackupPath
      targetReferenced ||= workspacePath === normalizedTargetPath
    }
    return { status: 'ok', backupReferenced, targetReferenced }
  } catch (error) {
    return { status: isNodeErrorWithCode(error, 'ENOENT') ? 'missing' : 'unreadable' }
  }
}

function protectedWorkspaceRoot(canonicalPath: string): string | null {
  const parent = dirname(canonicalPath)
  const directory = basename(parent).toLowerCase()
  const filename = basename(canonicalPath).toLowerCase()
  if (
    directory === 'home' &&
    [
      'workspace.toml',
      'params.toml',
      'parameters.json',
      'pdk.json',
      'flow.json',
    ].includes(filename)
  ) {
    return dirname(parent)
  }
  return directory === 'config' &&
    (filename.endsWith('.json') || filename === 'macro_location.tcl')
    ? dirname(parent)
    : null
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (isNodeErrorWithCode(error, 'ENOENT')) return false
    throw error
  }
}

async function createUniqueReplacementBackupPath(targetPath: string): Promise<string> {
  const targetParent = dirname(targetPath)
  const targetName = basename(targetPath)
  const timestamp = Date.now()

  for (let index = 0; index < 100; index += 1) {
    const suffix = index === 0 ? '' : `-${index}`
    const candidate = join(
      targetParent,
      `.${targetName}.replace-backup-${timestamp}${suffix}`,
    )
    if (!(await pathExists(candidate))) return candidate
  }

  throw new Error(`Unable to allocate a replacement backup path for ${targetPath}`)
}

export class WorkspaceService {
  readonly applyRtlPatch = applyRtlPatch
  private readonly projectScopeProvider: ProjectScopeProvider
  private readonly replacementJournalDirectory: string
  private readonly runtimeMutationGuard?: RuntimeMutationGuard
  private readonly directoryReplacements = new Map<string, DirectoryReplacementRecord>()

  constructor(options: WorkspaceServiceOptions) {
    this.projectScopeProvider = options.projectScopeProvider
    this.replacementJournalDirectory = options.replacementJournalDirectory
    this.runtimeMutationGuard = options.runtimeMutationGuard
  }

  async isProjectDirectory(path: string): Promise<boolean> {
    return await this.projectScopeProvider.isProjectDirectory(path)
  }

  async getProjectRoot(): Promise<string> {
    return await this.projectScopeProvider.getProjectRoot()
  }

  async pathExists(path: string): Promise<boolean> {
    return await pathExists(resolve(path))
  }

  /**
   * Remove an incomplete workspace directory left by a failed create.
   * Refuses complete ECOS workspaces and Project roots (directories with project.json).
   */
  async discardFailedWorkspaceCreate(path: string): Promise<boolean> {
    const canonicalPath = resolve(path)
    const pathStats = await lstat(canonicalPath).catch((error) => {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null
      throw error
    })
    if (!pathStats) return false
    if (pathStats.isSymbolicLink()) throw new Error('Refusing to discard a symbolic link')
    if (!pathStats.isDirectory()) {
      throw new Error(`${canonicalPath} is not a directory`)
    }

    if (await this.projectScopeProvider.isProjectDirectory(canonicalPath)) {
      throw new Error('Refusing to discard a complete ECOS workspace')
    }

    if (await pathExists(join(canonicalPath, 'project.json'))) {
      throw new Error('Refusing to discard a Project root directory')
    }

    try {
      const projectRoot = await this.projectScopeProvider.getProjectRoot()
      if (isSamePath(canonicalPath, projectRoot)) {
        throw new Error('Refusing to discard the registered project root')
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== 'Project root is not registered'
      ) {
        throw error
      }
    }

    await rm(canonicalPath, { force: true, recursive: true })
    return true
  }

  /**
   * Delete a workspace's committed Engineering Snapshot so the next
   * `workspace.open` rebuilds it from flow state (ADR-0009). This is the only
   * explicit-rebuild entry point: ECC never overwrites an existing snapshot,
   * and the renderer cannot name any other file — the target is always
   * `<workspace>/home/engineering-snapshot.json` after canonicalization.
   */
  async deleteEngineeringSnapshot(directory: string): Promise<boolean> {
    const canonicalDirectory = await realpath(resolve(directory))
    if (!(await stat(canonicalDirectory)).isDirectory()) {
      throw new Error(`${canonicalDirectory} is not a directory`)
    }
    if (!(await this.projectScopeProvider.isProjectDirectory(canonicalDirectory))) {
      throw new Error('Refusing to delete a snapshot outside an ECOS workspace')
    }
    if (await this.runtimeMutationGuard?.isWorkspaceRuntimeActive(canonicalDirectory)) {
      throw new Error(WORKSPACE_RUNTIME_MUTATION_BLOCKED_MESSAGE)
    }

    const snapshotPath = join(canonicalDirectory, 'home', 'engineering-snapshot.json')
    let canonicalSnapshot: string
    try {
      canonicalSnapshot = await realpath(snapshotPath)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return false
      throw error
    }
    if (
      !isPathWithinRoot(dirname(canonicalSnapshot), canonicalDirectory) ||
      basename(canonicalSnapshot) !== 'engineering-snapshot.json'
    ) {
      throw new Error('Refusing to delete a snapshot path outside the workspace')
    }

    await rm(canonicalSnapshot)
    return true
  }

  async registerProjectRoot(path: string): Promise<string> {
    return await this.projectScopeProvider.registerProjectRoot(path)
  }

  async listPendingExternalReadRoots(): Promise<string[]> {
    return (await this.projectScopeProvider.listPendingExternalReadRoots?.()) ?? []
  }

  async approvePendingExternalReadRoots(
    expectedProjectRoot: string,
    expectedRoots: string[],
  ): Promise<string[]> {
    return (
      (await this.projectScopeProvider.approvePendingExternalReadRoots?.(
        expectedProjectRoot,
        expectedRoots,
      )) ?? []
    )
  }

  managedWorkspaceRoots(): string[] {
    return this.projectScopeProvider.managedWorkspaceRoots?.() ?? []
  }

  windowGeneration(): number {
    return this.projectScopeProvider.windowGeneration?.() ?? 0
  }

  recordManagedWorkspaceRoots(
    ownerRoot: string,
    workspaceRoots: readonly string[],
  ): void {
    this.projectScopeProvider.recordManagedWorkspaceRoots?.(ownerRoot, workspaceRoots)
  }

  managedWorkspaceScope() {
    return this.projectScopeProvider.managedWorkspaceScope?.() ?? null
  }

  async registerProjectReadRoot(path: string): Promise<string> {
    return await this.projectScopeProvider.registerProjectReadRoot(path)
  }

  async registerProjectManagementReadRoot(path: string): Promise<string> {
    return await this.projectScopeProvider.registerProjectManagementReadRoot(path)
  }

  async authorizeProjectManagementReadRoot(path: string): Promise<string> {
    return await this.projectScopeProvider.authorizeProjectManagementReadRoot(path)
  }

  async clearProjectRoot(): Promise<void> {
    await this.projectScopeProvider.clearProjectRoot()
  }

  async requestProjectPathAccess(path: string): Promise<string> {
    return await this.projectScopeProvider.requestProjectPathAccess(path)
  }

  async readProjectTextFile(path: string): Promise<string> {
    const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
    return this.readBoundedText(canonicalPath)
  }

  private async readBoundedText(canonicalPath: string): Promise<string> {
    const file = await openRegularFile(canonicalPath)
    try {
      const { bytes, sizeBytes } = await readBoundedHandle(
        file,
        MAX_PROJECT_TEXT_FILE_BYTES,
      )
      if (!bytes) {
        throw new Error(
          `Project text file exceeds ${MAX_PROJECT_TEXT_FILE_BYTES} bytes (${sizeBytes} bytes): ${basename(canonicalPath)}`,
        )
      }
      return bytes.toString('utf8')
    } finally {
      await file.close()
    }
  }

  // Project Management can discover a project before any workspace is active.
  // Limit this fallback to metadata from that window's authorized project.
  private async optionalMetadataPath(path: string): Promise<string | undefined> {
    if (!isAbsolute(path) || path !== resolve(path)) return
    // Preflight reads the active workspace's declared SDC, which may live
    // under the owner project outside the workspace artifact directories.
    if (/\.sdc$/i.test(path)) {
      const scope = this.managedWorkspaceScope()
      if (!scope || !isPathWithinRoot(path, scope.projectRoot)) return
      const manifest = await readProjectManifest(scope.projectRoot).catch(() => null)
      const sdc = manifest?.base_design.sdc?.trim()
      if (
        !sdc ||
        resolve(scope.projectRoot, sdc) !== path ||
        (await realpath(path)) !== path
      )
        return
      const current = this.managedWorkspaceScope()
      if (
        current?.projectRoot === scope.projectRoot &&
        current.workspacePath === scope.workspacePath
      )
        return path
      return
    }
    const parent = dirname(path)
    const workspace = basename(parent) === 'home' && protectedWorkspaceRoot(path)
    if (
      !workspace &&
      !['ecc.toml', 'project.json', 'timing_constraints_template.tcl'].includes(
        basename(path),
      )
    )
      return
    const candidate = workspace ? dirname(workspace) : parent
    const root = await this.authorizeProjectManagementReadRoot(candidate).catch(
      () => null,
    )
    if (!root || root !== candidate) return
    if (workspace) {
      const manifest = await readProjectManifest(root).catch(() => null)
      if (
        !manifest?.workspaces.some(
          (entry) => resolve(root, entry.workspace_path) === workspace,
        )
      )
        return
    }
    if ((await realpath(path)) === path) return path
  }

  async readOptionalProjectTextFile(path: string): Promise<string | null> {
    try {
      try {
        return await this.readProjectTextFile(path)
      } catch (error) {
        if (
          !isNodeErrorWithCode(error, 'PROJECT_ROOT_NOT_REGISTERED') &&
          !isNodeErrorWithCode(error, 'PROJECT_PATH_ACCESS_DENIED')
        )
          throw error
        const metadata = await this.optionalMetadataPath(path)
        if (!metadata) throw error
        return await this.readBoundedText(metadata)
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null
      throw error
    }
  }

  async readOptionalProjectTextFileTail(
    path: string,
    maxChars: number,
  ): Promise<DesktopProjectTextFileTail | null> {
    const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
    const boundedMaxChars = boundedTextCharCount(maxChars)
    const readBytes = boundedMaxChars * UTF8_MAX_BYTES_PER_CODE_UNIT

    let handle: FileHandle | null = null
    try {
      handle = await openRegularFile(canonicalPath)
      const fileStats = await handle.stat()
      if (!fileStats.isFile()) throw new Error('Expected a regular file')
      const start = Math.max(0, fileStats.size - readBytes)
      const length = fileStats.size - start
      const buffer = Buffer.alloc(length)
      const result = await handle.read(buffer, 0, length, start)
      const raw = buffer.subarray(0, result.bytesRead).toString('utf8')
      return {
        content: raw.slice(-boundedMaxChars),
        truncated: start > 0 || raw.length > boundedMaxChars,
        sizeBytes: fileStats.size,
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        return null
      }

      throw error
    } finally {
      await handle?.close()
    }
  }

  /**
   * Reads one bounded, UTF-8-safe chunk without materializing a complete NFS
   * log in Electron main or sending an unbounded IPC payload to the renderer.
   */
  async readOptionalProjectTextFileChunk(
    path: string,
    fromOffsetBytes: number,
    maxBytes: number,
  ): Promise<DesktopProjectTextFileChunk | null> {
    const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
    const normalizedOffset = Math.max(0, Math.floor(fromOffsetBytes))
    const chunkBytes = boundedTextChunkBytes(maxBytes)

    let handle: FileHandle | null = null
    try {
      handle = await openRegularFile(canonicalPath)
      const fileStats = await handle.stat()
      if (!fileStats.isFile()) throw new Error('Expected a regular file')
      const start = Math.min(normalizedOffset, fileStats.size)
      const length = Math.min(chunkBytes, fileStats.size - start)
      if (length === 0) {
        return {
          content: '',
          eof: true,
          nextOffsetBytes: start,
          sizeBytes: fileStats.size,
        }
      }

      const buffer = Buffer.alloc(length)
      const result = await handle.read(buffer, 0, length, start)
      const bytes = buffer.subarray(0, result.bytesRead)
      // Do not split the final UTF-8 code point across separate IPC responses.
      const reachesEof = start + bytes.length >= fileStats.size
      const consumedBytes = reachesEof ? bytes.length : completeUtf8PrefixLength(bytes)
      const content = bytes.subarray(0, consumedBytes).toString('utf8')
      const nextOffsetBytes = start + consumedBytes
      return {
        content,
        eof: reachesEof,
        nextOffsetBytes,
        sizeBytes: fileStats.size,
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null

      throw error
    } finally {
      await handle?.close()
    }
  }

  async readProjectBinaryFile(path: string): Promise<Uint8Array> {
    const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
    return new Uint8Array(await readFile(canonicalPath))
  }

  async updateFrontendReview(update: FrontendReviewUpdate): Promise<void> {
    const root = await this.projectScopeProvider.getProjectRoot()
    if (update?.root !== root) throw new Error('The active workspace changed.')
    if (await isFixedReviewRun(root))
      throw new Error('Saved ECC-FE project runs are read only.')
    const target = join(root, 'home', 'parameters.json')
    const path = await this.projectScopeProvider.requestWritableProjectPathAccess(target)
    if (path !== target)
      throw new Error('Review requires a local workspace parameters file.')
    await this.assertCanWriteProjectTextFile(path)
    await saveReviewSettings(path, update, async () => {
      if ((await this.projectScopeProvider.getProjectRoot()) !== root)
        throw new Error('The active workspace changed.')
      await this.assertCanWriteProjectTextFile(path)
    })
  }

  async writeProjectTextFile(path: string, content: string): Promise<void> {
    const canonicalPath =
      await this.projectScopeProvider.requestWritableProjectPathAccess(path)
    const activeRoot = await this.projectScopeProvider.getProjectRoot()
    if (
      /^origin\/(rtl|include)\//.test(
        normalizeRelativePathForMatch(relative(activeRoot, canonicalPath)),
      )
    ) {
      throw new Error('Workspace RTL snapshots are read only.')
    }
    if (
      basename(canonicalPath) === 'db_ecc.json' &&
      basename(dirname(canonicalPath)) === 'config'
    ) {
      const root = await this.projectScopeProvider.getProjectRoot()
      if (
        !this.runtimeMutationGuard?.writeLegacyEccDb ||
        canonicalPath !== join(root, 'config', 'db_ecc.json')
      ) {
        throw new Error(WORKSPACE_CONFIGURATION_WRITE_BLOCKED_MESSAGE)
      }
      await this.assertWorkspaceRuntimeIdle(canonicalPath)
      return this.runtimeMutationGuard.writeLegacyEccDb(root, content)
    }
    await this.assertCanWriteProjectTextFile(canonicalPath)
    await writeFile(canonicalPath, content, 'utf8')
  }

  async importMacroLocationFile(sourcePath: string): Promise<void> {
    if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) {
      throw new Error('Macro location source path must be absolute.')
    }
    if (!sourcePath.toLowerCase().endsWith('.tcl')) {
      throw new Error('Macro location file must use the .tcl extension.')
    }

    const sourceStat = await stat(sourcePath)
    if (!sourceStat.isFile()) {
      throw new Error('Macro location source must be a regular file.')
    }
    if (sourceStat.size > MAX_MACRO_LOCATION_BYTES) {
      throw new Error('Macro location file is too large (maximum 4 MiB).')
    }

    const content = await readFile(sourcePath, 'utf8')
    if (Buffer.byteLength(content, 'utf8') > MAX_MACRO_LOCATION_BYTES) {
      throw new Error('Macro location file is too large (maximum 4 MiB).')
    }
    const projectRoot = await this.projectScopeProvider.getProjectRoot()
    const targetPath = await this.projectScopeProvider.requestWritableProjectPathAccess(
      join(projectRoot, MACRO_LOCATION_TARGET),
    )
    await this.assertWorkspaceRuntimeIdle(targetPath)
    await mkdir(dirname(targetPath), { recursive: true })

    const temporaryPath = `${targetPath}.tmp-${randomUUID()}`
    try {
      await writeFile(temporaryPath, content, 'utf8')
      await rename(temporaryPath, targetPath)
    } catch (error) {
      await rm(temporaryPath, { force: true })
      throw error
    }
  }

  async prepareProjectDirectoryReplacement(
    path: string,
  ): Promise<WorkspaceDirectoryReplacement | null> {
    const canonicalPath =
      await this.projectScopeProvider.requestWritableProjectPathAccess(path)
    const projectRoot = await this.projectScopeProvider.getProjectRoot()
    return await this.prepareDirectoryReplacement(canonicalPath, projectRoot, {
      requireEcOSWorkspace: true,
    })
  }

  async prepareManagedProjectWorkspaceDirectoryReplacement(
    projectRoot: string,
    workspaceId: string,
    workspacePath: string,
  ): Promise<WorkspaceDirectoryReplacement | null> {
    const canonicalProjectRoot = resolve(projectRoot)
    const targetPath = resolve(workspacePath)
    if (!workspaceId || workspaceId.includes('/') || workspaceId.includes('\\')) {
      throw new Error('Workspace manifest id must name a direct project child directory')
    }
    const expectedTargetPath = join(canonicalProjectRoot, workspaceId)
    if (
      !isPathWithinRoot(targetPath, canonicalProjectRoot) ||
      !isSamePath(targetPath, expectedTargetPath)
    ) {
      throw new Error('Workspace manifest path is not a direct child of the project root')
    }
    return await this.prepareDirectoryReplacement(targetPath, canonicalProjectRoot, {
      requireEcOSWorkspace: false,
    })
  }

  private async prepareDirectoryReplacement(
    canonicalPath: string,
    projectRoot: string,
    options: { requireEcOSWorkspace: boolean },
  ): Promise<WorkspaceDirectoryReplacement | null> {
    if (isSamePath(canonicalPath, projectRoot)) {
      throw new Error('Refusing to replace the registered project root directly')
    }

    try {
      const pathStats = await stat(canonicalPath)
      if (!pathStats.isDirectory()) {
        throw new Error(`${canonicalPath} is not a directory`)
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null
      throw error
    }

    if (
      options.requireEcOSWorkspace &&
      !(await this.projectScopeProvider.isProjectDirectory(canonicalPath))
    ) {
      throw new Error('Refusing to replace a directory that is not an ECOS workspace')
    }
    await this.assertCanReplaceWorkspace(canonicalPath)

    const backupPath = await createUniqueReplacementBackupPath(canonicalPath)
    const id = randomUUID()
    const journalPath = this.replacementJournalPath(id)
    const journal: DirectoryReplacementJournalRecord = {
      backupPath,
      id,
      projectRoot,
      recoveryMode: 'rollback',
      state: 'preparing',
      targetPath: canonicalPath,
      version: 1,
    }
    await this.writeReplacementJournal(journalPath, journal)

    try {
      await rename(canonicalPath, backupPath)
      await this.writeReplacementJournal(journalPath, {
        ...journal,
        state: 'prepared',
      })
    } catch (error) {
      await this.recoverDirectoryReplacement(journalPath, journal).catch(() => undefined)
      throw error
    }

    this.directoryReplacements.set(id, {
      backupPath,
      journalPath,
      projectRoot,
      recoveryMode: journal.recoveryMode,
      targetPath: canonicalPath,
    })
    return {
      id,
      targetPath: canonicalPath,
      backupPath,
    }
  }

  async restoreProjectDirectoryReplacement(replacementId: string): Promise<void> {
    const replacement = this.requireDirectoryReplacement(replacementId)
    const { backupPath, targetPath } = replacement

    await this.assertCanReplaceWorkspace(targetPath)

    if (!(await pathExists(backupPath))) {
      throw new Error(
        `Workspace replacement backup is missing: ${backupPath}. Refusing to delete ${targetPath}.`,
      )
    }

    await rm(targetPath, { force: true, recursive: true })

    try {
      await rename(backupPath, targetPath)
      this.directoryReplacements.delete(replacementId)
      await this.removeReplacementJournal(replacement.journalPath).catch(() => undefined)
    } catch (error) {
      throw new Error(
        `Failed to restore workspace replacement backup from ${backupPath} to ${targetPath}.`,
        { cause: error },
      )
    }
  }

  async finalizeProjectDirectoryReplacement(replacementId: string): Promise<void> {
    const replacement = this.requireDirectoryReplacement(replacementId)
    await this.writeReplacementJournal(replacement.journalPath, {
      backupPath: replacement.backupPath,
      id: replacementId,
      projectRoot: replacement.projectRoot,
      recoveryMode: replacement.recoveryMode,
      state: 'committed',
      targetPath: replacement.targetPath,
      version: 1,
    })
    await rm(replacement.backupPath, { force: true, recursive: true })
    this.directoryReplacements.delete(replacementId)
    await this.removeReplacementJournal(replacement.journalPath).catch(() => undefined)
  }

  async retainProjectDirectoryReplacement(replacementId: string): Promise<void> {
    const replacement = this.requireDirectoryReplacement(replacementId)
    await this.writeReplacementJournal(replacement.journalPath, {
      backupPath: replacement.backupPath,
      id: replacementId,
      projectRoot: replacement.projectRoot,
      recoveryMode: replacement.recoveryMode,
      state: 'retained',
      targetPath: replacement.targetPath,
      version: 1,
    })
    this.directoryReplacements.delete(replacementId)
    await this.removeReplacementJournal(replacement.journalPath).catch(() => undefined)
  }

  async setProjectDirectoryReplacementRecoveryMode(
    replacementId: string,
    recoveryMode: Exclude<DirectoryReplacementRecoveryMode, 'rollback'>,
  ): Promise<void> {
    const replacement = this.requireDirectoryReplacement(replacementId)
    await this.writeReplacementJournal(replacement.journalPath, {
      backupPath: replacement.backupPath,
      id: replacementId,
      projectRoot: replacement.projectRoot,
      recoveryMode,
      state: 'prepared',
      targetPath: replacement.targetPath,
      version: 1,
    })
    replacement.recoveryMode = recoveryMode
  }

  async recoverProjectDirectoryReplacements(): Promise<void> {
    let entries: string[]
    try {
      entries = await readdir(this.replacementJournalDirectory)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return
      throw error
    }

    let firstError: unknown = null
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const journalPath = join(this.replacementJournalDirectory, entry)
      try {
        const journal = await this.readReplacementJournal(journalPath)
        await this.recoverDirectoryReplacement(journalPath, journal)
      } catch (error) {
        firstError ??= error
      }
    }
    if (firstError) throw firstError
  }

  getProjectDirectoryReplacement(
    replacementId: string,
  ): WorkspaceDirectoryReplacement & { projectRoot: string } {
    const replacement = this.requireDirectoryReplacement(replacementId)
    return {
      id: replacementId,
      targetPath: replacement.targetPath,
      backupPath: replacement.backupPath,
      projectRoot: replacement.projectRoot,
    }
  }

  private requireDirectoryReplacement(replacementId: string): DirectoryReplacementRecord {
    if (!replacementId) {
      throw new Error('Workspace replacement id is required')
    }

    const replacement = this.directoryReplacements.get(replacementId)
    if (!replacement) {
      throw new Error('Workspace replacement is missing or has already been completed')
    }

    if (
      !isPathWithinRoot(replacement.targetPath, replacement.projectRoot) ||
      !isPathWithinRoot(replacement.backupPath, replacement.projectRoot)
    ) {
      this.directoryReplacements.delete(replacementId)
      throw new Error(
        'Workspace replacement paths are outside the registered project root',
      )
    }

    return replacement
  }

  private replacementJournalPath(replacementId: string): string {
    return join(this.replacementJournalDirectory, `${replacementId}.json`)
  }

  private async writeReplacementJournal(
    journalPath: string,
    journal: DirectoryReplacementJournalRecord,
  ): Promise<void> {
    await mkdir(this.replacementJournalDirectory, { recursive: true })
    const temporaryPath = `${journalPath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, JSON.stringify(journal), 'utf8')
      await rename(temporaryPath, journalPath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private async readReplacementJournal(
    journalPath: string,
  ): Promise<DirectoryReplacementJournalRecord> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(journalPath, 'utf8'))
    } catch (error) {
      throw new Error(`Unable to read workspace replacement journal: ${journalPath}`, {
        cause: error,
      })
    }

    if (!isDirectoryReplacementJournalRecord(parsed)) {
      throw new Error(`Invalid workspace replacement journal: ${journalPath}`)
    }
    this.assertReplacementJournalPaths(parsed)
    return parsed
  }

  private async recoverDirectoryReplacement(
    journalPath: string,
    journal: DirectoryReplacementJournalRecord,
  ): Promise<void> {
    this.assertReplacementJournalPaths(journal)
    const references = await readManifestReplacementReferences(
      journal.projectRoot,
      journal.targetPath,
      journal.backupPath,
    )
    // Keep the durable journal and both directories for a later recovery attempt.
    if (references.status === 'unreadable') return
    if (journal.state === 'retained') {
      await this.removeReplacementJournal(journalPath)
      return
    }
    if (journal.state === 'committed') {
      await rm(journal.backupPath, { force: true, recursive: true })
      await this.removeReplacementJournal(journalPath)
      return
    }

    const backupExists = await pathExists(journal.backupPath)
    const targetExists = await pathExists(journal.targetPath)
    if (
      journal.recoveryMode === 'retain' &&
      references.status === 'ok' &&
      references.backupReferenced
    ) {
      await this.removeReplacementJournal(journalPath)
      return
    }
    if (
      journal.recoveryMode === 'delete' &&
      (references.status === 'missing' || !references.targetReferenced)
    ) {
      if (backupExists) await rm(journal.backupPath, { force: true, recursive: true })
      await this.removeReplacementJournal(journalPath)
      return
    }
    if (backupExists) {
      if (targetExists) {
        await rm(journal.targetPath, { force: true, recursive: true })
      }
      await rename(journal.backupPath, journal.targetPath)
    }
    await this.removeReplacementJournal(journalPath)
  }

  private assertReplacementJournalPaths(
    journal: DirectoryReplacementJournalRecord,
  ): void {
    if (
      !isAbsolute(journal.projectRoot) ||
      !isAbsolute(journal.targetPath) ||
      !isAbsolute(journal.backupPath) ||
      isSamePath(journal.targetPath, journal.projectRoot) ||
      !isPathWithinRoot(journal.targetPath, journal.projectRoot) ||
      !isPathWithinRoot(journal.backupPath, journal.projectRoot)
    ) {
      throw new Error('Workspace replacement journal paths are outside the project root')
    }
  }

  private async removeReplacementJournal(journalPath: string): Promise<void> {
    await rm(journalPath, { force: true })
  }

  async scanPdkDirectory(path: string): Promise<ScannedPdkDirectory> {
    return await this.projectScopeProvider.scanPdkDirectory(path)
  }

  async scanRtlDirectory(path: string): Promise<ScannedRtlDirectory> {
    return await scanRtlDirectoryFiles(path)
  }

  async discoverHdlModules(
    request: HdlModuleDiscoveryRequest,
  ): Promise<HdlModuleDiscoveryResult> {
    return await discoverHdlModulesFromSources(request)
  }

  async listDesignFiles(): Promise<WorkspaceDesignFileEntry[]> {
    const projectRoot = await this.projectScopeProvider.getProjectRoot()
    return await listWorkspaceDesignFiles(projectRoot)
  }

  async addDesignFiles(sourcePaths: string[]): Promise<WorkspaceDesignFileAddResult> {
    const projectRoot = await this.projectScopeProvider.getProjectRoot()
    const canonicalFilelist =
      await this.projectScopeProvider.requestWritableProjectPathAccess(
        getWorkspaceFilelistPath(projectRoot),
      )
    await this.assertCanWriteProjectTextFile(canonicalFilelist)
    return await addWorkspaceDesignFiles(projectRoot, sourcePaths)
  }

  async removeDesignFile(
    filelistEntry: string,
  ): Promise<WorkspaceDesignFileEntry | null> {
    const projectRoot = await this.projectScopeProvider.getProjectRoot()
    const canonicalFilelist =
      await this.projectScopeProvider.requestWritableProjectPathAccess(
        getWorkspaceFilelistPath(projectRoot),
      )
    await this.assertCanWriteProjectTextFile(canonicalFilelist)
    return await removeWorkspaceDesignFile(projectRoot, filelistEntry)
  }

  private async assertCanWriteProjectTextFile(canonicalPath: string): Promise<void> {
    const workspaceRoot = protectedWorkspaceRoot(canonicalPath)
    if (!workspaceRoot) return

    const relativePath = normalizeRelativePathForMatch(
      relative(workspaceRoot, canonicalPath),
    )
    if (
      relativePath === 'home/workspace.toml' ||
      (await pathExists(join(workspaceRoot, 'home', 'workspace.toml')))
    ) {
      throw new Error(WORKSPACE_CONFIGURATION_WRITE_BLOCKED_MESSAGE)
    }

    await this.assertWorkspaceRuntimeIdle(canonicalPath)
  }

  private async assertWorkspaceRuntimeIdle(canonicalPath: string): Promise<void> {
    const workspaceRoot = protectedWorkspaceRoot(canonicalPath)
    if (
      workspaceRoot &&
      (await this.runtimeMutationGuard?.isWorkspaceRuntimeActive(workspaceRoot))
    ) {
      throw new Error(WORKSPACE_RUNTIME_MUTATION_BLOCKED_MESSAGE)
    }
  }

  private async assertCanReplaceWorkspace(canonicalPath: string): Promise<void> {
    if (
      this.runtimeMutationGuard &&
      (await this.runtimeMutationGuard.isWorkspaceRuntimeActive(canonicalPath))
    ) {
      throw new Error(WORKSPACE_REPLACEMENT_BLOCKED_MESSAGE)
    }
  }
}
