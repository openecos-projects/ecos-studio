import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs'
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStepInfoResult } from '@ecos-studio/shared'
import { ChipViewerService, type ChipViewerServiceOptions } from './chipViewerService'
import {
  createMemoryViewerServer,
  viewerHello,
} from './chipViewer/chipViewerIpcTestUtils'
import { eccdbSnapshot } from './eccdbSnapshotFixture'

import * as replayService from './replayService'

interface ExecFileResult {
  stdout: string
  stderr: string
}

const REPO_ROOT = '/repo'
const PROJECT_ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'chip-viewer-service-')))
afterAll(() => rm(PROJECT_ROOT, { recursive: true, force: true }))
function geometryManifest() {
  return 'schema_version=1\n'
}
function writeDesign(step: string) {
  const output = join(step, 'output')
  mkdirSync(output, { recursive: true })
  const path = join(output, 'design.edb')
  writeFileSync(path, eccdbSnapshot())
  return path
}

const STEP_NAME = 'Floorplan'
const STEP_DIRECTORY = join(PROJECT_ROOT, 'Floorplan_ecc')
const DEF_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.def.gz')
const DB_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan_db')
const GDS_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.gds')
const IMAGE_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.png')
const GEOMETRY_DIR = join(STEP_DIRECTORY, 'output', 'geometry')
const GEOMETRY_MANIFEST = join(GEOMETRY_DIR, 'geometry.manifest')
const DESIGN = writeDesign(STEP_DIRECTORY)
const DRC_DATA_PATH = join(STEP_DIRECTORY, 'feature', 'drc.step.json')
const DRC_STATIS_PATH = join(STEP_DIRECTORY, 'analysis', 'drc_statis.csv')
const LVS_DATA_PATH = join(STEP_DIRECTORY, 'feature', 'lvs.step.json')
const MAP_ROOT_PATH = join(STEP_DIRECTORY, 'feature')
mkdirSync(MAP_ROOT_PATH, { recursive: true })
writeFileSync(DRC_DATA_PATH, JSON.stringify({ drc: { distribution: {} } }))
const ANTENNA_REPORTS = [
  ['antennaCheck_ecc', 'antennaCheck.step.json'],
  ['15_antenna_check_ecc', 'antenna_check.step.json'],
] as const
function devChipViewerPaths() {
  return {
    cargoManifest: join(REPO_ROOT, 'ecos/chip-viewer/Cargo.toml'),
    ecc: join(REPO_ROOT, 'ecos/scripts/ecc-wrapper.sh'),
    viewer: join(REPO_ROOT, 'ecos/scripts/chip-viewer-native-wrapper.sh'),
  }
}

function createSpawnedViewerProcess() {
  const child = new EventEmitter() as EventEmitter & {
    pid: number
    exitCode: number | null
    signalCode: string | null
    kill: (signal: NodeJS.Signals) => boolean
    unref: () => void
  }
  child.pid = 123
  child.exitCode = null
  child.signalCode = null
  child.kill = vi.fn(() => true)
  child.unref = vi.fn(() => undefined)
  return child
}

function liveViewArgs(step: string) {
  return [
    '--ipc-port',
    '12345',
    '--theme',
    'dark',
    '--studio-step',
    step,
    '--studio-domain',
    'none',
  ]
}
function createService(options: {
  appPath?: string
  bridgeIdFactory?: (sequence: number) => string
  closeLogFile?: (fd: number) => void
  cwd?: string
  envProvider?: ChipViewerServiceOptions['envProvider']
  env?: NodeJS.ProcessEnv
  execFile?: (file: string, args: string[]) => Promise<ExecFileResult>
  existingPaths?: string[]
  fileExists?: (path: string) => boolean
  files?: Record<string, string>
  includeDefaultDefPath?: boolean
  isPackaged?: boolean
  layoutEditRuntime?: NonNullable<ChipViewerServiceOptions['layoutEditRuntime']>
  onWorkspaceRevisionChanged?: ChipViewerServiceOptions['onWorkspaceRevisionChanged']
  openLogFile?: (path: string, flags: string) => number
  readTextFile?: ChipViewerServiceOptions['readTextFile']
  realPath?: ChipViewerServiceOptions['realPath']
  resourcesPath?: string
  platform?: NodeJS.Platform
  spawnProcess?: ChipViewerServiceOptions['spawnProcess']
  stepInfoResult?: WorkspaceStepInfoResult
  useDefaultBridgeIdFactory?: boolean
  viewerLogDirectory?: string
  viewerStartupCheckMs?: number
}) {
  const files = new Map(Object.entries(options.files ?? {}))
  const existingPaths = new Set([
    ...(options.includeDefaultDefPath === false ? [] : [DEF_PATH]),
    ...(options.existingPaths ?? []),
    ...files.keys(),
  ])
  const execFile = options.execFile ?? vi.fn(async () => ({ stderr: '', stdout: '' }))
  const spawnedProcess = createSpawnedViewerProcess()
  const unref = spawnedProcess.unref
  const spawnProcess = options.spawnProcess ?? vi.fn(() => spawnedProcess)
  const ensureDirectory = vi.fn(async () => undefined)
  let nextLogFd = 10
  const openLogFile =
    options.openLogFile ??
    vi.fn(() => {
      nextLogFd += 1
      return nextLogFd
    })
  const closeLogFile = options.closeLogFile ?? vi.fn()
  const watchDirectory = vi.fn(
    (_path: string, _listener: (fileName: string) => void) => ({
      close: vi.fn(),
    }),
  )
  const renameFile = vi.fn(async () => undefined)
  const writeTextFile = vi.fn(async (_path: string, _content: string) => undefined)
  const workspaceResourceService = {
    resolveStepInfo: vi.fn(async (request: { id: 'layout'; step: string }) => {
      const result: WorkspaceStepInfoResult = options.stepInfoResult ?? {
        id: request.id,
        info: {
          db: DB_PATH,
          def: DEF_PATH,
          gds: GDS_PATH,
          image: IMAGE_PATH,
        },
        message: [],
        missing: [],
        response: 'available',
        step: STEP_NAME,
      }
      return result
    }),
  }
  const layoutEditRuntime = options.layoutEditRuntime ?? {
    openWorkspace: vi.fn(async () => ({
      directory: PROJECT_ROOT,
      workspaceHandle: 'workspace-handle-1',
      workspaceRevision: 1,
    })),
  }
  let server: ReturnType<typeof createMemoryViewerServer>
  const service = new ChipViewerService({
    createViewerIpcServer(callbacks) {
      server = createMemoryViewerServer(callbacks)
      return server.ipc
    },
    appPath: options.appPath ?? join(REPO_ROOT, 'ecos/gui/apps/desktop-electron'),
    ...(options.useDefaultBridgeIdFactory
      ? {}
      : {
          bridgeIdFactory:
            options.bridgeIdFactory ?? ((sequence) => `bridge-${sequence}`),
        }),
    closeLogFile,
    cwd: options.cwd ?? join(REPO_ROOT, 'ecos/gui/apps/desktop-electron'),
    env: options.env ?? { DISPLAY: ':99' },
    envProvider: options.envProvider,
    ensureDirectory,
    execFile,
    fileExists: (path) =>
      existingPaths.has(path) || (options.fileExists ? options.fileExists(path) : false),
    isPackaged: options.isPackaged ?? false,
    layoutEditRuntime,
    onWorkspaceRevisionChanged: options.onWorkspaceRevisionChanged,
    openLogFile,
    platform: options.platform ?? 'linux',
    readTextFile:
      options.readTextFile ??
      (async (path) => {
        const text = files.get(path)
        if (text === undefined) {
          throw new Error(`file not found: ${path}`)
        }
        return text
      }),
    realPath: options.realPath ?? (async (path) => path),
    renameFile,
    resourcesPath: options.resourcesPath,
    spawnProcess,
    viewerLogDirectory: options.viewerLogDirectory ?? '/viewer-logs',
    viewerStartupCheckMs: options.viewerStartupCheckMs ?? 0,
    watchDirectory,
    writeTextFile,
    workspaceResourceService,
  })

  return {
    liveServer: () => server,
    closeLogFile,
    ensureDirectory,
    execFile,
    openLogFile,
    service,
    layoutEditRuntime,
    spawnProcess,
    spawnedProcess,
    unref,
    renameFile,
    watchDirectory,
    writeTextFile,
    workspaceResourceService,
  }
}

