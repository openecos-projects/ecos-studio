import { connect as connectTcp } from 'node:net'
import { ChipViewerIpcServer } from './chipViewer/chipViewerIpcServer'
import { createInterface } from 'node:readline'
import {
  createMemoryViewerServer,
  viewerHello,
} from './chipViewer/chipViewerIpcTestUtils'
import { ChipViewerProcessRegistry } from './chipViewer/chipViewerProcessRegistry'
import { ViewerSidecars } from './chipViewer/chipViewerSidecars'
import { executeChipViewerProtectedRun } from './chipViewer/chipViewerRunExecution'
import { EventEmitter } from 'node:events'
import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  ChipViewerWireCommand,
  WorkspaceStepInfoResult,
  WorkspaceOverviewCore,
  WorkspaceArtifactDescriptor,
  FlowStepState,
} from '@ecos-studio/shared'
import { electronLogger } from './logger'
import { ChipViewerService, type ChipViewerServiceOptions } from './chipViewerService'
import { createEccRuntimeEnv, resolveDurableEccExecutable } from './eccCli/runtimeEnv'

import * as materialization from './chipViewer/chipViewerMaterialize'
import * as replayService from './replayService'

interface ExecFileResult {
  stdout: string
  stderr: string
}

const REPO_ROOT = '/repo'
const PROJECT_ROOT = '/project'
const STEP_NAME = 'Floorplan'
const IPC_LAUNCH_ARGS = [
  '--ipc-command-dir',
  expect.any(String),
  '--ipc-result-dir',
  expect.any(String),
  '--capture-dir',
  expect.any(String),
  '--ipc-port',
  '12345',
  '--theme',
  'dark',
]
const STEP_DIRECTORY = join(PROJECT_ROOT, 'Floorplan_ecc')
const DEF_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.def.gz')
const DB_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan_db')
const GDS_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.gds')
const IMAGE_PATH = join(STEP_DIRECTORY, 'output', 'gcd_Floorplan.png')
const GEOMETRY_DIR = join(STEP_DIRECTORY, 'output', 'geometry')
const GEOMETRY_MANIFEST = join(GEOMETRY_DIR, 'geometry.manifest')
const GEOMETRY_EPOCH_DIR = join(GEOMETRY_DIR, 'epochs', '1')
const GEOMETRY_META = join(GEOMETRY_EPOCH_DIR, 'geometry.meta.bin')
const GEOMETRY_SHAPES = join(GEOMETRY_EPOCH_DIR, 'geometry.shapes.bin')
const GEOMETRY_OWNERS = join(GEOMETRY_EPOCH_DIR, 'geometry.owners.bin')
const GEOMETRY_PAYLOAD = join(GEOMETRY_EPOCH_DIR, 'geometry.payload.bin')
const GEOMETRY_NAMES = join(GEOMETRY_EPOCH_DIR, 'geometry.names.bin')
const GEOMETRY_NAME_INDEX = join(GEOMETRY_EPOCH_DIR, 'geometry.name_index.bin')
const GEOMETRY_SIDMAP = join(GEOMETRY_EPOCH_DIR, 'geometry.sidmap.bin')
const GEOMETRY_VIEW = join(GEOMETRY_EPOCH_DIR, 'geometry.view.bin')
const GEOMETRY_DRC = join(GEOMETRY_EPOCH_DIR, 'geometry.drc.json')
const DRC_DATA_PATH = join(STEP_DIRECTORY, 'feature', 'drc.step.json')
const DRC_STATIS_PATH = join(STEP_DIRECTORY, 'analysis', 'drc_statis.csv')
const LVS_DATA_PATH = join(STEP_DIRECTORY, 'feature', 'lvs.step.json')
const MAP_ROOT_PATH = join(STEP_DIRECTORY, 'feature')
const ANTENNA_REPORTS = [
  ['antennaCheck_ecc', 'antennaCheck.step.json'],
  ['15_antenna_check_ecc', 'antenna_check.step.json'],
] as const
const EDIT_ROOT_DIR = join(STEP_DIRECTORY, '.chip-viewer', 'layout-edit')
const EDIT_COMMAND_DIR = join(EDIT_ROOT_DIR, 'commands')
const EDIT_RESULT_DIR = join(EDIT_ROOT_DIR, 'results')
const EDIT_SESSION_ID = 'layout-edit-1'
const EDIT_BRIDGE_ID = 'bridge-1'
const EDIT_SESSION_COMMAND_DIR = join(EDIT_COMMAND_DIR, EDIT_SESSION_ID, EDIT_BRIDGE_ID)
const EDIT_SESSION_RESULT_DIR = join(EDIT_RESULT_DIR, EDIT_SESSION_ID, EDIT_BRIDGE_ID)
const DEFAULT_MANIFEST_FILE_PATHS = [
  GEOMETRY_META,
  GEOMETRY_SHAPES,
  GEOMETRY_OWNERS,
  GEOMETRY_PAYLOAD,
  GEOMETRY_NAMES,
  GEOMETRY_NAME_INDEX,
  GEOMETRY_SIDMAP,
  GEOMETRY_VIEW,
]
const DEF_VIEW_STEP_DIRECTORY = join(PROJECT_ROOT, 'defview')
const DEF_VIEW_GEOMETRY_DIR = join(DEF_VIEW_STEP_DIRECTORY, 'output', 'geometry')
const DEF_VIEW_MANIFEST = join(DEF_VIEW_GEOMETRY_DIR, 'geometry.manifest')
const DEF_VIEW_MANIFEST_FILE_PATHS = DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
  join(DEF_VIEW_GEOMETRY_DIR, 'epochs', '1', basename(path)),
)

function geometryManifest(overrides: Record<string, string> = {}) {
  const entries = [
    ['schema_version', '1'],
    ['active_epoch', '1'],
    ['shape_count', '10'],
    ['owner_count', '10'],
    ['payload_size', '128'],
    ['meta', 'epochs/1/geometry.meta.bin'],
    ['shapes', 'epochs/1/geometry.shapes.bin'],
    ['owners', 'epochs/1/geometry.owners.bin'],
    ['payload', 'epochs/1/geometry.payload.bin'],
    ['names', 'epochs/1/geometry.names.bin'],
    ['name_index', 'epochs/1/geometry.name_index.bin'],
    ['sidmap', 'epochs/1/geometry.sidmap.bin'],
    ['view', 'epochs/1/geometry.view.bin'],
  ]
  const defaultKeys = new Set(entries.map(([key]) => key))
  const extraEntries = Object.entries(overrides).filter(([key]) => !defaultKeys.has(key))
  return entries
    .map(([key, defaultValue]) => `${key}=${overrides[key] ?? defaultValue}`)
    .concat(extraEntries.map(([key, value]) => `${key}=${value}`))
    .join('\n')
    .concat('\n')
}

function devChipViewerPaths() {
  return {
    cargoManifest: join(REPO_ROOT, 'ecos/chip-viewer/Cargo.toml'),
    ecc: join(REPO_ROOT, 'ecos/scripts/ecc-wrapper.sh'),
    viewer: join(REPO_ROOT, 'ecos/chip-viewer/target/release/chip-viewer-native'),
  }
}

