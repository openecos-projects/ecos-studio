import { mkdir, mkdtemp, rm, writeFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi } from 'vitest'
import { createCachedPdkVerifier } from './verifyPdkRoot'

it('coalesces verification, invalidates by installation, CLI, stat and TTL, and retries failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pdk-cache-'))
  const root = join(dir, 'pdk')
  try {
    await mkdir(root)
    let command = join(dir, 'ecc-a')
    await writeFile(command, '')
    const verify = vi.fn(async () => ({
      techLef: 'tech',
      cellLefs: ['cell'],
      liberty: ['lib'],
    }))
    const cached = createCachedPdkVerifier(() => command, verify)
    const [first, second] = await Promise.all([cached(root), cached(root)])
    expect(first).toEqual(second)
    expect(first.cellLefs).not.toBe(second.cellLefs)
    expect(verify).toHaveBeenCalledTimes(1)
    await cached(root, true)
    await utimes(root, 1, 1)
    await cached(root)
    command = join(dir, 'ecc-b')
    await writeFile(command, '')
    await cached(root)
    expect(verify).toHaveBeenCalledTimes(4)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    verify.mockRejectedValueOnce(new Error('invalid PDK'))
    await expect(cached(root)).rejects.toThrow('invalid PDK')
    await cached(root)
    expect(verify).toHaveBeenCalledTimes(6)
  } finally {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})
