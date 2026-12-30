import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, opendir, rename, unlink } from 'node:fs/promises'
import { basename, extname, join, posix, resolve } from 'node:path'
import { getDesignTemplate, sameProjectManifestFlowStep } from '@ecos-studio/shared'
import type {
  ProjectSourceFileEntry,
  ProjectSourceSearchHit,
  StudioSourcesApi,
  StudioTemplateScaffoldResult,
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

import { isWorkspaceStepDirectory } from './workspaceStepDirectory'
import { workspaceStepDirectoryName } from './workspaceResourceService'

type StepLogRequest = Parameters<StudioSourcesApi['readWorkspaceStepLog']>[0]
type StepLogResult = Awaited<ReturnType<StudioSourcesApi['readWorkspaceStepLog']>>

const MAX_STEP_LOG_BYTES = 256 * 1024
const MAX_FLOW_JSON_BYTES = 4 * 1024 * 1024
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

function alreadyExists(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'EEXIST'
}

async function templateDirectoryReady(root: string, path: string, create: boolean) {
  let parent = root
  for (const part of path.split('/').slice(0, -1)) {
    const ready = await withSourceDirectory(parent, async (directory, verify) => {
      const child = join(directory, part)
      let stat = await optionalStat(child)
      if (!stat && create) {
        await verify()
        try {
          await mkdir(child)
        } catch (error) {
          if (!alreadyExists(error)) throw error
        }
        stat = await lstat(child)
      }
      if (stat?.isSymbolicLink())
        throw new Error(`Symlink in template target path: ${path}`)
      if (stat && !stat.isDirectory())
        throw new Error(`Expected a directory in template target path: ${path}`)
      return Boolean(stat)
    })
    if (!ready) return false
    parent = join(parent, part)
  }
  return true
}

export async function scaffoldDesignTemplate(
  targetDir: unknown,
  templateId: unknown,
): Promise<StudioTemplateScaffoldResult> {
  const template = typeof templateId === 'string' ? getDesignTemplate(templateId) : null
  if (!template) throw new Error('Unknown built-in design template')
  if (typeof targetDir !== 'string') throw new Error('Invalid template target directory')
  const root = await sourceRoot(targetDir)
  // sourceRoot canonicalizes existing paths. Check the requested path as well
  // so an alias through a symlink cannot bypass the scaffold preflight.
  try {
    await withSourceDirectory(resolve(targetDir), async () => {})
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOTDIR' || code === 'ELOOP') {
      throw new Error('Symlink or non-directory in template target path', {
        cause: error,
      })
    }
    throw error
  }

  const files = template.files.map(({ relativePath, content }) => ({
    path: sourcePath(relativePath),
    content,
  }))
  const writtenFiles = files.map(({ path }) => join(root, path))
  const rtlFiles = writtenFiles.filter((path) => /\.(?:v|sv)$/i.test(path))
  const sdcFile = writtenFiles.find((path) => extname(path).toLowerCase() === '.sdc')
  if (!rtlFiles.length || !sdcFile) throw new Error('Incomplete built-in design template')

  for (const { path } of files) {
    if (!(await templateDirectoryReady(root, path, false))) continue
    await withSourceDirectory(join(root, posix.dirname(path)), async (directory) => {
      const existing = await optionalStat(join(directory, posix.basename(path)))
      if (existing?.isSymbolicLink())
        throw new Error(`Symlink in template target path: ${path}`)
      if (existing) throw new Error(`Template file already exists: ${path}`)
    })
  }

  const created: { path: string; dev: number; ino: number }[] = []
  try {
    for (const { path, content } of files) {
      await templateDirectoryReady(root, path, true)
      await withSourceDirectory(
        join(root, posix.dirname(path)),
        async (directory, verify) => {
          const file = join(directory, posix.basename(path))
          await verify()
          const handle = await open(file, 'wx').catch((error: unknown) => {
            if (alreadyExists(error))
              throw new Error(`Template file already exists: ${path}`, { cause: error })
            throw error
          })
          try {
            const { dev, ino } = await handle.stat()
            created.push({ path, dev, ino })
            await handle.writeFile(content, 'utf8')
            await verify()
          } finally {
            await handle.close()
          }
        },
      )
    }
  } catch (error) {
    const outcomes = await Promise.allSettled(
      created.map(({ path, dev, ino }) =>
        withSourceDirectory(
          join(root, posix.dirname(path)),
          async (directory, verify) => {
            const file = join(directory, posix.basename(path))
            await verify()
            const current = await optionalStat(file)
            if (current?.isFile() && current.dev === dev && current.ino === ino) {
              await unlink(file)
            }
          },
        ),
      ),
    )
    if (outcomes.some((outcome) => outcome.status === 'rejected')) {
      throw new Error(
        `${String(error)}. Could not remove all partially created template files.`,
        {
          cause: error,
        },
      )
    }
    throw error
  }

  return {
    targetDir: root,
    templateId: template.id,
    projectName: template.id,
    topModule: template.topModule,
    frequencyMhz: template.frequencyMhz,
    rtlFiles,
    sdcFile,
    writtenFiles,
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

function stepLogName(input: unknown): input is string {
  return isWorkspaceStepDirectory(input) && sourcePath(input) === input
}

function sameStepName(left: string, right: string) {
  return (
    left.toLowerCase() === right.toLowerCase() || sameProjectManifestFlowStep(left, right)
  )
}

async function stepLogCandidates(workspace: string, stepName: string, tool?: string) {
  const paths = new Set<string>()
  function addDirectory(directory: string, name: string, stepTool?: string) {
    const stem =
      stepTool?.toLowerCase() === 'sizer' ? name.toLowerCase().replace(/\s+/g, '_') : name
    for (const file of [`${stem}.log`, `${stem}.txt`, 'log.txt', 'step.log']) {
      paths.add(`${directory}/log/${file}`)
      paths.add(`${directory}/${file}`)
    }
  }

  try {
    const flow = await withSourceDirectory(join(workspace, 'home'), (directory, verify) =>
      readSourceText(join(directory, 'flow.json'), MAX_FLOW_JSON_BYTES, verify),
    )
    const data = JSON.parse(flow.content) as { steps?: unknown[] } | null
    if (Array.isArray(data?.steps)) {
      const steps = data.steps.flatMap((value) => {
        if (!value || typeof value !== 'object') return []
        const {
          name,
          directory,
          tool: persistedTool,
        } = value as {
          name?: unknown
          directory?: unknown
          tool?: unknown
        }
        if (!stepLogName(name) || !sameStepName(name, stepName)) return []
        const stepTool = stepLogName(persistedTool) ? persistedTool : 'unknown'
        const folder = directory ?? workspaceStepDirectoryName(name, stepTool)
        if (!stepLogName(folder)) throw new Error('Invalid workspace step directory')
        const priority =
          Number(name.toLowerCase() === stepName.toLowerCase()) * 2 +
          Number(stepTool.toLowerCase() === tool?.toLowerCase())
        return [{ folder, name, stepTool, priority }]
      })
      for (const { folder, name, stepTool } of steps.sort(
        (a, b) => b.priority - a.priority,
      ))
        addDirectory(folder, name, stepTool)
    }
  } catch (error) {
    if (!missing(error)) throw error
  }

  if (tool) addDirectory(workspaceStepDirectoryName(stepName, tool), stepName, tool)
  addDirectory(stepName, stepName)
  for (const extension of ['log', 'txt']) {
    paths.add(`log/${stepName}.${extension}`)
    paths.add(`${stepName}.${extension}`)
  }
  return paths
}

async function readStepLogTail(
  path: string,
  fileName: string,
  verify: () => Promise<void>,
): Promise<StepLogResult> {
  const initial = await lstat(path)
  if (!initial.isFile()) throw new Error('Expected a regular workspace step log')
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const stat = await handle.stat()
    await verify()
    const current = await lstat(path)
    if (
      !stat.isFile() ||
      !current.isFile() ||
      initial.dev !== stat.dev ||
      initial.ino !== stat.ino ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino
    ) {
      throw new Error('Workspace step log changed while opening')
    }
    const offset = Math.max(0, stat.size - MAX_STEP_LOG_BYTES)
    const buffer = Buffer.alloc(stat.size - offset)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        offset + length,
      )
      if (!bytesRead) break
      length += bytesRead
    }
    await verify()
    // A byte-bounded tail can begin in the middle of a UTF-8 character.
    let start = 0
    if (offset > 0) {
      while (start < Math.min(3, length) && (buffer[start] & 0xc0) === 0x80) start++
    }
    const bytes = buffer.subarray(start, length)
    if (bytes.includes(0)) throw new Error('Workspace step log must be UTF-8 text')
    // A live writer may still be appending the final UTF-8 sequence.
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes, {
      stream: true,
    })
    return { found: true, fileName, content, truncated: offset > 0 }
  } finally {
    await handle.close()
  }
}

