import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { readBoundedHandle } from './boundedFileRead'

async function fixture(size: number) {
  const root = await mkdtemp(join(tmpdir(), 'bounded-read-'))
  const handle = await open(join(root, 'artifact'), 'w+')
  onTestFinished(async () => {
    await handle.close()
    await rm(root, { recursive: true, force: true })
  })
  await handle.writeFile(Buffer.alloc(size, 65))
  return handle
}

describe('readBoundedHandle', () => {
  it('rejects oversize files without reading and keeps small allocations bounded', async () => {
    const handle = await fixture(10)
    const read = vi.spyOn(handle, 'read')
    expect(await readBoundedHandle(handle, 9)).toEqual({ bytes: null, sizeBytes: 10 })
    expect(read).not.toHaveBeenCalled()
    const { bytes } = await readBoundedHandle(handle, 1024 * 1024)
    expect(bytes?.toString()).toBe('AAAAAAAAAA')
    expect(bytes?.buffer.byteLength).toBe(4096)
  })

  it.each([8192, 8193])('handles growth to %i bytes after stat', async (size) => {
    const handle = await fixture(1)
    const initial = await handle.stat()
    await handle.writeFile(Buffer.alloc(size - 1, 66))
    vi.spyOn(handle, 'stat').mockResolvedValueOnce(initial)
    const result = await readBoundedHandle(handle, 8192)
    expect(result.sizeBytes).toBe(size)
    if (size > 8192) expect(result.bytes).toBeNull()
    else expect(result.bytes?.toString()).toBe('A' + 'B'.repeat(size - 1))
  })
})