function macroEditCommand(commandId: number, expectedVersion: number, lx: number) {
  return JSON.stringify({
    command_id: commandId,
    expected_version: expectedVersion,
    instance_name: 'u_sram01',
    op: 'move_shape',
    orient: 'R0',
    placement_status: 'fixed',
    requested_bbox: { hx: lx + 40000, hy: 33000, lx, ly: 3000 },
    shape_id: 41,
  })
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

function createService(options: {
  ensureDirectory?: ChipViewerServiceOptions['ensureDirectory']
  renameFile?: ChipViewerServiceOptions['renameFile']
  writeTextFile?: ChipViewerServiceOptions['writeTextFile']
  appPath?: string
  bridgeIdFactory?: (sequence: number) => string
  createViewerIpcServer?: ChipViewerServiceOptions['createViewerIpcServer']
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
  readBinaryFile?: ChipViewerServiceOptions['readBinaryFile']
  readTextFile?: ChipViewerServiceOptions['readTextFile']
  realPath?: ChipViewerServiceOptions['realPath']
  resolveEccExecutable?: ChipViewerServiceOptions['resolveEccExecutable']
  resourcesPath?: string
  spawnProcess?: ChipViewerServiceOptions['spawnProcess']
  stepInfoResult?: WorkspaceStepInfoResult
  useDefaultBridgeIdFactory?: boolean
  viewerLogDirectory?: string
  viewerStartupCheckMs?: number
}) {
  const files = new Map(Object.entries(options.files ?? {}))
  const devPaths = devChipViewerPaths()
  const existingPaths = new Set([
    ...(options.includeDefaultDefPath === false ? [] : [DEF_PATH]),
    ...(options.isPackaged ? [] : [devPaths.ecc]),
    ...(options.existingPaths ?? []),
    ...files.keys(),
  ])
  if (existingPaths.has(GEOMETRY_MANIFEST) && !files.has(GEOMETRY_MANIFEST)) {
    files.set(GEOMETRY_MANIFEST, geometryManifest())
    for (const path of DEFAULT_MANIFEST_FILE_PATHS) {
      existingPaths.add(path)
    }
  }
  const execFile = options.execFile ?? vi.fn(async () => ({ stderr: '', stdout: '' }))
  const spawnedProcess = createSpawnedViewerProcess()
  const unref = spawnedProcess.unref
  const spawnProcess = options.spawnProcess ?? vi.fn(() => spawnedProcess)
  const ensureDirectory = vi.fn(options.ensureDirectory ?? (async () => undefined))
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
  const renameFile = vi.fn(options.renameFile ?? (async () => undefined))
  const writeTextFile = vi.fn(options.writeTextFile ?? (async () => undefined))
  const workspaceResourceService = {
    resolveStepInfoForWorkspace: vi.fn(
      (
        request: { id: 'layout'; step: string },
        _path: string,
      ): Promise<WorkspaceStepInfoResult> =>
        workspaceResourceService.resolveStepInfo(request),
    ),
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
    layoutEditApply: vi.fn(async () => ({
      dirty: true,
      editSessionId: 'layout-edit-1',
      geometryDelta: {
        deletedShapeCount: 0,
        insertedShapeCount: 0,
        updatedShapeCount: 1,
      },
      geometryManifestPath: GEOMETRY_MANIFEST,
      geometryRevision: 1,
      revision: 1,
    })),
    layoutEditBegin: vi.fn(async () => ({
      dirty: false,
      editSessionId: 'layout-edit-1',
      geometryManifestPath: GEOMETRY_MANIFEST,
      geometryRevision: 0,
      revision: 0,
      sourceFingerprint: 'source-1',
    })),
    layoutEditDiscard: vi.fn(async () => ({
      discarded: true,
      dirty: true,
      editSessionId: 'layout-edit-1',
      geometryManifestPath: GEOMETRY_MANIFEST,
    })),
    layoutEditSave: vi.fn(async () => ({
      artifacts: {
        dbPath: DB_PATH,
        defPath: DEF_PATH,
        gdsPath: GDS_PATH,
        geometryManifestPath: GEOMETRY_MANIFEST,
      },
      dirty: false,
      editSessionId: 'layout-edit-1',
      geometryRevision: 1,
      revision: 1,
      saved: true,
    })),
    openWorkspace: vi.fn(async () => ({
      directory: PROJECT_ROOT,
      workspaceHandle: 'workspace-handle-1',
      workspaceRevision: 1,
    })),
    updateWorkspaceStepConfiguration: vi.fn(async () => ({
      directory: PROJECT_ROOT,
      workspaceId: 'workspace-handle-1',
      workspaceRevision: 2,
    })),
  }
  const service = new ChipViewerService({
    appPath: options.appPath ?? join(REPO_ROOT, 'ecos/gui/apps/desktop-electron'),
    ...(options.useDefaultBridgeIdFactory
      ? {}
      : {
          bridgeIdFactory:
            options.bridgeIdFactory ?? ((sequence) => `bridge-${sequence}`),
        }),
    closeLogFile,
    createViewerIpcServer:
      options.createViewerIpcServer ??
      ((callbacks) => createMemoryViewerServer(callbacks).ipc),
    cwd: options.cwd ?? join(REPO_ROOT, 'ecos/gui/apps/desktop-electron'),
    env: options.env ?? { DISPLAY: ':99' },
    envProvider: options.envProvider,
    ensureDirectory,
    execFile,
    isExecutable: (path) => existingPaths.has(path),
    fileExists: (path) =>
      existingPaths.has(path) || (options.fileExists ? options.fileExists(path) : false),
    isPackaged: options.isPackaged ?? false,
    layoutEditRuntime,
    onWorkspaceRevisionChanged: options.onWorkspaceRevisionChanged,
    openLogFile,
    platform: 'linux',
    readBinaryFile:
      options.readBinaryFile ??
      (async (path) => {
        const text = files.get(path)
        if (text === undefined) {
          throw new Error(`file not found: ${path}`)
        }
        return Buffer.from(text, 'utf8')
      }),
    readTextFile:
      options.readTextFile ??
      (async (path) => {
        if (path.includes(join('.chip-viewer', 'visual-ipc')))
          return readFile(path, 'utf8')
        const text = files.get(path)
        if (text === undefined) {
          throw new Error(`file not found: ${path}`)
        }
        return text
      }),
    realPath: options.realPath ?? (async (path) => path),
    renameFile,
    resolveEccExecutable: options.resolveEccExecutable,
    resourcesPath: options.resourcesPath,
    spawnProcess,
    viewerLogDirectory: options.viewerLogDirectory ?? '/viewer-logs',
    viewerStartupCheckMs: options.viewerStartupCheckMs ?? 0,
    watchDirectory,
    writeTextFile,
    workspaceResourceService,
  })

  return {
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

function createIpcViewerFixture(
  options: Parameters<typeof createService>[0] = {},
  network: 'memory' | 'live TCP' = 'memory',
) {
  const child = createSpawnedViewerProcess()
  const commands: ChipViewerWireCommand[] = []
  let transport!: ReturnType<typeof createMemoryViewerServer>
  let port: number
  let token: string
  const binaries = devChipViewerPaths()
  const fixture = createService({
    existingPaths: [binaries.cargoManifest, binaries.viewer, GEOMETRY_MANIFEST],
    ...options,
    spawnProcess: vi.fn((_file, args, { env }) => {
      port = Number(args[args.indexOf('--ipc-port') + 1])
      token = env.ECOS_CHIP_VIEWER_IPC_TOKEN!
      return child
    }),
    createViewerIpcServer: (callbacks) => {
      if (network === 'live TCP') return new ChipViewerIpcServer(callbacks)
      transport = createMemoryViewerServer(callbacks)
      return transport.ipc
    },
  })
  function connect(
    mode: 'edit' | 'view' = 'view',
    deferReloadAcknowledgement = false,
    editIpc = false,
    capabilities: string[] = [],
  ) {
    const socket =
      network === 'live TCP' ? connectTcp(port, '127.0.0.1') : transport.connect()
    const send = (event: unknown) => socket.write(JSON.stringify(event) + '\n')
    const state = {
      type: 'state_changed',
      mode,
      theme: 'dark',
      dirty: false,
      busy: false,
      snapshot_updating: false,
      snapshot_epoch: 1,
    }
    const lines = createInterface({ input: socket })
    lines.on('line', (line) => {
      const command = JSON.parse(line) as ChipViewerWireCommand
      commands.push(command)
      if (deferReloadAcknowledgement && command.type === 'reload_snapshot') return
      if (
        command.type === 'notify_snapshot_updating' ||
        command.type === 'reload_snapshot' ||
        command.type === 'clear_snapshot_updating'
      ) {
        state.snapshot_updating = command.type === 'notify_snapshot_updating'
        send(state)
      }
      send({
        type: 'command_ack',
        request_id: command.request_id,
        ok: true,
        error: null,
      })
    })
    const hello = viewerHello(token)
    hello.capabilities.push(...capabilities)
    if (editIpc) hello.capabilities.push('edit_ipc')
    send({ ...hello, mode })
    send(state)
    return { socket, send, state }
  }
  return {
    ...fixture,
    commands,
    connect,
    close: async () => {
      child.emit('exit', 0, null)
      await fixture.service.dispose()
    },
    child,
  }
}

function headlessOverview(
  state: FlowStepState = 'warning',
  artifact: Partial<WorkspaceArtifactDescriptor> = {},
): WorkspaceOverviewCore {
  const unavailable = { status: 'unavailable' as const, issues: [] }
  return {
    identity: { workspaceName: 'test' },
    configuration: unavailable,
    checklist: unavailable,
    qor: unavailable,
    keyMetrics: unavailable,
    baselineComparison: unavailable,
    flow: {
      status: 'partial',
      issues: [],
      data: {
        steps: [
          { stepId: 'Init', order: 1, name: 'Init', state: 'succeeded' },
          { stepId: STEP_NAME, order: 2, name: STEP_NAME, state },
          { stepId: 'Place', order: 3, name: 'Place', state: 'failed' },
        ],
      },
    },
    artifacts: {
      status: 'ready',
      issues: [],
      data: {
        items: ['Place', 'floorplan', 'Init'].map((stepId) => ({
          stepId,
          artifactId: stepId,
          kind: 'layout_geometry',
          name: stepId,
          availability: 'available',
          materializable: true,
          ...artifact,
        })),
      },
    },
  }
}

// Prewarm a different step through an alias while foreground operations use PROJECT_ROOT.
function blockedPrewarm() {
  const alias = '/workspace-link'
  const def = join(alias, 'Floorplan_ecc', 'output', 'floorplan.def')
  let release!: (success: boolean) => void
  const gate = new Promise<boolean>((resolve) => {
    release = resolve
  })
  const worker = vi.fn(async () => {
    if (!(await gate)) throw new Error('Prewarm failed')
    return { stdout: JSON.stringify([{ manifest: GEOMETRY_MANIFEST }]), stderr: '' }
  })
  return {
    release,
    options: {
      realPath: async (path: string) => path.replace(alias, PROJECT_ROOT),
      resolveEccExecutable: () => 'ecc',
      fileExists: (path: string) => path === def,
      execFile: async (_file: string, args: string[]) =>
        args[0] === 'chipview' ? worker() : { stdout: '', stderr: '' },
    },
    async start({ service, workspaceResourceService }: ReturnType<typeof createService>) {
      workspaceResourceService.resolveStepInfoForWorkspace.mockResolvedValueOnce({
        id: 'layout',
        step: STEP_NAME,
        response: 'available',
        info: { def },
        missing: [],
        message: [],
      })
      const args = vi
        .spyOn(materialization, 'materializeArgs')
        .mockResolvedValue(['chipview'])
      try {
        service.prewarmLatestMaterializableStep(alias, headlessOverview())
        await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce())
      } finally {
        args.mockRestore()
      }
    },
  }
}

async function createMaterializationProject() {
  const project = await mkdtemp(join(tmpdir(), 'viewer project '))
  const workspace = join(project, 'runs', 'physical')
  const output = join(workspace, 'Floorplan_ecc', 'output')
  const def = join(output, 'gcd.def.gz')
  const manifest = join(output, 'geometry', 'geometry.manifest')
  await mkdir(output, { recursive: true })
  await writeFile(
    join(project, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'p',
      name: 'test',
      design_name: 'gcd',
      root_path: project,
      base_design: {},
      objectives: {},
      workspaces: [{ workspace_id: 'ws-42', workspace_path: 'runs/physical' }],
    }),
  )
  return { project, workspace, output, def, manifest }
}

describe('ChipViewerService', () => {
  it('resolves an authorized closure candidate in its own scope and never starts an edit', async () => {
    const fixture = createIpcViewerFixture({
      readTextFile: vi.fn(async () => geometryManifest()),
    })
    try {
      const result = await fixture.service.openCandidateLayout(PROJECT_ROOT, 'routing')
      expect(
        fixture.workspaceResourceService.resolveStepInfoForWorkspace,
      ).toHaveBeenCalledWith({ id: 'layout', step: 'routing' }, PROJECT_ROOT)
      expect(result.geometryManifestPath).toBe(GEOMETRY_MANIFEST)
      const argv = vi.mocked(fixture.spawnProcess).mock.calls[0][1] ?? []
      expect(argv).not.toContain('--edit-command-dir')
    } finally {
      await fixture.close()
    }
  })
  it.each([
    ['post_floorplan', 'pdn'],
    ['routing', 'routing'],
    ['filler', 'routing'],
  ] as const)('opens %s directly from geometry for %s editing', async (step, domain) => {
    const readBinaryFile = vi.fn(async () => Buffer.alloc(0))
    const readTextFile = vi.fn(async (_path: string) => geometryManifest())
    const fixture = createIpcViewerFixture({
      readTextFile,
      readBinaryFile,
      includeDefaultDefPath: false,
      stepInfoResult: {
        step,
        id: 'layout',
        info: { geometryManifest: GEOMETRY_MANIFEST },
        missing: [],
        message: [],
        response: 'available',
      },
    })
    try {
      const result = await fixture.service.open({
        projectPath: PROJECT_ROOT,
        step,
        mode: 'view',
      })
      expect(result.geometryManifestPath).toBe(GEOMETRY_MANIFEST)
      const argv = vi.mocked(fixture.spawnProcess).mock.calls[0]![1] ?? []
      for (const [flag, value] of [
        ['--mode', 'edit'],
        ['--edit-domain', domain],
        ['--edit-command-dir', result.editCommandDirectory],
        ['--edit-result-dir', result.editResultDirectory],
        ['--ipc-port', '12345'],
      ] as const) {
        expect(argv).toContain(flag)
        expect(argv[argv.indexOf(flag) + 1]).toBe(value)
      }
      expect(argv).not.toContain('--macro-staging-file')
      expect(fixture.layoutEditRuntime.layoutEditBegin).not.toHaveBeenCalled()
      expect(readBinaryFile).not.toHaveBeenCalled()
      expect(readTextFile.mock.calls.some(([path]) => /\.def(?:\.gz)?$/.test(path))).toBe(
        false,
      )
      expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(false)
    } finally {
      await fixture.close()
    }
  })

  it('verifies, commits and discards wire controls against the open workspace revision', async () => {
    const step = 'routing'
    const diagnostics = [
      { severity: 'warning', code: 'local_short', message: 'Near adjacent wire' },
    ]
    const summary = {
      wires_added: 1,
      wires_moved: 0,
      wires_removed: 0,
      wires_resized: 0,
      vias_added: 0,
      vias_removed: 0,
      vias_moved: 0,
      status_changed: 0,
    }
    const verified = { ok: true, diagnostics, summary }
    const saved = {
      ...verified,
      geometry_manifest_path: GEOMETRY_MANIFEST,
      workspace_revision: 8,
      applied_count: 1,
    }
    const verifyLayoutWireEdits = vi.fn().mockResolvedValue(verified)
    let completeSave!: (result: typeof saved) => void
    const applyLayoutWireEdits = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            completeSave = resolve
          }),
      )
      .mockResolvedValue({ ...saved, workspace_revision: 9 })
    const onWorkspaceRevisionChanged = vi.fn()
    const patch = {
      schema_version: 1,
      units: 'dbu',
      step,
      ops: [
        {
          op: 'add_wire',
          net: 'clk',
          domain: 'net',
          layer: 'M1',
          points: [
            [0, 0],
            [2000, 0],
          ],
        },
      ],
    }
    const prewarm = blockedPrewarm()
    const fixture = createIpcViewerFixture({
      ...prewarm.options,
      files: {
        [join(
          EDIT_COMMAND_DIR,
          EDIT_BRIDGE_ID,
          EDIT_BRIDGE_ID,
          'control-save-wire-save-1.json',
        )]: JSON.stringify({
          action: 'save',
          command_id: 'wire-save-1',
          edit_kind: 'wire',
          patch,
        }),
      },
      layoutEditRuntime: {
        applyLayoutWireEdits,
        verifyLayoutWireEdits,
        openWorkspace: vi.fn().mockResolvedValue({
          directory: PROJECT_ROOT,
          workspaceHandle: 'wire-workspace',
          workspaceRevision: 7,
        }),
      },
      onWorkspaceRevisionChanged,
    })
    const resultFor = (id: string) =>
      fixture.commands.find(
        (command) =>
          command.type === 'edit_control_result' && command.result.command_id === id,
      )
    try {
      await fixture.service.open({ projectPath: PROJECT_ROOT, step })
      await prewarm.start(fixture)
      const { send, state } = fixture.connect('edit', false, true)
      send({ ...state, dirty: true })
      const control = (action: string, id: string) =>
        send({
          type: 'edit_control',
          request: {
            action,
            command_id: id,
            edit_kind: 'wire',
            ...(action === 'discard' ? {} : { patch }),
          },
        })
      control('verify', 'wire-verify-1')
      await vi.waitFor(() =>
        expect(resultFor('wire-verify-1')).toMatchObject({
          result: { accepted: true, diagnostics, summary },
        }),
      )
      expect(verifyLayoutWireEdits).toHaveBeenCalledWith({
        workspaceHandle: 'wire-workspace',
        step,
        patch,
      })
      expect(onWorkspaceRevisionChanged).not.toHaveBeenCalled()

      control('save', 'wire-save-1')
      await vi.waitFor(() =>
        expect(fixture.service.isWorkspaceMutationBusy('wire-workspace')).toBe(true),
      )
      expect(applyLayoutWireEdits).not.toHaveBeenCalled()
      prewarm.release(false)
      await vi.waitFor(() => expect(applyLayoutWireEdits).toHaveBeenCalledOnce())
      expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(true)
      expect(applyLayoutWireEdits).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceHandle: 'wire-workspace',
          step,
          patch,
          expectedWorkspaceRevision: 7,
        }),
      )
      completeSave(saved)
      await vi.waitFor(() =>
        expect(resultFor('wire-save-1')).toMatchObject({
          result: {
            action: 'save',
            accepted: true,
            dirty: false,
            diagnostics,
            summary,
            geometry_manifest_path: GEOMETRY_MANIFEST,
            workspace_revision: 8,
          },
        }),
      )
      expect(onWorkspaceRevisionChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceHandle: 'wire-workspace',
          workspaceRevision: 8,
        }),
      )
      expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(false)

      fixture.watchDirectory.mock.calls[0]![1]('control-save-wire-save-1.json')
      await vi.waitFor(() =>
        expect(fixture.writeTextFile.mock.calls).toEqual(
          expect.arrayContaining([
            [
              expect.stringContaining('/control-result-save-wire-save-1.json.tmp'),
              expect.stringContaining('"workspace_revision": 8'),
            ],
          ]),
        ),
      )
      expect(applyLayoutWireEdits).toHaveBeenCalledOnce()

      send({ ...state, dirty: true })
      await vi.waitFor(() =>
        expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(true),
      )
      control('discard', 'wire-discard-1')
      await vi.waitFor(() =>
        expect(resultFor('wire-discard-1')).toMatchObject({
          result: { accepted: true, dirty: false },
        }),
      )
      expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(false)
      expect(onWorkspaceRevisionChanged).toHaveBeenCalledTimes(1)
      control('save', 'wire-save-2')
      await vi.waitFor(() =>
        expect(resultFor('wire-save-2')).toMatchObject({ result: { accepted: true } }),
      )
      expect(applyLayoutWireEdits).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedWorkspaceRevision: 8 }),
      )
    } finally {
      await fixture.close()
    }
  })

  it('allows step switching only after editable snapshots are clean', async () => {
    const fixture = createIpcViewerFixture()
    try {
      await fixture.service.open({ projectPath: PROJECT_ROOT, step: 'routing' })
      const { send, state } = fixture.connect('edit', false, false, ['switch_step'])
      send({ ...state, dirty: true })
      await vi.waitFor(() =>
        expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(true),
      )
      const switchTarget = { workspacePath: PROJECT_ROOT, step: 'placement' }
      await expect(fixture.service.reloadSnapshot(switchTarget)).rejects.toThrow(
        /save|discard/i,
      )
      await expect(
        executeChipViewerProtectedRun(
          fixture.service,
          { workspacePath: PROJECT_ROOT, workspaceHandle: 'workspace-handle-1' },
          vi.fn(),
        ),
      ).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
      send({ ...state, dirty: false })
      await vi.waitFor(() =>
        expect(fixture.service.isLayoutEditActive(PROJECT_ROOT)).toBe(false),
      )
      await fixture.service.reloadSnapshot(switchTarget)
      expect(fixture.commands).toContainEqual(
        expect.objectContaining({ type: 'switch_step' }),
      )
    } finally {
      await fixture.close()
    }
  })

  it.each(['memory', 'live TCP'] as const)(
    'returns edit, save and discard results over %s without bridge files',
    async (network) => {
      const binaries = devChipViewerPaths()
      const fixture = createIpcViewerFixture(
        {
          existingPaths: [
            binaries.cargoManifest,
            binaries.viewer,
            GEOMETRY_MANIFEST,
            DB_PATH,
            GDS_PATH,
          ],
        },
        network,
      )
      try {
        await fixture.service.open({
          mode: 'edit',
          projectPath: PROJECT_ROOT,
          step: 'pre_floorplan',
        })
        const { send } = fixture.connect('edit', false, true)
        await vi.waitFor(() =>
          expect(fixture.commands).toContainEqual(
            expect.objectContaining({ type: 'enable_edit_ipc' }),
          ),
        )
        send({ type: 'edit_command', command: JSON.parse(macroEditCommand(42, 3, 100)) })
        await vi.waitFor(() =>
          expect(fixture.commands).toContainEqual(
            expect.objectContaining({
              type: 'edit_result',
              result: expect.objectContaining({ command_id: 42, status: 'accepted' }),
            }),
          ),
        )
        send({ type: 'edit_control', request: { action: 'save', command_id: 44 } })
        await vi.waitFor(() =>
          expect(fixture.commands).toContainEqual(
            expect.objectContaining({
              type: 'edit_control_result',
              result: expect.objectContaining({
                command_id: 44,
                action: 'save',
                accepted: true,
              }),
            }),
          ),
        )
        send({ type: 'edit_control', request: { action: 'discard', command_id: 43 } })
        await vi.waitFor(() =>
          expect(fixture.commands).toContainEqual(
            expect.objectContaining({
              type: 'edit_control_result',
              result: expect.objectContaining({
                command_id: 43,
                action: 'discard',
                accepted: true,
              }),
            }),
          ),
        )
        expect(
          fixture.writeTextFile.mock.calls.filter(([path]) =>
            path.includes(EDIT_SESSION_RESULT_DIR),
          ),
        ).toEqual([])
        // A disconnect after applying the command can replay its id via the file bridge.
        fixture.watchDirectory.mock.calls[0][1]('command-42.json')
        await vi.waitFor(() => expect(fixture.renameFile).toHaveBeenCalled())
        expect(fixture.layoutEditRuntime.layoutEditApply).toHaveBeenCalledTimes(1)
      } finally {
        await fixture.close()
      }
    },
  )
  it.each(['open', 'focus'] as const)(
    'waits for delayed hello when %s follows the startup fallback',
    async (action) => {
      const waitForHello = vi.spyOn(
        ChipViewerProcessRegistry.prototype,
        'waitForConnection',
      )
      const fixture = createIpcViewerFixture()
      const { service, spawnProcess, connect, commands } = fixture
      const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }
      try {
        await expect(service.open(request)).resolves.toMatchObject({ spawned: true })
        const target = { workspacePath: PROJECT_ROOT, step: STEP_NAME }
        const repeated =
          action === 'open'
            ? service.open(request)
            : service.focusTarget({ ...target, kind: 'net', name: 'clk' })
        await vi.waitFor(() => expect(waitForHello).toHaveBeenCalledOnce())
        connect()
        await repeated
        expect(spawnProcess).toHaveBeenCalledTimes(1)
        expect(commands).toContainEqual(
          expect.objectContaining({
            type: action === 'open' ? 'raise_window' : 'focus_target',
          }),
        )
      } finally {
        waitForHello.mockRestore()
        await fixture.close()
      }
    },
  )

  it('protects a disconnected dirty editor until its child exits and publishes clean closed state', async () => {
    const fixture = createIpcViewerFixture()
    const { service, spawnProcess, connect, child } = fixture
    const states = vi.fn()
    service.onStateChanged = states
    const request = {
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
      mode: 'edit',
    } as const
    try {
      await service.open(request)
      const { socket, send, state } = connect('edit')
      send({
        ...state,
        dirty: true,
        busy: true,
        snapshot_updating: true,
      })
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith(
          expect.objectContaining({
            mode: 'edit',
            open: true,
            dirty: true,
            editOpen: true,
          }),
        ),
      )
      socket.end()
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith(
          expect.objectContaining({ open: false, editOpen: true }),
        ),
      )
      await expect(service.open(request)).rejects.toThrow('could not connect')
      expect(spawnProcess).toHaveBeenCalledTimes(1)
      expect(service.isLayoutEditActive(PROJECT_ROOT)).toBe(true)
      await expect(
        service.isOpen({ ...request, includeWorkspaceState: true }),
      ).resolves.toMatchObject({ state: { editOpen: true } })
      child.emit('exit', 0, null)
      expect(states).toHaveBeenLastCalledWith(
        expect.objectContaining({
          open: false,
          editOpen: false,
          dirty: false,
          busy: false,
          snapshotUpdating: false,
          saving: false,
        }),
      )
      expect(service.isLayoutEditActive(PROJECT_ROOT)).toBe(false)
    } finally {
      await fixture.close()
    }
  })

  it('continues to guard saves that are still running after the editor exits', async () => {
    const filename = 'control-save-43.json'
    const fixture = createIpcViewerFixture({
      files: {
        [join(EDIT_SESSION_COMMAND_DIR, filename)]: JSON.stringify({
          action: 'save',
          command_id: 43,
        }),
      },
    })
    const { service, layoutEditRuntime, watchDirectory, child } = fixture
    const states = vi.fn()
    service.onStateChanged = states
    let rejectSave!: (error: Error) => void
    const save = new Promise<never>((_resolve, reject) => {
      rejectSave = reject
    })
    vi.mocked(layoutEditRuntime.layoutEditSave!).mockReturnValueOnce(save)
    try {
      await service.open({
        projectPath: PROJECT_ROOT,
        step: 'pre_floorplan',
        mode: 'edit',
      })
      watchDirectory.mock.calls[0][1](filename)
      await vi.waitFor(() =>
        expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalledOnce(),
      )
      child.emit('exit', 0, null)
      expect(states).toHaveBeenLastCalledWith(
        expect.objectContaining({
          editOpen: false,
          open: false,
          dirty: false,
          saving: true,
        }),
      )
      const execute = vi.fn()
      await expect(
        executeChipViewerProtectedRun(
          service,
          { workspacePath: PROJECT_ROOT, workspaceHandle: 'workspace-handle-1' },
          execute,
        ),
      ).rejects.toMatchObject({ code: 'WORKSPACE_MUTATION_BUSY' })
      expect(execute).not.toHaveBeenCalled()
      rejectSave(new Error('Save failed'))
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith(
          expect.objectContaining({ saving: false }),
        ),
      )
    } finally {
      await fixture.close()
    }
  })

  it('holds the save guard when the editor exits during the command file read', async () => {
    const filename = 'control-save-44.json'
    const request = {
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
      mode: 'edit',
      includeWorkspaceState: true,
    } as const
    let finishRead!: (content: string) => void
    const pendingRead = new Promise<string>((resolve) => {
      finishRead = resolve
    })
    const readTextFile = vi.fn(async (path: string) =>
      path === join(EDIT_SESSION_COMMAND_DIR, filename)
        ? pendingRead
        : geometryManifest(),
    )
    const fixture = createIpcViewerFixture({ readTextFile })
    const { service, child, watchDirectory, layoutEditRuntime, renameFile } = fixture
    const states = vi.fn()
    service.onStateChanged = states
    vi.mocked(layoutEditRuntime.layoutEditSave!).mockRejectedValueOnce(
      new Error('Save failed'),
    )
    const target = { workspacePath: PROJECT_ROOT, workspaceHandle: 'workspace-handle-1' }
    const execute = vi.fn().mockResolvedValue('started')
    try {
      await service.open(request)
      watchDirectory.mock.calls[0][1](filename)
      expect(readTextFile).toHaveBeenCalledWith(join(EDIT_SESSION_COMMAND_DIR, filename))
      expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ saving: true }))
      expect(layoutEditRuntime.layoutEditSave).not.toHaveBeenCalled()

      child.emit('exit', 0, null)
      await expect(service.isOpen(request)).resolves.toMatchObject({
        open: false,
        saving: true,
      })
      await expect(
        executeChipViewerProtectedRun(service, target, execute),
      ).rejects.toMatchObject({ code: 'WORKSPACE_MUTATION_BUSY' })
      expect(execute).not.toHaveBeenCalled()

      finishRead(JSON.stringify({ action: 'save', command_id: 44 }))
      await vi.waitFor(() =>
        expect(states).toHaveBeenLastCalledWith(
          expect.objectContaining({ saving: false }),
        ),
      )
      expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalledOnce()
      const resultPath = join(EDIT_SESSION_RESULT_DIR, 'control-result-save-44.json')
      expect(renameFile).toHaveBeenLastCalledWith(`${resultPath}.tmp`, resultPath)
      await expect(service.isOpen(request)).resolves.toMatchObject({ saving: false })
      await expect(executeChipViewerProtectedRun(service, target, execute)).resolves.toBe(
        'started',
      )
    } finally {
      finishRead('{}')
      await fixture.close()
    }
  })

  it.each(['before', 'after'] as const)(
    'notifies and refreshes a viewer opened %s the run and connected during it',
    async (opened) => {
      const fixture = createIpcViewerFixture()
      const { service, connect, commands } = fixture
      try {
        const request = {
          projectPath: PROJECT_ROOT,
          step: 'post_floorplan',
          mode: 'view',
        } as const
        if (opened === 'before') await service.open(request)
        const finish = await service.beginWorkspaceRun(
          { workspacePath: PROJECT_ROOT },
          () => undefined,
        )
        if (opened === 'after') await service.open(request)
        const argv = vi.mocked(fixture.spawnProcess).mock.calls[0]![1] ?? []
        expect(argv.includes('--readonly-while-running')).toBe(opened === 'after')
        const native = connect('edit')
        await vi.waitFor(() => expect(native.state.snapshot_updating).toBe(true))
        await finish()
        expect(native.state.snapshot_updating).toBe(false)
        expect(commands.map((command) => command.type)).toEqual([
          'notify_snapshot_updating',
          'reload_snapshot',
        ])
      } finally {
        await fixture.close()
      }
    },
  )

  it.each(['before', 'after'] as const)(
    'delivers one catch-up reload when a viewer opened %s the run sends hello after it finishes',
    async (opened) => {
      const fixture = createIpcViewerFixture()
      const { service, connect, commands } = fixture
      try {
        const request = {
          projectPath: PROJECT_ROOT,
          step: STEP_NAME,
          mode: 'view',
        } as const
        if (opened === 'before') await service.open(request)
        const finish = await service.beginWorkspaceRun(
          { workspacePath: PROJECT_ROOT },
          () => undefined,
        )
        if (opened === 'after') await service.open(request)
        await finish()
        expect(commands).toEqual([])
        const native = connect()
        await vi.waitFor(() =>
          expect(commands.map((command) => command.type)).toEqual(['reload_snapshot']),
        )
        expect(native.state.snapshot_updating).toBe(false)
        // Wait for the serialized catch-up reload to finish and confirm no extra reload runs.
        await expect(service.open(request)).resolves.toMatchObject({ spawned: false })
        expect(commands.map((command) => command.type)).toEqual([
          'reload_snapshot',
          'raise_window',
        ])
      } finally {
        await fixture.close()
      }
    },
  )

  it('still delivers the catch-up reload for step A if a queued switch to step B is rejected', async () => {
    const nextManifest = GEOMETRY_MANIFEST.replace('Floorplan', 'Placement')
    const binaries = devChipViewerPaths()
    const fixture = createIpcViewerFixture({
      existingPaths: [
        binaries.cargoManifest,
        binaries.viewer,
        GEOMETRY_MANIFEST,
        ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
          path.replace('Floorplan', 'Placement'),
        ),
      ],
      files: { [nextManifest]: geometryManifest() },
    })
    const { service, connect, commands, workspaceResourceService } = fixture
    workspaceResourceService.resolveStepInfo.mockImplementation(async ({ step }) => ({
      step,
      id: 'layout',
      response: 'available',
      missing: [],
      message: [],
      info: { geometryManifest: step === 'Placement' ? nextManifest : GEOMETRY_MANIFEST },
    }))
    const waitForHello = vi.spyOn(
      ChipViewerProcessRegistry.prototype,
      'waitForConnection',
    )
    try {
      const stepA = { projectPath: PROJECT_ROOT, step: STEP_NAME, mode: 'view' } as const
      await service.open(stepA)
      const finish = await service.beginWorkspaceRun(
        { workspacePath: PROJECT_ROOT },
        () => undefined,
      )
      await finish()

      const switchToB = service.open({
        projectPath: PROJECT_ROOT,
        step: 'Placement',
        mode: 'view',
      })
      // Observe the rejection immediately if cleanup closes the pending command.
      void switchToB.catch(() => undefined)
      await vi.waitFor(() => expect(waitForHello).toHaveBeenCalledOnce())

      const native = connect('view', true)
      await vi.waitFor(() => expect(commands).toHaveLength(1))
      expect(commands[0]).toMatchObject({
        type: 'reload_snapshot',
        manifest: nextManifest,
      })
      native.send({
        type: 'command_ack',
        request_id: commands[0].request_id,
        ok: false,
        error: 'Placement snapshot rejected',
      })
      await expect(switchToB).rejects.toThrow('Placement snapshot rejected')

      await vi.waitFor(() => expect(commands).toHaveLength(2))
      expect(commands[1]).toMatchObject({
        type: 'reload_snapshot',
        manifest: GEOMETRY_MANIFEST,
      })
      native.send({
        type: 'command_ack',
        request_id: commands[1].request_id,
        ok: true,
        error: null,
      })

      // Drain the serialized workspace queue and verify no extra catch-up reload runs.
      await expect(service.open(stepA)).resolves.toMatchObject({ spawned: false })
      expect(commands.map((command) => command.type)).toEqual([
        'reload_snapshot',
        'reload_snapshot',
        'raise_window',
      ])
    } finally {
      waitForHello.mockRestore()
      await fixture.close()
    }
  })

  it.each([
    { terminal: 'succeeded', refreshError: undefined },
    { terminal: 'failed', refreshError: 'geometry' },
    { terminal: 'cancelled', refreshError: 'sidecar' },
    { terminal: 'succeeded', refreshError: 'containment' },
  ])(
    'refreshes the original viewer after switching workspaces ($terminal, $refreshError)',
    async ({ terminal, refreshError }) => {
      let escapedManifest = false
      const fixture = createIpcViewerFixture({
        realPath: async (path) =>
          escapedManifest && path === GEOMETRY_MANIFEST
            ? '/outside/geometry.manifest'
            : path,
      })
      const { service, workspaceResourceService, commands, connect } = fixture
      const states = vi.fn()
      service.onStateChanged = states
      const sidecars = vi.spyOn(ViewerSidecars.prototype, 'forReload')
      try {
        const originalStepInfo =
          workspaceResourceService.resolveStepInfo.getMockImplementation()!
        await service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME })
        const native = connect()
        await vi.waitFor(() =>
          expect(states).toHaveBeenLastCalledWith(
            expect.objectContaining({ open: true }),
          ),
        )
        let complete!: (result: { state: string }) => void
        const operation = new Promise<{ state: string }>((resolve) => {
          complete = resolve
        })
        const result = await executeChipViewerProtectedRun(
          service,
          { workspacePath: PROJECT_ROOT, workspaceHandle: 'a', step: STEP_NAME },
          async () => ({ operationId: 'run-a' }),
          () => operation,
        )
        expect(result.operationId).toBe('run-a')
        expect(native.state.snapshot_updating).toBe(true)
        await expect(
          service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME, mode: 'edit' }),
        ).resolves.toMatchObject({ spawned: false })

        // The window's resource provider now points at B. The run must use A's
        // explicit root even if native reload preparation cannot complete.
        workspaceResourceService.resolveStepInfo.mockRejectedValue(
          new Error('Window switched to B'),
        )
        workspaceResourceService.resolveStepInfoForWorkspace.mockImplementation(
          originalStepInfo,
        )
        if (refreshError === 'geometry') {
          const stepInfo = await originalStepInfo({ id: 'layout', step: STEP_NAME })
          workspaceResourceService.resolveStepInfoForWorkspace.mockResolvedValueOnce({
            ...stepInfo,
            info: {
              db: DB_PATH,
              def: DEF_PATH,
              gds: GDS_PATH,
              image: IMAGE_PATH,
              geometryManifest: join(GEOMETRY_DIR, 'missing.manifest'),
            },
          })
        }
        if (refreshError === 'sidecar')
          sidecars.mockRejectedValueOnce(new Error('Cannot prepare analysis sidecars'))
        escapedManifest = refreshError === 'containment'
        complete({ state: terminal })
        await vi.waitFor(() => {
          expect(native.state.snapshot_updating).toBe(false)
          expect(states).toHaveBeenLastCalledWith(
            expect.objectContaining({
              workspacePath: PROJECT_ROOT,
              snapshotUpdating: false,
            }),
          )
        })
        expect(
          workspaceResourceService.resolveStepInfoForWorkspace,
        ).toHaveBeenCalledExactlyOnceWith({ id: 'layout', step: STEP_NAME }, PROJECT_ROOT)
        expect(commands).toEqual([
          expect.objectContaining({ type: 'notify_snapshot_updating' }),
          expect.objectContaining({ type: 'raise_window' }),
          expect.objectContaining(
            refreshError
              ? { type: 'clear_snapshot_updating' }
              : { type: 'reload_snapshot', manifest: GEOMETRY_MANIFEST },
          ),
        ])
      } finally {
        sidecars.mockRestore()
        await fixture.close()
      }
    },
  )

  it('tracks a launched viewer until its native process exits', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnedProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {},
    })
    const request = { projectPath: PROJECT_ROOT, step: STEP_NAME }

    await expect(service.isOpen(request)).resolves.toEqual({ open: false })
    await service.open(request)
    await expect(service.isOpen(request)).resolves.toEqual({ open: true })

    spawnedProcess.emit('exit', 0, null)
    await expect(service.isOpen(request)).resolves.toEqual({ open: false })
  })

  it('uses hello for startup and reuses the viewer for refresh and cross-probing', async () => {
    const binaries = devChipViewerPaths()
    const nextManifest = GEOMETRY_MANIFEST.replace('Floorplan', 'Placement')
    const nextFiles = DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
      path.replace('Floorplan', 'Placement'),
    )
    const child = createSpawnedViewerProcess()
    const send = vi.fn<(event: unknown) => void>()
    const commands: ChipViewerWireCommand[] = []
    let transport: ReturnType<typeof createMemoryViewerServer> | undefined
    const spawnProcess = vi.fn<NonNullable<ChipViewerServiceOptions['spawnProcess']>>(
      (_file, args, { env }) => {
        const socket = transport!.connect()
        const frame = (event: unknown) => socket.write(JSON.stringify(event) + '\n')
        send.mockImplementation(frame)
        const lines = createInterface({ input: socket })
        lines.on('line', (line) => {
          const command = JSON.parse(line) as ChipViewerWireCommand
          commands.push(command)
          frame({
            type: 'command_ack',
            request_id: command.request_id,
            ok: true,
            error: null,
          })
        })
        frame({
          ...viewerHello(env.ECOS_CHIP_VIEWER_IPC_TOKEN!),
          capabilities: ['switch_step', 'set_overlay'],
          theme: args[args.indexOf('--theme') + 1],
        })
        return child
      },
    )
    const { service, workspaceResourceService } = createService({
      existingPaths: [
        binaries.cargoManifest,
        binaries.viewer,
        GEOMETRY_MANIFEST,
        ...nextFiles,
      ],
      files: { [nextManifest]: geometryManifest() },
      createViewerIpcServer: (callbacks) => {
        transport = createMemoryViewerServer(callbacks)
        return transport.ipc
      },
      spawnProcess,
      viewerStartupCheckMs: 60_000,
    })
    workspaceResourceService.resolveStepInfo.mockImplementation(async ({ step }) => ({
      step,
      id: 'layout',
      response: 'available',
      missing: [],
      message: [],
      info: { geometryManifest: step === 'Placement' ? nextManifest : GEOMETRY_MANIFEST },
    }))
    const states = vi.fn()
    const selections = vi.fn()
    service.onStateChanged = states
    service.onSelectionChanged = selections
    const request = {
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
      theme: 'light',
    } as const
    try {
      await expect(service.open(request)).resolves.toMatchObject({ spawned: true })
      expect(spawnProcess).toHaveBeenCalledWith(
        binaries.viewer,
        expect.arrayContaining(['--ipc-port', '12345', '--theme', 'light']),
        expect.any(Object),
      )
      const [, argv, { env }] = spawnProcess.mock.calls[0]
      expect(argv).not.toContain('--ipc-token')
      expect(argv).not.toContain(transport!.ipc.token)
      expect(env.ECOS_CHIP_VIEWER_IPC_TOKEN).toBe(transport!.ipc.token)
      await expect(service.open(request)).resolves.toMatchObject({ spawned: false })
      await expect(
        service.open({ ...request, step: 'Placement' }),
      ).resolves.toMatchObject({
        spawned: false,
        geometryManifestPath: nextManifest,
        ipcSessionId: expect.any(String),
        captureDirectory: argv[argv.indexOf('--capture-dir') + 1],
      })
      await expect(
        service.setOverlay({ ...request, kind: 'density' }),
      ).rejects.toMatchObject({ code: 'VIEWER_NOT_OPEN' })
      await expect(
        service.captureViewport({
          ...request,
          step: 'Placement',
          width: 0,
          outputPath: 'invalid.png',
        }),
      ).rejects.toThrow('capture dimensions')
      expect(commands.map((command) => command.type)).toEqual([
        'raise_window',
        'switch_step',
        'raise_window',
      ])
      expect(spawnProcess).toHaveBeenCalledTimes(1)
      const workspacePath = PROJECT_ROOT
      const state = {
        type: 'state_changed',
        mode: 'view',
        theme: 'light',
        busy: false,
        dirty: false,
        snapshot_updating: false,
        snapshot_epoch: 2,
      }
      const otherManifest = join(
        PROJECT_ROOT,
        '03_drc_ecc',
        'output',
        'geometry',
        'geometry.manifest',
      )
      send({ ...state, step: 'drc' })
      send({ ...state, manifest_path: otherManifest })
      await vi.waitFor(async () =>
        expect(await service.isOpen({ ...request, step: 'drc' })).toMatchObject({
          open: true,
        }),
      )
      expect(await service.isOpen({ ...request, step: 'Placement' })).toMatchObject({
        open: false,
      })
      send({ ...state, step: 'Placement', manifest_path: nextManifest })
      const selection = {
        type: 'selection_changed',
        shape_id: 1,
        layer_id: null,
        layer_name: null,
        instance_name: null,
        net_name: 'clk',
        owner_type: 'NetWireSegment',
        master_name: null,
        cell_kind: null,
        pin_name: null,
        bbox: null,
      }
      send(selection)
      await vi.waitFor(() =>
        expect(selections).toHaveBeenCalledWith(
          expect.objectContaining({
            step: 'Placement',
            mode: 'view',
            netName: 'clk',
            ownerType: 'NetWireSegment',
          }),
        ),
      )
      expect(selections.mock.calls[0][0]).not.toHaveProperty('mask')
      const via = { ...selection, owner_type: 'Via', shape_id: 2 }
      const parts = [
        { mask: 0, layerId: 3, layerName: 'M1', bbox: [0, 0, 8, 8] },
        { mask: 2, layerId: 4, layerName: 'V1', bbox: [2, 2, 6, 6] },
      ]
      for (const { mask, layerId, layerName, bbox } of parts) {
        send({ ...via, mask, layer_id: layerId, layer_name: layerName, bbox })
      }
      await vi.waitFor(() => expect(selections).toHaveBeenCalledTimes(3))
      parts.forEach((part, i) => {
        expect(selections.mock.calls[i + 1][0]).toMatchObject({ shapeId: 2, ...part })
      })
      await service.focusTarget({
        workspacePath,
        step: 'Placement',
        kind: 'net',
        name: 'clk',
      })
      await service.focusTarget({
        workspacePath,
        step: 'Placement',
        kind: 'bbox',
        overlay: 'density',
        bbox: [0, 0, 30, 40],
      })
      expect(commands.slice(-2)).toMatchObject([
        { type: 'set_overlay', kind: 'density', enabled: true },
        { type: 'focus_target', bbox: [0, 0, 30, 40] },
      ])
      await service.notifySnapshotUpdating({ workspacePath, step: 'Placement' })
      await service.reloadSnapshot({ workspacePath })
      await service.setTheme('dark')
      expect(commands.map((command) => command.type).slice(3)).toEqual([
        'focus_target',
        'set_overlay',
        'focus_target',
        'notify_snapshot_updating',
        'reload_snapshot',
        'set_theme',
      ])
      child.emit('exit', 0, null)
      expect(states).toHaveBeenLastCalledWith(
        expect.objectContaining({ open: false, step: 'Placement' }),
      )
    } finally {
      child.emit('exit', 0, null)
      await service.dispose()
    }
  })

  it('discards selections from the previous snapshot epoch during a step switch', async () => {
    const nextManifest = GEOMETRY_MANIFEST.replace('Floorplan', 'Placement')
    const binaries = devChipViewerPaths()
    const fixture = createIpcViewerFixture({
      existingPaths: [
        binaries.cargoManifest,
        binaries.viewer,
        GEOMETRY_MANIFEST,
        ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
          path.replace('Floorplan', 'Placement'),
        ),
      ],
      files: { [nextManifest]: geometryManifest() },
    })
    const { service, connect, commands, workspaceResourceService } = fixture
    workspaceResourceService.resolveStepInfo.mockImplementation(async ({ step }) => ({
      step,
      id: 'layout',
      response: 'available',
      missing: [],
      message: [],
      info: { geometryManifest: step === 'Placement' ? nextManifest : GEOMETRY_MANIFEST },
    }))
    const selections = vi.fn()
    service.onSelectionChanged = selections
    const selection = {
      type: 'selection_changed',
      shape_id: 1,
      layer_id: null,
      layer_name: null,
      instance_name: null,
      net_name: 'old-net',
      pin_name: null,
      bbox: null,
    }
    try {
      await service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME })
      const native = connect('view', true)
      native.send(selection)
      await vi.waitFor(() =>
        expect(selections).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ step: STEP_NAME, netName: 'old-net' }),
        ),
      )
      selections.mockClear()
      const switching = service.open({ projectPath: PROJECT_ROOT, step: 'Placement' })
      // Observe the rejection immediately if cleanup closes the pending command.
      void switching.catch(() => undefined)
      await vi.waitFor(() => expect(commands[0]?.type).toBe('reload_snapshot'))
      native.send(selection)
      native.send({ ...native.state, snapshot_epoch: 2 })
      native.send({
        type: 'command_ack',
        request_id: commands[0].request_id,
        ok: true,
        error: null,
      })
      await switching
      expect(selections).not.toHaveBeenCalled()
      await expect(
        service.isOpen({
          projectPath: PROJECT_ROOT,
          step: 'Placement',
          includeWorkspaceState: true,
        }),
      ).resolves.toMatchObject({ selection: undefined })

      native.send({ ...selection, net_name: 'new-net' })
      await vi.waitFor(() =>
        expect(selections).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ step: 'Placement', netName: 'new-net' }),
        ),
      )
    } finally {
      await fixture.close()
    }
  })

  it('coalesces concurrent opens for the same project and step', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess, workspaceResourceService } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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

  it('coalesces concurrent view and edit opens on the same editable step', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, workspaceResourceService } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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
      step: 'macro_placement',
    })

    const secondOpen = service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macro_placement',
    })
    await vi.waitFor(() => expect(resolveStepInfo).toBeDefined())
    resolveStepInfo?.({
      id: 'layout',
      info: { db: DB_PATH, def: DEF_PATH, gds: GDS_PATH, image: IMAGE_PATH },
      message: [],
      missing: [],
      response: 'available',
      step: 'macro_placement',
    })
    expect(await firstOpen).toEqual(await secondOpen)
  })

  it('suggests a manual build without invoking a wrapper when the binary is missing', async () => {
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devChipViewerPaths().cargoManifest, GEOMETRY_MANIFEST],
    })
    await expect(
      service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME }),
    ).rejects.toThrow('cargo build --release -p chip-viewer-native')
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('launches a development override directly before the release binary', async () => {
    const { cargoManifest, viewer } = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      env: { ECOS_CHIP_VIEWER_BIN: '/custom/viewer', DISPLAY: ':99' },
      existingPaths: [cargoManifest, viewer, '/custom/viewer', GEOMETRY_MANIFEST],
    })
    await service.open({ projectPath: PROJECT_ROOT, step: STEP_NAME })
    expect(spawnProcess).toHaveBeenCalledWith(
      '/custom/viewer',
      expect.any(Array),
      expect.any(Object),
    )
    expect(execFile).not.toHaveBeenCalled()
  })

  it('rejects unsupported viewer modes before spawning the native process', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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

  it.each(['success', 'failure'])(
    'shares one prewarm with concurrent open across workspace aliases: %s',
    async (outcome) => {
      const { project, workspace, output, def, manifest } =
        await createMaterializationProject()
      const binaries = devChipViewerPaths()
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let published = false
      let attempts = 0
      const execFile = vi.fn(async (_file: string, args: string[]) => {
        if (args[0] === 'chipview') {
          attempts++
          await gate
          if (outcome === 'failure' && attempts === 1) throw new Error('ECC failed')
          published = true
        }
        return { stdout: JSON.stringify([{ manifest }]), stderr: '' }
      })
      const alias = join(project, 'workspace-link')
      const aliasDef = def.replace(workspace, alias)
      const debug = vi.spyOn(electronLogger, 'debug')
      const { service, spawnProcess, workspaceResourceService } = createService({
        existingPaths: [binaries.cargoManifest, binaries.viewer, def, aliasDef],
        realPath: async (path) => path.replace(alias, workspace),
        resolveEccExecutable: () => binaries.ecc,
        stepInfoResult: {
          id: 'layout',
          step: STEP_NAME,
          response: 'available',
          info: { def },
          missing: [],
          message: [],
        },
        execFile,
        fileExists: (path) =>
          published &&
          (path === manifest || path.startsWith(join(output, 'geometry/epochs/'))),
        readTextFile: async () => geometryManifest(),
      })
      try {
        workspaceResourceService.resolveStepInfo.mockResolvedValueOnce({
          id: 'layout',
          step: STEP_NAME.toLowerCase(),
          response: 'available',
          info: { def: aliasDef },
          missing: [],
          message: [],
        })
        service.prewarmLatestMaterializableStep(alias, headlessOverview())
        service.prewarmLatestMaterializableStep('/another/workspace', headlessOverview())
        expect(
          workspaceResourceService.resolveStepInfoForWorkspace,
        ).toHaveBeenCalledOnce()
        expect(workspaceResourceService.resolveStepInfoForWorkspace).toHaveBeenCalledWith(
          { id: 'layout', step: STEP_NAME },
          alias,
        )
        await vi.waitFor(() => expect(attempts).toBe(1))
        expect(spawnProcess).not.toHaveBeenCalled()
        const request = { projectPath: workspace, step: STEP_NAME, mode: 'view' } as const
        const opening = service.open(request)
        // The foreground must not probe the manifest before the shared worker settles.
        await nextTurn()
        expect(workspaceResourceService.resolveStepInfo).toHaveBeenCalledOnce()
        release()
        if (outcome === 'failure') {
          await expect(opening).rejects.toThrow('ECC failed')
          expect(debug).toHaveBeenCalledWith(
            expect.stringContaining('background materialization'),
            expect.any(Error),
          )
          expect(attempts).toBe(1)
          await service.open(request)
        } else {
          await opening
        }
        expect(attempts).toBe(outcome === 'failure' ? 2 : 1)
        expect(spawnProcess).toHaveBeenCalledOnce()
      } finally {
        release()
        debug.mockRestore()
        await service.dispose()
        await rm(project, { recursive: true, force: true })
      }
    },
  )

  it.each([true, false])(
    'drains a dispatched prewarm before running a flow (success: %s)',
    async (success) => {
      const prewarm = blockedPrewarm()
      const fixture = createService(prewarm.options)
      const { service, workspaceResourceService } = fixture
      const target = { workspacePath: PROJECT_ROOT, workspaceHandle: 'ws' }
      const guard = vi.spyOn(service, 'isWorkspaceMutationBusy')
      const execute = vi.fn(async () => {
        service.prewarmLatestMaterializableStep(PROJECT_ROOT, headlessOverview())
        return 'started'
      })
      try {
        await prewarm.start(fixture)
        const flow = executeChipViewerProtectedRun(service, target, execute)
        await vi.waitFor(() => expect(guard).toHaveBeenCalledWith('ws'))
        expect(execute).not.toHaveBeenCalled()
        const other = { workspacePath: '/another/workspace', workspaceHandle: 'other' }
        await expect(
          executeChipViewerProtectedRun(service, other, async () => 'independent'),
        ).resolves.toBe('independent')
        prewarm.release(success)
        await expect(flow).resolves.toBe('started')
        expect(
          workspaceResourceService.resolveStepInfoForWorkspace,
        ).toHaveBeenCalledOnce()
      } finally {
        prewarm.release(false)
        await service.dispose()
      }
    },
  )

  it('does not prewarm running, stale, unavailable or non-materializable results', async () => {
    const { service, workspaceResourceService } = createService({
      resolveEccExecutable: () => 'ecc',
    })
    const unavailable = { status: 'unavailable' as const, issues: [] }
    for (const overview of [
      headlessOverview('running'),
      headlessOverview('succeeded', { sourceRevision: 0 }),
      headlessOverview('succeeded', { availability: 'missing' }),
      headlessOverview('succeeded', { materializable: false }),
      headlessOverview('succeeded', { kind: 'layout_image' }),
      { ...headlessOverview(), artifacts: unavailable },
      { ...headlessOverview(), flow: unavailable },
    ])
      service.prewarmLatestMaterializableStep(PROJECT_ROOT, overview)
    expect(workspaceResourceService.resolveStepInfoForWorkspace).not.toHaveBeenCalled()
    await service.dispose()
  })

  it('skips disabled or unavailable ECC and blocks active runs, edits and disposal', async () => {
    const env: NodeJS.ProcessEnv = { ECOS_DISABLE_CHIP_VIEWER_PREWARM: '1' }
    const resolveEccExecutable = vi.fn<() => string | null>(() => 'ecc')
    const { service, workspaceResourceService } = createService({
      env,
      resolveEccExecutable,
    })
    const prewarm = () =>
      service.prewarmLatestMaterializableStep(PROJECT_ROOT, headlessOverview())
    prewarm()
    delete env.ECOS_DISABLE_CHIP_VIEWER_PREWARM
    resolveEccExecutable.mockReturnValueOnce(null)
    prewarm()
    const finish = await service.beginWorkspaceRun(
      { workspacePath: PROJECT_ROOT },
      () => undefined,
    )
    prewarm()
    await finish()
    vi.spyOn(service, 'isLayoutEditActive').mockReturnValueOnce(true)
    prewarm()
    await service.dispose()
    prewarm()
    expect(workspaceResourceService.resolveStepInfoForWorkspace).not.toHaveBeenCalled()
  })

  it.each(['manifest', 'dispose', 'edit', 'run'])(
    'rechecks %s before dispatching prewarm',
    async (guard) => {
      const args = vi.spyOn(materialization, 'materializeArgs')
      const resolveEccExecutable = vi.fn(() => 'ecc')
      const realPath = vi.fn(async (path: string) => path)
      const { service, workspaceResourceService, execFile } = createService({
        existingPaths: guard === 'manifest' ? [GEOMETRY_MANIFEST] : [],
        realPath,
        resolveEccExecutable,
      })
      service.prewarmLatestMaterializableStep(PROJECT_ROOT, headlessOverview())
      expect(workspaceResourceService.resolveStepInfoForWorkspace).toHaveBeenCalledOnce()
      const run =
        guard === 'run'
          ? service.beginWorkspaceRun({ workspacePath: PROJECT_ROOT }, () => undefined)
          : undefined
      if (guard === 'dispose') await service.dispose()
      if (guard === 'edit') vi.spyOn(service, 'isLayoutEditActive').mockReturnValue(true)
      await nextTurn()
      expect(realPath).toHaveBeenCalledWith(GEOMETRY_MANIFEST)
      if (guard === 'manifest') expect(realPath).not.toHaveBeenCalledWith(DEF_PATH)
      else expect(realPath).toHaveBeenCalledWith(DEF_PATH)
      expect(args).not.toHaveBeenCalled()
      args.mockRestore()
      expect(execFile).not.toHaveBeenCalled()
      if (run) await (await run)()
      await service.dispose()
    },
  )

  it.each(['run', 'edit', 'dispose'])(
    'does not dispatch ECC if %s starts while preparing the environment',
    async (guard) => {
      const args = vi
        .spyOn(materialization, 'materializeArgs')
        .mockResolvedValue(['chipview'])
      let ready!: (env: NodeJS.ProcessEnv) => void
      const envProvider = vi.fn(
        () =>
          new Promise<NodeJS.ProcessEnv>((resolve) => {
            ready = resolve
          }),
      )
      const { service, execFile } = createService({
        envProvider,
        resolveEccExecutable: () => 'ecc',
      })
      try {
        service.prewarmLatestMaterializableStep(PROJECT_ROOT, headlessOverview())
        await vi.waitFor(() => expect(envProvider).toHaveBeenCalledOnce())
        const run =
          guard === 'run'
            ? service.beginWorkspaceRun({ workspacePath: PROJECT_ROOT }, () => undefined)
            : undefined
        if (guard === 'edit')
          vi.spyOn(service, 'isLayoutEditActive').mockReturnValue(true)
        if (guard === 'dispose') await service.dispose()
        await nextTurn()
        ready({})
        if (run) await (await run)()
        await nextTurn()
        expect(execFile).not.toHaveBeenCalled()
      } finally {
        args.mockRestore()
        await service.dispose()
      }
    },
  )

  it.each(['dev', 'external'])('materializes the DEF via %s ECC', async (kind) => {
    const { project, workspace, output, def, manifest } =
      await createMaterializationProject()
    const binaries = devChipViewerPaths()
    const externalBin = join(project, 'external-bin')
    const externalEcc = join(externalBin, 'ecc')
    const runtimeOptions = {
      appPath: REPO_ROOT,
      cwd: REPO_ROOT,
      env: {
        DISPLAY: ':99',
        ECOS_ECC_BIN_DIR: kind === 'external' ? externalBin : undefined,
      },
      isPackaged: false,
      platform: 'linux' as const,
      userDataPath: project,
      dataHome: project,
    }
    if (kind === 'external') {
      await mkdir(externalBin)
      await writeFile(externalEcc, '', { mode: 0o755 })
    }
    let published = false
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args[0] === 'chipview') published = true
      return { stdout: JSON.stringify([{ manifest }]), stderr: '' }
    })
    const { service, spawnProcess, workspaceResourceService } = createService({
      existingPaths: [binaries.cargoManifest, binaries.viewer, def],
      envProvider: async () => createEccRuntimeEnv(runtimeOptions),
      resolveEccExecutable: () =>
        kind === 'external' ? resolveDurableEccExecutable(runtimeOptions) : binaries.ecc,
      stepInfoResult: {
        id: 'layout',
        step: STEP_NAME,
        response: 'available',
        info: { def },
        missing: [],
        message: [],
      },
      execFile,
      fileExists: (path) =>
        published &&
        (path === manifest || path.startsWith(join(output, 'geometry/epochs/'))),
      readTextFile: async () => geometryManifest(),
    })
    try {
      await service.open({ projectPath: workspace, step: STEP_NAME, mode: 'view' })
      expect(execFile).toHaveBeenCalledExactlyOnceWith(
        kind === 'external' ? externalEcc : binaries.ecc,
        [
          'chipview',
          '--project',
          project,
          '--workspace',
          'ws-42',
          '--step',
          STEP_NAME,
          '--materialize-only',
          '--json',
        ],
        createEccRuntimeEnv(runtimeOptions),
      )
      expect(workspaceResourceService.resolveStepInfoForWorkspace).toHaveBeenCalledWith(
        { id: 'layout', step: STEP_NAME },
        workspace,
      )
      expect(spawnProcess).toHaveBeenCalledExactlyOnceWith(
        binaries.viewer,
        expect.arrayContaining(['--manifest', manifest, '--mode', 'view']),
        expect.any(Object),
      )
    } finally {
      await service.dispose()
      await rm(project, { recursive: true, force: true })
    }
  })

  it('reports missing standalone geometry without invoking ECC', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
    })

    await expect(
      service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'defview',
      }),
    ).rejects.toThrow(
      `No saved layout data is available for defview: geometry manifest is missing. Run this step again to generate layout data before opening Chip Viewer.`,
    )
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('restores the dirty state when reopening an ECC edit session', async () => {
    const devBinaries = devChipViewerPaths()
    const layoutEditBegin = vi.fn(async () => ({
      dirty: true,
      editSessionId: EDIT_SESSION_ID,
      geometryManifestPath: GEOMETRY_MANIFEST,
      geometryRevision: 1,
      revision: 1,
      sourceFingerprint: 'source-1',
    }))
    const { service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {},
      layoutEditRuntime: {
        layoutEditApply: vi.fn(),
        layoutEditBegin,
        layoutEditDiscard: vi.fn(),
        layoutEditSave: vi.fn(),
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      expect.arrayContaining(['--edit-dirty']),
      expect.any(Object),
    )
  })

  it('releases the ECC edit session when the viewer exits before opening another step', async () => {
    const devBinaries = devChipViewerPaths()
    const layoutEditBegin = vi
      .fn()
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: EDIT_SESSION_ID,
        geometryManifestPath: GEOMETRY_MANIFEST,
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-1',
      })
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: 'layout-edit-2',
        geometryManifestPath: GEOMETRY_MANIFEST,
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-2',
      })
    const layoutEditDiscard = vi.fn(async () => ({
      discarded: true,
      dirty: false,
      editSessionId: EDIT_SESSION_ID,
    }))
    const { layoutEditRuntime, service, spawnedProcess, watchDirectory } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {},
      layoutEditRuntime: {
        layoutEditApply: vi.fn(),
        layoutEditBegin,
        layoutEditDiscard,
        layoutEditSave: vi.fn(),
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    spawnedProcess.emit('exit', 0, null)

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditDiscard).toHaveBeenCalledWith({
        editSessionId: EDIT_SESSION_ID,
        workspaceHandle: 'workspace-handle-1',
      })
    })
    expect(watchDirectory.mock.results[0]?.value.close).toHaveBeenCalledTimes(1)

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macro_placement',
    })

    expect(layoutEditBegin).toHaveBeenNthCalledWith(1, {
      step: 'pre_floorplan',
      workspaceHandle: 'workspace-handle-1',
    })
    expect(layoutEditBegin).toHaveBeenNthCalledWith(2, {
      step: 'macro_placement',
      workspaceHandle: 'workspace-handle-1',
    })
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
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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

  it('loads DRC data via geometry while still passing the statistics path', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        GEOMETRY_DRC,
        ...DEFAULT_MANIFEST_FILE_PATHS,
        DRC_DATA_PATH,
        DRC_STATIS_PATH,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({ drc: 'epochs/1/geometry.drc.json' }),
      },
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'drc',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--manifest',
        GEOMETRY_MANIFEST,
        '--mode',
        'view',
        '--drc-statis',
        DRC_STATIS_PATH,
        ...IPC_LAUNCH_ARGS,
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
      const manifest = join(geometry, 'geometry.manifest')
      const { service, spawnProcess } = createService({
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          ...reports,
          ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
            join(geometry, 'epochs', '1', basename(path)),
          ),
        ],
        files: { [manifest]: geometryManifest() },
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

      const args = vi.mocked(spawnProcess).mock.calls[0]![1]
      expect(args).not.toContain('--antenna-data')
      expect(args).not.toContain('--antenna-statis')
    },
  )

  it.each(ANTENNA_REPORTS)(
    'passes the local Antenna report in %s',
    async (directory, report) => {
      const devBinaries = devChipViewerPaths()
      const stepDirectory = join(PROJECT_ROOT, 'workspace', directory)
      const antennaDataPath = join(stepDirectory, 'feature', report)
      const geometry = join(stepDirectory, 'output', 'geometry')
      const manifest = join(geometry, 'geometry.manifest')
      const { service, spawnProcess } = createService({
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          antennaDataPath,
          ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
            join(geometry, 'epochs', '1', basename(path)),
          ),
        ],
        files: { [manifest]: geometryManifest() },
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
          '--manifest',
          manifest,
          '--mode',
          'view',
          '--antenna-data',
          antennaDataPath,
          ...IPC_LAUNCH_ARGS,
        ],
        expect.objectContaining({
          env: expect.objectContaining({ ECOS_CHIP_VIEWER_STEP: 'Antenna Check' }),
          detached: true,
          stdio: ['ignore', expect.any(Number), expect.any(Number)],
        }),
      )
    },
  )

  it('loads DRC data via geometry when the workspace step directory is drc_ecc', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        GEOMETRY_DRC,
        ...DEFAULT_MANIFEST_FILE_PATHS,
        DRC_DATA_PATH,
        DRC_STATIS_PATH,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({ drc: 'epochs/1/geometry.drc.json' }),
      },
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
        '--manifest',
        GEOMETRY_MANIFEST,
        '--mode',
        'view',
        '--drc-statis',
        DRC_STATIS_PATH,
        ...IPC_LAUNCH_ARGS,
      ],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it('rejects a DRC snapshot without a geometry DRC sidecar', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        DRC_DATA_PATH,
      ],
      files: {},
    })

    await expect(
      service.open({ projectPath: PROJECT_ROOT, step: 'drc' }),
    ).rejects.toThrow('manifest is missing drc')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects a DRC snapshot whose geometry DRC sidecar is missing', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({ drc: 'epochs/1/geometry.drc.json' }),
      },
    })

    await expect(
      service.open({ projectPath: PROJECT_ROOT, step: 'drc' }),
    ).rejects.toThrow(`manifest drc file does not exist: ${GEOMETRY_DRC}`)
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'power_map', directory: true, passesMapRoot: true },
    { name: 'ir_drop.json', directory: false, passesMapRoot: true },
    {
      name: 'ir_drop.json',
      root: 'output/geometry/ir',
      directory: false,
      passesMapRoot: true,
    },
    { name: 'ir_drop.json', root: 'report', directory: false, passesMapRoot: true },
    { name: 'layout.csv', directory: false, passesMapRoot: true },
    { name: 'powerAnalysis.step.json', directory: false, passesMapRoot: false },
    { name: 'power_map', directory: false, passesMapRoot: false },
  ])(
    'scopes the map root to real map data ($name, directory: $directory)',
    async ({ name, root, directory, passesMapRoot }) => {
      const projectPath = await mkdtemp(join(tmpdir(), 'ecos-viewer-maps-'))
      try {
        const stepDirectory = join(projectPath, 'powerAnalysis_ecc')
        const feature = join(stepDirectory, root ?? 'feature')
        const manifest = join(stepDirectory, 'output/geometry/geometry.manifest')
        await mkdir(feature, { recursive: true })
        const entry = join(feature, name)
        if (directory) await mkdir(entry)
        else await writeFile(entry, '')
        const { cargoManifest, viewer } = devChipViewerPaths()
        const { service, spawnProcess } = createService({
          existingPaths: [
            cargoManifest,
            viewer,
            ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
              path.replace(GEOMETRY_DIR, join(stepDirectory, 'output/geometry')),
            ),
          ],
          files: { [manifest]: geometryManifest() },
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
            '--manifest',
            manifest,
            '--mode',
            'view',
            ...(passesMapRoot ? ['--map-root', feature] : []),
            ...IPC_LAUNCH_ARGS,
          ],
          expect.anything(),
        )
      } finally {
        await rm(projectPath, { force: true, recursive: true })
      }
    },
  )

  it.each(['absolute', 'parent traversal', 'symlink'])(
    'rejects a %s sidecar before probing it for existence',
    async (kind) => {
      const fixture = await mkdtemp(join(tmpdir(), 'ecos-viewer-scope-'))
      try {
        const projectPath = join(fixture, 'workspace')
        const geometry = join(projectPath, 'route_ecc/output/geometry')
        const manifest = join(geometry, 'geometry.manifest')
        const outside = join(fixture, 'outside.bin')
        const linked = join(geometry, 'linked.bin')
        await mkdir(geometry, { recursive: true })
        await writeFile(outside, 'fixture')
        await symlink(outside, linked)
        const meta =
          kind === 'absolute'
            ? outside
            : kind === 'parent traversal'
              ? '../../../../outside.bin'
              : 'linked.bin'
        await writeFile(manifest, geometryManifest({ meta }))
        const fileExists = vi.fn(() => false)
        const { service, spawnProcess } = createService({
          realPath: realpath,
          files: { [manifest]: geometryManifest({ meta }) },
          fileExists,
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
          'manifest sidecar is outside',
        )
        expect(fileExists).not.toHaveBeenCalledWith(outside)
        expect(fileExists).not.toHaveBeenCalledWith(linked)
        expect(spawnProcess).not.toHaveBeenCalled()
      } finally {
        await rm(fixture, { force: true, recursive: true })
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
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        LVS_DATA_PATH,
      ],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'lvs',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--manifest',
        GEOMETRY_MANIFEST,
        '--mode',
        'view',
        '--lvs-data',
        LVS_DATA_PATH,
        ...IPC_LAUNCH_ARGS,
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
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        LVS_DATA_PATH,
      ],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: STEP_NAME,
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      ['--manifest', GEOMETRY_MANIFEST, '--mode', 'view', ...IPC_LAUNCH_ARGS],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
  })

  it('passes the STA feature directory for an STA stage', async () => {
    const devBinaries = devChipViewerPaths()
    const { service, spawnProcess } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        MAP_ROOT_PATH,
      ],
      files: {},
    })

    await service.open({
      projectPath: PROJECT_ROOT,
      step: 'sta_ecc',
    })

    expect(spawnProcess).toHaveBeenCalledWith(
      devBinaries.viewer,
      [
        '--manifest',
        GEOMETRY_MANIFEST,
        '--mode',
        'view',
        '--sta-feature-dir',
        MAP_ROOT_PATH,
        ...IPC_LAUNCH_ARGS,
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
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        MAP_ROOT_PATH,
      ],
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
    const { layoutEditRuntime, service } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {},
      spawnProcess,
      viewerStartupCheckMs: 50,
    })

    let message = ''
    try {
      await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'pre_floorplan',
      })
      throw new Error('expected viewer startup to fail')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }

    expect(message).toContain(
      'Chip viewer failed to launch: native viewer exited during startup',
    )
    expect(message).toContain(`Viewer binary: ${devBinaries.viewer}`)
    expect(message).toContain(`Manifest: ${GEOMETRY_MANIFEST}`)
    expect(message).toContain('stdout log: /viewer-logs/')
    expect(message).toContain('stderr log: /viewer-logs/')
    expect(child.unref).not.toHaveBeenCalled()
    expect(layoutEditRuntime.layoutEditDiscard).toHaveBeenCalledWith({
      editSessionId: EDIT_SESSION_ID,
      workspaceHandle: 'workspace-handle-1',
    })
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
      expect(args[args.indexOf('--theme') + 1]).toBe('dark')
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
    const { service, layoutEditRuntime, watchDirectory } = createService({
      existingPaths: [viewer, cargoManifest, GEOMETRY_MANIFEST],
      spawnProcess,
    })
    try {
      await service.open({
        projectPath: PROJECT_ROOT,
        step: 'pre_floorplan',
        mode: 'edit',
      })
      await service.open({ projectPath: PROJECT_ROOT, step: 'replay', mode: 'replay' })
      const args = spawnProcess.mock.calls[1]![1]
      const progressPath = args[args.indexOf('--replay-progress-file') + 1]!
      const shuttingDown = service.dispose()

      expect(watchDirectory.mock.results[0]?.value.close).toHaveBeenCalledOnce()
      expect(layoutEditRuntime.layoutEditDiscard).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(replayChild.kill).toHaveBeenCalledWith('SIGKILL'))
      expect(editChild.kill).not.toHaveBeenCalled()
      await expect(access(progressPath)).resolves.toBeUndefined()

      replayChild.emit('exit', null, 'SIGKILL')
      await shuttingDown
      await expect(access(progressPath)).rejects.toMatchObject({ code: 'ENOENT' })
      editChild.emit('exit', 0, null)
      expect(layoutEditRuntime.layoutEditDiscard).toHaveBeenCalledOnce()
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
        existingPaths: [viewer, cargoManifest, GEOMETRY_MANIFEST],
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
      existingPaths: [viewer, cargoManifest, GEOMETRY_MANIFEST],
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
    const existingPaths = [
      devBinaries.cargoManifest,
      devBinaries.viewer,
      DEF_PATH,
      GEOMETRY_MANIFEST,
    ]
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
        if (path === GEOMETRY_MANIFEST) return geometryManifest()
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
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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

  it('launches an existing saved geometry manifest without invoking ECC', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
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
      ['--manifest', GEOMETRY_MANIFEST, '--mode', 'view', ...IPC_LAUNCH_ARGS],
      expect.any(Object),
    )
  })

  it.each(['edit', 'view'] as const)(
    'opens a Workspace DEF snapshot read-only for %s requests',
    async (mode) => {
      const devBinaries = devChipViewerPaths()
      const { execFile, service, spawnProcess } = createService({
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          DEF_VIEW_MANIFEST,
          ...DEF_VIEW_MANIFEST_FILE_PATHS,
        ],
        files: { [DEF_VIEW_MANIFEST]: geometryManifest() },
      })

      await service.open({
        mode,
        projectPath: PROJECT_ROOT,
        step: 'defview',
      })

      expect(execFile).not.toHaveBeenCalledWith(
        devBinaries.ecc,
        expect.anything(),
        expect.any(Object),
      )
      expect(spawnProcess).toHaveBeenCalledWith(
        devBinaries.viewer,
        ['--manifest', DEF_VIEW_MANIFEST, '--mode', 'view', ...IPC_LAUNCH_ARGS],
        expect.any(Object),
      )
    },
  )

  it('rejects a saved geometry manifest with an unsupported schema', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          schema_version: '99',
        }),
      },
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow(
      `No saved layout data is available for ${STEP_NAME}: manifest schema_version 99 is unsupported; expected 1 or 2. Run this step again to generate layout data before opening Chip Viewer.`,
    )
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects a saved geometry manifest with invalid dirty metrics', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          dirty_lod_tile_count: 'not-a-number',
        }),
      },
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow(
      `No saved layout data is available for ${STEP_NAME}: manifest dirty_lod_tile_count is not a non-negative integer: not-a-number. Run this step again to generate layout data before opening Chip Viewer.`,
    )
    expect(execFile).not.toHaveBeenCalled()
  })

  it('rejects a saved geometry manifest with missing side files', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest(),
      },
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow(
      `No saved layout data is available for ${STEP_NAME}: manifest meta file does not exist: ${GEOMETRY_META}. Run this step again to generate layout data before opening Chip Viewer.`,
    )
    expect(execFile).not.toHaveBeenCalled()
  })

  it('bridges an instance move through the ECC edit session without publishing artifacts', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'command-42.json')
    const resultPath = join(EDIT_SESSION_RESULT_DIR, 'result-42.json')
    const execFile = vi.fn(async (_file: string, _args: string[]) => ({
      stderr: '',
      stdout: '',
    }))
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        execFile,
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
        files: {
          [commandPath]: JSON.stringify({
            command_id: 42,
            expected_version: 3,
            instance_name: 'u_sram_0',
            op: 'move_shape',
            requested_bbox: { hx: 120, hy: 240, lx: 100, ly: 200 },
            shape_id: 99,
          }),
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]
    expect(editListener).toBeDefined()

    editListener?.('command-42.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditApply).toHaveBeenCalledWith({
        baseRevision: 0,
        commandId: 'bridge-1:42',
        editSessionId: 'layout-edit-1',
        operation: {
          cellmaster: '',
          createIfMissing: false,
          instName: 'u_sram_0',
          kind: 'place_instance',
          llx: 100,
          lly: 200,
          orient: '',
          placementStatus: 'preserve',
          source: '',
        },
        workspaceHandle: 'workspace-handle-1',
      })
      expect(writeTextFile).toHaveBeenCalledWith(
        `${resultPath}.tmp`,
        expect.stringContaining('"geometry_manifest_path"'),
      )
      expect(renameFile).toHaveBeenCalledWith(`${resultPath}.tmp`, resultPath)
    })
    expect(
      execFile.mock.calls.some(([, args]) =>
        args.some((argument) =>
          ['--write-def', '--write-db', '--write-gds', 'apply-edit'].includes(argument),
        ),
      ),
    ).toBe(false)
  })

  it('rejects command IDs outside the JavaScript safe integer range', async () => {
    const devBinaries = devChipViewerPaths()
    const unsafeCommandId = Number.MAX_SAFE_INTEGER + 1
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, `command-${unsafeCommandId}.json`)
    const resultPath = join(EDIT_SESSION_RESULT_DIR, `result-${unsafeCommandId}.json`)
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
        files: {
          [commandPath]: JSON.stringify({
            command_id: unsafeCommandId,
            expected_version: 3,
            instance_name: 'u_sram_0',
            op: 'move_shape',
            requested_bbox: { hx: 120, hy: 240, lx: 100, ly: 200 },
            shape_id: 99,
          }),
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]

    editListener?.(`command-${unsafeCommandId}.json`)

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditApply).not.toHaveBeenCalled()
      expect(writeTextFile).toHaveBeenCalledWith(
        `${resultPath}.tmp`,
        expect.stringContaining('invalid native edit command field: command_id'),
      )
      expect(renameFile).toHaveBeenCalledWith(`${resultPath}.tmp`, resultPath)
    })
  })

  it.each(['development', 'slim package'])(
    'refreshes the layout image after saving in a %s installation',
    async (installation) => {
      const devBinaries = devChipViewerPaths()
      const isPackaged = installation === 'slim package'
      const resourcesPath = '/opt/studio/resources'
      const viewer = isPackaged
        ? join(resourcesPath, 'binaries/chip-viewer-native')
        : devBinaries.viewer
      const env = {
        DISPLAY: ':99',
        PATH: '/installed/bin',
        LD_LIBRARY_PATH: '/installed/lib',
      }
      const ecc = isPackaged ? join(env.PATH, 'ecc') : devBinaries.ecc
      const envProvider = vi.fn(async () => env)
      const execFile = vi.fn(async () => ({
        stderr: '',
        stdout: '',
      }))
      const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-43.json')
      const resultPath = join(EDIT_SESSION_RESULT_DIR, 'control-result-save-43.json')
      const progressPath = join(EDIT_SESSION_RESULT_DIR, 'control-progress-save-43.json')
      const {
        spawnProcess,
        ensureDirectory,
        layoutEditRuntime,
        renameFile,
        service,
        watchDirectory,
        writeTextFile,
      } = createService({
        execFile,
        isPackaged,
        resourcesPath,
        envProvider,
        existingPaths: [
          ...(isPackaged ? [] : [devBinaries.cargoManifest]),
          viewer,
          ecc,
          GEOMETRY_MANIFEST,
          DB_PATH,
          GDS_PATH,
        ],
        files: {
          [commandPath]: JSON.stringify({ action: 'save', command_id: 43 }),
        },
      })

      await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'pre_floorplan',
      })
      expect(envProvider).toHaveBeenCalledOnce()
      expect(spawnProcess).toHaveBeenCalledWith(
        viewer,
        expect.any(Array),
        expect.objectContaining({ env: expect.objectContaining({ PATH: env.PATH }) }),
      )
      const editListener = watchDirectory.mock.calls[0]?.[1]

      editListener?.('control-save-43.json')

      await vi.waitFor(() => {
        expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalledWith({
          editSessionId: 'layout-edit-1',
          expectedRevision: 0,
          expectedWorkspaceRevision: 1,
          workspaceHandle: 'workspace-handle-1',
        })
        expect(ensureDirectory).toHaveBeenCalledWith(join(STEP_DIRECTORY, 'output'))
        expect(execFile).toHaveBeenCalledWith(
          ecc,
          ['layout-image', '--gds', GDS_PATH, '--image', IMAGE_PATH],
          env,
        )
        expect(writeTextFile).toHaveBeenCalledWith(
          `${resultPath}.tmp`,
          expect.stringContaining('verified DEF, IDB, GDS, and geometry manifest'),
        )
        expect(writeTextFile).toHaveBeenCalledWith(
          `${progressPath}.tmp`,
          expect.stringContaining('"phase": "published"'),
        )
        expect(renameFile).toHaveBeenCalledWith(`${progressPath}.tmp`, progressPath)
        expect(renameFile).toHaveBeenCalledWith(`${resultPath}.tmp`, resultPath)
      })
    },
  )

  it('rejects Save when ECC does not publish every persistent layout artifact', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-44.json')
    const resultPath = join(EDIT_SESSION_RESULT_DIR, 'control-result-save-44.json')
    const progressPath = join(EDIT_SESSION_RESULT_DIR, 'control-progress-save-44.json')
    const execFile = vi.fn(async () => ({ stderr: '', stdout: '' }))
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        execFile,
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          GEOMETRY_MANIFEST,
          GDS_PATH,
        ],
        files: {
          [commandPath]: JSON.stringify({ action: 'save', command_id: 44 }),
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]

    editListener?.('control-save-44.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalledTimes(1)
      expect(writeTextFile).toHaveBeenCalledWith(
        `${resultPath}.tmp`,
        expect.stringContaining('layout save did not publish: IDB'),
      )
      expect(writeTextFile).toHaveBeenCalledWith(
        `${progressPath}.tmp`,
        expect.stringContaining('"phase": "failed"'),
      )
      expect(renameFile).toHaveBeenCalledWith(`${resultPath}.tmp`, resultPath)
    })
    expect(execFile).not.toHaveBeenCalledWith(
      devBinaries.ecc,
      expect.arrayContaining(['layout-image']),
      expect.any(Object),
    )
  })

  it('discards the session, then starts a clean session without publishing artifacts', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-discard-44.json')
    const resultPath = join(EDIT_SESSION_RESULT_DIR, 'control-result-discard-44.json')
    const layoutEditBegin = vi
      .fn()
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: EDIT_SESSION_ID,
        geometryManifestPath: '/tmp/layout-edit-1/geometry.manifest',
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-1',
      })
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: EDIT_SESSION_ID,
        geometryManifestPath: '/tmp/layout-edit-2/geometry.manifest',
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-1',
      })
    const layoutEditDiscard = vi.fn(async () => ({
      discarded: true,
      dirty: true,
      editSessionId: EDIT_SESSION_ID,
    }))
    const execFile = vi.fn(async () => ({ stderr: '', stdout: '' }))
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        execFile,
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
        files: {
          [commandPath]: JSON.stringify({ action: 'discard', command_id: 44 }),
        },
        layoutEditRuntime: {
          layoutEditApply: vi.fn(),
          layoutEditBegin,
          layoutEditDiscard,
          layoutEditSave: vi.fn(),
          openWorkspace: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceHandle: 'workspace-handle-1',
            workspaceRevision: 1,
          })),
          updateWorkspaceStepConfiguration: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceId: 'workspace-handle-1',
            workspaceRevision: 2,
          })),
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]

    editListener?.('control-discard-44.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditDiscard).toHaveBeenCalledWith({
        editSessionId: EDIT_SESSION_ID,
        workspaceHandle: 'workspace-handle-1',
      })
      expect(layoutEditRuntime.layoutEditBegin).toHaveBeenLastCalledWith({
        step: 'pre_floorplan',
        workspaceHandle: 'workspace-handle-1',
      })
      expect(writeTextFile).toHaveBeenCalledWith(
        `${resultPath}.tmp`,
        expect.stringContaining('/tmp/layout-edit-2/geometry.manifest'),
      )
      expect(renameFile).toHaveBeenCalledWith(`${resultPath}.tmp`, resultPath)
    })
    expect(execFile).not.toHaveBeenCalledWith(
      devBinaries.ecc,
      expect.arrayContaining(['layout-image']),
      expect.any(Object),
    )
  })

  it('uses a bridge-scoped directory and command id each time the editor opens', async () => {
    const devBinaries = devChipViewerPaths()
    const layoutEditBegin = vi
      .fn()
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: EDIT_SESSION_ID,
        geometryManifestPath: '/tmp/layout-edit-1/geometry.manifest',
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-1',
      })
      .mockResolvedValueOnce({
        dirty: false,
        editSessionId: 'layout-edit-2',
        geometryManifestPath: '/tmp/layout-edit-2/geometry.manifest',
        geometryRevision: 0,
        revision: 0,
        sourceFingerprint: 'source-1',
      })
    const { service, spawnedProcess, watchDirectory } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {},
      layoutEditRuntime: {
        layoutEditApply: vi.fn(),
        layoutEditBegin,
        layoutEditDiscard: vi.fn(),
        layoutEditSave: vi.fn(),
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    const first = await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    spawnedProcess.emit('exit', 0, null)
    const second = await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })

    expect(first.editCommandDirectory).toBe(EDIT_SESSION_COMMAND_DIR)
    expect(second.editCommandDirectory).toBe(
      join(EDIT_COMMAND_DIR, 'layout-edit-2', 'bridge-2'),
    )
    expect(watchDirectory.mock.calls.map(([path]) => path)).toEqual([
      EDIT_SESSION_COMMAND_DIR,
      join(EDIT_COMMAND_DIR, 'layout-edit-2', 'bridge-2'),
    ])
  })

  it('uses a process-unique bridge namespace for repeated saves', async () => {
    const devBinaries = devChipViewerPaths()
    const openEditSession = async () => {
      const { service } = createService({
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
        useDefaultBridgeIdFactory: true,
      })
      return service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'pre_floorplan',
      })
    }

    const first = await openEditSession()
    const second = await openEditSession()

    expect(first.editCommandDirectory).toBeDefined()
    expect(second.editCommandDirectory).toBeDefined()
    expect(first.editCommandDirectory).not.toBe(second.editCommandDirectory)
    expect(basename(first.editCommandDirectory!)).toMatch(
      /^bridge-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-1$/,
    )
  })

  it('rejects resize commands before calling the placement RPC', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'command-42.json')
    const resultPath = join(EDIT_SESSION_RESULT_DIR, 'result-42.json')
    const temporaryResultPath = `${resultPath}.tmp`
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
        files: {
          [commandPath]: JSON.stringify({
            command_id: 42,
            expected_version: 3,
            instance_name: 'u_sram_0',
            op: 'resize_rect',
            requested_bbox: { hx: 120, hy: 240, lx: 100, ly: 200 },
            shape_id: 99,
          }),
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]

    editListener?.('command-42.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditApply).not.toHaveBeenCalled()
      expect(writeTextFile).toHaveBeenCalledWith(
        temporaryResultPath,
        expect.stringContaining('"status": "rejected"'),
      )
      expect(renameFile).toHaveBeenCalledWith(temporaryResultPath, resultPath)
    })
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
        response: 'missing',
        step: STEP_NAME,
      },
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow('Workspace step Floorplan layout resources are missing')
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it.each(['edit', 'view'] as const)(
    'opens geometry-only harden output read-only for %s requests',
    async (mode) => {
      const binaries = devChipViewerPaths()
      const { service, spawnProcess } = createService({
        existingPaths: [binaries.cargoManifest, binaries.viewer, GEOMETRY_MANIFEST],
        includeDefaultDefPath: false,
        stepInfoResult: {
          id: 'layout',
          step: 'harden',
          info: {
            geometryManifest: GEOMETRY_MANIFEST,
            def: DEF_PATH,
            image: IMAGE_PATH,
            db: DB_PATH,
            gds: GDS_PATH,
          },
          missing: [],
          message: [],
          response: 'available',
        },
      })
      const request = { projectPath: PROJECT_ROOT, step: 'harden' }
      await expect(service.open({ ...request, mode })).resolves.toMatchObject({
        geometryManifestPath: GEOMETRY_MANIFEST,
        workspaceStepDirectory: STEP_DIRECTORY,
      })
      expect(spawnProcess).toHaveBeenCalledWith(
        binaries.viewer,
        expect.arrayContaining(['--mode', 'view']),
        expect.any(Object),
      )
      expect(spawnProcess).toHaveBeenCalledTimes(1)
    },
  )

  it('rejects a missing workspace DEF before opening the viewer', async () => {
    const devBinaries = devChipViewerPaths()
    const { execFile, service, spawnProcess } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer],
      includeDefaultDefPath: false,
    })

    await expect(
      service.open({
        projectPath: PROJECT_ROOT,
        step: STEP_NAME,
      }),
    ).rejects.toThrow(`Workspace step DEF does not exist: ${DEF_PATH}`)
    expect(execFile).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  describe('packaged binary resolution', () => {
    const resourcesPath = '/opt/ECOS Studio/resources'
    const binaryDir = join(resourcesPath, 'binaries')
    const viewer = join(binaryDir, 'chip-viewer-native')
    const ecc = join(binaryDir, 'ecc')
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
          existingPaths: [...paths, GEOMETRY_MANIFEST],
          env: { ...env, ECOS_CHIP_VIEWER_BIN: override },
        })
        await service.open(request)
        expect(spawnProcess).toHaveBeenCalledWith(
          expected,
          ['--manifest', GEOMETRY_MANIFEST, '--mode', 'view', ...IPC_LAUNCH_ARGS],
          expect.any(Object),
        )
        expect(execFile).not.toHaveBeenCalled()
      },
    )

    it('reports an incomplete bundled ECC payload when editing even with ECC on PATH', async () => {
      const toolsDir = join(binaryDir, '_internal', 'ecc_tools_bin')
      const { service, spawnProcess } = createService({
        isPackaged: true,
        resourcesPath,
        env,
        existingPaths: [ecc, viewer, toolsDir, '/tools/ecc', GEOMETRY_MANIFEST],
      })
      await expect(
        service.open({ ...request, step: 'macro_placement', mode: 'edit' }),
      ).rejects.toThrow(
        `Incomplete packaged ECC runtime. Missing: ${join(toolsDir, 'lib')}`,
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    })

    it('sees a newly installed ECC on the next edit attempt', async () => {
      const envProvider = vi
        .fn(async () => env)
        .mockResolvedValueOnce({ ...env, PATH: '' })
      const { service, spawnProcess } = createService({
        isPackaged: true,
        resourcesPath,
        envProvider,
        existingPaths: [viewer, '/tools/ecc', GEOMETRY_MANIFEST],
      })
      await expect(
        service.open({ ...request, step: 'macro_placement', mode: 'edit' }),
      ).rejects.toThrow(
        `Missing: ${ecc}. ecc was not found on PATH. Install ECC with Resource Manager.`,
      )
      expect(spawnProcess).not.toHaveBeenCalled()
      await expect(
        service.open({ ...request, step: 'macro_placement', mode: 'edit' }),
      ).resolves.toMatchObject({
        spawned: true,
      })
    })

    it('reports the missing viewer and the PATH fallback', async () => {
      const { service, spawnProcess } = createService({
        isPackaged: true,
        resourcesPath,
        env,
        existingPaths: [GEOMETRY_MANIFEST],
      })
      await expect(service.open(request)).rejects.toThrow(
        `Missing: ${viewer}. chip-viewer-native was not found on PATH.`,
      )
      expect(spawnProcess).not.toHaveBeenCalled()
    })
  })

  it.each(['preFloorplan', 'macroPlacement'])(
    'publishes the macro staging manifest for %s edit sessions',
    async (step) => {
      const devBinaries = devChipViewerPaths()
      const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
      const stagingPath = join(EDIT_SESSION_COMMAND_DIR, 'macro-staging.json')
      const { renameFile, service, spawnProcess, writeTextFile } = createService({
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          ...DEFAULT_MANIFEST_FILE_PATHS,
        ],
        files: {
          [GEOMETRY_MANIFEST]: geometryManifest({
            masters: 'epochs/1/geometry.masters.txt',
          }),
          [geometryMasters]: [
            'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
            'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
          ].join('\n'),
          [DEF_PATH]: [
            'VERSION 5.8 ;',
            'DESIGN gcd ;',
            'UNITS DISTANCE MICRONS 1000 ;',
            'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
            'COMPONENTS 2 ;',
            '    - u_sram01 SRAM_64x32 ;',
            '    - u_core_cell BUFX1 ;',
            'END COMPONENTS',
            'END DESIGN',
          ].join('\n'),
        },
      })

      const result = await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step,
      })

      const stagingWrite = writeTextFile.mock.calls.find(
        ([path]) => path === `${stagingPath}.tmp`,
      )
      expect(stagingWrite).toBeDefined()
      expect(renameFile).toHaveBeenCalledWith(`${stagingPath}.tmp`, stagingPath)
      expect(JSON.parse(stagingWrite?.[1] ?? '{}')).toEqual({
        schema: 1,
        dbuPerMicron: 1000,
        dieArea: { lx: 0, ly: 0, hx: 52000, hy: 53000 },
        macros: [
          {
            name: 'u_sram01',
            master: 'SRAM_64x32',
            widthDbu: 40000,
            heightDbu: 30000,
            orient: 'R0',
            placed: false,
          },
        ],
        stdcellStaging: { count: 1, areaDbu: 0 },
      })
      expect(spawnProcess).toHaveBeenCalledWith(
        devBinaries.viewer,
        expect.arrayContaining(['--macro-staging-file', stagingPath]),
        expect.any(Object),
      )
      expect(result.macroStaging).toEqual({ enabled: true })
    },
  )

  it('restores saved macro locations when reopening a macro placement session', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const macroLocationPath = join(PROJECT_ROOT, 'config', 'macro_location.tcl')
    const { service, writeTextFile } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]: [
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        ].join('\n'),
        [DEF_PATH]: [
          'VERSION 5.8 ;',
          'DESIGN gcd ;',
          'UNITS DISTANCE MICRONS 1000 ;',
          'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
          'COMPONENTS 1 ;',
          '    - u_sram01 SRAM_64x32 ;',
          'END COMPONENTS',
          'END DESIGN',
        ].join('\n'),
        [macroLocationPath]: [
          'placeInstance u_sram01 10.5 20.25 R90',
          'setInstancePlacementStatus -status fixed -name u_sram01',
          '',
        ].join('\n'),
      },
      layoutEditRuntime: {
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macroPlacement',
    })

    const stagingWrite = writeTextFile.mock.calls.find(([path]) =>
      path.endsWith('macro-staging.json.tmp'),
    )
    expect(JSON.parse(stagingWrite?.[1] ?? '{}').macros).toEqual([
      {
        name: 'u_sram01',
        master: 'SRAM_64x32',
        widthDbu: 40000,
        heightDbu: 30000,
        orient: 'R90',
        placed: false,
        savedPlacement: { xDbu: 10500, yDbu: 20250 },
      },
    ])
  })

  it.each([
    { isPackaged: false, label: 'development' },
    { isPackaged: true, label: 'packaged' },
  ])(
    'accepts repeated local macro moves without changing the source snapshot version in $label mode',
    async ({ isPackaged }) => {
      const devBinaries = devChipViewerPaths()
      const resourcesPath = '/opt/ECOS Studio/resources'
      const binaryDir = join(resourcesPath, 'binaries')
      const packagedEcc = join(binaryDir, 'ecc')
      const packagedViewer = join(binaryDir, 'chip-viewer-native')
      const packagedEccToolsPackageDir = join(binaryDir, '_internal', 'ecc_tools_bin')
      const packagedEccToolsLibDir = join(packagedEccToolsPackageDir, 'lib')
      const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
      const commandDir = join(EDIT_COMMAND_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
      const resultDir = join(EDIT_RESULT_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
      const command1Path = join(commandDir, 'command-1.json')
      const command2Path = join(commandDir, 'command-2.json')
      const { service, watchDirectory, writeTextFile } = createService({
        existingPaths: [
          ...(isPackaged
            ? [
                packagedEcc,
                packagedViewer,
                packagedEccToolsPackageDir,
                packagedEccToolsLibDir,
              ]
            : [devBinaries.cargoManifest, devBinaries.viewer]),
          ...DEFAULT_MANIFEST_FILE_PATHS,
        ],
        files: {
          [GEOMETRY_MANIFEST]: geometryManifest({
            masters: 'epochs/1/geometry.masters.txt',
          }),
          [geometryMasters]: [
            'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
            'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
          ].join('\n'),
          [DEF_PATH]: [
            'VERSION 5.8 ;',
            'DESIGN gcd ;',
            'UNITS DISTANCE MICRONS 1000 ;',
            'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
            'COMPONENTS 1 ;',
            '    - u_sram01 SRAM_64x32 + FIXED ( 1000 2000 ) N ;',
            'END COMPONENTS',
            'END DESIGN',
          ].join('\n'),
          [command1Path]: macroEditCommand(1, 1, 5000),
          [command2Path]: macroEditCommand(2, 1, 8000),
        },
        layoutEditRuntime: {
          openWorkspace: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceHandle: 'workspace-handle-1',
            workspaceRevision: 1,
          })),
          updateWorkspaceStepConfiguration: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceId: 'workspace-handle-1',
            workspaceRevision: 2,
          })),
        },
        isPackaged,
        resourcesPath: isPackaged ? resourcesPath : undefined,
      })

      await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'macroPlacement',
      })
      const editListener = watchDirectory.mock.calls[0]?.[1]
      const readResult = async (commandId: number) => {
        const resultPath = join(resultDir, `result-${commandId}.json.tmp`)
        await vi.waitFor(() => {
          expect(writeTextFile).toHaveBeenCalledWith(resultPath, expect.any(String))
        })
        const content = writeTextFile.mock.calls.find(
          ([path]) => path === resultPath,
        )?.[1]
        return JSON.parse(content ?? '{}') as Record<string, unknown>
      }

      editListener?.('command-1.json')
      expect(await readResult(1)).toMatchObject({
        new_version: 1,
        source_version: 1,
        staging_revision: 1,
        status: 'accepted',
      })

      editListener?.('command-2.json')
      expect(await readResult(2)).toMatchObject({
        committed_bbox: { hx: 48000, hy: 33000, lx: 8000, ly: 3000 },
        new_version: 1,
        source_version: 1,
        staging_revision: 2,
        status: 'accepted',
      })
    },
  )

  it('rejects stale and changed source versions without poisoning the accepted version', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandDir = join(EDIT_COMMAND_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const resultDir = join(EDIT_RESULT_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const commands = [
      [1, 1, 5000],
      [2, 0, 8000],
      [3, 2, 9000],
      [4, 1, 10000],
    ] as const
    const { service, watchDirectory, writeTextFile } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]: [
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        ].join('\n'),
        [DEF_PATH]: [
          'VERSION 5.8 ;',
          'DESIGN gcd ;',
          'UNITS DISTANCE MICRONS 1000 ;',
          'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
          'COMPONENTS 1 ;',
          '    - u_sram01 SRAM_64x32 + FIXED ( 1000 2000 ) N ;',
          'END COMPONENTS',
          'END DESIGN',
        ].join('\n'),
        ...Object.fromEntries(
          commands.map(([commandId, expectedVersion, lx]) => [
            join(commandDir, `command-${commandId}.json`),
            macroEditCommand(commandId, expectedVersion, lx),
          ]),
        ),
      },
      layoutEditRuntime: {
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macroPlacement',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]
    const readResult = async (commandId: number) => {
      const resultPath = join(resultDir, `result-${commandId}.json.tmp`)
      await vi.waitFor(() => {
        expect(writeTextFile).toHaveBeenCalledWith(resultPath, expect.any(String))
      })
      const content = writeTextFile.mock.calls.find(([path]) => path === resultPath)?.[1]
      return JSON.parse(content ?? '{}') as Record<string, unknown>
    }

    editListener?.('command-1.json')
    expect(await readResult(1)).toMatchObject({
      source_version: 1,
      staging_revision: 1,
      status: 'accepted',
    })

    editListener?.('command-2.json')
    expect(await readResult(2)).toMatchObject({
      message: expect.stringContaining('stale shape version: expected 1, received 0'),
      status: 'rejected',
    })

    editListener?.('command-3.json')
    expect(await readResult(3)).toMatchObject({
      message: expect.stringContaining(
        'shape source version changed while editing: expected 1, received 2',
      ),
      status: 'rejected',
    })

    editListener?.('command-4.json')
    expect(await readResult(4)).toMatchObject({
      committed_bbox: { hx: 50000, hy: 33000, lx: 10000, ly: 3000 },
      new_version: 1,
      source_version: 1,
      staging_revision: 2,
      status: 'accepted',
    })
  })

  it('rejects shape versions outside the unsigned 32-bit range', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandDir = join(EDIT_COMMAND_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const resultDir = join(EDIT_RESULT_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const { service, watchDirectory, writeTextFile } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]: [
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        ].join('\n'),
        [DEF_PATH]: [
          'VERSION 5.8 ;',
          'DESIGN gcd ;',
          'UNITS DISTANCE MICRONS 1000 ;',
          'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
          'COMPONENTS 1 ;',
          '    - u_sram01 SRAM_64x32 + FIXED ( 1000 2000 ) N ;',
          'END COMPONENTS',
          'END DESIGN',
        ].join('\n'),
        [join(commandDir, 'command-1.json')]: macroEditCommand(1, -1, 5000),
        [join(commandDir, 'command-2.json')]: macroEditCommand(2, 0x1_0000_0000, 8000),
        [join(commandDir, 'command-3.json')]: macroEditCommand(3, 1, 10000),
      },
      layoutEditRuntime: {
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macroPlacement',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]
    const readResult = async (commandId: number) => {
      const resultPath = join(resultDir, `result-${commandId}.json.tmp`)
      await vi.waitFor(() => {
        expect(writeTextFile).toHaveBeenCalledWith(resultPath, expect.any(String))
      })
      const content = writeTextFile.mock.calls.find(([path]) => path === resultPath)?.[1]
      return JSON.parse(content ?? '{}') as Record<string, unknown>
    }

    editListener?.('command-1.json')
    expect(await readResult(1)).toMatchObject({
      message: expect.stringContaining('must be an unsigned 32-bit integer'),
      status: 'rejected',
    })
    editListener?.('command-2.json')
    expect(await readResult(2)).toMatchObject({
      message: expect.stringContaining('must be an unsigned 32-bit integer'),
      status: 'rejected',
    })
    editListener?.('command-3.json')
    expect(await readResult(3)).toMatchObject({
      source_version: 1,
      staging_revision: 1,
      status: 'accepted',
    })
  })

  it('saves local macro staging with the expected workspace revision', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandDir = join(EDIT_COMMAND_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const resultDir = join(EDIT_RESULT_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    let savedWorkspaceRevision = 1
    const importMacroPlacements = vi.fn(async (_request: { tcl: string }) => {
      savedWorkspaceRevision += 1
      return {
        directory: PROJECT_ROOT,
        workspaceId: 'workspace-handle-1',
        workspaceRevision: savedWorkspaceRevision,
      }
    })
    const onWorkspaceRevisionChanged = vi.fn()
    const prewarm = blockedPrewarm()
    const fixture = createService({
      ...prewarm.options,
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]: [
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        ].join('\n'),
        [DEF_PATH]: [
          'VERSION 5.8 ;',
          'DESIGN gcd ;',
          'UNITS DISTANCE MICRONS 1000 ;',
          'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
          'COMPONENTS 1 ;',
          '    - u_sram01 SRAM_64x32 + FIXED ( 1000 2000 ) N ;',
          'END COMPONENTS',
          'END DESIGN',
        ].join('\n'),
        [join(commandDir, 'command-1.json')]: macroEditCommand(1, 1, 5000),
        [join(commandDir, 'control-save-2.json')]: JSON.stringify({
          action: 'save',
          command_id: 2,
        }),
        [join(commandDir, 'command-3.json')]: macroEditCommand(3, 2, 9000),
        [join(commandDir, 'control-save-4.json')]: JSON.stringify({
          action: 'save',
          command_id: 4,
        }),
      },
      layoutEditRuntime: {
        importMacroPlacements,
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(),
      },
      onWorkspaceRevisionChanged,
    })
    const { service, watchDirectory, writeTextFile } = fixture

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macroPlacement',
    })
    await prewarm.start(fixture)
    const editListener = watchDirectory.mock.calls[0]?.[1]
    editListener?.('command-1.json')
    await vi.waitFor(() => {
      expect(writeTextFile).toHaveBeenCalledWith(
        join(resultDir, 'result-1.json.tmp'),
        expect.stringContaining('"status": "accepted"'),
      )
    })

    editListener?.('control-save-2.json')
    await nextTurn()
    expect(service.isWorkspaceMutationBusy('workspace-handle-1')).toBe(true)
    expect(importMacroPlacements).not.toHaveBeenCalled()
    prewarm.release(true)
    await vi.waitFor(() => {
      expect(importMacroPlacements).toHaveBeenCalledWith({
        commandId: `${EDIT_BRIDGE_ID}:2`,
        expectedWorkspaceRevision: 1,
        tcl: expect.stringContaining('placeInstance u_sram01 5 3 R0'),
        workspaceHandle: 'workspace-handle-1',
      })
      expect(writeTextFile).toHaveBeenCalledWith(
        join(resultDir, 'control-result-save-2.json.tmp'),
        expect.stringContaining('"accepted": true'),
      )
    })
    expect(onWorkspaceRevisionChanged).toHaveBeenCalledWith({
      projectPath: PROJECT_ROOT,
      workspaceHandle: 'workspace-handle-1',
      workspaceRevision: 2,
    })
    const exportedTcl = importMacroPlacements.mock.calls[0]?.[0]?.tcl
    expect(exportedTcl).toContain(
      'setInstancePlacementStatus -status fixed -name u_sram01',
    )

    editListener?.('command-3.json')
    const nextResultPath = join(resultDir, 'result-3.json.tmp')
    await vi.waitFor(() => {
      expect(writeTextFile).toHaveBeenCalledWith(
        nextResultPath,
        expect.stringContaining('"status": "accepted"'),
      )
    })
    const nextResult = writeTextFile.mock.calls.find(
      ([path]) => path === nextResultPath,
    )?.[1]
    expect(JSON.parse(nextResult ?? '{}')).toMatchObject({
      source_version: 2,
      staging_revision: 1,
      status: 'accepted',
    })

    editListener?.('control-save-4.json')
    await vi.waitFor(() => {
      expect(importMacroPlacements).toHaveBeenNthCalledWith(2, {
        commandId: `${EDIT_BRIDGE_ID}:4`,
        expectedWorkspaceRevision: 2,
        tcl: expect.stringContaining('placeInstance u_sram01 9 3 R0'),
        workspaceHandle: 'workspace-handle-1',
      })
      expect(writeTextFile).toHaveBeenCalledWith(
        join(resultDir, 'control-result-save-4.json.tmp'),
        expect.stringContaining('"accepted": true'),
      )
    })
    expect(onWorkspaceRevisionChanged).toHaveBeenCalledTimes(2)
    expect(onWorkspaceRevisionChanged).toHaveBeenLastCalledWith({
      projectPath: PROJECT_ROOT,
      workspaceHandle: 'workspace-handle-1',
      workspaceRevision: 3,
    })
  })

  it('rejects a stale local macro save at the workspace revision boundary', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandDir = join(EDIT_COMMAND_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const resultDir = join(EDIT_RESULT_DIR, EDIT_BRIDGE_ID, EDIT_BRIDGE_ID)
    const importMacroPlacements = vi.fn(async () => {
      throw new Error('revision_conflict: expected 1, current 2')
    })
    const onWorkspaceRevisionChanged = vi.fn()
    const { service, watchDirectory, writeTextFile } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]: [
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count',
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        ].join('\n'),
        [DEF_PATH]: [
          'VERSION 5.8 ;',
          'DESIGN gcd ;',
          'UNITS DISTANCE MICRONS 1000 ;',
          'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
          'COMPONENTS 1 ;',
          '    - u_sram01 SRAM_64x32 + FIXED ( 1000 2000 ) N ;',
          'END COMPONENTS',
          'END DESIGN',
        ].join('\n'),
        [join(commandDir, 'command-1.json')]: macroEditCommand(1, 1, 5000),
        [join(commandDir, 'control-save-2.json')]: JSON.stringify({
          action: 'save',
          command_id: 2,
        }),
      },
      layoutEditRuntime: {
        importMacroPlacements,
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(),
      },
      onWorkspaceRevisionChanged,
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'macroPlacement',
    })
    const editListener = watchDirectory.mock.calls[0]?.[1]
    editListener?.('command-1.json')
    await vi.waitFor(() => {
      expect(writeTextFile).toHaveBeenCalledWith(
        join(resultDir, 'result-1.json.tmp'),
        expect.stringContaining('"status": "accepted"'),
      )
    })

    editListener?.('control-save-2.json')
    await vi.waitFor(() => {
      expect(writeTextFile).toHaveBeenCalledWith(
        join(resultDir, 'control-result-save-2.json.tmp'),
        expect.stringContaining('"accepted": false'),
      )
    })
    const saveResult = writeTextFile.mock.calls.find(
      ([path]) => path === join(resultDir, 'control-result-save-2.json.tmp'),
    )?.[1]
    expect(saveResult).toContain('revision_conflict: expected 1, current 2')
    expect(onWorkspaceRevisionChanged).not.toHaveBeenCalled()
  })

  it('still opens the viewer without macro staging when the DEF is malformed', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { service, spawnProcess, writeTextFile } = createService({
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]:
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n' +
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        [DEF_PATH]:
          'COMPONENTS 1 ; - u_sram01 SRAM_64x32 + FIXED BROKEN ;\nEND COMPONENTS\n',
      },
    })

    try {
      const result = await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'preFloorplan',
      })

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('macro staging unavailable'),
      )
      expect(
        writeTextFile.mock.calls.some(([path]) =>
          path.endsWith('macro-staging.json.tmp'),
        ),
      ).toBe(false)
      expect(spawnProcess).toHaveBeenCalledWith(
        devBinaries.viewer,
        expect.not.arrayContaining(['--macro-staging-file']),
        expect.any(Object),
      )
      expect(result.macroStaging).toMatchObject({
        enabled: false,
        warning: expect.stringContaining('macro staging:'),
      })
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('forwards orient and placement status from bridged macro edit commands', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'command-7.json')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { layoutEditRuntime, service, watchDirectory } = createService({
      existingPaths: [devBinaries.cargoManifest, devBinaries.viewer, GEOMETRY_MANIFEST],
      files: {
        [commandPath]: JSON.stringify({
          command_id: 7,
          expected_version: 0,
          instance_name: 'u_sram01',
          op: 'move_shape',
          orient: 'R90',
          placement_status: 'fixed',
          requested_bbox: { hx: 1400, hy: 800, lx: 0, ly: 0 },
          shape_id: 0,
        }),
      },
    })

    try {
      await service.open({
        mode: 'edit',
        projectPath: PROJECT_ROOT,
        step: 'preFloorplan',
      })
      const editListener = watchDirectory.mock.calls[0]?.[1]

      editListener?.('command-7.json')

      await vi.waitFor(() => {
        expect(layoutEditRuntime.layoutEditApply).toHaveBeenCalledWith(
          expect.objectContaining({
            operation: expect.objectContaining({
              orient: 'R90',
              placementStatus: 'fixed',
            }),
          }),
        )
      })
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('saves macro-placement sessions with the macro location export flag', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-9.json')
    const { layoutEditRuntime, service, watchDirectory } = createService({
      execFile: vi.fn(async () => ({ stderr: '', stdout: '' })),
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
        DB_PATH,
        GDS_PATH,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]:
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n' +
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        [DEF_PATH]: 'COMPONENTS 1 ; - u_sram01 SRAM_64x32 ;\nEND COMPONENTS\n',
        [commandPath]: JSON.stringify({ action: 'save', command_id: 9 }),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'preFloorplan',
    })
    const controlListener = watchDirectory.mock.calls[0]?.[1]

    controlListener?.('control-save-9.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalledWith(
        expect.objectContaining({ writeMacroLocation: true }),
      )
    })
  })

  it('omits the macro location export flag when macro staging data is unavailable', async () => {
    const devBinaries = devChipViewerPaths()
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-11.json')
    const { layoutEditRuntime, service, watchDirectory } = createService({
      execFile: vi.fn(async () => ({ stderr: '', stdout: '' })),
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        GEOMETRY_MANIFEST,
        DB_PATH,
        GDS_PATH,
      ],
      files: {
        [commandPath]: JSON.stringify({ action: 'save', command_id: 11 }),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'pre_floorplan',
    })
    const controlListener = watchDirectory.mock.calls[0]?.[1]

    controlListener?.('control-save-11.json')

    await vi.waitFor(() => {
      expect(layoutEditRuntime.layoutEditSave).toHaveBeenCalled()
    })
    const saveCall = (layoutEditRuntime.layoutEditSave as ReturnType<typeof vi.fn>).mock
      .calls[0][0]
    expect(saveCall).not.toHaveProperty('writeMacroLocation')
  })

  it('retries the save without the macro location flag on older ECC runtimes', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-12.json')
    const saveResult = {
      artifacts: {
        dbPath: DB_PATH,
        defPath: DEF_PATH,
        gdsPath: GDS_PATH,
        geometryManifestPath: GEOMETRY_MANIFEST,
      },
      dirty: false,
      editSessionId: EDIT_SESSION_ID,
      geometryRevision: 1,
      revision: 1,
      saved: true,
    }
    const layoutEditSave = vi
      .fn()
      .mockRejectedValueOnce(new Error('unknown field: write_macro_location'))
      .mockResolvedValue(saveResult)
    const { renameFile, service, watchDirectory, writeTextFile } = createService({
      execFile: vi.fn(async () => ({ stderr: '', stdout: '' })),
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
        DB_PATH,
        GDS_PATH,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]:
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n' +
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        [DEF_PATH]: 'COMPONENTS 1 ; - u_sram01 SRAM_64x32 ;\nEND COMPONENTS\n',
        [commandPath]: JSON.stringify({ action: 'save', command_id: 12 }),
      },
      layoutEditRuntime: {
        layoutEditApply: vi.fn(),
        layoutEditBegin: vi.fn(async () => ({
          dirty: false,
          editSessionId: EDIT_SESSION_ID,
          geometryManifestPath: GEOMETRY_MANIFEST,
          geometryRevision: 0,
          revision: 0,
          sourceFingerprint: 'source-1',
        })),
        layoutEditDiscard: vi.fn(),
        layoutEditSave,
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceId: 'workspace-handle-1',
          workspaceRevision: 2,
        })),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'preFloorplan',
    })
    const controlListener = watchDirectory.mock.calls[0]?.[1]

    controlListener?.('control-save-12.json')

    await vi.waitFor(() => {
      expect(layoutEditSave).toHaveBeenCalledTimes(2)
      expect(layoutEditSave.mock.calls[1][0]).not.toHaveProperty('writeMacroLocation')
      expect(renameFile).toHaveBeenCalledWith(
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-12.json.tmp'),
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-12.json'),
      )
    })
    const saveResultText = writeTextFile.mock.calls.find(
      ([path]) =>
        path === join(EDIT_SESSION_RESULT_DIR, 'control-result-save-12.json.tmp'),
    )?.[1]
    expect(saveResultText).toContain(
      'macro_location.tcl export skipped (ECC runtime too old)',
    )
  })

  it('records an exported macro_location.tcl as the macro.placements parameter', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const macroLocationPath = join(PROJECT_ROOT, 'config', 'macro_location.tcl')
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-13.json')
    const onWorkspaceRevisionChanged = vi.fn()
    const execFile = vi.fn(async () => ({ stderr: '', stdout: '' }))
    const updateWorkspaceStepConfiguration = vi.fn(async () => ({
      directory: PROJECT_ROOT,
      workspaceId: 'workspace-handle-1',
      workspaceRevision: 5,
    }))
    const { layoutEditRuntime, renameFile, service, watchDirectory, writeTextFile } =
      createService({
        onWorkspaceRevisionChanged,
        execFile,
        existingPaths: [
          devBinaries.cargoManifest,
          devBinaries.viewer,
          ...DEFAULT_MANIFEST_FILE_PATHS,
          DB_PATH,
          GDS_PATH,
        ],
        files: {
          [GEOMETRY_MANIFEST]: geometryManifest({
            masters: 'epochs/1/geometry.masters.txt',
          }),
          [geometryMasters]:
            'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n' +
            'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
          [DEF_PATH]: 'COMPONENTS 1 ; - u_sram01 SRAM_64x32 ;\nEND COMPONENTS\n',
          [macroLocationPath]:
            '# macro location\n' +
            'placeInstance u_sram01 10.000000 20.500000 R0\n' +
            'setInstancePlacementStatus -status fixed -name u_sram01\n',
          [commandPath]: JSON.stringify({ action: 'save', command_id: 13 }),
        },
        layoutEditRuntime: {
          layoutEditApply: vi.fn(),
          layoutEditBegin: vi.fn(async () => ({
            dirty: false,
            editSessionId: EDIT_SESSION_ID,
            geometryManifestPath: GEOMETRY_MANIFEST,
            geometryRevision: 0,
            revision: 0,
            sourceFingerprint: 'source-1',
          })),
          layoutEditDiscard: vi.fn(),
          layoutEditSave: vi.fn(async () => ({
            artifacts: {
              dbPath: DB_PATH,
              defPath: DEF_PATH,
              gdsPath: GDS_PATH,
              geometryManifestPath: GEOMETRY_MANIFEST,
            },
            dirty: false,
            editSessionId: EDIT_SESSION_ID,
            geometryRevision: 1,
            macroLocationPath,
            revision: 1,
            saved: true,
            workspaceRevision: 4,
          })),
          openWorkspace: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceHandle: 'workspace-handle-1',
            workspaceRevision: 1,
          })),
          workspaceSession: vi.fn(async () => ({
            directory: PROJECT_ROOT,
            workspaceHandle: 'workspace-handle-1',
            workspaceRevision: 5,
          })),
          updateWorkspaceStepConfiguration,
        },
      })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'preFloorplan',
    })
    const controlListener = watchDirectory.mock.calls[0]?.[1]

    controlListener?.('control-save-13.json')

    await vi.waitFor(() => {
      expect(renameFile).toHaveBeenCalledWith(
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-13.json.tmp'),
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-13.json'),
      )
    })
    expect(layoutEditRuntime.updateWorkspaceStepConfiguration).toHaveBeenCalledWith({
      commandId: `${EDIT_BRIDGE_ID}:13:macro-params`,
      commitStepOutput: true,
      expectedWorkspaceRevision: 4,
      parameters: {
        'macro.placements': [{ instance: 'u_sram01', orientation: 'R0', x: 10, y: 20.5 }],
      },
      stepId: 'macroPlacement',
      workspaceHandle: 'workspace-handle-1',
    })
    expect(execFile.mock.invocationCallOrder.at(-1)).toBeLessThan(
      updateWorkspaceStepConfiguration.mock.invocationCallOrder[0]!,
    )
    const progressPhases = writeTextFile.mock.calls
      .filter(
        ([path]) =>
          path === join(EDIT_SESSION_RESULT_DIR, 'control-progress-save-13.json.tmp'),
      )
      .map(([, content]) => content)
    expect(
      progressPhases.some((text) => text.includes('recording_macro_placements')),
    ).toBe(true)
    const saveResultText = writeTextFile.mock.calls.find(
      ([path]) =>
        path === join(EDIT_SESSION_RESULT_DIR, 'control-result-save-13.json.tmp'),
    )?.[1]
    expect(saveResultText).toContain(
      'macro_location.tcl exported and macro.placements recorded (1 macros)',
    )
    expect(onWorkspaceRevisionChanged).toHaveBeenCalledTimes(1)
    expect(onWorkspaceRevisionChanged).toHaveBeenCalledWith({
      projectPath: PROJECT_ROOT,
      workspaceHandle: 'workspace-handle-1',
      workspaceRevision: 5,
    })
    expect(
      'workspaceSession' in layoutEditRuntime
        ? layoutEditRuntime.workspaceSession
        : undefined,
    ).toHaveBeenCalledWith('workspace-handle-1')
  })

  it('keeps the save successful when the macro.placements writeback fails', async () => {
    const devBinaries = devChipViewerPaths()
    const geometryMasters = join(GEOMETRY_EPOCH_DIR, 'geometry.masters.txt')
    const macroLocationPath = join(PROJECT_ROOT, 'config', 'macro_location.tcl')
    const commandPath = join(EDIT_SESSION_COMMAND_DIR, 'control-save-14.json')
    const { renameFile, service, watchDirectory, writeTextFile } = createService({
      execFile: vi.fn(async () => ({ stderr: '', stdout: '' })),
      existingPaths: [
        devBinaries.cargoManifest,
        devBinaries.viewer,
        ...DEFAULT_MANIFEST_FILE_PATHS,
        DB_PATH,
        GDS_PATH,
      ],
      files: {
        [GEOMETRY_MANIFEST]: geometryManifest({
          masters: 'epochs/1/geometry.masters.txt',
        }),
        [geometryMasters]:
          'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n' +
          'SRAM_64x32\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\t120\t0',
        [DEF_PATH]: 'COMPONENTS 1 ; - u_sram01 SRAM_64x32 ;\nEND COMPONENTS\n',
        [macroLocationPath]: 'placeInstance u_sram01 1 2 R90\n',
        [commandPath]: JSON.stringify({ action: 'save', command_id: 14 }),
      },
      layoutEditRuntime: {
        layoutEditApply: vi.fn(),
        layoutEditBegin: vi.fn(async () => ({
          dirty: false,
          editSessionId: EDIT_SESSION_ID,
          geometryManifestPath: GEOMETRY_MANIFEST,
          geometryRevision: 0,
          revision: 0,
          sourceFingerprint: 'source-1',
        })),
        layoutEditDiscard: vi.fn(),
        layoutEditSave: vi.fn(async () => ({
          artifacts: {
            dbPath: DB_PATH,
            defPath: DEF_PATH,
            gdsPath: GDS_PATH,
            geometryManifestPath: GEOMETRY_MANIFEST,
          },
          dirty: false,
          editSessionId: EDIT_SESSION_ID,
          geometryRevision: 1,
          macroLocationPath,
          revision: 1,
          saved: true,
          workspaceRevision: 4,
        })),
        openWorkspace: vi.fn(async () => ({
          directory: PROJECT_ROOT,
          workspaceHandle: 'workspace-handle-1',
          workspaceRevision: 1,
        })),
        updateWorkspaceStepConfiguration: vi.fn(async () => {
          throw new Error('revision_conflict')
        }),
      },
    })

    await service.open({
      mode: 'edit',
      projectPath: PROJECT_ROOT,
      step: 'preFloorplan',
    })
    const controlListener = watchDirectory.mock.calls[0]?.[1]

    controlListener?.('control-save-14.json')

    await vi.waitFor(() => {
      expect(renameFile).toHaveBeenCalledWith(
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-14.json.tmp'),
        join(EDIT_SESSION_RESULT_DIR, 'control-result-save-14.json'),
      )
    })
    const saveResultText = writeTextFile.mock.calls.find(
      ([path]) =>
        path === join(EDIT_SESSION_RESULT_DIR, 'control-result-save-14.json.tmp'),
    )?.[1]
    expect(saveResultText).toContain('"accepted": true')
    expect(saveResultText).toContain(
      'WARNING: macro.placements writeback failed: revision_conflict',
    )
  })
})