export class StudioSourcesService implements StudioSourcesApi {
  constructor(private readonly requireManifest = false) {}

  scaffoldTemplate = scaffoldDesignTemplate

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

  async writeFile(
    projectRoot: unknown,
    relativePath: unknown,
    content: unknown,
    expectedMtimeMs?: unknown,
  ) {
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
    if (
      expectedMtimeMs !== undefined &&
      (typeof expectedMtimeMs !== 'number' || !Number.isFinite(expectedMtimeMs))
    ) {
      throw new Error('Invalid expected project source modification time')
    }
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
            expectedMtimeMs !== undefined &&
            Math.trunc(latest.mtimeMs) !== Math.trunc(expectedMtimeMs)
          ) {
            throw Object.assign(new Error('File changed on disk since it was loaded'), {
              code: 'STUDIO_SOURCE_WRITE_CONFLICT',
            })
          }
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
          if (!renamed) await unlink(temporary).catch(() => undefined)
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

  async readWorkspaceStepLog(request: unknown): Promise<StepLogResult> {
    if (!request || typeof request !== 'object')
      throw new Error('Invalid step log request')
    const { projectRoot, workspacePath, stepName, tool } =
      request as Partial<StepLogRequest>
    const { root } = await this.scope(projectRoot)
    const workspace = resolve(
      root,
      workspaceRelativePath(root, workspacePath, projectRoot),
    )
    if (!stepLogName(stepName) || (tool !== undefined && !stepLogName(tool)))
      throw new Error('Invalid workspace step name or tool')

    for (const candidate of await stepLogCandidates(workspace, stepName, tool)) {
      const relativePath = sourcePath(candidate)
      const fileName = posix.basename(relativePath)
      try {
        return await withSourceDirectory(
          join(workspace, posix.dirname(relativePath)),
          (directory, verify) =>
            readStepLogTail(join(directory, fileName), fileName, verify),
        )
      } catch (error) {
        if (!missing(error)) throw error
      }
    }
    return { found: false, content: '', truncated: false }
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
