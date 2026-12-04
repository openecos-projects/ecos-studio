// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createEmptyStudioMeta, type DesktopApi } from '@ecos-studio/shared'
import { studioMetaApi } from './studioMeta'

afterEach(() => {
  delete window.ecosDesktop
  localStorage.clear()
})

it('keeps fallback metadata isolated to its project and normalizes corrupt storage', async () => {
  localStorage.setItem('ecos:studio-meta:/test/b', 'broken')
  const patch = { specTargets: { maxDrcCount: 0 } }
  await studioMetaApi.update('/test/a', patch)
  expect(await studioMetaApi.read('/test/a')).toMatchObject(patch)
  expect(await studioMetaApi.read('/test/b')).toEqual(createEmptyStudioMeta())
})

it('prefers the Electron service for reads and writes', async () => {
  const read = vi.fn(async () => createEmptyStudioMeta())
  const update = vi.fn(async () => createEmptyStudioMeta())
  window.ecosDesktop = { studioMeta: { read, update } } as unknown as DesktopApi
  await studioMetaApi.read('/test/desktop')
  await studioMetaApi.update('/test/desktop', { specTargets: { maxDrcCount: 0 } })
  expect(read).toHaveBeenCalledExactlyOnceWith('/test/desktop')
  expect(update).toHaveBeenCalledExactlyOnceWith('/test/desktop', {
    specTargets: { maxDrcCount: 0 },
  })
  expect(localStorage.getItem('ecos:studio-meta:/test/desktop')).toBeNull()
})
