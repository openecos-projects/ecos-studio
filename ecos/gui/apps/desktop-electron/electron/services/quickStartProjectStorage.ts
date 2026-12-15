import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { ProjectInitializer } from './projectManifestService'

const projectNamePattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const eccInitAllowedEntries = new Set(['project.json', 'ecc.toml', 'inputs', 'rtl'])

function validAttemptToken(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(token)
}

interface DirectoryIdentity {
  device: bigint
  inode: bigint
  birthTime: bigint
}

interface PendingProject {
  projectRoot: string
  attemptToken: string
  identity: DirectoryIdentity
}

export interface ExpectedQuickStartProjectMetadata {
  name?: string
  designName?: string
}

async function directoryIdentity(path: string): Promise<DirectoryIdentity> {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) throw new Error('Quick Start project directory was replaced.')
  return { device: info.dev, inode: info.ino, birthTime: info.birthtimeNs }
}

function sameIdentity(
  left: DirectoryIdentity | null,
  right: DirectoryIdentity | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.device === right.device &&
    left.inode === right.inode &&
    left.birthTime === right.birthTime
  )
}

async function stillOwnsDirectory(
  owner: PendingProject,
  path = owner.projectRoot,
): Promise<boolean> {
  return sameIdentity(await directoryIdentity(path).catch(() => null), owner.identity)
}

function isAlreadyExistsInitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : ''
  const message =
    'message' in error ? String((error as { message?: unknown }).message ?? '') : ''
  return (
    code === 'already_exists' ||
    code === 'EEXIST' ||
    /\balready_exists\b/i.test(message) ||
    /not empty/i.test(message)
  )
}

async function verifyInitializedQuickStartProjectIdentity(
  projectRoot: string,
  expected: ExpectedQuickStartProjectMetadata,
  initStartedAtMs: number,
): Promise<DirectoryIdentity | null> {
  try {
    const before = await directoryIdentity(projectRoot)
    const entries = await readdir(projectRoot)
    if (
      !entries.includes('project.json') ||
      entries.some((entry) => !eccInitAllowedEntries.has(entry))
    ) {
      return null
    }
    const manifestPath = join(projectRoot, 'project.json')
    const manifestStat = await lstat(manifestPath)
    if (!manifestStat.isFile() || manifestStat.mtimeMs < initStartedAtMs - 1_000) {
      return null
    }
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<
      string,
      unknown
    >
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (parsed.schema_version !== 1) return null
    if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length !== 0) return null
    const manifestRootPath = parsed.root_path
    if (typeof manifestRootPath !== 'string') return null
    const canonicalProjectRoot = await realpath(projectRoot)
    const canonicalManifestRoot = await realpath(manifestRootPath).catch(() =>
      resolve(manifestRootPath),
    )
    if (canonicalManifestRoot !== canonicalProjectRoot) return null
    const expectedName = expected.name ?? basename(projectRoot)
    if (typeof parsed.name !== 'string' || parsed.name !== expectedName) return null
    if (
      expected.designName &&
      (typeof parsed.design_name !== 'string' ||
        parsed.design_name !== expected.designName)
    ) {
      return null
    }
    const after = await directoryIdentity(projectRoot)
    return sameIdentity(before, after) ? after : null
  } catch {
    return null
  }
}

export class QuickStartProjectStorage {
  private readonly pending = new Map<string, PendingProject>()
  private readonly busyProjects = new Set<string>()

  constructor(private readonly root: string | undefined) {}

  async prepareQuickStartProject(name: unknown, attemptToken?: unknown): Promise<string> {
    if (!this.root || typeof name !== 'string' || !projectNamePattern.test(name)) {
      throw new Error('Invalid Quick Start project name.')
    }
    if (attemptToken !== undefined && !validAttemptToken(attemptToken)) {
      throw new Error('Invalid Quick Start attempt token.')
    }

    await mkdir(this.root, { recursive: true })
    const projectRoot = join(await realpath(this.root), name)
    // ECC init requires the directory to be completely empty.
    await mkdir(projectRoot, { recursive: false })
    this.pending.delete(projectRoot)
    if (attemptToken !== undefined) {
      this.pending.set(projectRoot, {
        projectRoot,
        attemptToken,
        identity: await directoryIdentity(projectRoot),
      })
    }
    return projectRoot
  }

