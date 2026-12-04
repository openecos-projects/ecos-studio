import { describe, expect, it } from 'vitest'
import type {
  StudioProjectStorageItem,
  StudioWorkspaceStorageItem,
} from '@ecos-studio/shared'
import {
  formatBytes,
  isCleanableWorkspace,
  sortStorageProjects,
  storageBreakdown,
  storageShare,
} from './storageModel'

function workspace(id: string, sizeBytes: number): StudioWorkspaceStorageItem {
  return {
    workspaceId: id,
    name: id,
    path: `/project/${id}`,
    sizeBytes,
    exists: true,
    pinned: false,
    isBaseline: false,
  }
}

describe('storage model', () => {
  it('formats byte counts at each requested scale', () => {
    expect(
      [0, 12.4 * 1024, 348.2 * 1024 ** 2, 2.14 * 1024 ** 3].map(formatBytes),
    ).toEqual(['0 B', '12.4 KB', '348.2 MB', '2.14 GB'])
  })

  it('orders projects and workspaces without mutating the snapshot', () => {
    const projects: StudioProjectStorageItem[] = [
      { name: 'small', projectRoot: '/small', totalBytes: 1, workspaces: [] },
      {
        name: 'big',
        projectRoot: '/big',
        totalBytes: 10,
        workspaces: [workspace('a', 1), workspace('b', 9)],
      },
    ]
    const ordered = sortStorageProjects(projects)
    expect(ordered.map(({ name }) => name)).toEqual(['big', 'small'])
    expect(ordered[0]?.workspaces.map(({ name }) => name)).toEqual(['b', 'a'])
    expect(projects[1]?.workspaces[0]?.name).toBe('a')
  })

  it('calculates proportions and excludes protected or missing workspaces from cleanup', () => {
    expect(storageShare(10, 0)).toBe(0)
    expect(
      storageBreakdown({
        totalProjectBytes: 30,
        resourceCacheBytes: 10,
        totalBytes: 40,
        scannedAt: '',
        projects: [],
        truncated: false,
      }),
    ).toEqual({ projects: 75, resources: 25 })
    const item = workspace('draft', 100)
    expect(isCleanableWorkspace(item)).toBe(true)
    expect(isCleanableWorkspace({ ...item, pinned: true })).toBe(false)
    expect(isCleanableWorkspace({ ...item, isBaseline: true })).toBe(false)
    expect(isCleanableWorkspace({ ...item, exists: false })).toBe(false)
  })
})
