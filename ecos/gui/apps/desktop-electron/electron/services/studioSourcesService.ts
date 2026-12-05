import { randomUUID } from 'node:crypto'
import { lstat, open, opendir, rename, unlink } from 'node:fs/promises'
import { basename, extname, join, posix, resolve } from 'node:path'
import type {
  ProjectSourceFileEntry,
  ProjectSourceSearchHit,
  StudioSourcesApi,
  WorkspaceSourceDiffFile,
} from '@ecos-studio/shared'
import { workspaceSourceDiff } from './studioSourcesDiff'
import {
  isExcludedSourceName,
  MAX_SOURCE_DEPTH,
  missing,
  readSourceText,
  sourcePath,
  sourceRoot,
  withSourceDirectory,
  workspaceRelativePath,
} from './studioSourcesJail'

const MAX_FILES = 500
const MAX_ENTRIES = 8000
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_SEARCH_BYTES = 512 * 1024
const MAX_SEARCH_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_DIFF_BYTES = 32 * 1024 * 1024
const MAX_DIFF_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_HITS = 200

const categoryByExtension = new Map<string, ProjectSourceFileEntry['category']>([
  ...['.v', '.sv', '.vh', '.svh'].map((value) => [value, 'rtl'] as const),
  ...['.sdc', '.tcl', '.xdc'].map((value) => [value, 'constraints'] as const),
  ...['.toml', '.yaml', '.yml', '.json', '.f'].map((value) => [value, 'config'] as const),
  ...['.md', '.txt'].map((value) => [value, 'doc'] as const),
])
const protectedNames = new Set([
  'project.json',
  'project.yaml',
  'workspace.yaml',
  'flow.json',
])
const snapshotDirectories = ['inputs', 'rtl', 'src', 'config', 'constraints']

function isSnapshotInput(file: ProjectSourceFileEntry) {
  return (
    !protectedNames.has(file.name.toLowerCase()) &&
    ['rtl', 'constraints', 'config'].includes(file.category)
  )
}

function sourceEntry(
  relativePath: string,
  stat: { size: number; mtimeMs: number },
): ProjectSourceFileEntry {
  const name = posix.basename(relativePath)
  return {
    relativePath,
    name,
    category: categoryByExtension.get(extname(name).toLowerCase()) ?? 'other',
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  }
}

async function optionalStat(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (!missing(error)) throw error
  }
}

async function workspaceOutput(directory: string, name: string) {
  if (name.toLowerCase() === 'runs') return true
  for (const marker of ['workspace.yaml', 'flow.json', 'runs']) {
    const stat = await optionalStat(join(directory, marker))
    if (stat && (marker !== 'runs' || stat.isDirectory() || stat.isSymbolicLink()))
      return true
  }
  return /^ws_/i.test(name) && Boolean(await optionalStat(join(directory, 'config')))
}

interface Scan {
  files: ProjectSourceFileEntry[]
  remaining: number
  truncated: boolean
}

function newScan(): Scan {
  return { files: [], remaining: MAX_ENTRIES, truncated: false }
}

