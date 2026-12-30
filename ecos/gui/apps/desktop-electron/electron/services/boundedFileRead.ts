import { constants } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'

export async function openRegularFile(path: string): Promise<FileHandle> {
  if (!(await lstat(path)).isFile()) throw new Error('Expected a regular file')
  // A FIFO or symlink could replace the file between lstat and open.
  return open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
}

/** Caller owns the handle. Read one byte past the limit to detect concurrent growth. */
export async function readBoundedHandle(
  handle: FileHandle,
  maxBytes: number,
): Promise<{ bytes: Buffer | null; sizeBytes: number }> {
  const info = await handle.stat()
  if (info.size > maxBytes) return { bytes: null, sizeBytes: info.size }
  if (!info.isFile()) throw new Error('Expected a regular file')
  let buffer = Buffer.alloc(Math.min(maxBytes + 1, Math.max(info.size + 1, 4096)))
  let offset = 0
  for (;;) {
    const { bytesRead } = await handle.read(
      buffer,
      offset,
      buffer.length - offset,
      offset,
    )
    if (!bytesRead) return { bytes: buffer.subarray(0, offset), sizeBytes: offset }
    offset += bytesRead
    if (offset > maxBytes) {
      return { bytes: null, sizeBytes: Math.max(offset, (await handle.stat()).size) }
    }
    if (offset === buffer.length) {
      const larger = Buffer.alloc(Math.min(maxBytes + 1, buffer.length * 2))
      buffer.copy(larger)
      buffer = larger
    }
  }
}
