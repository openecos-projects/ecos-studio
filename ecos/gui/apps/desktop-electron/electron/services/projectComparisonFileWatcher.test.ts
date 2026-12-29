import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FSWatcher } from 'chokidar'
import { ProjectComparisonFileWatcher } from './projectComparisonFileWatcher'

class FakeWatcher extends EventEmitter {
  close = vi.fn(async () => undefined)
}

describe('ProjectComparisonFileWatcher', () => {
  afterEach(() => vi.useRealTimers())

  it('observes flow and engineering snapshot replacements together', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-flow-and-snapshot-watch-'))
    const workspaceRoot = join(projectRoot, 'ws_1')
    const home = join(workspaceRoot, 'home')
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'flow.json'), '{}')
    await writeFile(join(home, 'engineering-snapshot.json'), '{}')
    const changed = vi.fn()
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: changed },
      undefined,
      undefined,
      ['engineering-snapshot.json', 'flow.json'],
    )
    try {
      await watcher.reconcile(projectRoot, [workspaceRoot])
      for (const filename of ['flow.json', 'engineering-snapshot.json']) {
        const staged = join(home, `${filename}.tmp`)
        await writeFile(staged, JSON.stringify({ filename }))
        await rename(staged, join(home, filename))
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
        expect(changed).toHaveBeenCalledWith(workspaceRoot)
        changed.mockClear()
      }
    } finally {
      await watcher.close()
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it('observes Flow file replacements independently of engineering snapshots', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-flow-watch-'))
    const workspaceRoot = join(projectRoot, 'ws_1')
    const home = join(workspaceRoot, 'home')
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'flow.json'), '{}')
    const changed = vi.fn()
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: changed },
      undefined,
      undefined,
      'flow.json',
    )
    try {
      await watcher.reconcile(projectRoot, [workspaceRoot])
      for (const revision of [1, 2]) {
        const staged = join(home, 'flow.tmp')
        await writeFile(staged, JSON.stringify({ revision }))
        await rename(staged, join(home, 'flow.json'))
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(revision))
      }
      expect(changed).toHaveBeenLastCalledWith(workspaceRoot)
    } finally {
      await watcher.close()
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it('watches only manifest and snapshot directories at depth zero and survives replace events', async () => {
    vi.useFakeTimers()
    const created: Array<{
      path: string
      options: Record<string, unknown>
      watcher: FakeWatcher
    }> = []
    const watch = vi.fn((path: string, options: Record<string, unknown>) => {
      const watcher = new FakeWatcher()
      created.push({ path, options, watcher })
      return watcher as unknown as FSWatcher
    })
    const onManifestChanged = vi.fn()
    const onSnapshotChanged = vi.fn()
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged, onSnapshotChanged },
      watch as never,
      async (path) => path,
    )

    const projectReady = watcher.startProject('/project')
    expect(created[0]).toMatchObject({
      path: '/project',
      options: { depth: 0, ignoreInitial: true, persistent: false, usePolling: false },
    })
    created[0]!.watcher.emit('ready')
    await projectReady

    const workspacesReady = watcher.reconcile('/project', [
      '/project/ws_1',
      '/project/ws_2',
    ])
    await vi.waitFor(() => expect(created).toHaveLength(3))
    expect(created.slice(1).map((entry) => entry.path)).toEqual([
      '/project/ws_1/home',
      '/project/ws_2/home',
    ])
    created[1]!.watcher.emit('ready')
    created[2]!.watcher.emit('ready')
    await workspacesReady

    created[0]!.watcher.emit('all', 'change', '/project/ignored.json')
    created[0]!.watcher.emit('all', 'unlink', '/project/project.json')
    created[0]!.watcher.emit('all', 'add', '/project/project.json')
    created[1]!.watcher.emit(
      'all',
      'change',
      '/project/ws_1/home/engineering-snapshot.json',
    )
    await vi.advanceTimersByTimeAsync(50)

    expect(onManifestChanged).toHaveBeenCalledOnce()
    expect(onSnapshotChanged).toHaveBeenCalledOnce()
    expect(onSnapshotChanged).toHaveBeenCalledWith('/project/ws_1')

    await watcher.reconcile('/project', ['/project/ws_2'])
    expect(created[1]!.watcher.close).toHaveBeenCalledOnce()
    await watcher.close()
    expect(created[0]!.watcher.close).toHaveBeenCalledOnce()
    expect(created[2]!.watcher.close).toHaveBeenCalledOnce()
  })

  it('does not create a watcher after close while canonicalizing a workspace', async () => {
    const delayed = Promise.withResolvers<string>()
    const watch = vi.fn()
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      watch,
      async (path) => (path.endsWith('home') ? delayed.promise : path),
    )
    const pending = watcher.reconcile('/project', ['/project/ws'])
    await watcher.close()
    delayed.resolve('/project/ws/home')
    await pending
    expect(watch).not.toHaveBeenCalled()
  })

  it('closes the previous project watcher on restart', async () => {
    const watchers = [new FakeWatcher(), new FakeWatcher()]
    const service = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      vi.fn().mockReturnValueOnce(watchers[0]).mockReturnValueOnce(watchers[1]),
    )
    for (const watcher of watchers) {
      const pending = service.startProject('/project')
      watcher.emit('ready')
      await pending
    }
    expect(watchers[0]!.close).toHaveBeenCalledOnce()
    await service.close()
    expect(watchers[1]!.close).toHaveBeenCalledOnce()
  })

  it('rejects startup when a watcher closes before ready', async () => {
    const watcher = new FakeWatcher()
    const service = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      vi.fn(() => watcher) as never,
      async (path) => path,
    )

    const pending = service.startProject('/project')
    watcher.emit('close')
    await expect(pending).rejects.toThrow('closed before becoming ready')
  })

  it('continues observing project.json after consecutive atomic replacements', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-comparison-watch-'))
    const workspaceRoot = join(projectRoot, 'ws_1')
    await mkdir(join(workspaceRoot, 'home'), { recursive: true })
    await writeFile(join(projectRoot, 'project.json'), '{}')
    await writeFile(join(workspaceRoot, 'home', 'engineering-snapshot.json'), '{}')
    let resolveChange: (() => void) | null = null
    let changeCount = 0
    const nextChange = () =>
      new Promise<void>((resolve) => {
        resolveChange = resolve
      })
    const watcher = new ProjectComparisonFileWatcher({
      onError: (error) => {
        throw error
      },
      onManifestChanged: () => {
        changeCount += 1
        resolveChange?.()
        resolveChange = null
      },
      onSnapshotChanged: vi.fn(),
    })

    try {
      await watcher.startProject(projectRoot)
      await watcher.reconcile(projectRoot, [workspaceRoot])
      for (const revision of [1, 2]) {
        const changed = nextChange()
        const staged = join(projectRoot, `project.${revision}.tmp`)
        await writeFile(staged, JSON.stringify({ revision }))
        await rename(staged, join(projectRoot, 'project.json'))
        await changed
      }
      expect(changeCount).toBe(2)
    } finally {
      await watcher.close()
      await rm(projectRoot, { force: true, recursive: true })
    }
  })

  it('watches a declared Workspace outside the Project root', async () => {
    const created: Array<{ path: string; watcher: FakeWatcher }> = []
    const watch = vi.fn((path: string) => {
      const watcher = new FakeWatcher()
      created.push({ path, watcher })
      return watcher as unknown as FSWatcher
    })
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      watch as never,
      async (path) => path,
    )

    const pending = watcher.reconcile('/project', ['/external/ws_1'])
    await vi.waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]!.path).toBe('/external/ws_1/home')
    created[0]!.watcher.emit('ready')
    await pending
    await watcher.close()
  })

  it('refuses to watch the Project root itself as a Workspace', async () => {
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      vi.fn() as never,
      async (path) => path,
    )

    await expect(watcher.reconcile('/project', ['/project'])).rejects.toThrow(
      'protected Project path',
    )
    await watcher.close()
  })

  it('keeps valid Workspace watchers when a selected baseline is missing', async () => {
    const created: FakeWatcher[] = []
    const watch = vi.fn(() => {
      const watcher = new FakeWatcher()
      created.push(watcher)
      return watcher as unknown as FSWatcher
    })
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' })
    const watcher = new ProjectComparisonFileWatcher(
      { onError: vi.fn(), onManifestChanged: vi.fn(), onSnapshotChanged: vi.fn() },
      watch as never,
      async (path) => {
        if (path.includes('ws_missing')) throw missing
        return path
      },
    )

    const pending = watcher.reconcile('/project', [
      '/project/ws_current',
      '/project/ws_missing',
    ])
    await vi.waitFor(() => expect(created).toHaveLength(1))
    created[0]!.emit('ready')
    await pending

    expect(watch).toHaveBeenCalledWith(
      '/project/ws_current/home',
      expect.objectContaining({ depth: 0 }),
    )
    await watcher.close()
  })

  it('observes creation of an initially missing current Snapshot', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-comparison-project-'))
    const workspaceRoot = join(projectRoot, 'ws_current')
    await mkdir(workspaceRoot)
    const onSnapshotChanged = vi.fn()
    const watcher = new ProjectComparisonFileWatcher({
      onError: (error) => {
        throw error
      },
      onManifestChanged: vi.fn(),
      onSnapshotChanged,
    })

    try {
      await watcher.reconcile(projectRoot, [workspaceRoot])
      await mkdir(join(workspaceRoot, 'home'))
      await writeFile(join(workspaceRoot, 'home', 'engineering-snapshot.json'), '{}')

      await vi.waitFor(
        () => expect(onSnapshotChanged).toHaveBeenCalledWith(workspaceRoot),
        { timeout: 3000 },
      )
    } finally {
      await watcher.close()
      await rm(projectRoot, { force: true, recursive: true })
    }
  })

  it('refuses to watch a home symlink outside its Workspace root', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-comparison-project-'))
    const outside = await mkdtemp(join(tmpdir(), 'ecos-comparison-home-outside-'))
    const workspaceRoot = join(projectRoot, 'ws_1')
    await mkdir(workspaceRoot)
    await symlink(outside, join(workspaceRoot, 'home'), 'dir')
    const watcher = new ProjectComparisonFileWatcher({
      onError: vi.fn(),
      onManifestChanged: vi.fn(),
      onSnapshotChanged: vi.fn(),
    })

    try {
      await expect(watcher.reconcile(projectRoot, [workspaceRoot])).rejects.toThrow(
        'outside the Workspace root',
      )
    } finally {
      await watcher.close()
      await Promise.all([
        rm(projectRoot, { force: true, recursive: true }),
        rm(outside, { force: true, recursive: true }),
      ])
    }
  })
})