async function scanSources(
  root: string,
  scan: Scan,
  prefix = '',
  options: { snapshot?: boolean; exclude?: ReadonlySet<string> } = {},
) {
  if (prefix.split('/').length > MAX_SOURCE_DEPTH) {
    scan.truncated = true
    return
  }
  await withSourceDirectory(resolve(root, prefix), async (directory, verify) => {
    if (prefix && (await workspaceOutput(directory, posix.basename(prefix)))) return
    const stream = await opendir(directory)
    for await (const entry of stream) {
      if (scan.remaining-- <= 0 || scan.files.length >= MAX_FILES) {
        scan.truncated = true
        break
      }
      if (isExcludedSourceName(entry.name)) continue
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (options.exclude?.has(path)) continue
      if (entry.isSymbolicLink()) {
        if (
          options.snapshot &&
          (snapshotDirectories.includes(entry.name) ||
            isSnapshotInput(sourceEntry(path, { size: 0, mtimeMs: 0 })))
        ) {
          throw new Error('Symlink in workspace source snapshot')
        }
        continue
      }
      try {
        sourcePath(path)
      } catch {
        continue
      }
      try {
        if (entry.isDirectory()) {
          if (!options.snapshot || prefix || snapshotDirectories.includes(entry.name)) {
            await scanSources(root, scan, path, options)
          }
        } else if (entry.isFile() && !entry.name.toLowerCase().endsWith('.lock')) {
          await verify()
          const info = await lstat(join(directory, entry.name))
          if (!info.isFile()) continue
          const file = sourceEntry(path, info)
          if (!options.snapshot || isSnapshotInput(file)) scan.files.push(file)
        }
      } catch (error) {
        if (!missing(error)) throw error
      }
    }
  })
}

function sortedFiles(files: ProjectSourceFileEntry[]) {
  return files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'en'))
}

interface ProjectSourceScope {
  root: string
  workspacePaths: Set<string>
}

async function withProjectSource<T>(
  { root, workspacePaths }: ProjectSourceScope,
  path: string,
  action: (file: string, directory: string, verify: () => Promise<void>) => Promise<T>,
) {
  const folder = posix.dirname(path)
  let parent = folder
  while (parent !== '.') {
    const current = parent
    if (workspacePaths.has(current))
      throw new Error('Workspace outputs are outside the project source area')
    await withSourceDirectory(resolve(root, current), async (directory) => {
      if (await workspaceOutput(directory, posix.basename(current))) {
        throw new Error('Workspace outputs are outside the project source area')
      }
    })
    parent = posix.dirname(parent)
  }
  return withSourceDirectory(resolve(root, folder), (directory, verify) =>
    action(join(directory, posix.basename(path)), directory, verify),
  )
}

async function readProjectSource(
  scope: ProjectSourceScope,
  path: string,
  maxBytes = MAX_TEXT_BYTES,
) {
  return withProjectSource(scope, path, (file, _directory, verify) =>
    readSourceText(file, maxBytes, verify),
  )
}

export class StudioSourcesService implements StudioSourcesApi {
  constructor(private readonly requireManifest = false) {}

  private async scope(input: unknown): Promise<ProjectSourceScope> {
    const root = await sourceRoot(input)
    const scope = { root, workspacePaths: new Set<string>() }
    try {
      const { content } = await readProjectSource(scope, 'project.json')
      const manifest = JSON.parse(content)
      if (
        !manifest ||
        typeof manifest.project_id !== 'string' ||
        !manifest.project_id ||
        !Array.isArray(manifest.workspaces)
      ) {
        throw new Error('Source operations require an existing Studio project')
      }
      for (const workspace of manifest.workspaces) {
        try {
          scope.workspacePaths.add(
            workspaceRelativePath(root, workspace?.workspace_path, input),
          )
        } catch {
          // External or invalid declarations cannot expose project sources.
        }
      }
    } catch (error) {
      if (this.requireManifest || !missing(error)) throw error
    }
    return scope
  }

  async listFiles(projectRoot: unknown) {
    const scan = newScan()
    const scope = await this.scope(projectRoot)
    await scanSources(scope.root, scan, '', { exclude: scope.workspacePaths })
    return { files: sortedFiles(scan.files), truncated: scan.truncated }
  }

  async readFile(projectRoot: unknown, relativePath: unknown) {
    const path = sourcePath(relativePath)
    const { content, sizeBytes, stat } = await readProjectSource(
      await this.scope(projectRoot),
      path,
    )
    return {
      relativePath: path,
      content,
      sizeBytes,
      mtimeMs: stat.mtimeMs,
      readonly:
        protectedNames.has(basename(path).toLowerCase()) || (stat.mode & 0o222) === 0,
    }
  }

