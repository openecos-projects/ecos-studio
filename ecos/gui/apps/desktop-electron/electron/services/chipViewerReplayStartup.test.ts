import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ChipViewerService, type ChipViewerServiceOptions } from './chipViewerService'

vi.mock('./replayService', () => ({
  buildReplayCatalog: vi.fn(async () => '/workspace/replay/catalog.json'),
}))

const children: EventEmitter[] = []
afterEach(() => {
  children.splice(0).forEach((child) => child.emit('exit', 0, null))
})

function createService(fail = false, options: Partial<ChipViewerServiceOptions> = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    kill: vi.fn(() => true),
    exitCode: null,
    signalCode: null,
    unref: vi.fn(),
  })
  children.push(child)
  const spawnProcess = vi.fn((_file: string, _args: string[]) => {
    if (fail) throw new Error('Native launch failed')
    return child
  })
  const execFile = vi.fn(async () => ({ stderr: '', stdout: '' }))
  const service = new ChipViewerService({
    appPath: '/repo/ecos/gui/apps/desktop-electron',
    cwd: '/repo',
    isPackaged: false,
    env: { DISPLAY: ':99' },
    execFile,
    fileExists: () => true,
    isExecutable: () => true,
    ensureDirectory: async () => undefined,
    openLogFile: () => 11,
    closeLogFile: () => undefined,
    readTextFile: async () => '',
    spawnProcess,
    viewerStartupCheckMs: 0,
    workspaceResourceService: {
      resolveStepInfo: vi.fn(),
      resolveStepInfoForWorkspace: vi.fn(),
    },
    ...options,
  })
  return { service, child, spawnProcess, execFile }
}

const request = { projectPath: '/workspace', step: 'replay', mode: 'replay' as const }
const progress = {
  state: 'loading',
  phase: 'Finding layout changes',
  name: 'place',
  step: 3,
  steps: 22,
  frame: 5,
  frames: 67,
}

it('passes an isolated progress file to native and returns progress through isOpen until exit', async () => {
  const { service, child, spawnProcess, execFile } = createService()
  const opening = service.open({ ...request, step: 'place' })
  await expect(service.open(request)).rejects.toThrow('Replay is already opening or open')
  await opening
  expect(spawnProcess).toHaveBeenCalledTimes(1)
  expect(spawnProcess).toHaveBeenCalledWith(
    expect.stringContaining(
      join('ecos/chip-viewer/target/release', 'chip-viewer-native'),
    ),
    expect.arrayContaining(['--mode', 'replay']),
    expect.any(Object),
  )
  expect(execFile).not.toHaveBeenCalled()
  expect((await service.isOpen({ ...request, step: 'custom' })).open).toBe(true)
  const args = spawnProcess.mock.calls[0][1]
  const path = args[args.indexOf('--replay-progress-file') + 1]
  expect(path).toContain('ecos-replay-')
  expect(path).not.toContain(request.projectPath)
  await writeFile(path, JSON.stringify(progress))
  expect(await service.isOpen(request)).toEqual({ open: true, replayLoading: progress })
  expect(await service.isOpen({ ...request, projectPath: '/other' })).toEqual({
    open: false,
  })
  await writeFile(path, JSON.stringify({ ...progress, state: 'ready' }))
  expect((await service.isOpen(request)).replayLoading?.state).toBe('ready')
  child.emit('exit', 0, null)
  expect(await service.isOpen(request)).toEqual({ open: false })
  await vi.waitFor(async () => {
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

it('launches packaged Replay with only the bundled viewer', async () => {
  const resourcesPath = '/opt/studio/resources'
  const viewer = join(resourcesPath, 'binaries', 'chip-viewer-native')
  const fileExists = vi.fn((path: string) => path === viewer)
  const { service, spawnProcess, execFile } = createService(false, {
    isPackaged: true,
    resourcesPath,
    fileExists,
  })
  await service.open(request)
  expect(fileExists.mock.calls).toEqual([[viewer]])
  expect(spawnProcess).toHaveBeenCalledWith(
    viewer,
    expect.arrayContaining(['--mode', 'replay']),
    expect.any(Object),
  )
  expect(execFile).not.toHaveBeenCalled()
})

it('cleans up progress and open state when launch fails', async () => {
  const { service, spawnProcess } = createService(true)
  await expect(service.open(request)).rejects.toThrow('Native launch failed')
  expect(await service.isOpen(request)).toEqual({ open: false })
  const args = spawnProcess.mock.calls[0][1]
  const path = args[args.indexOf('--replay-progress-file') + 1]
  await vi.waitFor(async () => {
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

it('allows a new Replay after the previous viewer exits', async () => {
  const { service, child, spawnProcess } = createService()
  await service.open(request)
  child.emit('exit', 0, null)
  await service.open(request)
  const paths = spawnProcess.mock.calls.map(
    ([, args]) => args[args.indexOf('--replay-progress-file') + 1],
  )
  expect(paths[0]).not.toBe(paths[1])
  await vi.waitFor(() =>
    expect(access(paths[0])).rejects.toMatchObject({ code: 'ENOENT' }),
  )
  await expect(access(paths[1])).resolves.toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'launches an executable prebuilt Replay viewer in development without invoking a build wrapper',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-replay-prebuilt-'))
    try {
      const cargoManifest = join(root, 'ecos/chip-viewer/Cargo.toml')
      const viewerBinary = join(
        root,
        'ecos/chip-viewer/target/release/chip-viewer-native',
      )
      await mkdir(dirname(cargoManifest), { recursive: true })
      await writeFile(cargoManifest, '[workspace]\n')

      const missing = createService(false, {
        appPath: root,
        cwd: root,
        isExecutable: undefined,
      })
      await expect(missing.service.open(request)).rejects.toThrow(
        'cargo build --release -p chip-viewer-native',
      )
      expect(missing.execFile).not.toHaveBeenCalled()
      expect(missing.spawnProcess).not.toHaveBeenCalled()

      await mkdir(dirname(viewerBinary), { recursive: true })
      await writeFile(viewerBinary, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
      const prebuilt = createService(false, {
        appPath: root,
        cwd: root,
        isExecutable: undefined,
      })
      await expect(prebuilt.service.open(request)).resolves.toMatchObject({
        spawned: true,
      })
      expect(prebuilt.execFile).not.toHaveBeenCalled()
      expect(prebuilt.spawnProcess).toHaveBeenCalledWith(
        viewerBinary,
        expect.arrayContaining(['--mode', 'replay']),
        expect.any(Object),
      )
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  },
)
