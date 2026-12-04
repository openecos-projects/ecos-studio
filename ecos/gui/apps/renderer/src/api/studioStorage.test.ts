import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { StudioStorageSnapshot } from '@ecos-studio/shared'
import { studioStorageApi } from './studioStorage'

afterEach(() => vi.unstubAllGlobals())

describe('studioStorageApi', () => {
  it('forwards a cloneable array and opens the requested directory', async () => {
    const snapshot: StudioStorageSnapshot = {
      scannedAt: '2026-12-05T00:00:00.000Z',
      projects: [],
      totalProjectBytes: 0,
      resourceCacheBytes: null,
      totalBytes: 0,
      truncated: false,
    }
    const inspect = vi.fn().mockResolvedValue(snapshot)
    const openInFolder = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('window', { ecosDesktop: { studioStorage: { inspect, openInFolder } } })
    const paths = reactive(['/workspace/project'])
    await expect(studioStorageApi.inspect(paths)).resolves.toEqual(snapshot)
    expect(inspect).toHaveBeenCalledWith(['/workspace/project'])
    expect(inspect.mock.calls[0]?.[0]).not.toBe(paths)
    await expect(studioStorageApi.openInFolder(paths[0]!)).resolves.toBe(true)
    expect(openInFolder).toHaveBeenCalledWith(paths[0])
  })

  it('reports an unavailable desktop bridge', async () => {
    vi.stubGlobal('window', undefined)
    await expect(studioStorageApi.inspect([])).rejects.toThrow('desktop')
    await expect(studioStorageApi.openInFolder('/test')).resolves.toBe(false)
  })
})