async function openVisualTestViewer() {
  const projectPath = await mkdtemp(join(tmpdir(), 'ecos-visual-ipc-'))
  const devPaths = devChipViewerPaths()
  const stepDir = join(projectPath, 'Floorplan_ecc')
  const geometryDir = join(stepDir, 'output', 'geometry')
  const manifest = join(geometryDir, 'geometry.manifest')
  await mkdir(geometryDir, { recursive: true })
  const fixture = createService({
    ensureDirectory: async (path) => {
      await mkdir(path, { recursive: true })
    },
    existingPaths: [
      devPaths.cargoManifest,
      devPaths.viewer,
      ...DEFAULT_MANIFEST_FILE_PATHS.map((path) =>
        path.replace(GEOMETRY_DIR, geometryDir),
      ),
    ],
    files: { [manifest]: geometryManifest() },
    realPath: realpath,
    renameFile: rename,
    stepInfoResult: {
      id: 'layout',
      info: { geometryManifest: manifest },
      message: [],
      missing: [],
      response: 'available',
      step: STEP_NAME,
    },
    viewerLogDirectory: join(projectPath, 'logs'),
    writeTextFile: (path, content) => writeFile(path, content),
  })
  onTestFinished(async () => {
    await fixture.service.dispose()
    await rm(projectPath, { recursive: true, force: true })
  })
  const target = { projectPath, step: STEP_NAME }
  const opened = await fixture.service.open(target)
  expect(opened.ipcSessionId).toEqual(expect.any(String))
  const sessionDir = join(stepDir, '.chip-viewer', 'visual-ipc', opened.ipcSessionId!)
  const commandDir = join(sessionDir, 'commands')
  const resultDir = join(sessionDir, 'results')
  const captureDir = join(stepDir, '.chip-viewer', 'captures', opened.ipcSessionId!)
  expect(opened.captureDirectory).toBe(captureDir)
  expect(vi.mocked(fixture.spawnProcess).mock.calls[0]?.[1]?.slice(-10, -4)).toEqual([
    '--ipc-command-dir',
    commandDir,
    '--ipc-result-dir',
    resultDir,
    '--capture-dir',
    captureDir,
  ])

  async function takeCommand() {
    return vi.waitFor(async () => {
      const [name] = (await readdir(commandDir)).filter((entry) =>
        /^cmd-.*\.json$/.test(entry),
      )
      expect(name).toBeDefined()
      const path = join(commandDir, name!)
      const packet = JSON.parse(await readFile(path, 'utf8'))
      expect(name).toBe(`cmd-${packet.id}.json`)
      expect(fixture.renameFile).toHaveBeenCalledWith(`${path}.tmp`, path)
      await rm(path)
      return packet
    })
  }

  async function reply(id: string, response: object) {
    const path = join(resultDir, `res-${id}.json`)
    await writeFile(`${path}.tmp`, JSON.stringify({ id, ...response }))
    await rename(`${path}.tmp`, path)
    return path
  }

  return { ...fixture, target, takeCommand, reply, captureDir }
}

