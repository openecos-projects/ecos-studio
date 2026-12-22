import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, sep, win32 } from 'node:path'
import { isPathWithinRoot } from './pathScope'

const noFollow = constants.O_NOFOLLOW ?? 0
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | noFollow
export const MAX_SOURCE_DEPTH = 24
const blocked = new Set(['.git', '.ecos', 'node_modules', 'build', 'dist', 'target'])

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

function cleanPath(input: unknown): string {
  if (
    typeof input !== 'string' ||
    !input ||
    input.length > 4096 ||
    input.includes('\0') ||
    input.split(/[/\\]/).includes('..')
  )
    throw new Error('Invalid project source path')
  return input
}

export function isExcludedSourceName(name: string): boolean {
  return blocked.has(name.toLowerCase()) || name.startsWith('.studio-source-')
}

export function sourcePath(input: unknown): string {
  const path = cleanPath(input)
  const segments = path.split('/')
  if (
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    segments.length > MAX_SOURCE_DEPTH + 1 ||
    segments.some(
      (part) =>
        !part ||
        part === '.' ||
        /[:\\]/.test(part) ||
        isExcludedSourceName(part) ||
        (process.platform === 'win32' &&
          (/[. ]$/.test(part) ||
            /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))),
    )
  )
    throw new Error('Invalid relative project source path')
  return path
}

export async function sourceRoot(input: unknown): Promise<string> {
  const path = cleanPath(input)
  if (!isAbsolute(path)) throw new Error('Expected an absolute project root')
  const root = await realpath(path)
  if (root === parse(root).root || !(await lstat(root)).isDirectory()) {
    throw new Error('Expected a project directory')
  }
  return root
}

export function workspaceRelativePath(
  root: string,
  input: unknown,
  requestedRoot: unknown = root,
): string {
  const path = cleanPath(input)
  if (!isAbsolute(path)) return sourcePath(path)
  for (const base of [root, cleanPath(requestedRoot)]) {
    if (isPathWithinRoot(path, base))
      return sourcePath(relative(base, path).split(sep).join('/'))
  }
  throw new Error('Workspace must be inside the project root')
}

// Linux pins each directory before opening its children. The portable path checks
// each component and revalidates the directory identity before accessing a child.
export async function withSourceDirectory<T>(
  path: string,
  operation: (directory: string, verify: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const volume = parse(path).root
  const segments = path.slice(volume.length).split(sep).filter(Boolean)
  if (process.platform === 'linux') {
    let handle = await open(volume, directoryFlags)
    try {
      for (const segment of segments) {
        const next = await open(
          join('/proc/self/fd', String(handle.fd), segment),
          directoryFlags,
        )
        await handle.close()
        handle = next
      }
      const directory = join('/proc/self/fd', String(handle.fd))
      const verify = async () => {
        if ((await realpath(directory)) !== path)
          throw new Error('Project directory moved')
      }
      await verify()
      return await operation(directory, verify)
    } finally {
      await handle.close()
    }
  }

  let current = volume
  for (const segment of segments) {
    current = join(current, segment)
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Symlink in project source path')
  }
  const original = await lstat(path)
  const verify = async () => {
    const current = await lstat(path)
    if (
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      (await realpath(path)) !== path
    ) {
      throw new Error('Project directory moved')
    }
  }
  await verify()
  return await operation(path, verify)
}

export async function readSourceText(
  path: string,
  maxBytes: number,
  verify: () => Promise<void>,
  tail = false,
) {
  const initial = await lstat(path)
  if (!initial.isFile() || initial.isSymbolicLink())
    throw new Error('Expected a regular project source file')
  if (!tail && initial.size > maxBytes)
    throw new Error('Project source file exceeds the size limit')
  const handle = await open(
    path,
    constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const stat = await handle.stat()
    await verify()
    const current = await lstat(path)
    if (
      !stat.isFile() ||
      !current.isFile() ||
      initial.ino !== stat.ino ||
      initial.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.dev !== stat.dev
    ) {
      throw new Error('Project source file changed while opening')
    }
    if (!tail && stat.size > maxBytes)
      throw new Error('Project source file exceeds the size limit')
    const offset = tail ? Math.max(0, stat.size - maxBytes) : 0
    const buffer = Buffer.alloc(stat.size - offset + (tail ? 0 : 1))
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
    if (!tail && length === buffer.length)
      throw new Error('Project source file grew while reading')
    const bytes = buffer.subarray(0, length)
    if (bytes.includes(0)) throw new Error('Project source must be a text file')
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: !tail, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new Error('Project source must be UTF-8 text')
    }
    await verify()
    return { content, sizeBytes: length, stat }
  } finally {
    await handle.close()
  }
}
