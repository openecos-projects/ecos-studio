import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { ApplyRtlResult, WorkspaceRtlPatch } from '@ecos-studio/shared'

export const sha256 = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex')
export async function containedFile(root: string, relative: string) {
  const parts = relative.split('/')
  if (
    isAbsolute(relative) ||
    relative.includes('\\') ||
    parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.'))
  )
    throw Error('Expected a contained project-relative path')
  let file = await realpath(root)
  for (const [i, part] of parts.entries()) {
    file = join(file, part)
    const stat = await lstat(file).catch((e) => {
      if (e.code === 'ENOENT' && i === parts.length - 1) return null
      throw e
    })
    if (stat && (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()))
      throw Error('Invalid project file or symlink')
  }
  return file
}
export function checkRtlPath(path: string) {
  if (
    !/\.(?:sv|v|vh|svh)$/i.test(path) ||
    path.toLowerCase().split('/').includes('config')
  )
    throw Error('Protected or unsupported RTL file')
}
export const readOptional = (file: string) =>
  readFile(file).catch((e) => {
    if (e.code === 'ENOENT') return Buffer.alloc(0)
    throw e
  })
const pending = new Map<string, Promise<unknown>>()
export async function applyRtlPatch(input: WorkspaceRtlPatch): Promise<ApplyRtlResult> {
  checkRtlPath(input.relativePath)
  const file = await containedFile(input.projectRoot, input.relativePath)
  const apply = async (): Promise<ApplyRtlResult> => {
    const tmp = join(dirname(file), '.rtl-' + randomUUID())
    try {
      const mode = (
        await lstat(file).catch((e) => {
          if (e.code === 'ENOENT') return null
          throw e
        })
      )?.mode
      await writeFile(tmp, input.content, { flag: 'wx', mode: mode ?? 0o600 })
      await containedFile(input.projectRoot, input.relativePath)
      const currentSha256 = sha256(await readOptional(file))
      if (currentSha256 !== input.baseSha256.toLowerCase())
        return {
          ok: false,
          code: 'FILE_CONTENT_CHANGED',
          currentSha256,
          message: 'Source file changed on disk since diff was generated.',
        }
      await rename(tmp, file)
      return { ok: true, nextSha256: sha256(input.content) }
    } finally {
      await rm(tmp, { force: true })
    }
  }
  const operation = (pending.get(file) ?? Promise.resolve()).then(apply, apply)
  pending.set(file, operation)
  try {
    return await operation
  } finally {
    if (pending.get(file) === operation) pending.delete(file)
  }
}
