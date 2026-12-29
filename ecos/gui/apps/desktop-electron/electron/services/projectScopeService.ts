import { lstat, opendir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path'
import {
  type PdkDetectedFiles,
  type ProjectManifest,
  type ScannedPdkDirectory,
} from '@ecos-studio/shared'
import { requireWindowScopeId } from './windowScopeContext'
import { isPathWithinRoot, resolveWorkspaceFilesystemPath } from './pathScope'
import { normalizeFrontendFilelistToken } from './frontendFilelist'
import { canonicalPdkFamilyId } from './ics55Pdk'

const REQUIRED_PROJECT_FILES = ['flow.json']
// A workspace persists its configuration as either home/params.toml (preferred)
// or home/parameters.json (JSON workspaces, including ecc-fe).
const WORKSPACE_CONFIG_FILES = ['params.toml', 'parameters.json']
const PDK_RESOURCE_FILE_EXTENSIONS = ['.lef', '.lib', '.liberty']
const FRONTEND_EXTRA_ROOT_PATH_FIELDS = [
  'sim_soc_root',
  'sim_programs_dir',
  'sim_tests_dir',
]
const FRONTEND_FILELIST_FIELDS = ['cpu_filelist', 'soc_filelist', 'input_filelist']

interface ProjectReadScope {
  projectRoot: string
  workspaceRoots: string[]
}

interface RegisteredRoot {
  path: string
  owner?: { projectRoot: string; workspaceRoots: string[]; controller: AbortController }
}

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

function projectRootNotRegisteredError(): Error {
  return codedError('Project root is not registered', 'PROJECT_ROOT_NOT_REGISTERED')
}

function projectPathAccessDeniedError(candidatePath: string, scope: string): Error {
  return codedError(
    `Refusing to grant access outside current project ${scope}: ${candidatePath}`,
    'PROJECT_PATH_ACCESS_DENIED',
  )
}

export interface ProjectReadGrantProvider {
  get(projectRoot: string): Promise<string[]>
  set(projectRoot: string, roots: string[]): Promise<void>
}

export interface ProjectScopeServiceOptions {
  loadProjectManifest?: (projectRoot: string) => Promise<ProjectManifest>
  readGrantProvider?: ProjectReadGrantProvider
}

async function canonicalizeExistingPath(path: string): Promise<string> {
  return await realpath(path)
}

async function canonicalizeExistingDirectory(path: string): Promise<string> {
  const canonicalPath = await canonicalizeExistingPath(path)
  const pathStats = await stat(canonicalPath)

  if (!pathStats.isDirectory()) {
    throw new Error(`${canonicalPath} is not a directory`)
  }

  return canonicalPath
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === code
  )
}

function pathsEqual(leftPath: string, rightPath: string): boolean {
  return relative(resolve(leftPath), resolve(rightPath)) === ''
}

function uniquePaths(paths: string[]): string[] {
  const unique: string[] = []
  for (const path of paths) {
    if (!unique.some((candidate) => pathsEqual(candidate, path))) unique.push(path)
  }
  return unique
}

function isSafeExternalReadRoot(path: string, projectRoot: string): boolean {
  // An external source root must not contain the workspace itself. This rejects
  // filesystem roots, home directories, and other overly broad ancestors.
  return !isPathWithinRoot(projectRoot, path)
}

async function canonicalizePotentialPathWithinRoot(
  path: string,
  rootPath: string,
): Promise<string> {
  const candidatePath = resolve(path)

  if (!isPathWithinRoot(candidatePath, rootPath)) {
    throw projectPathAccessDeniedError(candidatePath, 'root')
  }

  const relativePath = relative(rootPath, candidatePath)
  if (!relativePath) {
    try {
      return await realpath(rootPath)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return rootPath
      throw error
    }
  }

  const segments = relativePath.split(/[\\/]+/).filter(Boolean)
  let resolvedPrefix = rootPath
  let lexicalPrefix = rootPath

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    lexicalPrefix = join(lexicalPrefix, segment)

    try {
      resolvedPrefix = await realpath(lexicalPrefix)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        return join(resolvedPrefix, ...segments.slice(index))
      }

      throw error
    }
  }

  return resolvedPrefix
}

