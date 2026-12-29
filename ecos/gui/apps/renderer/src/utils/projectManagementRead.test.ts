import { afterEach, expect, it, vi } from 'vitest'
import { mutateProjectManifest } from '@/api/projectManifest'
import {
  discoverProjectForWorkspace,
  invalidateProjectDiscovery,
} from './projectManagementRead'

const discoverProject = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    projectManagement: { discoverProject },
    projectManifest: { mutate: async () => ({ manifest: {} }) },
  }),
}))

afterEach(() => {
  invalidateProjectDiscovery()
  discoverProject.mockReset()
  vi.useRealTimers()
})

it('coalesces discovery by workspace and expires successful results', async () => {
  vi.useFakeTimers()
  discoverProject.mockResolvedValue({ name: 'Demo' })
  await Promise.all(Array.from({ length: 8 }, () => discoverProjectForWorkspace('/p/ws')))
  await discoverProjectForWorkspace('/p/ws/')
  expect(discoverProject).toHaveBeenCalledOnce()
  await discoverProjectForWorkspace('/p/other')
  vi.advanceTimersByTime(1001)
  await discoverProjectForWorkspace('/p/ws')
  expect(discoverProject).toHaveBeenCalledTimes(3)
})

it('does not reuse failures or let a pre-mutation read restore stale discovery', async () => {
  discoverProject.mockRejectedValueOnce(new Error('offline'))
  await expect(discoverProjectForWorkspace('/p/ws')).rejects.toThrow('offline')
  let finish!: () => void
  discoverProject.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(null)
    }),
  )
  const old = discoverProjectForWorkspace('/p/ws')
  await mutateProjectManifest('/p', { type: 'delete-workspace', workspaceId: 'ws' })
  discoverProject.mockResolvedValue({ name: 'Updated' })
  await discoverProjectForWorkspace('/p/ws')
  finish()
  await old
  expect(await discoverProjectForWorkspace('/p/ws')).toEqual({ name: 'Updated' })
  expect(discoverProject).toHaveBeenCalledTimes(3)
})
