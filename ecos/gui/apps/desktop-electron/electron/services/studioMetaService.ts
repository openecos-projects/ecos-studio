import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import {
  createEmptyStudioMeta,
  mergeStudioMeta,
  normalizeProjectStudioMeta,
  type ProjectStudioMeta,
  type StudioMetaPatch,
} from '@ecos-studio/shared'

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

export class StudioMetaService {
  private readonly pending = new Map<string, Promise<unknown>>()

  async read(projectRoot: unknown): Promise<ProjectStudioMeta> {
    return await this.readFromRoot(await this.resolveProjectDirectory(projectRoot))
  }

  async update(projectRoot: unknown, patch: unknown): Promise<ProjectStudioMeta> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Invalid Studio metadata patch')
    }
    const root = await this.resolveProjectDirectory(projectRoot)
    return await this.serialize(root, async () => {
      const current = await this.readDocument(root)
      if (typeof current?.schemaVersion === 'number' && current.schemaVersion > 1) {
        throw new Error('Studio metadata requires a newer version of ECOS Studio')
      }
      const next = mergeStudioMeta(
        normalizeProjectStudioMeta(current),
        patch as StudioMetaPatch,
      )
      const directory = await this.metadataDirectory(root, true)
      const temporary = join(directory, `studio_meta.${randomUUID()}.tmp`)
      // Preserve extensions on the persisted document and force canonical contract fields.
      try {
        await writeFile(
          temporary,
          JSON.stringify({ ...current, ...next }, null, 2) + '\n',
          { flag: 'wx', mode: 0o600 },
        )
        await rename(temporary, join(directory, 'studio_meta.json'))
      } finally {
        await rm(temporary, { force: true })
      }
      return next
    })
  }

  async withUnpinnedWorkspace<T>(
    projectRoot: string,
    workspaceId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const root = await this.resolveProjectDirectory(projectRoot)
    return await this.serialize(root, async () => {
      const meta = await this.readFromRoot(root)
      if (meta.workspaceAnnotations[workspaceId]?.pinned) {
        throw new Error(
          `Unlock workspace "${workspaceId}" before deleting or archiving it`,
        )
      }
      return await action()
    })
  }

  async resolveProjectDirectory(input: unknown): Promise<string> {
    if (
      typeof input !== 'string' ||
      !isAbsolute(input) ||
      input.includes('\0') ||
      normalize(input) !== input
    ) {
      throw new Error('Studio metadata requires a normalized absolute project directory')
    }
    const root = await realpath(input)
    if (!(await stat(root)).isDirectory())
      throw new Error('Studio metadata project root is not a directory')
    return root
  }

  private async metadataDirectory(root: string, create = false): Promise<string> {
    const directory = join(root, '.ecos')
    if (create) {
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Invalid Studio metadata directory')
    return directory
  }

  private async readDocument(root: string): Promise<Record<string, unknown> | undefined> {
    try {
      const path = join(await this.metadataDirectory(root), 'studio_meta.json')
      if (!(await lstat(path)).isFile()) throw new Error('Invalid Studio metadata file')
      const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : undefined
    } catch (error) {
      if (missing(error) || error instanceof SyntaxError) return undefined
      throw error
    }
  }

  private async readFromRoot(root: string): Promise<ProjectStudioMeta> {
    const document = await this.readDocument(root)
    return document ? normalizeProjectStudioMeta(document) : createEmptyStudioMeta()
  }

  private async serialize<T>(root: string, action: () => Promise<T>): Promise<T> {
    const operation = (this.pending.get(root) ?? Promise.resolve())
      .catch(() => {})
      .then(action)
    this.pending.set(root, operation)
    try {
      return await operation
    } finally {
      if (this.pending.get(root) === operation) this.pending.delete(root)
    }
  }
}

export const studioMetaService = new StudioMetaService()