/** Scope access to an already authorized root, independently of any window. */
export async function authorizePathWithinProjectRoot(
  path: string,
  root: string,
): Promise<string> {
  const candidatePath = resolve(path)
  if (!isPathWithinRoot(candidatePath, root)) {
    throw projectPathAccessDeniedError(candidatePath, 'root')
  }

  const canonicalPath = await canonicalizePotentialPathWithinRoot(path, root)
  if (!isPathWithinRoot(canonicalPath, root)) {
    throw projectPathAccessDeniedError(candidatePath, 'root')
  }
  return canonicalPath
}

async function manifestWorkspaceRoots(
  manifest: ProjectManifest,
  projectRoot: string,
): Promise<string[]> {
  const manifestRoot = await canonicalizeExistingDirectory(manifest.root_path)
  if (!pathsEqual(manifestRoot, projectRoot)) {
    throw new Error('Project read root manifest does not match the requested directory')
  }

  return await Promise.all(
    manifest.workspaces.map(async (workspace) => {
      const absolute = isAbsolute(workspace.workspace_path)
      const workspacePath = await resolveWorkspaceFilesystemPath(
        projectRoot,
        workspace.workspace_path,
      )
      if (!absolute && !isPathWithinRoot(workspacePath, projectRoot)) {
        throw new Error(
          'Project read root manifest contains a relative workspace path escape',
        )
      }
      if (
        pathsEqual(workspacePath, projectRoot) ||
        pathsEqual(workspacePath, join(projectRoot, 'runs')) ||
        isPathWithinRoot(projectRoot, workspacePath)
      ) {
        throw new Error('Project read root manifest contains a protected workspace path')
      }
      try {
        return await canonicalizeExistingDirectory(workspacePath)
      } catch (error) {
        if (isNodeErrorWithCode(error, 'ENOENT')) return workspacePath
        throw error
      }
    }),
  )
}

async function scanTopLevelEntries(path: string): Promise<PdkDetectedFiles> {
  const directories: string[] = []
  const files: string[] = []

  const maxDepth = 4
  const maxEntries = 5000
  let visited = 0
  async function walk(
    currentPath: string,
    relativeDirectory = '',
    depth = 0,
  ): Promise<void> {
    if (depth > maxDepth || visited >= maxEntries) return
    for await (const entry of await opendir(currentPath)) {
      if (visited >= maxEntries) break
      visited++
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name
      const entryPath = join(currentPath, entry.name)

      if (entry.isDirectory()) {
        directories.push(relativePath)
        await walk(entryPath, relativePath, depth + 1)
        continue
      }

      if (entry.isFile() && isPdkResourceFile(entry.name)) {
        files.push(relativePath)
      }
    }
  }

  await walk(path)

  return {
    directories: directories.sort((left, right) => left.localeCompare(right)),
    files: files.sort((left, right) => left.localeCompare(right)),
  }
}