describe('ChipViewerService', () => {
  it('blocks edits during a workspace run and releases the guard only once', async () => {
    const { service, spawnProcess } = createService({ existingPaths: [] })
    const target = { workspacePath: PROJECT_ROOT }
    const release = await service.beginWorkspaceRun(target, vi.fn())
    const edit = {
      projectPath: PROJECT_ROOT,
      step: 'macro_placement',
      mode: 'edit' as const,
    }
    await expect(service.open(edit)).rejects.toMatchObject({
      code: 'WORKSPACE_MUTATION_BUSY',
    })
    await release()
    const finish = await service.beginWorkspaceRun(target, vi.fn())
    await release()
    await expect(service.open(edit)).rejects.toMatchObject({
      code: 'WORKSPACE_MUTATION_BUSY',
    })
    expect(spawnProcess).not.toHaveBeenCalled()
    await finish()
  })

  it.each([
    'reject',
    'timeout',
    'disconnect',
    'dirty',
    'rollbackFailure',
    'lostAfterFreeze',
    'lostAfterNotify',
    'resume',
    'resumeCrash',
    'resumeDirty',
    'stale',
    'success',
  ] as const)(
    'requires the native editor to freeze before a run and releases exactly once (%s)',
    async (scenario) => {
      const { cargoManifest, viewer } = devChipViewerPaths()
      const {
        service,
        spawnedProcess,
        liveServer,
        spawnProcess,
        watchDirectory,
        writeTextFile,
      } = createService({
        readTextFile: async () =>
          JSON.stringify({
            action: 'save',
            command_id: 6,
            native_dbu_per_micron: 2000,
            native_placements: [
              {
                name: 'u_macro',
                x_dbu: 6000,
                y_dbu: 4000,
                orient: 'R90',
                status: 'fixed',
              },
            ],
          }),
        existingPaths: [cargoManifest, viewer],
        env: { DISPLAY: ':99', ECOS_CHIP_VIEWER_IPC_TOKEN: 'inherited' },
      })
      const step = 'pre_floorplan'
      const workspacePath = PROJECT_ROOT
      const request = { projectPath: workspacePath, step, mode: 'edit' } as const
      await service.open(request)
      const { ipc, connect } = liveServer()
      const [, args, options] = vi.mocked(spawnProcess).mock.calls[0]!
      expect(options?.env.ECOS_CHIP_VIEWER_IPC_TOKEN === ipc.token).toBe(true)
      expect(ipc.token === 'inherited' || args?.includes(ipc.token)).toBe(false)
      const peer = connect()
      const send = (value: unknown) => peer.write(JSON.stringify(value) + '\n')
      const hello = viewerHello(ipc.token)
      send({
        ...hello,
        mode: 'edit',
        capabilities: [...hello.capabilities, 'notify_snapshot_updating'],
      })
      expect(await ipc.ready).toBe(true)
      expect(service.isLayoutEditActive(workspacePath)).toBe(true)
      const state = {
        type: 'state_changed',
        mode: 'edit',
        edit_domain: 'macro',
        step,
        manifest_path: DESIGN,
        theme: 'dark',
        dirty: false,
        busy: false,
        snapshot_updating: false,
        snapshot_epoch: 1,
      }
      send(state)
      await vi.waitFor(() =>
        expect(service.isLayoutEditActive(workspacePath)).toBe(false),
      )
      if (
        scenario === 'resume' ||
        scenario === 'resumeCrash' ||
        scenario === 'resumeDirty'
      ) {
        const resume = vi.fn()
        service.onResumeFlow = resume
        send({ type: 'resume_flow', step })
        // Native disables edits locally between Resume Flow and window close.
        send({ ...state, snapshot_updating: true, dirty: scenario === 'resumeDirty' })
        send({ type: 'closing' })
        await vi.waitFor(() => expect(ipc.connected).toBe(false))
        expect(resume).not.toHaveBeenCalled()
        spawnedProcess.emit('exit', scenario === 'resumeCrash' ? 1 : 0, null)
        if (scenario === 'resume') {
          expect(resume).toHaveBeenCalledExactlyOnceWith({ workspacePath, step })
        } else expect(resume).not.toHaveBeenCalled()
        await service.dispose()
        return
      }
      const commands: string[] = []
      peer.on('data', (data: Buffer) => {
        const cmd = JSON.parse(data.toString())
        commands.push(cmd.type)
        if (cmd.type === 'notify_snapshot_updating') {
          if (scenario === 'disconnect') {
            peer.destroy()
            return
          }
          if (scenario === 'timeout') return
          if (scenario !== 'reject' && scenario !== 'rollbackFailure')
            send({ ...state, dirty: scenario === 'dirty', snapshot_updating: true })
          if (scenario === 'reject' || scenario === 'rollbackFailure') {
            send({
              type: 'command_ack',
              request_id: cmd.request_id,
              ok: false,
              error: 'busy',
            })
            return
          }
        }
        if (cmd.type === 'clear_snapshot_updating' && scenario === 'rollbackFailure') {
          send({
            type: 'command_ack',
            request_id: cmd.request_id,
            ok: false,
            error: 'lost sync',
          })
          return
        }
        if (cmd.type === 'reload_snapshot' && scenario === 'success')
          send({ ...state, snapshot_epoch: 2 })
        send({ type: 'command_ack', request_id: cmd.request_id, ok: true, error: null })
      })
      const run = () => service.beginWorkspaceRun({ workspacePath }, vi.fn())
      if (scenario === 'lostAfterFreeze' || scenario === 'lostAfterNotify') {
        const release = scenario === 'lostAfterFreeze' ? await run() : undefined
        if (!release) await service.notifySnapshotUpdating({ workspacePath })
        peer.destroy()
        await vi.waitFor(() => expect(ipc.connected).toBe(false))
        await release?.()
        watchDirectory.mock.calls[0]?.[1]('control-save-6.json')
        await vi.waitFor(() =>
          expect(writeTextFile).toHaveBeenCalledWith(
            expect.stringContaining('control-result-save-6.json.tmp'),
            expect.stringContaining('snapshot has expired'),
          ),
        )
        expect(service.isLayoutEditActive(workspacePath)).toBe(true)
      } else if (scenario === 'success' || scenario === 'stale') {
        const release = await run()
        await expect(
          service.reloadSnapshot({ workspacePath: workspacePath + '/.' }),
        ).rejects.toThrow('running')
        await expect(run()).rejects.toMatchObject({ code: 'WORKSPACE_MUTATION_BUSY' })
        await release()
        await release()
        expect(commands).toEqual(['notify_snapshot_updating', 'reload_snapshot'])
        expect(service.isLayoutEditActive(workspacePath)).toBe(scenario === 'stale')
      } else {
        await expect(run()).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        expect(commands).toEqual(
          scenario === 'disconnect'
            ? ['notify_snapshot_updating']
            : ['notify_snapshot_updating', 'clear_snapshot_updating'],
        )
        expect(service.isLayoutEditActive(workspacePath)).toBe(
          scenario === 'dirty' ||
            scenario === 'disconnect' ||
            scenario === 'rollbackFailure',
        )
      }
      spawnedProcess.emit('exit', 0, null)
      const release = await run()
      await release()
      await service.dispose()
    },
  )

  it.each([
    'same',
    'different',
    'late',
    'busy',
    'beforeFrame',
    'disconnectView',
    'rollbackView',
    'rollbackAfterRun',
    'busyAgain',
    'reject',
  ] as const)(
    'keeps views frozen across a run and drains all notified peers (%s)',
    async (scenario) => {
      const viewStep = [
        'different',
        'rollbackView',
        'rollbackAfterRun',
        'busyAgain',
      ].includes(scenario)
        ? 'placement'
        : 'pre_floorplan'
      const { cargoManifest, viewer } = devChipViewerPaths()
      const { service, spawnedProcess, liveServer } = createService({
        existingPaths: [cargoManifest, viewer],
      })
      const workspacePath = PROJECT_ROOT
      const step = 'pre_floorplan'
      const commands = { view: [] as string[], edit: [] as string[] }
      let pending: (() => void) | undefined
      let rejectView = false
      let rejectFreeze: (() => void) | undefined
      let lateNotify: (() => void) | undefined
      let firstFrame: ((busy?: boolean) => void) | undefined
      let dropView: (() => void) | undefined
      const attach = async (mode: 'view' | 'edit') => {
        const peerStep = mode === 'view' ? viewStep : step

        const { ipc, connect } = liveServer()
        const peer = connect()
        const send = (value: unknown) => peer.write(JSON.stringify(value) + '\n')
        const hello = viewerHello(ipc.token)
        send({
          ...hello,
          mode,
          capabilities: [
            ...hello.capabilities,
            'notify_snapshot_updating',
            'switch_step',
          ],
        })
        expect(await ipc.ready).toBe(true)
        let epoch = 1
        const state = (updating: boolean, busy = false) =>
          send({
            type: 'state_changed',
            mode,
            step: peerStep,
            edit_domain: mode === 'view' ? 'none' : 'macro',
            manifest_path: DESIGN,
            theme: 'dark',
            dirty: false,
            busy,
            snapshot_updating: updating,
            snapshot_epoch: epoch,
          })
        if (
          mode === 'view' &&
          [
            'late',
            'busy',
            'beforeFrame',
            'disconnectView',
            'rollbackView',
            'rollbackAfterRun',
            'busyAgain',
          ].includes(scenario)
        ) {
          firstFrame = (busy) => state(false, busy)
          dropView = () => peer.destroy()
          if (scenario === 'busy') state(false, true)
        } else state(false)
        peer.on('data', (data: Buffer) => {
          const cmd = JSON.parse(data.toString())
          commands[mode].push(cmd.type)
          const respond = () => {
            if (cmd.type === 'reload_snapshot') epoch++
            state(cmd.type === 'notify_snapshot_updating')
            send({
              type: 'command_ack',
              request_id: cmd.request_id,
              ok: true,
              error: null,
            })
          }
          if (
            cmd.type === 'notify_snapshot_updating' &&
            scenario === 'rollbackAfterRun' &&
            mode === 'view'
          ) {
            lateNotify = respond
          } else if (
            cmd.type === 'notify_snapshot_updating' &&
            (scenario === 'rollbackView' ||
              (scenario === 'rollbackAfterRun' && commands.edit.length > 1)) &&
            mode === 'edit'
          ) {
            rejectFreeze = () => {
              send({
                type: 'command_ack',
                request_id: cmd.request_id,
                ok: false,
                error: 'busy',
              })
              // Use a state change on the same stream as a marker that
              // Studio received the rejection before releasing the view.
              state(false, true)
            }
            if (scenario === 'rollbackView') rejectFreeze()
          } else if (
            cmd.type === 'clear_snapshot_updating' &&
            mode === 'edit' &&
            scenario.startsWith('rollback')
          ) {
            pending = respond
          } else if (cmd.type === 'reload_snapshot' && rejectView && mode === 'view') {
            send({
              type: 'command_ack',
              request_id: cmd.request_id,
              ok: false,
              error: 'stale view',
            })
          } else if (
            cmd.type === 'reload_snapshot' &&
            mode === 'edit' &&
            (rejectView || scenario === 'late' || scenario === 'busyAgain')
          ) {
            pending = respond
          } else respond()
        })
      }
      await service.open({ projectPath: workspacePath, step, mode: 'edit' })
      await attach('edit')
      await service.open({ projectPath: workspacePath, step: viewStep, mode: 'view' })
      if (scenario !== 'late') await attach('view')
      await vi.waitFor(() =>
        expect(service.isLayoutEditActive(workspacePath)).toBe(false),
      )
      const viewReady = (busy = false) =>
        vi.waitFor(async () => {
          const { state } = await service.isOpen({
            projectPath: workspacePath,
            step: viewStep,
            includeWorkspaceState: true,
          })
          expect(state).toMatchObject({ mode: 'view', busy, snapshotEpoch: 1 })
        })
      if (scenario === 'rollbackView' || scenario === 'rollbackAfterRun') {
        if (scenario === 'rollbackAfterRun') {
          const finish = await service.beginWorkspaceRun({ workspacePath }, vi.fn())
          await finish()
          expect(commands.view).toEqual([])
        }
        const refused = service
          .beginWorkspaceRun({ workspacePath }, vi.fn())
          .catch((error: unknown) => error)
        if (scenario === 'rollbackAfterRun') {
          await vi.waitFor(() => expect(rejectFreeze).toBeDefined())
          firstFrame!()
          await vi.waitFor(() => expect(lateNotify).toBeDefined())
          rejectFreeze!()
          await vi.waitFor(async () => {
            const { state } = await service.isOpen({
              projectPath: workspacePath,
              step,
              includeWorkspaceState: true,
            })
            expect(state?.busy).toBe(true)
          })
          expect(commands.view).toEqual(['notify_snapshot_updating'])
          lateNotify!()
        }
        await vi.waitFor(() => expect(pending).toBeDefined())
        if (scenario === 'rollbackView') {
          firstFrame!()
          await viewReady()
        }
        pending!()
        expect(await refused).toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        if (scenario === 'rollbackAfterRun') {
          await vi.waitFor(() =>
            expect(commands.view).toEqual([
              'notify_snapshot_updating',
              'clear_snapshot_updating',
              'reload_snapshot',
            ]),
          )
        } else expect(commands.view).toEqual([])
        expect(commands.edit.slice(-2)).toEqual([
          'notify_snapshot_updating',
          'clear_snapshot_updating',
        ])
        spawnedProcess.emit('exit', 0, null)
        await service.dispose()
        return
      }
      const release = await service.beginWorkspaceRun({ workspacePath }, vi.fn())
      const cycle = ['notify_snapshot_updating', 'reload_snapshot']
      if (
        scenario === 'busy' ||
        scenario === 'beforeFrame' ||
        scenario === 'disconnectView'
      ) {
        await release()
        expect(commands.view).toEqual([])
        // An unready read-only peer must not keep this workspace locked.
        const finishAgain = await service.beginWorkspaceRun({ workspacePath }, vi.fn())
        if (scenario === 'disconnectView') dropView!()
        await finishAgain()
        expect(commands.edit).toEqual([...cycle, ...cycle])
        expect(commands.view).toEqual([])
        if (scenario !== 'disconnectView') {
          firstFrame!()
          await vi.waitFor(() => expect(commands.view).toEqual(['reload_snapshot']))
        }
      } else if (scenario === 'busyAgain') {
        const finishing = release()
        await vi.waitFor(() => expect(pending).toBeDefined())
        firstFrame!()
        await viewReady()
        firstFrame!(true)
        await viewReady(true)
        pending!()
        await finishing
        const next = service.beginWorkspaceRun({ workspacePath }, vi.fn())
        const finishAgain = await next
        expect(commands.view).toEqual([])
        const previous = pending
        const drained = finishAgain()
        await vi.waitFor(() => expect(pending).not.toBe(previous))
        pending!()
        await drained
        firstFrame!()
        await vi.waitFor(() => expect(commands.view).toEqual(['reload_snapshot']))
      } else if (scenario === 'late') {
        const finishing = release()
        await vi.waitFor(() => expect(pending).toBeDefined())
        await attach('view')
        pending!()
        await finishing
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(commands.view).toEqual([])
        firstFrame!()
        await vi.waitFor(() => expect(commands.view).toEqual(['reload_snapshot']))
        expect(commands.edit).toEqual(cycle)
      } else {
        await expect(
          service.open({ projectPath: workspacePath, step: 'routing', mode: 'view' }),
        ).rejects.toThrow('running')
        await release()
        await service.notifySnapshotUpdating({ workspacePath })
        rejectView = scenario === 'reject'
        const reload = service.reloadSnapshot({ workspacePath, step })
        if (rejectView) {
          const settled = vi.fn()
          const result = reload.then(settled, settled)
          await vi.waitFor(() => {
            expect(pending).toBeDefined()
            expect(commands.view.at(-1)).toBe('clear_snapshot_updating')
          })
          expect(settled).not.toHaveBeenCalled()
          pending!()
          await result
          expect(settled).toHaveBeenCalledWith(
            expect.objectContaining({ message: expect.stringContaining('stale view') }),
          )
        } else await reload
        expect(commands.view).toEqual([
          ...cycle,
          ...cycle,
          ...(rejectView ? ['clear_snapshot_updating'] : []),
        ])
        expect(commands.edit).toEqual([...cycle, ...cycle])
      }
      spawnedProcess.emit('exit', 0, null)
      await service.dispose()
    },
  )

  it('tracks a launched viewer until its native process exits', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnedProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })
    const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }

    await expect(service.isOpen(request)).resolves.toEqual({ open: false })
    await service.open(request)
    await expect(service.isOpen(request)).resolves.toEqual({ open: true })

    spawnedProcess.emit('exit', 0, null)
    await expect(service.isOpen(request)).resolves.toEqual({ open: false })
  })

  it('coalesces concurrent opens for the same project and step', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess, workspaceResourceService } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })
    let resolveStepInfo: ((result: WorkspaceStepInfoResult) => void) | undefined
    workspaceResourceService.resolveStepInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStepInfo = resolve
        }),
    )
    const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }

    const firstOpen = service.open(request)
    const secondOpen = service.open(request)

    await expect(service.isOpen(request)).resolves.toEqual({ open: true })
    expect(workspaceResourceService.resolveStepInfo).toHaveBeenCalledTimes(1)
    resolveStepInfo?.({
      id: 'layout',
      info: { db: DB_PATH, def: DEF_PATH, gds: GDS_PATH, image: IMAGE_PATH },
      message: [],
      missing: [],
      response: 'available',
      step: STEP_NAME,
    })
    const [firstResult, secondResult] = await Promise.all([firstOpen, secondOpen])

    expect(firstResult).toEqual(secondResult)
    expect(spawnProcess).toHaveBeenCalledTimes(1)
  })

  it('rejects a concurrent open of the same step in a different mode', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, workspaceResourceService } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })
    let resolveStepInfo: ((result: WorkspaceStepInfoResult) => void) | undefined
    workspaceResourceService.resolveStepInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStepInfo = resolve
        }),
    )
    const firstOpen = service.open({
      mode: 'view',
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
    })

    await expect(
      service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('Chip Viewer is already opening this step in view mode.')
    resolveStepInfo?.({
      id: 'layout',
      info: { db: DB_PATH, def: DEF_PATH, gds: GDS_PATH, image: IMAGE_PATH },
      message: [],
      missing: [],
      response: 'available',
      step: STEP_NAME,
    })
    await firstOpen
  })

  it('does not launch or report success when the development Rust build fails', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })
    vi.mocked(execFile).mockRejectedValueOnce(new Error('rustc compilation failed'))

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('Chip Viewer development build failed: rustc compilation failed')
    expect(execFile).toHaveBeenCalledWith(
      devBinaries.viewer,
      ['--build-only'],
      expect.any(Object),
    )
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects unsupported viewer modes before spawning the native process', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })

    await expect(
      service.open({
        mode: 'inspect' as 'view',
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('Unsupported chip viewer mode')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects unsupported edit sessions before launching the native viewer', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })

    await expect(
      service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow(
      'Layout editing requires macro placement, post_floorplan, routing or filler',
    )
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('launches the native viewer with sanitized environment and diagnostic logs', async () => {
    const devBinaries = devChipViewerPaths()
    const { closeLogFile, openLogFile, service, spawnProcess } = createService({
      env: {
        DISPLAY: ':44',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--require /tmp/node-hook.js',
        PATH: '/usr/bin',
      },
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
    })

    const launchOptions = vi.mocked(spawnProcess).mock.calls[0]?.[2]
    expect(launchOptions?.env.DISPLAY).toBe(':44')
    expect(launchOptions?.env.PATH).toBe('/usr/bin')
    expect(launchOptions?.env.ELECTRON_NO_ATTACH_CONSOLE).toBeUndefined()
    expect(launchOptions?.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(launchOptions?.env.NODE_OPTIONS).toBeUndefined()
    expect(launchOptions?.stdio).toEqual(['ignore', 11, 12])
    expect(openLogFile).toHaveBeenCalledTimes(2)
    expect(closeLogFile).toHaveBeenCalledWith(11)
    expect(closeLogFile).toHaveBeenCalledWith(12)
  })

  it('loads DRC data alongside ECCDB while still passing the statistics path', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        DRC_DATA_PATH,
        DRC_STATIS_PATH,
      ],
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'drc',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--eccdb',
        DESIGN,
        '--mode',
        'view',
        '--drc-data',
        DRC_DATA_PATH,
        '--drc-statis',
        DRC_STATIS_PATH,
        ...liveViewArgs('drc'),
      ],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it.each(['Floorplan', 'STA', 'Routing'])(
    'does not pass Antenna data when opening %s',
    async (step) => {
      const devBinaries = devChipViewerPaths()
      const reports = ANTENNA_REPORTS.map(([directory, report]) =>
        join(PROJECT_ROOT, 'workspace', directory, 'feature', report),
      )
      const geometry = join(
        PROJECT_ROOT,
        'workspace',
        `${step}_ecc`,
        'output',
        'geometry',
      )
      const manifest = writeDesign(dirname(dirname(geometry)))
      const { service, spawnProcess } = createService({
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, ...reports],
        stepInfoResult: {
          id: 'layout',
          info: {
            geometryManifest: manifest,
            // Defend against stale layout info as well as sibling reports.
            ...(step === 'STA' ? { antenna: reports[1] } : {}),
          },
          message: [],
          missing: [],
          response: 'available',
          step,
        },
      })

      await service.open({ projectPath: PROJECT_ROOT, step })

      expect(spawnProcess).toHaveBeenCalledWith(
        devBinaries.viewer,
        ['--eccdb', manifest, '--mode', 'view', ...liveViewArgs(step)],
        expect.any(Object),
      )
    },
  )

  it.each(ANTENNA_REPORTS)(
    'passes the local Antenna report in %s',
    async (directory, report) => {
      const devBinaries = devChipViewerPaths()
      const stepDirectory = join(PROJECT_ROOT, 'workspace', directory)
      const antennaDataPath = join(stepDirectory, 'feature', report)
      const manifest = writeDesign(stepDirectory)
      const { service, spawnProcess } = createService({
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, antennaDataPath],
        stepInfoResult: {
          id: 'layout',
          info: { geometryManifest: manifest },
          message: [],
          missing: [],
          response: 'available',
          step: 'Antenna Check',
        },
      })

      await service.open({
        projectPath: PROJECT_ROOT,
        step: 'Antenna Check',
      })

      expect(spawnProcess).toHaveBeenCalledWith(
        devBinaries.viewer,
        [
          '--eccdb',
          manifest,
          '--mode',
          'view',
          '--antenna-data',
          antennaDataPath,
          ...liveViewArgs('Antenna Check'),
        ],
        expect.objectContaining({
          env: expect.objectContaining({ ECOS_CHIP_VIEWER_STEP: 'Antenna Check' }),
          detached: true,
          stdio: ['ignore', expect.any(Number), expect.any(Number)],
        }),
      )
    },
  )

  it('loads DRC data alongside ECCDB when the workspace step directory is drc_ecc', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        DRC_DATA_PATH,
        DRC_STATIS_PATH,
      ],
      stepInfoResult: {
        id: 'layout',
        info: {
          db: DB_PATH,
          def: DEF_PATH,
          gds: GDS_PATH,
          image: IMAGE_PATH,
        },
        message: [],
        missing: [],
        response: 'available',
        step: 'DRC',
      },
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'drc_ecc',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--eccdb',
        DESIGN,
        '--mode',
        'view',
        '--drc-data',
        DRC_DATA_PATH,
        '--drc-statis',
        DRC_STATIS_PATH,
        ...liveViewArgs('drc_ecc'),
      ],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it.each([
    { name: 'power_map', directory: true, passesMapRoot: true },
    { name: 'ir_drop.json', directory: false, passesMapRoot: true },
    { name: 'layout.csv', directory: false, passesMapRoot: true },
    { name: 'powerAnalysis.step.json', directory: false, passesMapRoot: false },
    { name: 'power_map', directory: false, passesMapRoot: false },
  ])(
    'scopes the map root to real map data ($name, directory: $directory)',
    async ({ name, directory, passesMapRoot }) => {
      const projectPath = await mkdtemp(join(tmpdir(), 'ecos-viewer-maps-'))
      try {
        const stepDirectory = join(projectPath, 'powerAnalysis_ecc')
        const feature = join(stepDirectory, 'feature')
        const manifest = writeDesign(stepDirectory)
        await mkdir(feature, { recursive: true })
        const entry = join(feature, name)
        if (directory) await mkdir(entry)
        else await writeFile(entry, '')
        const { cargoManifest, viewer } = devChipViewerPaths()
        const { service, spawnProcess } = createService({
          existingPaths: [cargoManifest, viewer],
          stepInfoResult: {
            id: 'layout',
            info: { geometryManifest: manifest },
            message: [],
            missing: [],
            response: 'available',
            step: 'powerAnalysis',
          },
        })
        await service.open({ projectPath, step: 'powerAnalysis' })
        expect(spawnProcess).toHaveBeenCalledWith(
          viewer,
          [
            '--eccdb',
            manifest,
            '--mode',
            'view',
            ...(passesMapRoot ? ['--map-root', feature] : []),
            ...liveViewArgs('powerAnalysis'),
          ],
          expect.anything(),
        )
      } finally {
        await rm(projectPath, { force: true, recursive: true })
      }
    },
  )

  it('rejects a manifest whose derived step directory is above the workspace', async () => {
    const projectPath = await mkdtemp(join(tmpdir(), 'ecos-viewer-step-'))
    try {
      const manifest = join(projectPath, 'geometry.manifest')
      await writeFile(manifest, geometryManifest())
      const { service, spawnProcess } = createService({
        realPath: realpath,
        files: { [manifest]: geometryManifest() },
        stepInfoResult: {
          id: 'layout',
          info: { geometryManifest: manifest },
          message: [],
          missing: [],
          response: 'available',
          step: 'route',
        },
      })

      await expect(service.open({ projectPath, step: 'route' })).rejects.toThrow(
        'Workspace step directory is outside',
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally {
      await rm(projectPath, { force: true, recursive: true })
    }
  })

  it('passes the LVS anomaly report for the LVS stage', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, LVS_DATA_PATH],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'lvs',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--eccdb',
        DESIGN,
        '--mode',
        'view',
        '--lvs-data',
        LVS_DATA_PATH,
        ...liveViewArgs('lvs'),
      ],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it('does not pass the LVS anomaly report for an unrelated stage', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, LVS_DATA_PATH],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      ['--eccdb', DESIGN, '--mode', 'view', ...liveViewArgs(STEP_NAME)],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it('passes the STA feature directory for an STA stage', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, MAP_ROOT_PATH],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'sta_ecc',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--eccdb',
        DESIGN,
        '--mode',
        'view',
        '--sta-feature-dir',
        MAP_ROOT_PATH,
        ...liveViewArgs('sta_ecc'),
      ],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it('does not pass the STA feature directory for a non-STA stage', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, MAP_ROOT_PATH],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'post_synthesis',
    })

    const viewerArgs = vi.mocked(spawnProcess).mock.calls[0]?.[1]
    expect(viewerArgs).not.toContain('--map-root')
    expect(viewerArgs).not.toContain('--sta-feature-dir')
  })

  it('reports native viewer startup exits with the viewer log paths', async () => {
    const devBinaries = devChipViewerPaths()
    const child = createSpawnedViewerProcess()
    const spawnProcess = vi.fn(() => {
      setTimeout(() => {
        child.emit('exit', 1, null)
      }, 0)
      return child
    })
    const { watchDirectory, service } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
      spawnProcess,
      viewerStartupCheckMs: 50,
    })

    let message = ''
    try {
      await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'macroPlacement',
      })
      throw new Error('expected viewer startup to fail')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }

    expect(message).toContain(
      'Chip viewer failed to launch: native viewer exited during startup',
    )
    expect(message).toContain(`Viewer binary: ${devBinaries.viewer}`)
    expect(message).toContain(`Snapshot: ${DESIGN}`)
    expect(message).toContain('stdout log: /viewer-logs/')
    expect(message).toContain('stderr log: /viewer-logs/')
    expect(child.unref).not.toHaveBeenCalled()
    expect(watchDirectory.mock.results[0]?.value.close).toHaveBeenCalledOnce()
  })

  it('preserves the active Replay progress file until its viewer exits', async () => {
    const catalog = vi
      .spyOn(replayService, 'buildReplayCatalog')
      .mockResolvedValue(GEOMETRY_MANIFEST)
    const { viewer, cargoManifest } = devChipViewerPaths()
    const child = createSpawnedViewerProcess()
    const spawnProcess = vi.fn<NonNullable<ChipViewerServiceOptions['spawnProcess']>>(
      () => child,
    )
    const { service } = createService({
      existingPaths: [viewer, cargoManifest],
      spawnProcess,
    })
    const request = { projectPath: PROJECT_ROOT, step: 'replay', mode: 'replay' as const }
    const alreadyOpen = 'Replay is already opening or open for this workspace'
    try {
      const opening = service.open(request)
      await expect(service.open(request)).rejects.toThrow(alreadyOpen)
      await opening
      const args = spawnProcess.mock.calls[0]![1]
      expect(args.slice(0, 2)).toEqual(['--replay', GEOMETRY_MANIFEST])
      const progressPath = args[args.indexOf('--replay-progress-file') + 1]!
      await expect(service.open(request)).rejects.toThrow(alreadyOpen)
      await expect(access(progressPath)).resolves.toBeUndefined()
      expect(await service.isOpen(request)).toMatchObject({
        open: true,
        replayLoading: { state: 'loading' },
      })
      expect(spawnProcess).toHaveBeenCalledOnce()
      expect(catalog).toHaveBeenCalledOnce()

      child.emit('exit', 0, null)
      expect(await service.isOpen(request)).toEqual({ open: false })
      await vi.waitFor(() =>
        expect(access(progressPath)).rejects.toMatchObject({ code: 'ENOENT' }),
      )
    } finally {
      child.emit('exit', 0, null)
      catalog.mockRestore()
    }
  })

  it('closes edit bridges and waits for a loading Replay to exit before cleanup', async () => {
    const catalog = vi
      .spyOn(replayService, 'buildReplayCatalog')
      .mockResolvedValue(GEOMETRY_MANIFEST)
    const { viewer, cargoManifest } = devChipViewerPaths()
    const editChild = createSpawnedViewerProcess()
    const replayChild = createSpawnedViewerProcess()
    const spawnProcess = vi
      .fn<NonNullable<ChipViewerServiceOptions['spawnProcess']>>()
      .mockReturnValueOnce(editChild)
      .mockReturnValueOnce(replayChild)
    const { service, watchDirectory } = createService({
      existingPaths: [viewer, cargoManifest],
      spawnProcess,
    })
    try {
      await service.open({
        projectPath: PROJECT_ROOT,
        step: 'macroPlacement',
        mode: 'edit',
      })
      await service.open({ projectPath: PROJECT_ROOT, step: 'replay', mode: 'replay' })
      const args = spawnProcess.mock.calls[1]![1]
      const progressPath = args[args.indexOf('--replay-progress-file') + 1]!
      const shuttingDown = service.dispose()

      expect(watchDirectory.mock.results[0]?.value.close).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(replayChild.kill).toHaveBeenCalledWith('SIGKILL'))
      expect(editChild.kill).not.toHaveBeenCalled()
      await expect(access(progressPath)).resolves.toBeUndefined()

      replayChild.emit('exit', null, 'SIGKILL')
      await shuttingDown
      await expect(access(progressPath)).rejects.toMatchObject({ code: 'ENOENT' })
      editChild.emit('exit', 0, null)
    } finally {
      editChild.emit('exit', 0, null)
      replayChild.emit('exit', 0, null)
      catalog.mockRestore()
    }
  })

  it('releases a viewer that exits at the end of the startup timer', async () => {
    vi.useFakeTimers()
    try {
      const { viewer, cargoManifest } = devChipViewerPaths()
      const child = createSpawnedViewerProcess()
      const spawnProcess = vi.fn(() => child)
      const { service } = createService({
        existingPaths: [viewer, cargoManifest],
        spawnProcess,
        viewerStartupCheckMs: 800,
      })
      const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }
      const opening = service.open(request).catch((error: unknown) => error)
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      vi.advanceTimersByTime(800)
      child.signalCode = 'SIGTERM'
      child.emit('exit', null, 'SIGTERM')

      expect(await opening).toMatchObject({
        message: expect.stringContaining('native viewer exited as startup completed'),
      })
      expect(child.unref).not.toHaveBeenCalled()
      expect(await service.isOpen(request)).toEqual({ open: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles child errors after startup and tracks the eventual exit', async () => {
    const { viewer, cargoManifest } = devChipViewerPaths()
    const child = createSpawnedViewerProcess()
    const { service } = createService({
      existingPaths: [viewer, cargoManifest],
      spawnProcess: () => child,
    })
    const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }
    await service.open(request)

    expect(() => child.emit('error', new Error('Child process error'))).not.toThrow()
    expect(await service.isOpen(request)).toEqual({ open: true })
    child.emit('exit', 1, null)
    expect(await service.isOpen(request)).toEqual({ open: false })
  })

  it('diagnoses missing libxkbcommon-x11 dependency and provides installation guidance', async () => {
    const devBinaries = devChipViewerPaths()
    const child = createSpawnedViewerProcess()
    const existingPaths = [devBinaries.cargoManifest, devBinaries.viewer, DEF_PATH]
    const logContents = new Map<string, string>()
    const { service } = createService({
      existingPaths,
      fileExists: (path) => logContents.has(path) || existingPaths.includes(path),
      openLogFile: (path) => {
        existingPaths.push(path)
        if (path.endsWith('.stderr.log')) {
          logContents.set(path, 'Library libxkbcommon-x11.so could not be loaded.')
        }
        return 11
      },
      readTextFile: async (path) => {
        const text = logContents.get(path)
        if (text !== undefined) return text
        throw new Error(`file not found: ${path}`)
      },
      spawnProcess: () => {
        queueMicrotask(() => {
          child.emit('exit', 101, null)
        })
        return child
      },
    })

    let message = ''
    try {
      await service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      })
      throw new Error('expected viewer startup to fail')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }

    expect(message).toContain(
      'Diagnostic: Missing required system library "libxkbcommon-x11.so.0".',
    )
    expect(message).toContain('cage -- ./ECOS-Studio... --no-sandbox')
  })

  it('reports a missing Linux display environment before spawning the viewer', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      env: {
        PATH: '/usr/bin',
      },
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('no Linux display environment is available')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('launches an existing ECCDB snapshot without invoking ECC', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
    })

    expect(execFile).not.toHaveBeenCalledWith(
      devBinaries.ecc,
      expect.anything(),
      expect.any(Object),
    )
    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      ['--eccdb', DESIGN, '--mode', 'view', ...liveViewArgs(STEP_NAME)],
      expect.any(Object),
    )
  })

  it('reports that DEF View must be regenerated when the native design is missing', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })

    await expect(
      service.open({ mode: 'view', projectPath: PROJECT_ROOT, step: 'defview' }),
    ).rejects.toThrow('No authoritative ECCDB design is available for DEF View')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects edit mode for a Workspace DEF snapshot', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })

    await expect(
      service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'defview',
      }),
    ).rejects.toThrow('DEF View is read-only and cannot be opened in edit mode.')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects unavailable workspace step resources before launching the viewer', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      files: {},
      stepInfoResult: {
        id: 'layout',
        info: {
          def: DEF_PATH,
        },
        message: ['Layout step output is incomplete'],
        missing: [DEF_PATH],
        response: 'error',
        step: STEP_NAME,
      },
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('Workspace step Floorplan layout resources are unavailable')
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  describe('packaged binary resolution', () => {
    const resourcesPath = '/opt/ECOS Studio/resources'
    const binaryDir = join(resourcesPath, 'binaries')
    const viewer = join(binaryDir, 'chip-viewer-native')
    const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }
    const env = { DISPLAY: ':99', PATH: '/tools' }

    it.each([
      ['bundled viewer', [viewer], '', viewer],
      [
        'configured viewer',
        [viewer, '/custom/viewer'],
        '/custom/viewer',
        '/custom/viewer',
      ],
      ['missing override', [viewer], '/old/viewer', viewer],
      ['viewer on PATH', ['/tools/chip-viewer-native'], '', '/tools/chip-viewer-native'],
    ] as const)(
      'opens a saved view with the %s and no ECC',
      async (_, paths, override, expected) => {
        const { service, spawnProcess, execFile } = createService({
          isPackaged: true,
          resourcesPath,
          existingPaths: [...paths],
          env: { ...env, ECOS_CHIP_VIEWER_BIN: override },
        })
        await service.open(request)
        expect(spawnProcess).toHaveBeenCalledWith(
          expected,
          ['--eccdb', DESIGN, '--mode', 'view', ...liveViewArgs(STEP_NAME)],
          expect.any(Object),
        )
        expect(execFile).not.toHaveBeenCalled()
      },
    )

    it('reports the missing viewer and the PATH fallback', async () => {
      const { service, spawnProcess } = createService({
        isPackaged: true,
        resourcesPath,
        env,
        existingPaths: [],
      })
      await expect(service.open(request)).rejects.toThrow(
        `Missing: ${viewer}. chip-viewer-native was not found on PATH.`,
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    })
  })

  it.each(['linux', 'darwin', 'win32'] as const)(
    'launches the packaged native viewer in a slim %s app without resolving ECC',
    async (platform) => {
      const resourcesPath = '/opt/ECOS Studio/resources'
      const viewer = join(
        resourcesPath,
        'binaries',
        platform === 'win32' ? 'chip-viewer-native.exe' : 'chip-viewer-native',
      )
      const { execFile, service, spawnProcess } = createService({
        env: { PATH: '', DISPLAY: ':99' },
        existingPaths: [viewer],
        isPackaged: true,
        platform,
        resourcesPath,
      })

      await service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME })

      expect(spawnProcess).toHaveBeenCalledWith(
        viewer,
        ['--eccdb', DESIGN, '--mode', 'view', ...liveViewArgs(STEP_NAME)],
        expect.any(Object),
      )
      expect(execFile).not.toHaveBeenCalled()
    },
  )

  it('rejects a design symlink that leaves its workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'viewer-root-'))
    try {
      const projectPath = join(root, 'workspace')
      const output = join(projectPath, 'route_ecc', 'output')
      await mkdir(output, { recursive: true })
      await symlink(DESIGN, join(output, 'design.edb'))
      const { service, spawnProcess } = createService({
        stepInfoResult: {
          id: 'layout',
          info: { def: join(output, 'route.def') },
          message: [],
          missing: [],
          response: 'available',
          step: 'route',
        },
      })
      await expect(service.open({ projectPath, step: 'route' })).rejects.toThrow(
        'outside the project path',
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('ChipViewerService Binary v3 snapshots', () => {
  const workspaces: string[] = []

  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    )
  })

  async function prepareWorkspace(
    data: Buffer,
    step = 'preFloorplan',
    name = 'design.edb',
    declaredOnly = false,
    importMacroPlacements?: NonNullable<
      NonNullable<ChipViewerServiceOptions['layoutEditRuntime']>['importMacroPlacements']
    >,
    currentRevision?: () => number,
  ) {
    const projectPath = await realpath(
      await mkdtemp(join(tmpdir(), 'chip-viewer-eccdb-')),
    )
    workspaces.push(projectPath)
    const stepPath = join(projectPath, `${step}_ecc`)
    const output = join(stepPath, 'output')
    await mkdir(output, { recursive: true })
    const snapshotPath = join(output, name)
    const defPath = join(output, 'gcd.def')
    await writeFile(snapshotPath, data)
    const viewer = '/resources/binaries/chip-viewer-native'
    const setup = createService({
      existingPaths: [viewer],
      fileExists: existsSync,
      includeDefaultDefPath: false,
      isPackaged: true,
      resourcesPath: '/resources',
      layoutEditRuntime: {
        importMacroPlacements,
        ...(currentRevision
          ? {
              workspaceSession: async () => ({
                directory: projectPath,
                workspaceHandle: 'workspace-1',
                workspaceRevision: currentRevision(),
              }),
            }
          : {}),
        openWorkspace: vi.fn(async () => ({
          directory: projectPath,
          workspaceHandle: 'workspace-1',
          workspaceRevision: 1,
        })),
      },
      readTextFile: (path) => readFile(path, 'utf8'),
      stepInfoResult: {
        step,
        id: 'layout',
        response: declaredOnly ? 'available' : 'missing',
        info: declaredOnly ? { geometryManifest: snapshotPath } : { def: defPath },
        missing: declaredOnly ? [] : [defPath],
        message: [],
      },
    })
    return {
      ...setup,
      projectPath,
      output,
      stepPath,
      step,
      viewer,
      snapshotPath,
      defPath,
    }
  }

  it.each([
    { declared: false, remaining: 'route-before-42.edb' },
    { declared: true, remaining: 'gcd.edb' },
  ])(
    'does not substitute $remaining for a missing design.edb (declared $declared)',
    async ({ declared, remaining }) => {
      const { projectPath, step, output, service, snapshotPath, spawnProcess } =
        await prepareWorkspace(eccdbSnapshot(), 'routing', 'design.edb', declared)
      await rename(snapshotPath, join(output, remaining))

      await expect(service.open({ projectPath, step })).rejects.toThrow(
        'has no authoritative ECCDB design',
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    },
  )

  it.each(['design.edb', 'gcd.edb'])(
    'opens %s using --eccdb without a DEF',
    async (name) => {
      const { projectPath, step, output, service, snapshotPath, spawnProcess, viewer } =
        await prepareWorkspace(
          eccdbSnapshot(),
          'preFloorplan',
          name,
          name === 'design.edb',
        )
      await mkdir(join(output, 'geometry'))
      await writeFile(join(output, 'geometry', 'geometry.manifest'), geometryManifest())
      if (name === 'design.edb')
        await writeFile(join(output, 'other.edb'), Buffer.alloc(0))
      else await writeFile(join(output, 'route-before-42.edb'), eccdbSnapshot())

      const result = await service.open({ projectPath, step })

      expect(result.geometryManifestPath).toBe(snapshotPath)
      expect(spawnProcess).toHaveBeenCalledWith(
        viewer,
        [
          '--eccdb',
          snapshotPath,
          '--mode',
          'view',
          '--geometry-companion',
          join(output, 'geometry', 'geometry.manifest'),
          ...liveViewArgs(step),
        ],
        expect.any(Object),
      )
    },
  )

  it('opens DEF View from the published ECCDB bundle', async () => {
    const { projectPath, output, service, spawnProcess, viewer } = await prepareWorkspace(
      eccdbSnapshot(),
      'defview',
      'layout.edb',
    )
    const defViewOutput = join(projectPath, 'defview', 'output')
    await mkdir(defViewOutput, { recursive: true })
    const bundle = join(defViewOutput, 'layout.edb')
    await rename(join(output, 'layout.edb'), bundle)

    await expect(service.open({ projectPath, step: 'defview' })).resolves.toMatchObject({
      geometryManifestPath: bundle,
      spawned: true,
    })
    expect(spawnProcess).toHaveBeenCalledWith(
      viewer,
      ['--eccdb', bundle, '--mode', 'view', ...liveViewArgs('defview')],
      expect.any(Object),
    )
  })

  it.each(['view', 'edit'] as const)(
    'rejects projection-only output before preparing a %s window',
    async (mode) => {
      const {
        projectPath,
        step,
        snapshotPath,
        output,
        service,
        spawnProcess,
        execFile,
        layoutEditRuntime,
      } = await prepareWorkspace(eccdbSnapshot(), 'macroPlacement')
      await rm(snapshotPath)
      const geometry = join(output, 'geometry')
      await mkdir(geometry)
      await writeFile(join(geometry, 'geometry.manifest'), geometryManifest())

      await expect(service.open({ projectPath, step, mode })).rejects.toThrow(
        'has no authoritative ECCDB design',
      )
      expect(spawnProcess).not.toHaveBeenCalled()
      expect(execFile).not.toHaveBeenCalled()
      expect(layoutEditRuntime.openWorkspace).not.toHaveBeenCalled()
    },
  )

  it('discovers a named native Design domain alongside Tech, Library, and Bus metadata', async () => {
    const domain = (kind: number) => {
      const header = Buffer.alloc(32)
      header.write('IEDAEDB\0', 0, 'latin1')
      header.writeUInt32LE(2, 8)
      header.writeUInt32LE(header.length, 12)
      header.writeUInt32LE(kind, 16)
      header.writeUInt32LE([0, 13, 7, 23][kind]!, 20)
      return header
    }
    let macroLocation: string
    const importMacroPlacements = vi.fn(async () => {
      await writeFile(macroLocation, 'placeInstance u_macro 3 2 R90\n')
      return { directory: '', workspaceId: 'workspace-1', workspaceRevision: 2 }
    })
    const {
      projectPath,
      step,
      output,
      service,
      snapshotPath,
      spawnProcess,
      viewer,
      watchDirectory,
      writeTextFile,
      workspaceResourceService,
    } = await prepareWorkspace(
      domain(3),
      'macroPlacement',
      'layout.edb',
      false,
      importMacroPlacements,
    )
    const technology = join(output, 'tech.edb')
    const library = join(output, 'library.edb')
    const geometry = join(output, 'geometry')
    const buses = join(geometry, 'geometry.buses.txt')
    await mkdir(geometry)
    await writeFile(join(geometry, 'geometry.manifest'), 'buses=geometry.buses.txt\n')
    await writeFile(buses, '')
    await writeFile(technology, domain(1))
    await writeFile(library, domain(3))
    await expect(service.open({ projectPath, step })).rejects.toThrow(
      'Invalid ECCDB native domain file',
    )
    expect(spawnProcess).not.toHaveBeenCalled()

    await writeFile(library, domain(2))
    await expect(service.open({ projectPath, step })).resolves.toMatchObject({
      geometryManifestPath: snapshotPath,
      spawned: true,
    })
    expect(spawnProcess).toHaveBeenCalledWith(
      viewer,
      [
        '--native-canvas-binary',
        technology,
        library,
        snapshotPath,
        '--mode',
        'view',
        '--geometry-companion',
        join(geometry, 'geometry.manifest'),
        ...liveViewArgs(step),
      ],
      expect.any(Object),
    )

    const config = join(projectPath, 'config')
    await mkdir(config, { recursive: true })
    macroLocation = join(config, 'macro_location.tcl')
    await writeFile(macroLocation, 'placeInstance u_macro 1.25 2 R90\n')
    workspaceResourceService.resolveStepInfo.mockResolvedValueOnce({
      id: 'layout',
      info: { geometryManifest: join(geometry, 'geometry.manifest') },
      message: [],
      missing: [],
      response: 'available',
      step,
    })
    const edit = await service.open({ projectPath, step, mode: 'edit' })
    expect(edit.macroStaging).toEqual({ enabled: true })
    const savedOrigins = join(edit.editCommandDirectory!, 'saved-macro-origins.json')
    expect(spawnProcess).toHaveBeenLastCalledWith(
      viewer,
      expect.arrayContaining(['--macro-staging-file', savedOrigins]),
      expect.any(Object),
    )
    const savedOriginsJson = writeTextFile.mock.calls.find(
      ([path]) => path === `${savedOrigins}.tmp`,
    )?.[1]
    expect(JSON.parse(savedOriginsJson ?? '{}')).toEqual({
      schema: 1,
      savedMacrosMicrons: [{ instance: 'u_macro', orientation: 'R90', x: 1.25, y: 2 }],
    })
    const command = 'control-save-6.json'
    await mkdir(edit.editCommandDirectory!, { recursive: true })
    await writeFile(
      join(edit.editCommandDirectory!, command),
      JSON.stringify({
        action: 'save',
        command_id: 6,
        native_dbu_per_micron: 2000,
        native_placements: [
          { name: 'u_macro', x_dbu: 6000, y_dbu: 4000, orient: 'R90', status: 'fixed' },
        ],
      }),
    )
    watchDirectory.mock.calls[0]?.[1](command)
    await vi.waitFor(() => {
      expect(importMacroPlacements).toHaveBeenCalledWith({
        commandId: expect.stringMatching(/:6$/),
        commitStepOutput: true,
        expectedWorkspaceRevision: 1,
        tcl: expect.stringContaining('placeInstance u_macro 3 2 R90'),
        workspaceHandle: 'workspace-1',
      })
      expect(writeTextFile).toHaveBeenCalledWith(
        join(edit.editResultDirectory!, 'control-result-save-6.json.tmp'),
        expect.stringContaining('"accepted": true'),
      )
      expect(writeTextFile).toHaveBeenCalledWith(
        `${savedOrigins}.tmp`,
        expect.stringContaining('"x":3'),
      )
    })
  })

  it('cleans interrupted route writes after native exit without deleting unrelated files', async () => {
    const { projectPath, service, spawnedProcess, snapshotPath } = await prepareWorkspace(
      eccdbSnapshot(),
      'routing',
    )
    await link(snapshotPath, join(projectPath, 'parent.edb'))
    const edit = await service.open({ projectPath, step: 'routing', mode: 'edit' })
    const dir = edit.editCommandDirectory!
    const partial = join(dir, 'routes-8.edb.partial-100-1')
    await mkdir(partial, { recursive: true })
    await writeFile(join(partial, 'archive'), 'partial')
    await writeFile(join(dir, 'routes-9.edb'), 'staged')
    await writeFile(join(dir, 'preserve.edb'), 'unrelated')
    spawnedProcess.emit('exit', null, 'SIGKILL')
    await vi.waitFor(() => {
      expect(existsSync(partial)).toBe(false)
      expect(existsSync(join(dir, 'routes-9.edb'))).toBe(false)
    })
    expect(existsSync(join(dir, 'preserve.edb'))).toBe(true)
  })

  it.each(['installed', 'replaced', 'newer revision', 'unchanged epoch'])(
    'binds route publication to the ECCDB acknowledged on reload (%s)',
    async (scenario) => {
      let revision = 1
      const {
        projectPath,
        service,
        watchDirectory,
        writeTextFile,
        liveServer,
        layoutEditRuntime,
        step,
        snapshotPath,
      } = await prepareWorkspace(
        eccdbSnapshot(),
        'routing',
        'design.edb',
        false,
        undefined,
        () => revision,
      )
      const publish = vi.fn().mockRejectedValue(new Error('revision_conflict'))
      Object.assign(layoutEditRuntime, { publishRouteSnapshot: publish })
      const edit = await service.open({ projectPath, step, mode: 'edit' })
      const dir = edit.editCommandDirectory!
      await mkdir(dir, { recursive: true })
      const { ipc, connect } = liveServer()
      const peer = connect()
      const send = (value: unknown) => peer.write(JSON.stringify(value) + '\n')
      const hello = viewerHello(ipc.token)
      send({
        ...hello,
        mode: 'edit',
        capabilities: [...hello.capabilities, 'notify_snapshot_updating'],
      })
      expect(await ipc.ready).toBe(true)
      const state = {
        type: 'state_changed',
        mode: 'edit',
        edit_domain: 'routing',
        step,
        manifest_path: snapshotPath,
        theme: 'dark',
        dirty: false,
        busy: false,
        snapshot_updating: false,
        snapshot_epoch: 1,
      }
      send(state)
      await vi.waitFor(() => expect(service.isLayoutEditActive(projectPath)).toBe(false))
      peer.on('data', (data: Buffer) => {
        const cmd = JSON.parse(data.toString())
        if (cmd.type === 'notify_snapshot_updating')
          send({ ...state, snapshot_updating: true })
        if (cmd.type === 'reload_snapshot') {
          if (scenario === 'replaced') writeFileSync(snapshotPath, eccdbSnapshot())
          if (scenario === 'newer revision') revision++
          if (scenario !== 'unchanged epoch') send({ ...state, snapshot_epoch: 2 })
        }
        send({ type: 'command_ack', request_id: cmd.request_id, ok: true, error: null })
      })
      const target = { workspacePath: projectPath, step }
      const direct = scenario === 'replaced'
      const finish = direct
        ? () => service.reloadSnapshot(target)
        : await service.beginWorkspaceRun(target, vi.fn())
      revision = 2
      const next = eccdbSnapshot({ codec: 1 })
      await writeFile(snapshotPath, next)
      if (direct) await expect(finish()).rejects.toThrow('changed while loading')
      else await finish()
      // A later workspace mutation must still be detected by ECC at publication.
      revision = 4
      await writeFile(snapshotPath, eccdbSnapshot())
      const command = 'control-save-6.json'
      await writeFile(join(dir, 'routes-6.edb'), 'stage')
      await writeFile(
        join(dir, command),
        JSON.stringify({ command_id: 6, action: 'save', native_routes: true }),
      )
      watchDirectory.mock.calls[0]![1](command)
      await vi.waitFor(() =>
        expect(writeTextFile).toHaveBeenCalledWith(
          join(edit.editResultDirectory!, 'control-result-save-6.json.tmp'),
          expect.stringContaining(
            scenario === 'installed' ? 'revision_conflict' : 'snapshot has expired',
          ),
        ),
      )
      if (scenario === 'installed') {
        expect(publish).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            expectedWorkspaceRevision: 2,
            sourceSha256: createHash('sha256').update(next).digest('hex'),
          }),
        )
      } else expect(publish).not.toHaveBeenCalled()
      await service.dispose()
    },
  )

  it.each(['routing', 'post_floorplan', 'filler'])(
    'publishes staged %s snapshots only after ECC confirmation',
    async (step) => {
      const original = eccdbSnapshot()
      const {
        projectPath,
        service,
        watchDirectory,
        writeTextFile,
        spawnProcess,
        layoutEditRuntime,
      } = await prepareWorkspace(original, step)
      const publish = vi
        .fn()
        .mockRejectedValueOnce(new Error('workspace busy'))
        .mockResolvedValueOnce({ workspaceRevision: 2, sha256: 'a'.repeat(64) })
        .mockResolvedValueOnce({ workspaceRevision: 3, sha256: 'b'.repeat(64) })
      Object.assign(layoutEditRuntime, { publishRouteSnapshot: publish })
      const edit = await service.open({ projectPath, step, mode: 'edit' })
      expect(edit.macroStaging).toBeUndefined()
      expect(spawnProcess).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({
          env: expect.objectContaining({ ECOS_CHIP_VIEWER_STEP: step }),
        }),
      )
      const dir = edit.editCommandDirectory!
      await mkdir(dir, { recursive: true })
      const dispatch = async (id: number, accepted: boolean, extra = {}) => {
        const command = `control-save-${id}.json`
        const path = join(dir, `routes-${id}.edb`)
        await writeFile(path, 'staged')
        await writeFile(
          join(dir, command),
          JSON.stringify({
            action: 'save',
            command_id: id,
            native_routes: true,
            ...extra,
          }),
        )
        watchDirectory.mock.calls[0]![1](command)
        await vi.waitFor(() => {
          expect(writeTextFile).toHaveBeenCalledWith(
            join(edit.editResultDirectory!, `control-result-save-${id}.json.tmp`),
            expect.stringContaining(`"accepted": ${accepted}`),
          )
        })
        if (!Object.keys(extra).length) expect(existsSync(path)).toBe(false)
      }
      await dispatch(1, false, { native_placements: [] })
      expect(publish).not.toHaveBeenCalled()
      await dispatch(2, false)
      await dispatch(3, true)
      await dispatch(4, true)
      const sourceSha256 = createHash('sha256').update(original).digest('hex')
      expect(
        publish.mock.calls.map(([r]) => [
          r.commandId,
          r.expectedWorkspaceRevision,
          r.sourceSha256,
        ]),
      ).toEqual([
        [2, 1, sourceSha256],
        [3, 1, sourceSha256],
        [4, 2, 'a'.repeat(64)],
      ])
      expect(publish).toHaveBeenLastCalledWith(
        expect.objectContaining({
          step,
          bridgeId: expect.stringMatching(/^bridge-/),
          workspaceHandle: 'workspace-1',
          stagedSha256: createHash('sha256').update('staged').digest('hex'),
        }),
      )
    },
  )

  it('ignores retired per-shape commands and refuses to publish missing native data', async () => {
    const publish = vi.fn(async () => ({
      directory: '',
      workspaceId: 'workspace-1',
      workspaceRevision: 2,
    }))
    const { projectPath, step, service, watchDirectory, writeTextFile, renameFile } =
      await prepareWorkspace(
        eccdbSnapshot(),
        'macroPlacement',
        'design.edb',
        true,
        publish,
      )
    const edit = await service.open({ projectPath, step, mode: 'edit' })
    const commandDir = edit.editCommandDirectory!
    await mkdir(commandDir, { recursive: true })
    const dispatch = watchDirectory.mock.calls[0]![1]
    await writeFile(
      join(commandDir, 'command-1.json'),
      JSON.stringify({ op: 'move_shape', command_id: 1 }),
    )
    dispatch('command-1.json')
    const save = 'control-save-2.json'
    await writeFile(
      join(commandDir, save),
      JSON.stringify({ action: 'save', command_id: 2 }),
    )
    dispatch(save)
    dispatch(save)
    const result = join(edit.editResultDirectory!, 'control-result-save-2.json')
    await vi.waitFor(() =>
      expect(renameFile).toHaveBeenCalledWith(result + '.tmp', result),
    )
    const replies = writeTextFile.mock.calls.filter(([path]) => path === result + '.tmp')
    expect(replies).toHaveLength(1)
    expect(JSON.parse(replies[0]![1])).toMatchObject({
      accepted: false,
      command_id: 2,
      action: 'save',
    })
    expect(
      writeTextFile.mock.calls.some(([path]) => path.endsWith('/result-1.json.tmp')),
    ).toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })

  it('keeps saves bound to the last installed sync after a later offer fails to load', async () => {
    let revision = 2
    const importMacs = vi.fn(async (request: { expectedWorkspaceRevision: number }) => {
      if (request.expectedWorkspaceRevision !== revision)
        throw new Error('Workspace revision conflict')
      return { directory: '', workspaceId: 'workspace-1', workspaceRevision: ++revision }
    })
    const { projectPath, step, service, snapshotPath, watchDirectory, writeTextFile } =
      await prepareWorkspace(
        eccdbSnapshot(),
        'macroPlacement',
        'design.edb',
        true,
        importMacs,
        () => revision,
      )
    const config = join(projectPath, 'config')
    await mkdir(config, { recursive: true })
    await writeFile(join(config, 'macro_location.tcl'), 'placeInstance u_macro 1 2 R90\n')
    const edit = await service.open({ projectPath, step, mode: 'edit' })
    await mkdir(edit.editCommandDirectory!, { recursive: true })
    const send = async (action: 'save' | 'sync', id: number, body: object = {}) => {
      const command = `control-${action}-${id}.json`
      const result = join(
        edit.editResultDirectory!,
        `control-result-${action}-${id}.json.tmp`,
      )
      await writeFile(
        join(edit.editCommandDirectory!, command),
        JSON.stringify({
          action,
          command_id: id,
          ...body,
        }),
      )
      watchDirectory.mock.calls[0]?.[1](command)
      return vi.waitFor(() => {
        const json = writeTextFile.mock.calls.find(([path]) => path === result)?.[1]
        expect(json).toBeDefined()
        return JSON.parse(json!)
      })
    }
    const placements = {
      native_dbu_per_micron: 1000,
      native_placements: [
        { name: 'u_macro', x_dbu: 2000, y_dbu: 2000, orient: 'R90', status: 'fixed' },
      ],
    }
    for (const [id, bad] of [
      [11, { ...placements, native_dbu_per_micron: 0 }],
      [
        12,
        {
          ...placements,
          native_placements: [
            ...placements.native_placements,
            ...placements.native_placements,
          ],
        },
      ],
      [
        13,
        {
          ...placements,
          native_placements: [{ ...placements.native_placements[0], x_dbu: 2 ** 31 }],
        },
      ],
      [
        14,
        {
          ...placements,
          native_placements: [{ ...placements.native_placements[0], status: 'unplaced' }],
        },
      ],
    ] as const)
      expect(await send('save', id, bad)).toMatchObject({ accepted: false })
    expect(importMacs).not.toHaveBeenCalled()
    expect(await send('save', 1, placements)).toMatchObject({ accepted: false })
    const sync = await send('sync', 2)
    expect(sync).toMatchObject({
      accepted: true,
      workspace_sync: { design_path: snapshotPath },
    })
    expect(writeTextFile).toHaveBeenCalledWith(
      `${sync.workspace_sync.saved_origins_path}.tmp`,
      expect.stringContaining('"x":1'),
    )
    expect(await send('save', 3, placements)).toMatchObject({ accepted: false })
    // The Viewer offers no installation acknowledgement for the second Sync.
    // Its next save still carries the first successfully loaded token.
    expect(await send('sync', 4)).toMatchObject({ accepted: true })
    expect(await send('save', 5, { ...placements, workspace_sync_id: 2 })).toMatchObject({
      accepted: true,
    })
    expect(importMacs).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedWorkspaceRevision: 2 }),
    )
    expect(await send('save', 6, { ...placements, workspace_sync_id: 4 })).toMatchObject({
      accepted: false,
    })
    expect(await send('save', 7, placements)).toMatchObject({ accepted: false })
    expect(await send('save', 8, { ...placements, workspace_sync_id: 2 })).toMatchObject({
      accepted: true,
    })
    expect(importMacs).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedWorkspaceRevision: 3 }),
    )
  })

  it.each([
    ['bad magic', 0, 'magic or version'],
    ['bad TOC alignment', 48, 'TOC bounds or alignment'],
  ] as const)('rejects Binary v3 %s', async (_label, offset, message) => {
    const bytes = eccdbSnapshot()
    bytes[offset] ^= 1
    const { projectPath, step, service, spawnProcess, output } =
      await prepareWorkspace(bytes)
    await mkdir(join(output, 'geometry'))
    await writeFile(join(output, 'geometry', 'geometry.manifest'), geometryManifest())
    await expect(service.open({ projectPath, step })).rejects.toThrow(message)
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('requires canonical geometry and accepts a bundle without viewer projection', async () => {
    const { projectPath, step, service, snapshotPath, spawnProcess } =
      await prepareWorkspace(eccdbSnapshot().subarray(0, -1))
    await expect(service.open({ projectPath, step })).rejects.toThrow('TOC bounds')
    await writeFile(snapshotPath, eccdbSnapshot({ omit: 0x000b }))
    await expect(service.open({ projectPath, step })).rejects.toThrow('DesignGeometryPod')
    expect(spawnProcess).not.toHaveBeenCalled()
    await writeFile(snapshotPath, eccdbSnapshot({ omit: 0x000c }))
    await expect(service.open({ projectPath, step })).resolves.toMatchObject({
      spawned: true,
    })
  })

  it('opens the DRC layout and passes available report inputs to the viewer', async () => {
    const {
      projectPath,
      step,
      stepPath,
      output,
      service,
      snapshotPath,
      spawnProcess,
      spawnedProcess,
      viewer,
    } = await prepareWorkspace(eccdbSnapshot(), 'drc')
    await expect(service.open({ projectPath, step })).resolves.toMatchObject({
      spawned: true,
    })
    expect(spawnProcess).toHaveBeenLastCalledWith(
      viewer,
      ['--eccdb', snapshotPath, '--mode', 'view', ...liveViewArgs(step)],
      expect.objectContaining({
        env: expect.objectContaining({ ECOS_CHIP_VIEWER_STEP: step }),
      }),
    )
    spawnedProcess.emit('exit', 0, null)
    const displayManifest = join(output, 'display.manifest')
    await writeFile(displayManifest, 'display.0000=display/0000.gdisplay\n')
    await expect(service.open({ projectPath, step })).resolves.toMatchObject({
      spawned: true,
    })
    spawnedProcess.emit('exit', 0, null)
    await rm(displayManifest)
    const sidecar = join(stepPath, 'feature', 'drc.step.json')
    await mkdir(join(stepPath, 'feature'))
    await writeFile(sidecar, JSON.stringify({ drc: { distribution: {} } }))
    await service.open({ projectPath, step })
    expect(spawnProcess).toHaveBeenLastCalledWith(
      viewer,
      expect.arrayContaining(['--drc-data', sidecar]),
      expect.any(Object),
    )
    spawnedProcess.emit('exit', 0, null)
    await rm(sidecar)
    const geometry = join(output, 'geometry')
    const companion = join(geometry, 'geometry.manifest')
    await mkdir(geometry)
    await writeFile(companion, 'drc=violations.json\n')
    await writeFile(join(geometry, 'violations.json'), JSON.stringify({ drc: {} }))
    await service.open({ projectPath, step })
    expect(spawnProcess).toHaveBeenLastCalledWith(
      viewer,
      [
        '--eccdb',
        snapshotPath,
        '--mode',
        'view',
        '--geometry-companion',
        companion,
        ...liveViewArgs(step),
      ],
      expect.any(Object),
    )

    spawnedProcess.emit('exit', 0, null)
    await rm(geometry, { recursive: true })
    await writeFile(sidecar, JSON.stringify({ drc: { distribution: {} } }))
    await writeFile(snapshotPath, eccdbSnapshot({ drc: true }))
    await service.open({ projectPath, step })
    expect(spawnProcess).toHaveBeenLastCalledWith(
      viewer,
      expect.not.arrayContaining(['--drc-data']),
      expect.any(Object),
    )
  })

  it.each([
    { codec: 0, label: 'None' },
    { codec: 1, label: 'Zstd' },
    { codec: 2, label: 'Zlib' },
  ])(
    'opens Binary v3 $label input without decoding placement in Studio',
    async ({ codec }) => {
      const { projectPath, step, service, snapshotPath, spawnProcess, writeTextFile } =
        await prepareWorkspace(eccdbSnapshot({ codec }))
      const result = await service.open({ mode: 'edit', projectPath, step })
      const staging = writeTextFile.mock.calls.find(([path]) =>
        path.endsWith('saved-macro-origins.json.tmp'),
      )

      expect(result.macroStaging).toEqual({ enabled: true })
      expect(JSON.parse(staging?.[1] ?? '{}')).toEqual({
        schema: 1,
        savedMacrosMicrons: [],
      })
      expect(spawnProcess).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['--eccdb', snapshotPath, '--macro-staging-file']),
        expect.any(Object),
      )
    },
  )

  it.each([
    [0x0008, 'DesignInstancesPod'],
    [0x0005, 'LibMastersPod'],
  ] as const)(
    'rejects an unsupported codec for canonical chunk %s',
    async (chunk, label) => {
      const { projectPath, step, service, spawnProcess } = await prepareWorkspace(
        eccdbSnapshot({ codec: 3, codecFor: chunk }),
      )
      await expect(service.open({ mode: 'edit', projectPath, step })).rejects.toThrow(
        label,
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    },
  )
})
