import {
  captureRoot,
  type RootIdentity,
  verifyRoot,
  verifyFileVersion,
  withProjectDirectory,
  maxSourceBytes,
} from './projectSources'
import { ensureSourceParent } from './rtlChecks'
import { randomUUID } from 'node:crypto'
import { link, lstat, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  DesktopRtlFile,
  DesktopRtlStudioApplyRequest,
  DesktopRtlStudioApplyResult,
  DesktopRtlStudioSimulateRequest,
} from '@ecos-studio/shared'
import { missing, readSourceText, sourcePath } from '../studioSourcesJail'
import { checkRtlPath, sha256 } from '../rtlPatch'

export function validateFiles(files: readonly DesktopRtlFile[]) {
  if (!Array.isArray(files) || !files.length || files.length > 32)
    throw Error('Invalid draft file count')
  const seen = new Set<string>()
  let size = 0
  for (const file of files) {
    const path = sourcePath(file.path)
    checkRtlPath(path)
    if (
      !/^[a-zA-Z0-9_][\w.-]*(?:\/[a-zA-Z0-9_][\w.-]*)*$/.test(path) ||
      seen.has(path) ||
      typeof file.content !== 'string' ||
      file.content.includes('\0') ||
      Buffer.byteLength(file.content) > maxSourceBytes ||
      (size += Buffer.byteLength(file.content)) > 1024 * 1024
    )
      throw Error('Invalid draft file')
    seen.add(path)
  }
}

export function validateDraft(input: DesktopRtlStudioSimulateRequest) {
  if (
    !Array.isArray(input.files) ||
    !input.files.length ||
    input.files.length >= 32 ||
    ![input.topModule, input.testbenchTop].every(
      (s) => typeof s === 'string' && /^[a-zA-Z_][\w$]*$/.test(s),
    ) ||
    input.topModule === input.testbenchTop
  )
    throw Error('Invalid draft modules')
  validateFiles([...input.files, input.testbench])
  if (!/\.s?v$/i.test(input.testbench.path)) throw Error('Expected a testbench source')
}

const active = new Set<string>()
export async function applyDraftTransactionally(
  input: DesktopRtlStudioApplyRequest,
  configure?: () => Promise<void>,
  publish = rename,
  authorized?: RootIdentity,
): Promise<DesktopRtlStudioApplyResult> {
  validateFiles(input.files)
  const project = await captureRoot(authorized ?? input.projectRoot)
  const { root } = project
  if (resolve(input.projectRoot) !== root || active.has(root))
    throw Error('Symlink or busy project')
  active.add(root)
  const directories: string[] = []
  const undo: (() => Promise<void>)[] = []
  const cleanup: (() => Promise<void>)[] = []
  const failures: unknown[] = []
  const written: DesktopRtlStudioApplyResult['written'] = []
  try {
    for (const file of input.files) {
      const expected = file.expectedBaseSha256
      if (
        expected !== undefined &&
        (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected))
      )
        throw Error('FILE_CONTENT_CHANGED')
      const parent = await ensureSourceParent(root, file.path, directories, () =>
        verifyRoot(project),
      )
      await withProjectDirectory(project, parent, async (dir, verify) => {
        const name = basename(file.path)
        const target = join(dir, name)
        const temp = '.studio-source-' + randomUUID()
        const backup = temp + '.bak'
        const remove = (filename: string) =>
          withProjectDirectory(project, parent, (d) => unlink(join(d, filename)))
        const info = await lstat(target).catch((e) => {
          if (!missing(e)) throw e
          return null
        })
        if (info && !info.isFile())
          throw Error('Expected a regular file without symlinks')
        const stage = join(dir, temp)
        cleanup.push(() => remove(temp))
        await writeFile(stage, file.content, {
          flag: 'wx',
          mode: info ? info.mode & 0o777 : 0o644,
        })
        const published = await lstat(stage)
        const undoPublication = async (restoreBackup: boolean) => {
          await withProjectDirectory(project, parent, async (d, check) => {
            const path = join(d, name)
            const current = await readSourceText(path, maxSourceBytes, check)
            if (
              current.stat.dev !== published.dev ||
              current.stat.ino !== published.ino ||
              sha256(current.content) !== sha256(file.content)
            )
              throw Error('FILE_CONTENT_CHANGED')
            await check()
            await verifyFileVersion(path, current.stat)
            if (restoreBackup) await rename(join(d, backup), path)
            else await unlink(path)
          })
        }
        if (info) {
          const original = await readSourceText(target, maxSourceBytes, verify)
          if (sha256(original.content) !== expected?.toLowerCase())
            throw Error('FILE_CONTENT_CHANGED')
          if (original.content === file.content) {
            written.push({ path: file.path, sha256: sha256(file.content) })
            return
          }
          // Keep an independent copy even if another editor still holds the old inode.
          let preserveBackup = false
          cleanup.push(async () => {
            if (!preserveBackup) await remove(backup)
          })
          await writeFile(join(dir, backup), original.content, {
            flag: 'wx',
            mode: original.stat.mode & 0o777,
          })
          await verify()
          await verifyFileVersion(target, original.stat)
          await publish(stage, target)
          undo.push(async () => {
            preserveBackup = true
            await undoPublication(true)
          })
        } else {
          if (file.expectedBaseSha256 !== undefined) throw Error('FILE_CONTENT_CHANGED')
          await verify()
          // Publish without replacing a file created concurrently.
          await link(stage, target)
          undo.push(() => undoPublication(false))
        }
        written.push({ path: file.path, sha256: sha256(file.content) })
      })
    }
    await verifyRoot(project)
    await configure?.()
    await verifyRoot(project)
  } catch (error) {
    failures.push(error)
    for (const restore of undo.reverse()) await restore().catch((e) => failures.push(e))
  } finally {
    try {
      const cleaned = await Promise.allSettled(cleanup.map((clean) => clean()))
      const errors = cleaned.flatMap((result) =>
        result.status === 'rejected' && !missing(result.reason) ? [result.reason] : [],
      )
      for (const dir of directories.reverse())
        await withProjectDirectory(project, dirname(dir), (d) =>
          rmdir(join(d, basename(dir))),
        ).catch(() => undefined)
      failures.push(...errors)
    } finally {
      active.delete(root)
    }
  }

  if (failures.length === 1) throw failures[0]
  if (failures.length > 1)
    throw new AggregateError(failures, 'Draft rollback or cleanup failed')
  return { written }
}