function isPdkResourceFile(path: string): boolean {
  const lower = path.toLowerCase()
  return PDK_RESOURCE_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

async function isProjectDirectoryCandidate(path: string): Promise<boolean> {
  try {
    if ((await stat(`${path}/project.json`)).isFile()) return true
  } catch {
    // Continue checking the historical workspace shape below.
  }

  try {
    if ((await stat(`${path}/runs`)).isDirectory()) return true
  } catch {
    // Continue checking the current workspace shape below.
  }

  const homeDirectory = `${path}/home`

  try {
    const homeStats = await stat(homeDirectory)

    if (!homeStats.isDirectory()) {
      return false
    }
  } catch {
    return false
  }

  const requiredFileChecks = await Promise.all(
    REQUIRED_PROJECT_FILES.map(async (fileName) => {
      try {
        const fileStats = await stat(`${homeDirectory}/${fileName}`)
        return fileStats.isFile()
      } catch {
        return false
      }
    }),
  )
  if (!requiredFileChecks.every(Boolean)) {
    return false
  }

  const configFileChecks = await Promise.all(
    WORKSPACE_CONFIG_FILES.map(async (fileName) => {
      try {
        const fileStats = await stat(`${homeDirectory}/${fileName}`)
        return fileStats.isFile()
      } catch {
        return false
      }
    }),
  )
  return configFileChecks.some(Boolean)
}

function getPathLeafName(path: string): string | null {
  const trimmedPath = path.replace(/[\\/]+$/, '')
  const leafName = win32.basename(trimmedPath)

  return leafName || null
}

export class ProjectScopeService {
  private readonly rootRegistrations = new Map<number, symbol>()
  private readonly managementRegistrations = new Map<number, symbol>()
  private readonly windowGenerationByWindowId = new Map<number, number>()
  private readonly rootsByWindowId = new Map<number, RegisteredRoot>()
  private readonly readScopesByWindowId = new Map<number, ProjectReadScope>()
  private readonly verifiedWorkspaceRootsByWindowId = new Map<
    number,
    Map<string, string[]>
  >()
  private readonly projectManagementReadScopesByWindowId = new Map<
    number,
    ProjectReadScope
  >()
  private readonly extraRootsByWindowId = new Map<number, string[]>()
  private readonly pendingExtraRootsByWindowId = new Map<number, string[]>()
  private readonly approvedExtraRootsByProject = new Map<string, string[]>()
  private readonly loadProjectManifest: ProjectScopeServiceOptions['loadProjectManifest']
  private readonly readGrantProvider: ProjectReadGrantProvider | undefined

  constructor(options: ProjectScopeServiceOptions = {}) {
    this.loadProjectManifest = options.loadProjectManifest
    this.readGrantProvider = options.readGrantProvider
  }

  async resolveProjectRoot(path: string): Promise<string> {
    return await canonicalizeExistingDirectory(path)
  }

  async resolveProjectCreationRoot(path: string): Promise<string> {
    const requested = resolve(path)
    try {
      return await canonicalizeExistingDirectory(requested)
    } catch (error) {
      if (!isNodeErrorWithCode(error, 'ENOENT')) throw error
    }

    const missingSegments: string[] = []
    let candidate = requested
    let existingRoot: string
    while (true) {
      try {
        existingRoot = await canonicalizeExistingDirectory(candidate)
        break
      } catch (error) {
        if (!isNodeErrorWithCode(error, 'ENOENT')) throw error
        const parent = dirname(candidate)
        if (parent === candidate) throw error
        missingSegments.unshift(basename(candidate))
        candidate = parent
      }
    }

    const canonicalTarget = await canonicalizePotentialPathWithinRoot(
      join(existingRoot, ...missingSegments),
      existingRoot,
    )
    if (!isPathWithinRoot(canonicalTarget, existingRoot)) {
      throw projectPathAccessDeniedError(canonicalTarget, 'root')
    }
    return canonicalTarget
  }

  async canonicalizeProjectTarget(
    requestedProjectRoot: string,
    requestedTarget: string,
  ): Promise<{ projectRoot: string; targetDirectory: string }> {
    const projectRoot = resolve(requestedProjectRoot)
    const targetDirectory = resolve(requestedTarget)
    if (pathsEqual(projectRoot, targetDirectory)) {
      const parent = await canonicalizeExistingDirectory(dirname(projectRoot))
      const canonical = await canonicalizePotentialPathWithinRoot(projectRoot, parent)
      return { projectRoot: canonical, targetDirectory: canonical }
    }

    // The creation journal canonicalizes its target before `ecc init` runs,
    // so a brand-new project root may not exist yet; resolve it with
    // creation-root semantics instead of requiring an existing directory.
    const canonicalRoot = await this.resolveProjectCreationRoot(projectRoot)
    const canonicalTarget = await canonicalizePotentialPathWithinRoot(
      targetDirectory,
      canonicalRoot,
    )
    if (!isPathWithinRoot(canonicalTarget, canonicalRoot)) {
      throw new Error('Workspace creation target is outside the Project root.')
    }
    return { projectRoot: canonicalRoot, targetDirectory: canonicalTarget }
  }

  getRegisteredProjectRoot(windowId: number): string | undefined {
    return this.rootsByWindowId.get(windowId)?.path
  }

  async getProjectRoot(): Promise<string> {
    const root = this.getRegisteredProjectRoot(requireWindowScopeId())
    if (!root) {
      throw projectRootNotRegisteredError()
    }

    return root
  }

  /** Reopening the same workspace resets file grants while the renderer reloads
   * them. Keep only its verified owner for reports that recheck the manifest. */
  managedWorkspaceScope() {
    const root = this.rootsByWindowId.get(requireWindowScopeId())
    if (!root?.owner) return null
    return {
      projectRoot: root.owner.projectRoot,
      workspacePath: root.path,
      signal: root.owner.controller.signal,
    }
  }

  windowGeneration(windowId = requireWindowScopeId()): number {
    return this.windowGenerationByWindowId.get(windowId) ?? 0
  }

  private assertGeneration(windowId: number, generation: number) {
    if (this.windowGeneration(windowId) !== generation)
      throw projectRootNotRegisteredError()
  }

  // Workspace exclusions outlive replaceable read grants and owner snapshots.
  // A local manifest at a destination cannot turn it back into a Studio project.
  private recordVerifiedWorkspaceRoots(
    windowId: number,
    generation: number,
    ownerRoot: string,
    workspaceRoots: readonly string[],
  ) {
    if (this.windowGeneration(windowId) !== generation) return
    const owners =
      this.verifiedWorkspaceRootsByWindowId.get(windowId) ?? new Map<string, string[]>()
    owners.set(
      ownerRoot,
      uniquePaths([...(owners.get(ownerRoot) ?? []), ...workspaceRoots]),
    )
    this.verifiedWorkspaceRootsByWindowId.set(windowId, owners)
  }

  recordManagedWorkspaceRoots(
    ownerRoot: string,
    workspaceRoots: readonly string[],
  ): void {
    const windowId = requireWindowScopeId()
    this.recordVerifiedWorkspaceRoots(
      windowId,
      this.windowGeneration(windowId),
      resolve(ownerRoot),
      workspaceRoots.map((root) => resolve(ownerRoot, root)),
    )
  }

  private async inspectOwner(root: string) {
    if (!this.loadProjectManifest) return
    try {
      // A workspace without a manifest must not trigger backend project discovery.
      if (!(await lstat(join(root, 'project.json'))).isFile()) return
      const manifest = await this.loadProjectManifest(root)
      return await manifestWorkspaceRoots(manifest, root)
    } catch {
      // Direct registration also supports legacy workspaces without project.json.
    }
  }

  managedWorkspaceRoots(): string[] {
    const windowId = requireWindowScopeId()
    const active = this.rootsByWindowId.get(windowId)
    const verified = this.verifiedWorkspaceRootsByWindowId.get(windowId)
    return uniquePaths([
      ...Array.from(verified?.values() ?? []).flat(),
      ...(active?.owner ? [active.path, ...active.owner.workspaceRoots] : []),
      ...(this.readScopesByWindowId.get(windowId)?.workspaceRoots ?? []),
      ...(this.projectManagementReadScopesByWindowId.get(windowId)?.workspaceRoots ?? []),
    ])
  }

  private replaceRegisteredRoot(windowId: number, path?: string): void {
    const previous = this.rootsByWindowId.get(windowId)
    if (path) this.rootsByWindowId.set(windowId, { path })
    else this.rootsByWindowId.delete(windowId)
    previous?.owner?.controller.abort()
  }

  async registerProjectRoot(path: string): Promise<string> {
    const windowId = requireWindowScopeId()
    const registration = Symbol()
    this.rootRegistrations.set(windowId, registration)
    const generation = this.windowGeneration(windowId)
    const canonicalPath = await this.resolveProjectRoot(path)
    const candidateExtraRoots = (await detectFrontendExtraRoots(canonicalPath)).filter(
      (root) => isSafeExternalReadRoot(root, canonicalPath),
    )
    const persistedRoots = await this.readGrantProvider?.get(canonicalPath)
    const approvedRoots = uniquePaths([
      ...(this.approvedExtraRootsByProject.get(canonicalPath) ?? []),
      ...(persistedRoots ?? []),
    ]).filter((root) =>
      candidateExtraRoots.some((candidate) => pathsEqual(candidate, root)),
    )
    const pendingRoots = candidateExtraRoots.filter(
      (candidate) => !approvedRoots.some((root) => pathsEqual(candidate, root)),
    )

    const roots = await this.inspectOwner(canonicalPath)
    this.assertGeneration(windowId, generation)
    if (this.rootRegistrations.get(windowId) !== registration)
      throw projectRootNotRegisteredError()
    if (roots)
      this.recordVerifiedWorkspaceRoots(windowId, generation, canonicalPath, roots)
    if (this.getRegisteredProjectRoot(windowId) !== canonicalPath)
      this.replaceRegisteredRoot(windowId, canonicalPath)
    this.extraRootsByWindowId.set(windowId, approvedRoots)
    this.pendingExtraRootsByWindowId.set(windowId, pendingRoots)
    this.approvedExtraRootsByProject.set(canonicalPath, approvedRoots)
    this.readScopesByWindowId.delete(windowId)
    return canonicalPath
  }

  async listPendingExternalReadRoots(): Promise<string[]> {
    return [...(this.pendingExtraRootsByWindowId.get(requireWindowScopeId()) ?? [])]
  }

  async approvePendingExternalReadRoots(
    expectedProjectRoot: string,
    expectedRoots: string[],
  ): Promise<string[]> {
    const windowId = requireWindowScopeId()
    const projectRoot = this.getRegisteredProjectRoot(windowId)
    if (!projectRoot) {
      throw projectRootNotRegisteredError()
    }
    if (!pathsEqual(projectRoot, expectedProjectRoot)) {
      throw new Error('External read approval no longer matches the active project')
    }

    const pendingRoots = this.pendingExtraRootsByWindowId.get(windowId) ?? []
    if (pendingRoots.length === 0) return []
    if (
      pendingRoots.length !== expectedRoots.length ||
      pendingRoots.some(
        (root) => !expectedRoots.some((expectedRoot) => pathsEqual(root, expectedRoot)),
      )
    ) {
      throw new Error('External read approval no longer matches the pending roots')
    }

    const approvedRoots = uniquePaths([
      ...(this.extraRootsByWindowId.get(windowId) ?? []),
      ...pendingRoots,
    ])
    this.extraRootsByWindowId.set(windowId, approvedRoots)
    this.pendingExtraRootsByWindowId.set(windowId, [])
    this.approvedExtraRootsByProject.set(projectRoot, approvedRoots)
    await this.readGrantProvider?.set(projectRoot, approvedRoots)
    return [...pendingRoots]
  }

  /**
   * Allows a managed workspace to read its containing project without replacing
   * the active workspace root used by WorkspaceResourceService.
   */
  async registerProjectReadRoot(path: string): Promise<string> {
    const windowId = requireWindowScopeId()
    const generation = this.windowGeneration(windowId)
    const registration = this.rootsByWindowId.get(windowId)
    if (!registration) {
      throw projectRootNotRegisteredError()
    }

    const activeProjectRoot = registration.path
    const canonicalPath = await this.resolveProjectRoot(path)
    if (this.rootsByWindowId.get(windowId) !== registration)
      throw projectRootNotRegisteredError()
    if (pathsEqual(canonicalPath, activeProjectRoot)) {
      this.replaceRegisteredRoot(windowId, activeProjectRoot)
      this.readScopesByWindowId.delete(windowId)
      return canonicalPath
    }
    let manifest: ProjectManifest
    try {
      if (!this.loadProjectManifest) {
        throw new Error('Project Manifest loader is unavailable')
      }
      manifest = await this.loadProjectManifest(canonicalPath)
    } catch (error) {
      throw new Error(
        `Project read root must have a valid project.json: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    const workspaceRoots = await manifestWorkspaceRoots(manifest, canonicalPath)
    if (
      !workspaceRoots.some((workspaceRoot) =>
        pathsEqual(workspaceRoot, activeProjectRoot),
      )
    ) {
      throw new Error('Project read root manifest does not declare the active workspace')
    }

    if (this.rootsByWindowId.get(windowId) !== registration)
      throw projectRootNotRegisteredError()
    this.recordVerifiedWorkspaceRoots(windowId, generation, canonicalPath, workspaceRoots)
    if (registration.owner?.projectRoot !== canonicalPath) {
      registration.owner?.controller.abort()
      registration.owner = {
        projectRoot: canonicalPath,
        workspaceRoots,
        controller: new AbortController(),
      }
    } else {
      registration.owner.workspaceRoots = workspaceRoots
    }
    this.readScopesByWindowId.set(windowId, {
      projectRoot: canonicalPath,
      workspaceRoots,
    })
    return canonicalPath
  }

  /**
   * Grants Project Management read access to any selected project without
   * requiring it to declare the active workspace. Project Management is a
   * project browser: the selected project is independent of whichever
   * workspace is currently open. The granted scope covers the project manifest
   * and the workspace roots declared by that manifest, matching what the
   * project comparison service reads.
   */
  async registerProjectManagementReadRoot(path: string): Promise<string> {
    const windowId = requireWindowScopeId()
    const registration = Symbol()
    this.managementRegistrations.set(windowId, registration)
    const generation = this.windowGeneration(windowId)
    const canonicalPath = await this.resolveProjectRoot(path)
    let manifest: ProjectManifest
    try {
      if (!this.loadProjectManifest) {
        throw new Error('Project Manifest loader is unavailable')
      }
      manifest = await this.loadProjectManifest(canonicalPath)
    } catch (error) {
      throw new Error(
        `Project read root must have a valid project.json: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    const workspaceRoots = await manifestWorkspaceRoots(manifest, canonicalPath)
    this.assertGeneration(windowId, generation)
    if (this.managementRegistrations.get(windowId) !== registration)
      throw projectRootNotRegisteredError()
    this.recordVerifiedWorkspaceRoots(windowId, generation, canonicalPath, workspaceRoots)

    this.projectManagementReadScopesByWindowId.set(windowId, {
      projectRoot: canonicalPath,
      workspaceRoots,
    })
    return canonicalPath
  }

  async authorizeProjectManagementReadRoot(path: string): Promise<string> {
    const windowId = requireWindowScopeId()
    const generation = this.windowGeneration(windowId)
    const canonicalPath = await this.resolveProjectRoot(path)
    this.assertGeneration(windowId, generation)
    const hasExactScope = () =>
      this.getRegisteredProjectRoot(windowId) === canonicalPath ||
      this.readScopesByWindowId.get(windowId)?.projectRoot === canonicalPath ||
      this.projectManagementReadScopesByWindowId.get(windowId)?.projectRoot ===
        canonicalPath
    if (hasExactScope()) {
      if (this.loadProjectManifest) {
        let workspaceRoots: string[] | undefined
        try {
          const manifest = await this.loadProjectManifest(canonicalPath)
          workspaceRoots = await manifestWorkspaceRoots(manifest, canonicalPath)
        } catch {
          // An authorized legacy workspace may have no project manifest.
        }
        this.assertGeneration(windowId, generation)
        if (!hasExactScope())
          throw projectPathAccessDeniedError(canonicalPath, 'project management scope')
        if (workspaceRoots)
          this.recordVerifiedWorkspaceRoots(
            windowId,
            generation,
            canonicalPath,
            workspaceRoots,
          )
      }
      return canonicalPath
    }

    // Project Management may inspect the project that owns the active workspace.
    // The active root is a workspace after opening one, so exact-root checks above
    // cannot authorize its containing project.
    const activeRegistration = this.rootsByWindowId.get(windowId)
    if (activeRegistration && this.loadProjectManifest) {
      try {
        const manifest = await this.loadProjectManifest(canonicalPath)
        const workspaceRoots = await manifestWorkspaceRoots(manifest, canonicalPath)
        if (
          this.windowGeneration(windowId) === generation &&
          this.rootsByWindowId.get(windowId) === activeRegistration &&
          workspaceRoots.some((root) => pathsEqual(root, activeRegistration.path))
        ) {
          this.recordVerifiedWorkspaceRoots(
            windowId,
            generation,
            canonicalPath,
            workspaceRoots,
          )
          return canonicalPath
        }
      } catch {
        // Fall through to the existing project-management scope error.
      }
    }

    throw projectPathAccessDeniedError(canonicalPath, 'project management scope')
  }

  async clearProjectRoot(): Promise<void> {
    const windowId = requireWindowScopeId()
    this.rootRegistrations.delete(windowId)
    this.replaceRegisteredRoot(windowId)
    this.extraRootsByWindowId.delete(windowId)
    this.pendingExtraRootsByWindowId.delete(windowId)
    this.readScopesByWindowId.delete(windowId)
  }

  clearWindow(windowId: number): void {
    this.rootRegistrations.delete(windowId)
    this.managementRegistrations.delete(windowId)
    this.windowGenerationByWindowId.set(windowId, this.windowGeneration(windowId) + 1)
    this.replaceRegisteredRoot(windowId)
    this.extraRootsByWindowId.delete(windowId)
    this.pendingExtraRootsByWindowId.delete(windowId)
    this.readScopesByWindowId.delete(windowId)
    this.projectManagementReadScopesByWindowId.delete(windowId)
    this.verifiedWorkspaceRootsByWindowId.delete(windowId)
  }

  async requestProjectPathAccess(path: string): Promise<string> {
    const windowId = requireWindowScopeId()
    const activeProjectRoot = this.getRegisteredProjectRoot(windowId)
    if (!activeProjectRoot) {
      throw projectRootNotRegisteredError()
    }

    const candidatePath = resolve(path)
    const readScope = this.readScopesByWindowId.get(windowId)
    const projectManagementReadScope =
      this.projectManagementReadScopesByWindowId.get(windowId)
    const extraRoots = this.extraRootsByWindowId.get(windowId) ?? []
    const roots = [activeProjectRoot, ...extraRoots]
    if (readScope) {
      if (pathsEqual(candidatePath, join(readScope.projectRoot, 'project.json'))) {
        roots.push(readScope.projectRoot)
      } else {
        roots.push(...readScope.workspaceRoots)
      }
    }
    if (projectManagementReadScope) {
      if (
        pathsEqual(
          candidatePath,
          join(projectManagementReadScope.projectRoot, 'project.json'),
        )
      ) {
        roots.push(projectManagementReadScope.projectRoot)
      } else {
        roots.push(...projectManagementReadScope.workspaceRoots)
      }
    }

    let matchedLexicalRoot = false
    for (const root of roots) {
      if (!isPathWithinRoot(candidatePath, root)) continue
      matchedLexicalRoot = true
      const canonicalPath = await canonicalizePotentialPathWithinRoot(path, root)
      if (isPathWithinRoot(canonicalPath, root)) return canonicalPath
    }

    if (matchedLexicalRoot || extraRoots.length > 0) {
      throw projectPathAccessDeniedError(candidatePath, 'scope')
    }

    throw projectPathAccessDeniedError(candidatePath, 'root')
  }

  /**
   * Mutating APIs must stay within the active workspace even when a managed
   * project has supplied additional read-only artifact roots.
   */
  async requestWritableProjectPathAccess(path: string): Promise<string> {
    const activeProjectRoot = await this.getProjectRoot()
    return await authorizePathWithinProjectRoot(path, activeProjectRoot)
  }

  async isProjectDirectory(path: string): Promise<boolean> {
    try {
      const canonicalPath = await canonicalizeExistingDirectory(path)
      return await isProjectDirectoryCandidate(canonicalPath)
    } catch {
      return false
    }
  }

  async scanPdkDirectory(path: string): Promise<ScannedPdkDirectory> {
    const canonicalPath = await canonicalizeExistingDirectory(path)
    const detectedFiles = await scanTopLevelEntries(canonicalPath)

    let name = getPathLeafName(canonicalPath) || 'Unknown PDK'
    let description = ''
    let techNode = ''
    let pdkId = canonicalPdkFamilyId(name.toLowerCase().replace(/[^a-z0-9]+/g, '_'))

    if (
      detectedFiles.directories.includes('prtech') &&
      detectedFiles.directories.includes('IP')
    ) {
      name = 'ics55'
      description = 'ICSPROUT 55nm process library (auto-detected)'
      techNode = '55nm'
      pdkId = 'ics55'
    } else if (
      detectedFiles.directories.some((directory) => directory.startsWith('sky130'))
    ) {
      name = 'SkyWater SKY130 PDK'
      description = 'SkyWater 130nm open-source PDK (auto-detected)'
      techNode = '130nm'
      pdkId = 'sky130'
    } else if (
      detectedFiles.files.some((fileName) => fileName.endsWith('.lef')) ||
      detectedFiles.files.some((fileName) => fileName.endsWith('.lib'))
    ) {
      description = 'Process library files detected'
    }

    return {
      canonicalPath,
      name,
      description,
      techNode,
      pdkId,
      detectedFiles,
    }
  }
}

async function detectFrontendExtraRoots(projectRoot: string): Promise<string[]> {
  const parametersPath = join(projectRoot, 'home', 'parameters.json')
  let parameters: Record<string, unknown>
  try {
    parameters = JSON.parse(await readFile(parametersPath, 'utf8')) as Record<
      string,
      unknown
    >
  } catch {
    return []
  }

  if (parameters['Design Tool'] !== 'frontend') return []

  const roots = new Set<string>()
  await Promise.all(
    FRONTEND_EXTRA_ROOT_PATH_FIELDS.map(async (field) => {
      const value = parameters[field]
      if (typeof value !== 'string' || !value.trim()) return
      try {
        const path = resolve(value)
        const pathStats = await stat(path)
        roots.add(
          await canonicalizeExistingDirectory(
            pathStats.isDirectory() ? path : dirname(path),
          ),
        )
      } catch {
        // Optional frontend inputs may be stale; ecc-fe reports required inputs.
      }
    }),
  )
  await Promise.all(
    FRONTEND_FILELIST_FIELDS.map(async (field) => {
      const value = parameters[field]
      if (typeof value !== 'string' || !value.trim()) return
      try {
        const filelistPath = resolve(value)
        const filelistRoot = dirname(await canonicalizeExistingPath(filelistPath))
        for (const sourceRoot of await readFrontendFilelistSourceRoots(
          filelistPath,
          filelistRoot,
          projectRoot,
        )) {
          roots.add(sourceRoot)
        }
      } catch {
        // Optional frontend filelists may be stale; ecc-fe reports required inputs.
      }
    }),
  )

  roots.delete(projectRoot)
  return [...roots].filter((root) => !isPathWithinRoot(root, projectRoot))
}

async function readFrontendFilelistSourceRoots(
  filelistPath: string,
  filelistRoot: string,
  projectRoot: string,
): Promise<string[]> {
  const raw = await readFile(filelistPath, 'utf8')
  const roots = new Set<string>()
  const pending: Array<{ path: string; root: string }> = [
    { path: filelistPath, root: filelistRoot },
  ]
  const visited = new Set<string>()

  while (pending.length) {
    const current = pending.pop()
    if (!current) break
    let canonicalFilelist: string
    try {
      canonicalFilelist = await canonicalizeExistingPath(current.path)
    } catch {
      continue
    }
    if (visited.has(canonicalFilelist)) continue
    visited.add(canonicalFilelist)

    let content: string
    try {
      content =
        current.path === filelistPath ? raw : await readFile(canonicalFilelist, 'utf8')
    } catch {
      continue
    }
    for (const line of content.split(/\r?\n/)) {
      const token = normalizeFrontendFilelistToken(line)
      if (!token) continue
      if (token.startsWith('+incdir+')) {
        const incdir = token.slice('+incdir+'.length).trim()
        if (incdir) {
          try {
            roots.add(await canonicalizeExistingDirectory(resolve(current.root, incdir)))
          } catch {
            // Ignore stale include directories.
          }
        }
        continue
      }
      if (token.startsWith('-f')) {
        const includePath = token.slice(2).trim()
        if (includePath) {
          const resolvedInclude = resolve(current.root, includePath)
          pending.push({
            path: resolvedInclude,
            root: dirname(resolvedInclude),
          })
        }
        continue
      }
      if (!/\.(sv|svh|v|vh|f|fl|filelist)$/i.test(token)) continue
      const resolvedPath = resolve(current.root, token)
      if (/\.(f|fl|filelist)$/i.test(token)) {
        pending.push({ path: resolvedPath, root: dirname(resolvedPath) })
        continue
      }
      try {
        const sourcePath = await canonicalizeExistingPath(resolvedPath)
        const sourceRoot = dirname(sourcePath)
        // Sources often sit beside the project. Offer those specific files for
        // approval without exposing the whole ancestor directory and its siblings.
        if (!(await stat(sourcePath)).isFile()) continue
        roots.add(
          isSafeExternalReadRoot(sourceRoot, projectRoot) ? sourceRoot : sourcePath,
        )
      } catch {
        // Ignore stale entries; ecc-fe reports required missing inputs.
      }
    }
  }

  return [...roots]
}