  async writeFile(projectRoot: unknown, relativePath: unknown, content: unknown) {
    const path = sourcePath(relativePath)
    if (
      typeof content !== 'string' ||
      content.includes('\0') ||
      Buffer.byteLength(content) > MAX_TEXT_BYTES ||
      Buffer.from(content).toString() !== content
    ) {
      throw new Error('Project source must be UTF-8 text of at most 2 MB')
    }
    if (protectedNames.has(basename(path).toLowerCase()))
      throw new Error('Project manifest is read-only')
    return withProjectSource(
      await this.scope(projectRoot),
      path,
      async (file, directory, verify) => {
        const { stat } = await readSourceText(file, MAX_TEXT_BYTES, verify)
        if ((stat.mode & 0o222) === 0) throw new Error('Project source is read-only')
        await verify()
        const temporary = join(directory, `.studio-source-${randomUUID()}`)
        const handle = await open(temporary, 'wx', 0o600)
        let renamed = false
        try {
          try {
            await handle.writeFile(content, 'utf8')
            await handle.chmod(stat.mode & 0o777)
            await handle.sync()
          } finally {
            await handle.close()
          }
          await verify()
          const latest = await lstat(file)
          if (
            latest.ino !== stat.ino ||
            latest.dev !== stat.dev ||
            latest.mtimeMs !== stat.mtimeMs ||
            latest.size !== stat.size ||
            !latest.isFile()
          ) {
            throw new Error('Project source changed on disk during save')
          }
          await rename(temporary, file)
          renamed = true
          const saved = await lstat(file)
          return {
            relativePath: path,
            sizeBytes: Buffer.byteLength(content),
            mtimeMs: saved.mtimeMs,
          }
        } finally {
          if (!renamed) await unlink(temporary)
        }
      },
    )
  }

  async searchFiles(projectRoot: unknown, query: unknown) {
    if (typeof query !== 'string' || query.includes('\0') || query.length > 512) {
      throw new Error('Invalid project source search query')
    }
    const scope = await this.scope(projectRoot)
    const hits: ProjectSourceSearchHit[] = []
    if (!query.trim()) return { hits, truncated: false }
    const scan = newScan()
    await scanSources(scope.root, scan, '', { exclude: scope.workspacePaths })
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    let remaining = MAX_SEARCH_TOTAL_BYTES
    let truncated = scan.truncated
    for (const { relativePath, sizeBytes } of sortedFiles(scan.files)) {
      if (sizeBytes > MAX_SEARCH_BYTES) {
        truncated = true
        continue
      }
      if (sizeBytes > remaining) return { hits, truncated: true }
      try {
        const { content, sizeBytes: readBytes } = await readProjectSource(
          scope,
          relativePath,
          Math.min(MAX_SEARCH_BYTES, remaining),
        )
        remaining -= readBytes
        for (const [index, line] of content.split(/\r?\n/).entries()) {
          for (const match of line.matchAll(pattern)) {
            if (hits.length === MAX_HITS) return { hits, truncated: true }
            const start = Math.max(0, match.index - 70)
            const end = Math.min(
              line.length,
              Math.max(match.index + match[0].length, start + 240),
            )
            hits.push({
              relativePath,
              line: index + 1,
              column: match.index + 1,
              preview: `${start ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`,
            })
          }
        }
      } catch {
        truncated = true
      }
    }
    return { hits, truncated }
  }

