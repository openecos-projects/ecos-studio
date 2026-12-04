import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  resolve,
  sep,
} from 'node:path'
import type {
  StudioProjectStorageItem,
  StudioStorageSnapshot,
  StudioWorkspaceStorageItem,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from './pathScope'

const MAX_ROOTS = 128
const MAX_WORKSPACES_PER_PROJECT = 512
const MAX_WORKSPACES = 2_048
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const MAX_DOCUMENT_BYTES = 1024 * 1024

interface StorageOptions {
  resourceRoot?: string
  resourceRoots?: readonly string[]
  maxDepth?: number
  maxEntries?: number
  openPath(path: string): Promise<string>
  showItemInFolder?(path: string): void
  requireProjectManifest?: boolean
}

interface Scan {
  remaining: number
  truncated: boolean
}

type Document = Record<string, unknown>

function record(value: unknown): Document | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Document)
    : undefined
}

function normalizedAbsolutePath(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    !isAbsolute(value) ||
    value.length > 4096 ||
    value.includes('\0')
  ) {
    return undefined
  }
  const path = sep === '\\' ? value.replaceAll('/', sep) : value
  return normalize(path) === path && resolve(path) === path ? path : undefined
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function directoryWithoutLinks(path: string): Promise<boolean> {
  const root = parse(path).root
  let current = root
  for (const segment of path.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, segment)
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink()) return false
  }
  return true
}

// Open one component at a time, relative to the preceding directory descriptor.
async function openLinuxDirectory(path: string) {
  const root = parse(path).root
  let handle = await open(root, DIRECTORY_FLAGS)
  try {
    for (const segment of path.slice(root.length).split(sep).filter(Boolean)) {
      const child = join(linuxDescriptorPath(handle.fd), segment)
      if ((await lstat(child)).isSymbolicLink()) {
        throw Object.assign(new Error('Symlink in storage path'), { code: 'ELOOP' })
      }
      const next = await open(child, DIRECTORY_FLAGS)
      await handle.close()
      handle = next
    }
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

function linuxDescriptorPath(fd: number): string {
  return `/proc/self/fd/${fd}`
}

async function readDocument(path: string, scan: Scan): Promise<Document | undefined> {
  let directory
  try {
    if (process.platform === 'linux') {
      directory = await openLinuxDirectory(dirname(path))
      path = join(linuxDescriptorPath(directory.fd), basename(path))
    } else if (!(await directoryWithoutLinks(dirname(path)))) {
      scan.truncated = true
      return
    }
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_DOCUMENT_BYTES) {
      scan.truncated = true
      return
    }
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    try {
      if (!(await file.stat()).isFile()) {
        scan.truncated = true
        return
      }
      const buffer = Buffer.alloc(info.size + 1)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length < buffer.length) {
        const value = record(JSON.parse(buffer.toString('utf8', 0, length)))
        if (value) return value
      }
      scan.truncated = true
    } finally {
      await file.close()
    }
  } catch (error) {
    if (!isMissing(error)) scan.truncated = true
  } finally {
    await directory?.close()
  }
}

function exclusiveRoots(roots: readonly string[]): string[] {
  return roots.filter(
    (root) => !roots.some((other) => other !== root && isPathWithinRoot(root, other)),
  )
}

export class StudioStorageService {
  private readonly inspectedRoots = new WeakMap<object, Set<string>>()
  private readonly defaultScope = {}
  private scanning = false

  constructor(private readonly options: StorageOptions) {}

  async inspect(
    input: unknown,
    scope = this.defaultScope,
  ): Promise<StudioStorageSnapshot> {
    if (!Array.isArray(input)) throw new TypeError('Expected a list of project roots')
    if (this.scanning) throw new Error('A Studio storage scan is already running')
    this.scanning = true
    try {
      return await this.scan(input, scope)
    } finally {
      this.scanning = false
    }
  }