  async withProjectCreation<T>(
    projectRoot: string,
    create: (initialize?: ProjectInitializer) => Promise<T>,
    expected: ExpectedQuickStartProjectMetadata = {},
  ): Promise<T> {
    const path = resolve(projectRoot)
    const owner = this.pending.get(path)
    if (!owner) return await create()
    if (this.busyProjects.has(path)) throw new Error('Quick Start project is busy.')

    this.busyProjects.add(path)
    try {
      return await create(async (initialize) => {
        if (!(await stillOwnsDirectory(owner))) {
          throw new Error('Quick Start project directory was replaced.')
        }
        const initStartedAtMs = Date.now()
        let initSucceeded = false
        let initError: unknown = null
        try {
          await initialize()
          initSucceeded = true
        } catch (error) {
          initError = error
          throw error
        } finally {
          if (!(await stillOwnsDirectory(owner))) {
            // ECC can exchange our empty directory before reporting a post-exchange
            // fsync error. Adopt a replacement inode ONLY when ECC succeeded OR
            // the exact same verified directory matches a freshly initialized Quick Start manifest.
            const verified = initSucceeded
              ? await directoryIdentity(path).catch(() => null)
              : !isAlreadyExistsInitError(initError)
                ? await verifyInitializedQuickStartProjectIdentity(
                    path,
                    expected,
                    initStartedAtMs,
                  )
                : null
            if (verified) owner.identity = verified
          }
        }
      })
    } finally {
      this.busyProjects.delete(path)
    }
  }

  async settleQuickStartProject(
    projectRoot: unknown,
    attemptToken: unknown,
    action: 'finalize' | 'cleanup',
  ): Promise<boolean> {
    if (
      !this.root ||
      typeof projectRoot !== 'string' ||
      !validAttemptToken(attemptToken)
    ) {
      return false
    }

    const directory = resolve(projectRoot)
    const canonicalRoot = await realpath(this.root).catch(() => null)
    if (
      !canonicalRoot ||
      (dirname(directory) !== canonicalRoot && dirname(directory) !== resolve(this.root))
    ) {
      return false
    }

    const candidate = join(canonicalRoot, basename(directory))
    const owner = this.pending.get(candidate)
    if (owner?.attemptToken !== attemptToken || this.busyProjects.has(candidate))
      return false

    this.busyProjects.add(candidate)
    try {
      if (!(await stillOwnsDirectory(owner))) {
        this.pending.delete(candidate)
        return false
      }
      if (action === 'cleanup') {
        const stagedPath = join(
          canonicalRoot,
          `.${basename(candidate)}.qs-cleanup-${randomUUID()}`,
        )
        await rename(candidate, stagedPath)
        if (!(await stillOwnsDirectory(owner, stagedPath))) {
          this.pending.delete(candidate)
          const occupied = await lstat(candidate).then(
            () => true,
            () => false,
          )
          if (occupied) {
            throw new Error(
              `Quick Start cleanup aborted because ${candidate} was replaced; foreign directory preserved at ${stagedPath}.`,
            )
          }
          try {
            await rename(stagedPath, candidate)
          } catch (restoreError) {
            throw new Error(
              `Quick Start cleanup aborted because ${candidate} was replaced; failed to restore foreign directory from ${stagedPath}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
            )
          }
          return false
        }
        await rm(stagedPath, { recursive: true, force: true })
      }
      this.pending.delete(candidate)
      return true
    } finally {
      this.busyProjects.delete(candidate)
    }
  }
}