describe('Chip Viewer visual IPC', () => {
  it('publishes an overlay command atomically and decodes peak data through polling', async () => {
    const { service, target, takeCommand, reply } = await openVisualTestViewer()
    await expect(
      service.setOverlay({ ...target, mode: 'edit', kind: 'rudy' }),
    ).rejects.toMatchObject({ code: 'VIEWER_NOT_OPEN' })
    const command = service.setOverlay({
      ...target,
      kind: 'congestion',
      layer: 'M2',
      focusPeak: true,
    })
    const packet = await takeCommand()
    expect(packet.command).toEqual({
      cmd: 'set_overlay',
      kind: 'congestion',
      layer: 'M2',
      focus_peak: true,
    })
    const resultPath = await reply(packet.id, {
      ok: true,
      data: {
        active: true,
        kind: 'congestion',
        label: 'M2',
        peak_cell: [2, 5],
        peak_value: 0.91,
        peak_bbox: [10, 20, 30, 40],
      },
    })
    await expect(command).resolves.toEqual({
      active: true,
      kind: 'congestion',
      label: 'M2',
      peakCell: [2, 5],
      peakValue: 0.91,
      peakBbox: [10, 20, 30, 40],
    })
    await expect(access(resultPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['lvs', 'clock_tree'] as const)(
    'returns graceful focus failures for %s',
    async (kind) => {
      const { service, target, takeCommand, reply, watchDirectory } =
        await openVisualTestViewer()
      const result = service.visualFocusTarget({
        ...target,
        kind,
        target: 'group-1',
        zoomPadding: 0.2,
      })
      const { command, id } = await takeCommand()
      expect(command).toEqual({
        cmd: 'focus_target',
        kind,
        target: 'group-1',
        zoom_padding: 0.2,
      })
      const resultPath = await reply(id, {
        ok: true,
        data: {
          focused: false,
          kind,
          target: 'group-1',
          reason: 'unavailable',
          group_count: 0,
        },
      })
      watchDirectory.mock.calls.at(-1)?.[1](basename(resultPath))
      await expect(result).resolves.toEqual({
        focused: false,
        kind,
        target: 'group-1',
        reason: 'unavailable',
        groupCount: 0,
      })
      expect(watchDirectory.mock.results.at(-1)?.value.close).toHaveBeenCalledOnce()
    },
  )

  it('rejects unsafe capture requests before writing a command and returns valid PNG metadata', async () => {
    const { service, target, takeCommand, reply, captureDir, writeTextFile } =
      await openVisualTestViewer()
    const outputPath = join(captureDir, 'viewport.PNG')
    await writeFile(join(captureDir, 'existing.png'), '')
    await symlink(join(captureDir, 'existing.png'), join(captureDir, 'symlink.png'))
    await mkdir(join(captureDir, 'directory.png'))
    for (const badPath of [
      '',
      'bad\0.png',
      'capture.jpeg',
      '../escape.png',
      'nested/../capture.png',
      join(target.projectPath, 'outside.png'),
      'symlink.png',
      'directory.png',
    ]) {
      await expect(
        service.captureViewport({ ...target, outputPath: badPath }),
      ).rejects.toThrow(/Chip Viewer capture/)
    }
    for (const dimension of [NaN, Infinity, 63, 8193, 64.5]) {
      await expect(
        service.captureViewport({ ...target, outputPath, width: dimension }),
      ).rejects.toThrow(/capture dimensions/)
      await expect(
        service.captureViewport({ ...target, outputPath, height: dimension }),
      ).rejects.toThrow(/capture dimensions/)
    }
    expect(writeTextFile).not.toHaveBeenCalled()
    const result = service.captureViewport({
      ...target,
      outputPath: basename(outputPath),
      width: 640,
      height: 480,
      canvasOnly: true,
    })
    const { command, id } = await takeCommand()
    expect(command).toEqual({
      cmd: 'capture_viewport',
      output_path: outputPath,
      width: 640,
      height: 480,
      canvas_only: true,
    })
    const capture = { path: outputPath, width: 640, height: 480 }
    await reply(id, { ok: true, data: capture })
    await expect(result).resolves.toEqual(capture)
  })

  it('propagates native errors, then rejects pending commands when the viewer exits', async () => {
    const { service, target, takeCommand, reply, spawnedProcess } =
      await openVisualTestViewer()
    const first = service.setOverlay({ ...target, kind: 'power' })
    await Promise.all([
      expect(first).rejects.toMatchObject({
        code: 'NO_DATA',
        message: 'No power map is available.',
      }),
      takeCommand().then(({ id }) =>
        reply(id, {
          ok: false,
          error: { code: 'NO_DATA', message: 'No power map is available.' },
        }),
      ),
    ])

    const pending = service.setOverlay({ ...target, kind: 'density' })
    await Promise.all([
      expect(pending).rejects.toMatchObject({ code: 'VIEWER_EXITED' }),
      takeCommand().then(() => spawnedProcess.emit('exit', 0, null)),
    ])
    await expect(service.setOverlay({ ...target, kind: 'none' })).rejects.toMatchObject({
      code: 'VIEWER_NOT_OPEN',
    })
  })
})