  async diffWorkspace(projectRoot: unknown, workspacePath: unknown) {
    const { root, workspacePaths } = await this.scope(projectRoot)
    const relativeWorkspace = workspaceRelativePath(root, workspacePath, projectRoot)
    workspacePaths.add(relativeWorkspace)
    const workspace = resolve(root, relativeWorkspace)
    const projectScan = newScan()
    await scanSources(root, projectScan, '', { exclude: workspacePaths })
    const snapshotScan = newScan()
    await scanSources(workspace, snapshotScan, '', { snapshot: true })

    const project = new Map(
      projectScan.files.filter(isSnapshotInput).map((file) => [file.relativePath, file]),
    )
    const snapshot = new Map(snapshotScan.files.map((file) => [file.relativePath, file]))
    // Older snapshots may store files directly at their project-relative paths.
    for (const path of project.keys()) {
      if (snapshot.has(path)) continue
      try {
        await withSourceDirectory(
          resolve(workspace, posix.dirname(path)),
          async (directory) => {
            const info = await optionalStat(join(directory, posix.basename(path)))
            if (info && !info.isFile())
              throw new Error('Expected a regular workspace input')
            if (info) snapshot.set(path, sourceEntry(path, info))
          },
        )
      } catch (error) {
        if (!missing(error)) throw error
      }
    }
    if (projectScan.truncated || snapshotScan.truncated || snapshot.size > MAX_FILES) {
      throw new Error('Workspace source comparison exceeds the file scan limit')
    }
    if (!snapshot.size) throw new Error('No workspace source snapshots were found')

    const snapshotByProjectPath = matchSnapshotPaths(project, snapshot)
    const paths = [
      ...new Set([...project.keys(), ...snapshotByProjectPath.keys()]),
    ].sort()
    const files: WorkspaceSourceDiffFile[] = []
    let remaining = MAX_DIFF_BYTES
    let previewRemaining = MAX_DIFF_PREVIEW_BYTES
    async function read(rootPath: string, file: ProjectSourceFileEntry | undefined) {
      if (!file) return undefined
      if (file.sizeBytes > remaining)
        throw new Error('Workspace source comparison exceeds the size limit')
      const value = await withSourceDirectory(
        resolve(rootPath, posix.dirname(file.relativePath)),
        (directory, verify) =>
          readSourceText(
            join(directory, file.name),
            Math.min(MAX_TEXT_BYTES, remaining),
            verify,
          ),
      )
      remaining -= value.sizeBytes
      return value.content
    }
    for (const path of paths) {
      const before = await read(workspace, snapshotByProjectPath.get(path))
      const after = await read(root, project.get(path))
      const file = workspaceSourceDiff(path, before, after)
      previewRemaining -= Buffer.byteLength(file.unifiedDiff)
      if (previewRemaining < 0 && file.unifiedDiff)
        file.unifiedDiff = '\\ Diff preview truncated\n'
      files.push(file)
    }
    return {
      projectRoot: root,
      workspacePath: workspace,
      comparedAt: new Date().toISOString(),
      hasChanges: files.some(({ status }) => status !== 'unchanged'),
      files,
    }
  }
}

function matchSnapshotPaths(
  project: Map<string, ProjectSourceFileEntry>,
  snapshot: Map<string, ProjectSourceFileEntry>,
) {
  const matches = new Map<string, ProjectSourceFileEntry>()
  const unmatched: [string, ProjectSourceFileEntry][] = []
  const ordered = sortedFiles([...snapshot.values()])
  for (const file of ordered) {
    if (project.has(file.relativePath)) matches.set(file.relativePath, file)
  }
  for (const file of ordered) {
    if (matches.get(file.relativePath) === file) continue
    const path = file.relativePath.replace(/^inputs\//, '')
    const stripped = path.replace(/^(?:rtl|src|constraints|config)\//, '')
    const match = [path, stripped].find(
      (candidate) => project.has(candidate) && !matches.has(candidate),
    )
    if (match) matches.set(match, file)
    else unmatched.push([path, file])
  }
  for (const [path, file] of unmatched) {
    const candidates = [...project.values()].filter(
      (item) => item.name === file.name && !matches.has(item.relativePath),
    )
    const unique =
      candidates.length === 1 &&
      unmatched.filter(([, item]) => item.name === file.name).length === 1
    const key = unique ? candidates[0]!.relativePath : path
    matches.set(matches.has(key) ? file.relativePath : key, file)
  }
  return matches
}