  private async scan(input: unknown[], scope: object): Promise<StudioStorageSnapshot> {
    const scan: Scan = {
      remaining: this.options.maxEntries ?? 50_000,
      truncated: input.length > MAX_ROOTS,
    }
    const resourceRoots = exclusiveRoots([
      ...new Set(
        [
          ...(this.options.resourceRoots ?? []),
          ...(this.options.resourceRoot ? [this.options.resourceRoot] : []),
        ].flatMap((path) => normalizedAbsolutePath(path) ?? []),
      ),
    ])
    const projectRoots = [
      ...new Set(
        input.slice(0, MAX_ROOTS).flatMap((path) => normalizedAbsolutePath(path) ?? []),
      ),
    ]
    const projects: StudioProjectStorageItem[] = []
    const inspected = new Set<string>()
    const sizes = new Map<string, number>()
    let workspaceBudget = MAX_WORKSPACES
    for (const projectRoot of projectRoots) {
      if (
        projectRoot === parse(projectRoot).root ||
        !(await this.checkDirectory(projectRoot, scan))
      )
        continue
      const manifest = await readDocument(join(projectRoot, 'project.json'), scan)
      if (
        this.options.requireProjectManifest &&
        (!manifest ||
          typeof manifest.project_id !== 'string' ||
          !manifest.project_id ||
          !Array.isArray(manifest.workspaces))
      )
        continue
      const annotations = record(
        (await readDocument(join(projectRoot, '.ecos', 'studio_meta.json'), scan))
          ?.workspaceAnnotations,
      )
      const baseline = record(manifest?.qor_baseline)?.workspace_id
      const entries: unknown[] = Array.isArray(manifest?.workspaces)
        ? manifest.workspaces
        : []
      const limit = Math.min(workspaceBudget, MAX_WORKSPACES_PER_PROJECT)
      if (entries.length > limit) scan.truncated = true
      workspaceBudget -= Math.min(entries.length, limit)
      const workspaces: StudioWorkspaceStorageItem[] = []
      const ids = new Set<string>()
      for (const entry of entries.slice(0, limit)) {
        const workspace = record(entry)
        const id = workspace?.workspace_id
        const declaredPath = workspace?.workspace_path
        if (
          typeof id !== 'string' ||
          !id ||
          ids.has(id) ||
          typeof declaredPath !== 'string' ||
          !declaredPath ||
          declaredPath.includes('\0')
        )
          continue
        ids.add(id)
        const path = resolve(projectRoot, declaredPath)
        const inProject =
          normalizedAbsolutePath(path) &&
          path !== projectRoot &&
          isPathWithinRoot(path, projectRoot)
        workspaces.push({
          workspaceId: id,
          name:
            typeof workspace?.name === 'string' && workspace.name ? workspace.name : id,
          path,
          sizeBytes: 0,
          pinned: record(annotations?.[id])?.pinned === true,
          isBaseline: baseline === id,
          exists: Boolean(inProject && (await this.checkDirectory(path, scan))),
        })
      }
      projects.push({
        projectRoot,
        name:
          typeof manifest?.name === 'string' && manifest.name
            ? manifest.name
            : basename(projectRoot),
        totalBytes: 0,
        workspaces,
      })
      inspected.add(projectRoot)
    }

    // Separate the two categories while scanning each physical directory tree once.
    // A managed directory nested inside a project belongs to the cache.
    const projectScopes = exclusiveRoots([...inspected])
    const managedScopes = resourceRoots.filter((root) => root !== parse(root).root)
    const excluded = new Set(managedScopes)
    // Reserve space in the entry budget so a large project still leaves room to sample the cache.
    const cacheScan: Scan = {
      remaining: managedScopes.length ? Math.floor(scan.remaining / 4) : 0,
      truncated: false,
    }
    scan.remaining -= cacheScan.remaining
    let resourceCacheBytes = 0
    for (const root of managedScopes) {
      if (!(await this.checkDirectory(root, cacheScan))) continue
      resourceCacheBytes += await this.scanTree(root, cacheScan, new Map(), new Set())
      inspected.add(root)
    }
    scan.remaining += cacheScan.remaining
    let totalProjectBytes = 0
    for (const root of projectScopes) {
      if (managedScopes.some((managed) => isPathWithinRoot(root, managed))) continue
      totalProjectBytes += await this.scanTree(root, scan, sizes, excluded)
    }
    for (const project of projects) {
      project.totalBytes = sizes.get(project.projectRoot) ?? 0
      for (const workspace of project.workspaces) {
        workspace.sizeBytes = workspace.exists ? (sizes.get(workspace.path) ?? 0) : 0
      }
    }

    this.inspectedRoots.set(scope, inspected)
    return {
      scannedAt: new Date().toISOString(),
      projects,
      totalProjectBytes,
      resourceCacheBytes: managedScopes.length ? resourceCacheBytes : null,
      totalBytes: totalProjectBytes + resourceCacheBytes,
      truncated: scan.truncated || cacheScan.truncated,
    }
  }

  private async checkDirectory(path: string, scan: Scan): Promise<boolean> {
    try {
      return await directoryWithoutLinks(path)
    } catch (error) {
      if (!isMissing(error)) scan.truncated = true
      return false
    }
  }

  private async scanTree(
    root: string,
    scan: Scan,
    sizes: Map<string, number>,
    excluded: Set<string>,
  ): Promise<number> {
    const visit = async (
      path: string,
      source: string,
      depth: number,
    ): Promise<number> => {
      if (excluded.has(path)) return 0
      if (scan.remaining <= 0) {
        scan.truncated = true
        return 0
      }
      scan.remaining--
      try {
        const info = await lstat(source)
        if (info.isFile()) return info.size
        if (!info.isDirectory() || info.isSymbolicLink()) return 0
        // On Linux, anchor child lookup to the opened directory so replacing a
        // directory with a symlink during the scan cannot redirect traversal.
        const handle =
          process.platform === 'linux'
            ? depth === 0
              ? await openLinuxDirectory(source)
              : await open(source, DIRECTORY_FLAGS)
            : undefined
        try {
          const directoryPath = handle ? linuxDescriptorPath(handle.fd) : source
          const directory = await opendir(directoryPath)
          let size = 0
          for await (const entry of directory) {
            if (scan.remaining <= 0 || depth >= (this.options.maxDepth ?? 32)) {
              scan.truncated = true
              break
            }
            size += await visit(
              join(path, entry.name),
              join(directoryPath, entry.name),
              depth + 1,
            )
          }
          sizes.set(path, size)
          return size
        } finally {
          await handle?.close()
        }
      } catch {
        scan.truncated = true
        return 0
      }
    }
    return await visit(root, root, 0)
  }

  async openInFolder(input: unknown, scope = this.defaultScope): Promise<boolean> {
    const path = normalizedAbsolutePath(input)
    if (
      !path ||
      ![...(this.inspectedRoots.get(scope) ?? [])].some((root) =>
        isPathWithinRoot(path, root),
      )
    )
      return false
    try {
      if (!(await directoryWithoutLinks(dirname(path)))) return false
      const info = await lstat(path)
      if (info.isDirectory()) return (await this.options.openPath(path)) === ''
      if (!info.isFile() || !this.options.showItemInFolder) return false
      this.options.showItemInFolder(path)
      return true
    } catch {
      return false
    }
  }
}
