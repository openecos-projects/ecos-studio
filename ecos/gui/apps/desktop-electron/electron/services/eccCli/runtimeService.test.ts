import type {
  EccWorkspaceCreateRequest,
  EccWorkspaceUpdateRequest,
} from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import {
  assertEccCliPlatformSupported,
  workspaceDefViewArgs,
  workspaceParameterValue,
  workspaceRefreshArgs,
  operationFlowMatches,
  registeredRunMatches,
  declaredWorkspaceForDirectory,
  EccCliRuntimeService,
} from './runtimeService'
import {
  projectInitArgs,
  projectManifestCreateArgs,
  projectSettingsArgs,
  rtlImportArgs,
  workspaceCreateCommands,
  workspaceCreateRtlImport,
} from './workspaceCreation'
import { EccCliProcess } from './cliProcess'
import { readProjectManifest } from './persistedState'

const temporaryDirectories: string[] = []

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  vi.restoreAllMocks()
})

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  )
})

describe('ECC CLI platform gate', () => {
  it('allows the Linux platform', () => {
    expect(() => assertEccCliPlatformSupported('linux')).not.toThrow()
  })

  it.each(['darwin', 'win32', 'freebsd'] as const)(
    'throws a coded error on unsupported platform %s before any CLI operation',
    async (platform) => {
      expect(() => assertEccCliPlatformSupported(platform)).toThrow(
        expect.objectContaining({ code: 'ECC_CLI_PLATFORM_UNSUPPORTED' }),
      )

      const resolveLaunch = vi.fn()
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      const service = new EccCliRuntimeService({ resolveLaunch })
      await expect(service.loadProjectManifest('/projects/demo')).rejects.toMatchObject({
        code: 'ECC_CLI_PLATFORM_UNSUPPORTED',
      })
      expect(resolveLaunch).not.toHaveBeenCalled()
    },
  )
})

describe('project manifest reads', () => {
  it('reads an existing Project index without launching ECC or reconciling hidden Workspaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-read-only-index-'))
    temporaryDirectories.push(root)
    await mkdir(join(root, 'hidden', 'home'), { recursive: true })
    await writeFile(join(root, 'hidden', 'home', 'flow.json'), '{not-readable')
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project',
        name: 'demo',
        design_name: 'gcd',
        root_path: root,
        base_design: {},
        objectives: {},
        workspaces: [
          { workspace_id: 'hidden', workspace_path: 'hidden', status: 'running' },
        ],
      }),
    )
    const run = vi.spyOn(EccCliProcess.prototype, 'run')
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    await expect(service.readProjectManifest(root)).resolves.toMatchObject({
      project_id: 'project',
      workspaces: [{ workspace_id: 'hidden', status: 'running' }],
    })
    expect(run).not.toHaveBeenCalled()
  })
})

function request(
  overrides: Partial<EccWorkspaceCreateRequest> = {},
): EccWorkspaceCreateRequest {
  return {
    commandId: 'command-1',
    projectMode: 'create',
    projectName: 'Demo Project',
    projectRoot: '/projects/demo',
    targetDirectory: '/projects/demo/runs/ws_1',
    workspaceBindings: {
      inputs: {
        def: '/inputs/design.def',
        netlist: '/inputs/design.vg',
        rtl: '/inputs/design.v',
        sdc: '/inputs/design.sdc',
      },
      pdk: { root: '/pdks/ics55' },
    },
    workspaceSpec: {
      design: {
        clockPort: 'clk',
        name: 'gcd',
        topModule: 'gcd_top',
      },
      flow: { flowId: 'rtl2gds', fromStepId: 'synthesis', throughStepId: 'routing' },
      inputs: [
        { inputId: 'rtl', role: 'rtl' },
        { inputId: 'netlist', role: 'netlist' },
        { inputId: 'def', role: 'def' },
        { inputId: 'sdc', role: 'sdc' },
      ],
      parameters: { 'design.frequency_mhz': 500, 'place.density': 0.63 },
      pdk: { familyId: 'ics55' },
    },
    ...overrides,
  }
}

describe('ECC CLI workspace command planning', () => {
  it.each([true, false])(
    'sets execution mode %s on workspace lifecycle commands only',
    (mode) => {
      const input = request()
      input.workspaceSpec.flow = {
        ...(input.workspaceSpec.flow as object),
        stepSubprocess: mode,
      }
      const flag = mode ? '--step-subprocess' : '--no-step-subprocess'
      const fresh = workspaceCreateCommands(input, '/projects/demo')
      expect(fresh[1]).toContain(flag)
      expect(fresh[0]).not.toContain(flag)
      expect(projectSettingsArgs(input)).not.toContain(
        `execution.step_subprocess=${mode}`,
      )
      input.deriveFrom = { workspaceId: 'source' }
      expect(workspaceCreateCommands(input, '/projects/demo')[0]).toContain(flag)
      expect(
        workspaceRefreshArgs({
          commandId: 'refresh',
          projectRoot: '/projects/demo',
          workspaceId: 'ws_1',
          stepSubprocess: mode,
        }),
      ).toContain(flag)
    },
  )

  it.each(['false', 0, null])(
    'rejects invalid execution mode %s before planning mutations',
    (mode) => {
      const input = request()
      input.workspaceSpec.flow = {
        ...(input.workspaceSpec.flow as object),
        stepSubprocess: mode,
      }
      expect(() => workspaceCreateCommands(input, '/projects/demo')).toThrow(
        'must be a boolean',
      )
    },
  )

  it('sets Replay through ECC CLI for fresh and derived workspaces without changing flow selection', () => {
    const input = request()
    const flow = structuredClone(input.workspaceSpec.flow)
    input.workspaceSpec.parameters = { 'replay.enabled': true }
    expect(workspaceCreateCommands(input, '/projects/demo')[1]).toContain(
      'replay.enabled=true',
    )
    input.deriveFrom = { sourceStep: 'placement', workspaceId: 'ws_source' }
    expect(workspaceCreateCommands(input, '/projects/demo')[1]).toEqual([
      'param',
      'apply',
      '--project',
      '/projects/demo',
      '--workspace',
      'ws_1',
      '--no-wait',
      '--set',
      'replay.enabled=true',
    ])
    expect(input.workspaceSpec.flow).toEqual(flow)
  })
  it('persists the selected STA limit through CLI for fresh and derived workspaces', () => {
    const input = request()
    input.workspaceSpec.parameters = { 'sta.max_parallel_corners': 3 }
    expect(workspaceCreateCommands(input, '/projects/demo')[1]).toContain(
      'sta.max_parallel_corners=3',
    )
    input.deriveFrom = { sourceStep: 'placement', workspaceId: 'ws_source' }
    expect(workspaceCreateCommands(input, '/projects/demo')[1]).toEqual([
      'param',
      'apply',
      '--project',
      '/projects/demo',
      '--workspace',
      'ws_1',
      '--no-wait',
      '--set',
      'sta.max_parallel_corners=3',
    ])
  })

  it('forwards manual macro placement through CLI for fresh and derived workspaces', () => {
    const input = request()
    input.workspaceSpec.parameters = { 'macro.manual_placement': true }

    const freshCommand = workspaceCreateCommands(input, '/projects/demo')[1]!
    expect(freshCommand[freshCommand.indexOf('--set') + 1]).toBe(
      'macro.manual_placement=true',
    )

    input.deriveFrom = { sourceStep: 'macroPlacement', workspaceId: 'ws_source' }
    const derivedCommand = workspaceCreateCommands(input, '/projects/demo')[1]!
    expect(derivedCommand[derivedCommand.indexOf('--set') + 1]).toBe(
      'macro.manual_placement=true',
    )
  })

  it('initializes an MPC Project before its Project and Workspace transactions', () => {
    const input = request({
      eccPdkConfig: {
        externalPaths: ['/macros'],
        overrides: { lefs: ['/macros/sram.lef'] },
      },
      projectMpc: {
        designIndex: 2,
        displayName: 'Frame',
        resourceId: 'mpc:frame',
        root: '/resources/mpc/frame/2.0.0',
        version: '2.0.0',
      },
    })

    expect(projectInitArgs(input, '/projects/demo')).toEqual([
      'init',
      '/projects/demo',
      '--project-name',
      'Demo Project',
      '--design-name',
      'gcd',
      '--mpc-resource-id',
      'mpc:frame',
      '--mpc-display-name',
      'Frame',
      '--mpc-version',
      '2.0.0',
      '--mpc-root',
      '/resources/mpc/frame/2.0.0',
      '--mpc-design-index',
      '2',
    ])
    const commands = workspaceCreateCommands(input, '/projects/demo')
    expect(commands.map((value) => value.slice(0, 2))).toEqual([
      ['project', 'apply'],
      ['workspace', 'create'],
    ])
    expect(commands[0]).toEqual(
      expect.arrayContaining([
        'pdk.external_paths=["/macros"]',
        'pdk.overrides.lefs=["/macros/sram.lef"]',
      ]),
    )
    expect(commands[0]).not.toContainEqual(expect.stringMatching(/^design\.rtl=/))
    expect(commands[1]).toEqual(
      expect.arrayContaining([
        '--from',
        'synthesis',
        '--to',
        'routing',
        '--set',
        'place.density=0.63',
      ]),
    )
  })

  it('uses an existing Project without another init', () => {
    const input = request({ projectMode: 'select' })
    expect(projectInitArgs(input, '/projects/demo')).toBeNull()
    expect(workspaceCreateCommands(input, '/projects/demo')).toHaveLength(2)
  })

  it('derives without applying Project settings or creating a blank Workspace', () => {
    const input = request({
      deriveFrom: { sourceStep: 'placement', workspaceId: 'ws_source' },
      projectMode: 'select',
    })
    input.workspaceSpec.flow = {
      flowId: 'rtl2gds',
      fromStepId: 'diff_sizing',
      throughStepId: 'Harden',
    }
    expect(workspaceCreateCommands(input, '/projects/demo')).toEqual([
      [
        'workspace',
        'fork',
        '--project',
        '/projects/demo',
        '--from',
        'diff_sizing',
        '--to',
        'Harden',
        '--command-id',
        'command-1',
        '--no-wait',
        '--',
        'ws_source',
        'ws_1',
      ],
      [
        'param',
        'apply',
        '--project',
        '/projects/demo',
        '--workspace',
        'ws_1',
        '--no-wait',
        '--set',
        'design.frequency_mhz=500',
        '--set',
        'place.density=0.63',
      ],
    ])
  })

  it('requires a continuation step before deriving and preserves inherited parameters for an empty patch', () => {
    const input = request({
      deriveFrom: { sourceStep: 'placement', workspaceId: 'ws_source' },
    })
    input.workspaceSpec.parameters = {}
    expect(workspaceCreateCommands(input, '/projects/demo')).toHaveLength(1)
    input.workspaceSpec.flow = { flowId: 'rtl2gds', fromStepId: 'place' }
    expect(() => workspaceCreateCommands(input, '/projects/demo')).toThrow(
      'requires a continuation step and endpoint',
    )
    input.workspaceSpec.flow = { flowId: 'rtl2gds' }
    expect(() => workspaceCreateCommands(input, '/projects/demo')).toThrow(
      'requires a continuation step',
    )
  })

  it('maps all supported Project fields into one apply command', () => {
    expect(projectSettingsArgs(request())).toEqual([
      '--set',
      'design.name=gcd',
      '--set',
      'design.top=gcd_top',
      '--set',
      'design.clock_port=clk',
      '--set',
      'design.frequency_mhz=500',
      '--set',
      'design.netlist=/inputs/design.vg',
      '--set',
      'design.def=/inputs/design.def',
      '--set',
      'design.sdc=/inputs/design.sdc',
      '--set',
      'pdk.name=ics55',
      '--set',
      'pdk.root=/pdks/ics55',
      '--set',
      'flow.preset=rtl2gds',
    ])
  })

  it('maps a managed refresh to the public revision-checked CLI command', () => {
    expect(
      workspaceRefreshArgs({
        commandId: 'refresh-1',
        expectedWorkspaceRevision: 4,
        force: true,
        keepBackup: true,
        projectRoot: '/projects/demo',
        workspaceId: 'ws_1',
      }),
    ).toEqual([
      'workspace',
      'refresh',
      'ws_1',
      '--project',
      '/projects/demo',
      '--expected-revision',
      '4',
      '--command-id',
      'refresh-1',
      '--no-wait',
      '--force',
      '--keep-backup',
    ])
  })

  it('maps DEF View to the Workspace-scoped CLI command', () => {
    expect(
      workspaceDefViewArgs({
        defPath: '/inputs/gcd.def.gz',
        projectRoot: '/projects/demo',
        workspaceId: 'ws_1',
      }),
    ).toEqual([
      'defview',
      '--project',
      '/projects/demo',
      '--workspace',
      'ws_1',
      '--def',
      '/inputs/gcd.def.gz',
      '--plain',
    ])
  })

  it('maps Project Management MPC creation to the public init options', () => {
    expect(
      projectManifestCreateArgs('/projects/demo', {
        designName: 'gcd',
        mpc: {
          design: { index: 1 },
          display_name: 'Frame',
          installed_version: '2.0.0',
          path: '/resources/frame/2.0.0',
          resource_id: 'mpc:frame',
        },
        name: 'Demo',
        type: 'create',
      }),
    ).toEqual([
      'init',
      '/projects/demo',
      '--project-name',
      'Demo',
      '--design-name',
      'gcd',
      '--mpc-resource-id',
      'mpc:frame',
      '--mpc-display-name',
      'Frame',
      '--mpc-version',
      '2.0.0',
      '--mpc-root',
      '/resources/frame/2.0.0',
      '--mpc-design-index',
      '1',
    ])
  })
})

describe('ECC CLI RTL import planning', () => {
  const mockCliRun = (commands: string[][]) =>
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] !== 'version') commands.push([...args])
      if (args[0] === 'version') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            schema_version: 2,
            runtime: 'ECC CLI',
            cli_contract: 1,
          }),
        }
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })

  it('builds the import argv for exclusive filelist or verilog selections', () => {
    expect(rtlImportArgs('/projects/demo', { filelist: '/inputs/files.f' })).toEqual([
      'rtl',
      'import',
      '--project',
      '/projects/demo',
      '--filelist',
      '/inputs/files.f',
      '--plain',
    ])
    expect(
      rtlImportArgs('/projects/demo', { verilog: ['/inputs/a.v', '/inputs/b.v'] }),
    ).toEqual([
      'rtl',
      'import',
      '--project',
      '/projects/demo',
      '--verilog',
      '/inputs/a.v',
      '--verilog',
      '/inputs/b.v',
      '--plain',
    ])
    expect(rtlImportArgs('/projects/demo', {})).toBeNull()
    expect(
      rtlImportArgs('/projects/demo', { filelist: '/inputs/files.f', verilog: [] }),
    ).toEqual([
      'rtl',
      'import',
      '--project',
      '/projects/demo',
      '--filelist',
      '/inputs/files.f',
      '--plain',
    ])
    expect(() =>
      rtlImportArgs('/projects/demo', {
        filelist: '/inputs/files.f',
        verilog: ['/inputs/a.v'],
      }),
    ).toThrow('not several')
  })

  it('imports an ECC-FE handoff through --from-fe', () => {
    expect(
      rtlImportArgs('/projects/demo', { feHandoff: '/inputs/handoff.json' }),
    ).toEqual([
      'rtl',
      'import',
      '--project',
      '/projects/demo',
      '--from-fe',
      '/inputs/handoff.json',
      '--plain',
    ])
    expect(() =>
      rtlImportArgs('/projects/demo', {
        feHandoff: '/inputs/handoff.json',
        filelist: '/inputs/files.f',
      }),
    ).toThrow('not several')
  })

  it('imports pending RTL and runs regular create commands after init', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-rtl-import-'))
    temporaryDirectories.push(root)
    await writeFile(join(root, 'project.json'), '{"schema_version":1}')
    const commands: string[][] = []
    mockCliRun(commands)
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await service.createWorkspace(
      request({ projectRoot: root, targetDirectory: join(root, 'ws_1') }),
    )

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['init', root],
      ['rtl', 'import'],
      ['project', 'apply'],
      ['workspace', 'create'],
    ])
    expect(commands[1]).toContain('/inputs/design.v')
    expect(commands[2]).not.toContainEqual(expect.stringMatching(/^design\.rtl=/))
  })

  it('skips the import when the project design RTL is reused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-rtl-reuse-'))
    temporaryDirectories.push(root)
    await writeFile(join(root, 'project.json'), '{"schema_version":1}')
    const commands: string[][] = []
    mockCliRun(commands)
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    const input = request({
      projectRoot: root,
      targetDirectory: join(root, 'ws_1'),
    })
    const inputs = (input.workspaceSpec.inputs as Array<Record<string, unknown>>) ?? []
    input.workspaceSpec.inputs = inputs.filter((value) => value.role !== 'rtl')
    delete (input.workspaceBindings.inputs as Record<string, unknown>).rtl
    await service.createWorkspace(input)

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['init', root],
      ['project', 'apply'],
      ['workspace', 'create'],
    ])
  })

  it('never imports for derived workspaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-rtl-derive-'))
    temporaryDirectories.push(root)
    await writeFile(join(root, 'project.json'), '{"schema_version":1}')
    const commands: string[][] = []
    mockCliRun(commands)
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'runs', 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await service.createWorkspace(
      request({
        deriveFrom: { sourceStep: 'placement', workspaceId: 'ws_source' },
        projectMode: 'select',
        projectRoot: root,
        targetDirectory: join(root, 'runs', 'ws_1'),
      }),
    )

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['workspace', 'fork'],
      ['param', 'apply'],
    ])
  })

  it('imports RTL after init for a standalone Project creation mutation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-rtl-mutate-'))
    temporaryDirectories.push(root)
    const commands: string[][] = []
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] !== 'version') commands.push([...args])
      if (args[0] === 'version') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            schema_version: 2,
            runtime: 'ECC CLI',
            cli_contract: 1,
          }),
        }
      }
      if (args[0] === 'init') {
        await writeFile(
          join(root, 'project.json'),
          JSON.stringify({
            schema_version: 1,
            project_id: 'proj_demo_ab12cd34ef56',
            name: 'Demo',
            design_name: 'gcd',
            root_path: root,
            base_design: {},
            objectives: {},
            workspaces: [],
          }),
        )
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    await service.mutateProjectManifest(root, {
      type: 'create',
      name: 'Demo',
      designName: 'gcd',
      rtlImport: { verilog: ['/inputs/design.v'] },
    })

    expect(commands).toEqual([
      ['init', root, '--project-name', 'Demo', '--design-name', 'gcd'],
      ['rtl', 'import', '--project', root, '--verilog', '/inputs/design.v', '--plain'],
    ])
  })
})

describe('ECC CLI Workspace configuration boundary', () => {
  function serviceWithSession() {
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: '/projects/demo/ws_1',
      handle: 'handle-1',
      projectRoot: '/projects/demo',
      workspaceId: 'ws_1',
      workspaceRevision: 4,
    })
    return service
  }

  it('rejects Project fields instead of silently dropping them', async () => {
    const service = serviceWithSession()

    await expect(
      service.updateWorkspaceConfiguration({
        commandId: 'config-1',
        configuration: {
          design: { topModule: 'new_top' },
          parameters: {},
          pdk: {},
        },
        expectedWorkspaceRevision: 4,
        workspaceHandle: 'handle-1',
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_CONFIGURATION_SCOPE' })
  })

  it('returns the current revision without starting an empty param transaction', async () => {
    const run = vi.spyOn(EccCliProcess.prototype, 'run')
    const service = serviceWithSession()

    await expect(
      service.updateWorkspaceConfiguration({
        commandId: 'config-1',
        configuration: { design: {}, parameters: {}, pdk: {} },
        expectedWorkspaceRevision: 4,
        workspaceHandle: 'handle-1',
      }),
    ).resolves.toMatchObject({ workspaceId: 'ws_1', workspaceRevision: 4 })
    expect(run).not.toHaveBeenCalled()
  })

  it('forwards committed step output semantics to param apply', async () => {
    const service = serviceWithSession()
    const runWorkspaceMutation = vi
      .spyOn(service as any, 'runWorkspaceMutation')
      .mockResolvedValue(undefined)

    await service.updateWorkspaceStepConfiguration({
      commandId: 'macro-save-1',
      commitStepOutput: true,
      expectedWorkspaceRevision: 4,
      parameters: { 'macro.placements': [] },
      stepId: 'macroPlacement',
      workspaceHandle: 'handle-1',
    })

    expect(runWorkspaceMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        '--step',
        'macroPlacement',
        '--commit-step-output',
        '--set',
        'macro.placements=[]',
      ]),
    )
  })

  it('commits published macro placement output during viewer Tcl import', async () => {
    const service = serviceWithSession()
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    vi.spyOn(service as any, 'refreshSessionRevision').mockResolvedValue(undefined)

    await service.importMacroPlacements({
      commandId: 'viewer-save-1',
      expectedWorkspaceRevision: 4,
      tcl: 'placeInstance u_ram0 10 20 R0\n',
      workspaceHandle: 'handle-1',
    })

    expect(run).toHaveBeenCalledWith(
      [
        'macro',
        'import',
        '-',
        '--project',
        '/projects/demo',
        '--workspace',
        'ws_1',
        '--expected-revision',
        '4',
        '--command-id',
        'viewer-save-1',
        '--no-wait',
        '--commit-step-output',
      ],
      {
        cwd: '/projects/demo',
        stdin: 'placeInstance u_ram0 10 20 R0\n',
      },
    )
  })
})

describe('ECC CLI DEF View', () => {
  it('reuses the open Workspace and returns its geometry manifest', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-defview-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    const defPath = join(projectRoot, 'selected.def.gz')
    const geometryManifestPath = join(
      workspaceDirectory,
      'defview',
      'output',
      'geometry',
      'geometry.manifest',
    )
    await writeFile(defPath, 'VERSION 5.8 ;\n')
    const commands: string[][] = []
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      commands.push([...args])
      await mkdir(join(workspaceDirectory, 'defview', 'output', 'geometry'), {
        recursive: true,
      })
      await writeFile(geometryManifestPath, 'schema_version=1\n')
      return { exitCode: 0, stderr: '', stdout: '' }
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: workspaceDirectory,
      handle: 'handle-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 4,
    })

    await expect(
      service.defView({ defPath, workspaceHandle: 'handle-1' }),
    ).resolves.toEqual({
      defPath,
      directory: join(workspaceDirectory, 'defview'),
      geometryManifestPath,
      workspaceHandle: 'handle-1',
    })
    expect(commands).toEqual([
      workspaceDefViewArgs({ defPath, projectRoot, workspaceId: 'ws_1' }),
    ])
  })

  it('rejects non-DEF inputs before invoking the CLI', async () => {
    const run = vi.spyOn(EccCliProcess.prototype, 'run')
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: '/projects/demo/ws_1',
      handle: 'handle-1',
      projectRoot: '/projects/demo',
      workspaceId: 'ws_1',
      workspaceRevision: 4,
    })

    await expect(
      service.defView({ defPath: '/inputs/design.txt', workspaceHandle: 'handle-1' }),
    ).rejects.toThrow('DEF View requires a .def or .def.gz input.')
    expect(run).not.toHaveBeenCalled()
  })

  it('rejects a concurrent DEF View in the same Workspace', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-defview-concurrent-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    const defPath = join(projectRoot, 'selected.def.gz')
    const geometryManifestPath = join(
      workspaceDirectory,
      'defview',
      'output',
      'geometry',
      'geometry.manifest',
    )
    await writeFile(defPath, 'VERSION 5.8 ;\n')
    let releaseFirst!: () => void
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let firstRunStarted!: () => void
    const firstRunStartedPromise = new Promise<void>((resolve) => {
      firstRunStarted = resolve
    })
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockImplementationOnce(async () => {
        firstRunStarted()
        await firstRunGate
        await mkdir(join(workspaceDirectory, 'defview', 'output', 'geometry'), {
          recursive: true,
        })
        await writeFile(geometryManifestPath, 'schema_version=1\n')
        return { exitCode: 0, stderr: '', stdout: '' }
      })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: workspaceDirectory,
      handle: 'handle-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 4,
    })

    const first = service.defView({ defPath, workspaceHandle: 'handle-1' })
    await firstRunStartedPromise
    await expect(
      service.defView({ defPath, workspaceHandle: 'handle-1' }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_BUSY' })
    expect(run).toHaveBeenCalledTimes(1)

    await expect(
      service.closeWorkspace({ workspaceHandle: 'handle-1' }),
    ).resolves.toEqual({
      ok: true,
      retained: true,
    })
    releaseFirst()
    await expect(first).resolves.toMatchObject({ geometryManifestPath })
    await expect(service.workspaceSession('handle-1')).rejects.toThrow(
      'Workspace Session is not open',
    )
  })
})

describe('ECC CLI Workspace update transaction', () => {
  function serviceWithSession() {
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: '/projects/demo/ws_1',
      handle: 'handle-1',
      projectRoot: '/projects/demo',
      workspaceId: 'ws_1',
      workspaceRevision: 4,
    })
    return service
  }

  const contract = {
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify({
      schema_version: 2,
      runtime: 'ECC CLI',
      cli_contract: 1,
      workspace_execution_config: 1,
    }),
  }

  it('persists Wizard project settings, refreshes with a backup, and applies parameters', async () => {
    const input = request()
    const commands: string[][] = []
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'version') return contract
      commands.push([...args])
      return { exitCode: 0, stderr: '', stdout: '' }
    })
    const readSnapshot = vi.spyOn(
      await import('./engineeringSnapshotReader'),
      'readPersistedEngineeringSnapshot',
    )
    readSnapshot
      .mockResolvedValueOnce({
        workspaceBindings: input.workspaceBindings,
        workspaceRevision: 4,
        workspaceSpec: input.workspaceSpec,
      } as never)
      .mockResolvedValueOnce({ workspaceRevision: 5 } as never)
      .mockResolvedValueOnce({ workspaceRevision: 6 } as never)
    const update: EccWorkspaceUpdateRequest = {
      commandId: 'update-1',
      eccPdkConfig: {
        externalPaths: ['/macros/sram'],
        overrides: { lefs: ['/macros/sram/sram.lef'] },
      },
      expectedWorkspaceRevision: 4,
      retainBackup: true,
      workspaceBindings: input.workspaceBindings,
      workspaceHandle: 'handle-1',
      workspaceSpec: input.workspaceSpec,
    }

    await expect(serviceWithSession().updateWorkspace(update)).resolves.toMatchObject({
      directory: '/projects/demo/ws_1',
      workspaceRevision: 6,
      workspaceId: 'ws_1',
    })

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['project', 'apply'],
      ['workspace', 'refresh'],
      ['param', 'apply'],
    ])
    expect(commands[0]).toEqual(
      expect.arrayContaining([
        '--set',
        'design.top=gcd_top',
        '--set',
        'pdk.external_paths=["/macros/sram"]',
        '--set',
        'pdk.overrides.lefs=["/macros/sram/sram.lef"]',
      ]),
    )
    expect(commands[0]).not.toContain('design.sdc=/inputs/design.sdc')
    expect(
      projectSettingsArgs(
        {
          ...input,
          workspaceBindings: {
            ...input.workspaceBindings,
            inputs: {
              ...(input.workspaceBindings.inputs as object),
              sdc: '/inputs/timing.tcl',
            },
          },
        },
        input,
      ),
    ).toContain('design.sdc=/inputs/timing.tcl')
    expect(commands[1]).toEqual([
      'workspace',
      'refresh',
      'ws_1',
      '--project',
      '/projects/demo',
      '--expected-revision',
      '4',
      '--command-id',
      'update-1',
      '--no-wait',
      '--force',
      '--keep-backup',
    ])
    expect(commands[2]).toEqual([
      'param',
      'apply',
      '--project',
      '/projects/demo',
      '--workspace',
      'ws_1',
      '--expected-revision',
      '5',
      '--command-id',
      'update-1:parameters',
      '--no-wait',
      '--set',
      'design.frequency_mhz=500',
      '--set',
      'place.density=0.63',
    ])
  })
})

describe('ECC CLI Workspace parameter projection', () => {
  it('reads legacy flat Snapshot values through the catalog mapping', () => {
    expect(
      workspaceParameterValue(
        { frequency_max: 125 },
        {
          backendMapping: 'frequency_max',
          default: 100,
          display_key: 'frequency_max',
          id: 'design.frequency_mhz',
        },
      ),
    ).toBe(125)
  })

  it('reads nested Snapshot values through object mappings', () => {
    expect(
      workspaceParameterValue(
        { core: { utilitization: 0.63 } },
        {
          backendMapping: { core: 'utilitization' },
          default: 0.4,
          id: 'floorplan.core_util',
        },
      ),
    ).toBe(0.63)
  })
})

describe('ECC CLI run registration handshake', () => {
  const entry = {
    run_id: 'run-1',
    runtime_id: 'runtime-1',
    pid: 222,
  } as import('@ecos-studio/shared').ProjectRuntimeProcessEntry

  it('accepts the registered ECC child when a launcher owns a different PID', () => {
    expect(registeredRunMatches(entry, 'run-1', 'runtime-1')).toBe(true)
  })

  it('rejects entries from another run or runtime', () => {
    expect(registeredRunMatches(entry, 'run-2', 'runtime-1')).toBe(false)
    expect(registeredRunMatches(entry, 'run-1', 'runtime-2')).toBe(false)
  })
})

describe('ECC CLI live flow projection', () => {
  const flow = {
    steps: [
      {
        name: 'synthesis',
        directory: '01_synthesis_yosys',
        peakMemory: 68.3,
        runtime: '0:0:19',
        state: 'Success',
        tool: 'yosys',
      },
      {
        name: 'placement',
        directory: '02_placement_dreamplace',
        peakMemory: 0,
        runtime: '',
        state: 'Ongoing',
        tool: 'dreamplace',
      },
    ],
  }

  it('does not invalidate an unchanged parsed flow', () => {
    expect(operationFlowMatches(flow, flow)).toBe(true)
  })

  it('detects step state and runtime changes', () => {
    expect(
      operationFlowMatches(flow, {
        steps: flow.steps.map((step) =>
          step.name === 'placement'
            ? { ...step, peakMemory: 190.2, runtime: '0:0:48', state: 'Success' }
            : step,
        ),
      }),
    ).toBe(false)
  })

  it('refreshes after watcher readiness and through process polling fallback', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-runtime-live-flow-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    await mkdir(join(workspaceDirectory, 'home'), { recursive: true })
    const runId = '11111111-1111-4111-8111-111111111111'
    const now = '2026-09-28T00:00:00.000Z'
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project-1',
        name: 'Demo',
        design_name: 'gcd',
        description: '',
        root_path: projectRoot,
        created_at: now,
        updated_at: now,
        base_design: {},
        objectives: { primary: '', directions: {} },
        workspaces: [
          {
            workspace_id: 'ws_1',
            name: 'ws_1',
            workspace_path: workspaceDirectory,
            source_workspace_id: null,
            branch_from: null,
            start_step: 'Synth',
            end_step: 'Harden',
            status: 'running',
            created_at: now,
            updated_at: now,
            parameter_patch: {},
          },
        ],
        mpc: null,
        best_workspace: null,
        qor_baseline: null,
        runtime_processes: {
          ws_1: {
            schema_version: 1,
            run_id: runId,
            pid: 1234,
            pgid: 1234,
            process_start_id: 'start-1',
            boot_id: 'boot-1',
            host_id: 'host-1',
            workspace_path: workspaceDirectory,
            started_at: 1,
            runtime_id: 'runtime-1',
            log_path: `log/${runId}.log`,
          },
        },
      }),
    )
    const writeFlow = (steps: Record<string, unknown>[]) =>
      writeFile(
        join(workspaceDirectory, 'home', 'flow.json'),
        JSON.stringify({
          schema_version: 3,
          steps: steps.map((step) => ({
            ...step,
            directory: `01_${step.name}_${step.tool}`,
          })),
        }),
      )
    await writeFlow([
      {
        name: 'Synthesis',
        state: 'Ongoing',
        tool: 'yosys',
        runtime: '',
        'peak memory (mb)': 64,
      },
    ])
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => ({
      exitCode: 0,
      stderr: '',
      stdout:
        args[0] === 'version'
          ? JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 })
          : '',
    }))
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'runtime-1',
    })
    const session = {
      directory: workspaceDirectory,
      handle: 'handle-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
    }

    await (service as any).restoreRegisteredOperation(
      session,
      await readProjectManifest(projectRoot),
    )
    expect(service.operationProjection().operations).toEqual([
      expect.objectContaining({
        currentStep: 'Synthesis',
        flow: {
          steps: [
            expect.objectContaining({
              name: 'Synthesis',
              peakMemory: 64,
              state: 'Ongoing',
            }),
          ],
        },
      }),
    ])

    const tracked = [...(service as any).operations.values()][0]
    await tracked.watcher.close()
    tracked.watcher = null
    await writeFlow([
      {
        name: 'Synthesis',
        state: 'Success',
        tool: 'yosys',
        runtime: '00:00:03',
        'peak memory (mb)': 68,
      },
      {
        name: 'place',
        state: 'Ongoing',
        tool: 'dreamplace',
        runtime: '',
        'peak memory (mb)': 120,
      },
    ])

    await (service as any).inspectTrackedProcess(tracked)
    expect(service.operationProjection().operations).toEqual([
      expect.objectContaining({
        currentStep: 'place',
        flow: {
          steps: [
            expect.objectContaining({ name: 'Synthesis', state: 'Success' }),
            expect.objectContaining({
              name: 'place',
              peakMemory: 120,
              state: 'Ongoing',
            }),
          ],
        },
      }),
    ])
    // ECC persists the receipt before dropping the process registration.
    ;(service as any).sessions.set(session.handle, session)
    await mkdir(join(workspaceDirectory, 'log'))
    await writeFile(
      join(workspaceDirectory, 'log', `${runId}.run.json`),
      JSON.stringify({
        schema_version: 1,
        run_id: runId,
        workspace_id: session.workspaceId,
        started_at: 1,
        finished_at: 2,
        state: 'succeeded',
      }),
    )
    await expect(
      service.operationLog({
        workspaceHandle: session.handle,
        operationId: runId,
        includeDiagnostics: true,
      }),
    ).resolves.toMatchObject({ diagnostics: expect.stringContaining('State: succeeded') })
    await service.shutdown()
  })

  it.each([
    ['cancelled', 'cancelled'],
    [null, 'failed'],
  ])('prefers the ECC receipt %s over the Studio child exit', async (receipt, state) => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-runtime-child-exit-'))
    temporaryDirectories.push(projectRoot)
    const directory = join(projectRoot, 'ws_1')
    await mkdir(join(directory, 'log'), { recursive: true })
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project-1',
        name: 'Demo',
        design_name: 'gcd',
        root_path: projectRoot,
        base_design: {},
        objectives: {},
        workspaces: [{ workspace_id: 'ws_1', workspace_path: 'ws_1' }],
      }),
    )
    vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 }),
    })
    vi.spyOn(EccCliProcess.prototype, 'spawnDetached').mockImplementation(
      async (args) => {
        const runId = args[args.indexOf('--run-id') + 1]
        if (receipt) {
          await writeFile(
            join(directory, 'log', `${runId}.run.json`),
            JSON.stringify({
              schema_version: 1,
              run_id: runId,
              workspace_id: 'ws_1',
              started_at: 1,
              finished_at: 2,
              state: receipt,
            }),
          )
        }
        return Object.assign(new EventEmitter(), {
          exitCode: 1,
          signalCode: null,
        }) as Awaited<ReturnType<EccCliProcess['spawnDetached']>>
      },
    )
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory,
      handle: 'handle-1',
      projectId: 'project-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
    })
    try {
      const result = await service.startFlowOperation({
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'command-1',
        workspaceHandle: 'handle-1',
      })
      expect(result.state).toBe(state)
      expect(service.operationProjection().outcomes).toMatchObject([{ state }])
    } finally {
      await service.shutdown()
    }
  })

  it('opens a Workspace with historical runs without publishing them as new outcomes', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-runtime-run-history-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    const logDirectory = join(workspaceDirectory, 'log')
    await mkdir(logDirectory, { recursive: true })
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project-1',
        name: 'Demo',
        design_name: 'tpu_top',
        root_path: projectRoot,
        base_design: {},
        objectives: {},
        workspaces: [{ workspace_id: 'ws_1', workspace_path: 'ws_1' }],
      }),
    )
    const history = [
      { runId: '11111111-1111-4111-8111-111111111111', state: 'interrupted' },
      { runId: '22222222-2222-4222-8222-222222222222', state: 'cancelled' },
      { runId: '33333333-3333-4333-8333-333333333333', state: 'succeeded' },
    ]
    for (const [index, run] of history.entries()) {
      await writeFile(
        join(logDirectory, `${run.runId}.run.json`),
        JSON.stringify({
          schema_version: 1,
          run_id: run.runId,
          workspace_id: 'ws_1',
          started_at: 1,
          finished_at: 2 + index,
          state: run.state,
        }),
      )
    }
    const snapshotReader = await import('./engineeringSnapshotReader')
    vi.spyOn(snapshotReader, 'readPersistedEngineeringSnapshot').mockResolvedValue({
      workspaceRevision: 1,
    } as Awaited<ReturnType<typeof snapshotReader.readPersistedEngineeringSnapshot>>)
    vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 }),
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    try {
      const [opened, reused] = await Promise.all([
        service.openWorkspace({ directory: workspaceDirectory }),
        service.openWorkspace({ directory: workspaceDirectory }),
      ])
      const { workspaceHandle } = opened
      expect(reused.workspaceHandle).toBe(workspaceHandle)
      expect(service.operationProjection().outcomes).toEqual([])
      await expect(service.reconcileOperationProjection()).resolves.toMatchObject({
        operations: [],
        outcomes: [],
      })
      const { runs } = await service.runHistory({ workspaceHandle })
      expect(runs.map(({ runId, state }) => ({ runId, state }))).toEqual(
        [...history].reverse(),
      )
    } finally {
      await service.shutdown()
    }
  })

  it('keeps a finished CLI run unknown when only the Workspace ledger is available', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-runtime-adopt-flow-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    await mkdir(join(workspaceDirectory, 'home'), { recursive: true })
    const runId = '22222222-2222-4222-8222-222222222222'
    const timestamp = '2026-09-28T00:00:00.000Z'
    const manifestPath = join(projectRoot, 'project.json')
    const manifest = {
      schema_version: 1,
      project_id: 'project-1',
      name: 'Demo',
      design_name: 'gcd',
      description: '',
      root_path: projectRoot,
      created_at: timestamp,
      updated_at: timestamp,
      base_design: {},
      objectives: { primary: '', directions: {} },
      workspaces: [
        {
          workspace_id: 'ws_1',
          name: 'ws_1',
          workspace_path: workspaceDirectory,
          source_workspace_id: null,
          branch_from: null,
          start_step: 'Synth',
          end_step: 'Harden',
          status: 'running',
          created_at: timestamp,
          updated_at: timestamp,
          parameter_patch: {},
        },
      ],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
      runtime_processes: {
        ws_1: {
          schema_version: 1,
          run_id: runId,
          pid: 1234,
          pgid: 1234,
          process_start_id: 'start-1',
          boot_id: 'boot-1',
          host_id: 'host-1',
          workspace_path: workspaceDirectory,
          started_at: 1,
          runtime_id: 'runtime-1',
          log_path: `log/${runId}.log`,
        },
      },
    }
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(
      join(workspaceDirectory, 'home', 'flow.json'),
      JSON.stringify({
        schema_version: 3,
        steps: [
          {
            directory: '01_synthesis_yosys',
            name: 'Synthesis',
            state: 'Ongoing',
            tool: 'yosys',
            runtime: '',
            'peak memory (mb)': 64,
          },
        ],
      }),
    )
    const finishedRunId = '33333333-3333-4333-8333-333333333333'
    await mkdir(join(workspaceDirectory, 'log'))
    await writeFile(
      join(workspaceDirectory, 'log', `${finishedRunId}.run.json`),
      JSON.stringify({
        schema_version: 1,
        run_id: finishedRunId,
        workspace_id: 'ws_1',
        started_at: 1,
        finished_at: 2,
        state: 'succeeded',
        only: 'synthesis',
      }),
    )
    const mainLogFile = join(projectRoot, 'main.log')
    const privateMessage = 'ws_1 main log message'
    const key = JSON.stringify([workspaceDirectory, null, 'ws_1', runId])
    await writeFile(
      mainLogFile,
      `[runtime] ECC run ${key} ended in unknown: ${privateMessage}\n`,
    )
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'runtime-1',
      mainLogFile,
    })
    vi.spyOn(service as any, 'processIsAlive').mockResolvedValue(true)
    ;(service as any).sessions.set('handle-1', {
      directory: workspaceDirectory,
      handle: 'handle-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
    })

    await writeFile(
      join(workspaceDirectory, 'log', `${finishedRunId}.log`),
      'single step complete',
    )
    await expect(service.runHistory({ workspaceHandle: 'handle-1' })).resolves.toEqual({
      runs: [
        {
          runId: finishedRunId,
          startedAt: 1,
          finishedAt: 2,
          state: 'succeeded',
          selection: { only: 'synthesis' },
        },
      ],
    })
    await expect(
      service.operationLog({
        workspaceHandle: 'handle-1',
        operationId: finishedRunId,
        includeDiagnostics: true,
      }),
    ).resolves.toMatchObject({
      content: 'single step complete',
      diagnostics: expect.stringContaining('Scope: synthesis'),
    })

    const projection = await service.reconcileOperationProjection()

    expect(projection.operations).toEqual([
      expect.objectContaining({
        currentStep: 'Synthesis',
        operationId: runId,
        projectRoot,
        workspaceDirectory,
      }),
    ])
    expect(projection.outcomes).toEqual([])
    const events = vi.fn()
    service.onEvent(events)
    const wait = service.waitForOperation({
      workspaceHandle: 'handle-1',
      operationId: runId,
    })
    await writeFile(
      join(workspaceDirectory, 'home', 'flow.json'),
      JSON.stringify({
        schema_version: 3,
        steps: [
          {
            directory: '01_synthesis_yosys',
            name: 'Synthesis',
            state: 'Success',
            tool: 'yosys',
          },
        ],
      }),
    )
    await writeFile(manifestPath, JSON.stringify({ ...manifest, runtime_processes: {} }))
    const tracked = [...(service as any).operations.values()][0]
    const watcher = tracked.watcher
    let markClosing!: () => void
    const closing = new Promise<void>((resolve) => {
      markClosing = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(watcher, 'close').mockImplementationOnce(async () => {
      markClosing()
      await gate
    })
    const refresh = service.reconcileOperationProjection()
    await closing
    let diagnostics: Promise<unknown> | undefined
    try {
      await expect(
        service.closeWorkspace({ workspaceHandle: 'handle-1' }),
      ).resolves.toEqual({
        ok: true,
      })
      diagnostics = service
        .operationLog({
          workspaceHandle: 'handle-1',
          operationId: runId,
          includeDiagnostics: true,
        })
        .catch((error: unknown) => error)
    } finally {
      release()
      await refresh
      await watcher.close()
    }
    await expect(diagnostics).resolves.toMatchObject({
      diagnostics: expect.stringContaining(privateMessage),
    })
    await expect(wait).resolves.toMatchObject({
      state: 'unknown',
      error: { code: 'run_outcome_unknown' },
      flow: { steps: [{ state: 'Success' }] },
    })
    expect(service.operationProjection().operations).toEqual([])
    expect(service.operationProjection().outcomes).toMatchObject([
      { operationId: runId, state: 'unknown' },
    ])
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'operation.unknown', operationId: runId }),
    )
    await expect(
      service.operationLog({
        workspaceHandle: 'handle-1',
        operationId: runId,
        includeDiagnostics: true,
      }),
    ).resolves.toMatchObject({ diagnostics: expect.stringContaining(privateMessage) })

    const otherDirectory = join(projectRoot, 'ws_2')
    await mkdir(join(otherDirectory, 'log'), { recursive: true })
    await writeFile(
      join(otherDirectory, 'log', `${runId}.run.json`),
      JSON.stringify({
        schema_version: 1,
        run_id: runId,
        workspace_id: 'ws_2',
        started_at: 1,
        finished_at: 2,
        state: 'failed',
      }),
    )
    await writeFile(join(otherDirectory, 'log', `${runId}.log`), 'ws_2 diagnostics')
    ;(service as any).sessions.set('handle-2', {
      directory: otherDirectory,
      handle: 'handle-2',
      projectRoot,
      workspaceId: 'ws_2',
      workspaceRevision: 1,
    })
    const otherDiagnostics = await service.operationLog({
      workspaceHandle: 'handle-2',
      operationId: runId,
      includeDiagnostics: true,
    })
    expect(otherDiagnostics.content).toBe('ws_2 diagnostics')
    expect(otherDiagnostics.diagnostics).toContain('State: failed')
    expect(otherDiagnostics.diagnostics).not.toContain(privateMessage)
    await service.shutdown()
  })
})

describe('ECC CLI Workspace discovery', () => {
  it('treats a legacy path moved during migration as no direct match', async () => {
    const project = await mkdtemp(join(tmpdir(), 'ecc-runtime-project-'))
    temporaryDirectories.push(project)
    const manifest = {
      workspaces: [
        {
          workspace_id: 'ws_migrated',
          workspace_path: join(project, 'ws_migrated'),
        },
      ],
    } as unknown as import('@ecos-studio/shared').ProjectManifest

    await expect(
      declaredWorkspaceForDirectory(manifest, join(project, 'runs', 'ws_migrated')),
    ).resolves.toBeNull()
  })

  it('accepts the exact external Workspace path declared by the Project manifest', async () => {
    const project = await mkdtemp(join(tmpdir(), 'ecc-runtime-project-'))
    const externalWorkspace = await mkdtemp(join(tmpdir(), 'ecc-runtime-external-'))
    temporaryDirectories.push(project, externalWorkspace)
    const manifest = {
      workspaces: [
        {
          workspace_id: 'ws_external',
          workspace_path: externalWorkspace,
        },
      ],
    } as unknown as import('@ecos-studio/shared').ProjectManifest

    await expect(
      declaredWorkspaceForDirectory(manifest, externalWorkspace),
    ).resolves.toMatchObject({
      directory: externalWorkspace,
      entry: { workspace_id: 'ws_external' },
    })
    await expect(declaredWorkspaceForDirectory(manifest, project)).resolves.toBeNull()
  })

  it('rejects option-like step names and conflicting RTL inputs in workspace creation', () => {
    const badStep = request()
    badStep.workspaceSpec.flow = { flowId: 'rtl2gds', fromStepId: '--help' }
    expect(() => workspaceCreateCommands(badStep, '/projects/demo')).toThrow(
      'Invalid ECC step name.',
    )

    const conflictingRtl = request()
    conflictingRtl.workspaceSpec.inputs = [
      { inputId: 'filelist', role: 'filelist' },
      { inputId: 'rtl', role: 'rtl' },
    ]
    conflictingRtl.workspaceBindings.inputs = {
      filelist: '/inputs/files.f',
      rtl: '/inputs/top.v',
    }
    expect(() => workspaceCreateRtlImport(conflictingRtl, '/projects/demo')).toThrow(
      'RTL import accepts a filelist, Verilog files or an ECC-FE handoff',
    )
  })

  it('rolls back existing Project config and manifest on creation failure for retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-preview-retry-'))
    temporaryDirectories.push(root)
    await mkdir(join(root, 'rtl'), { recursive: true })
    await writeFile(join(root, 'rtl', 'gcd.v'), 'module gcd; endmodule\n')
    const originalConfig = '[design]\nname = "gcd"\nrtl = ["rtl/gcd.v"]\n'
    const projectManifest = {
      schema_version: 1,
      root_path: root,
      design_name: 'gcd',
      workspaces: [{ workspace_id: 'ws_1', workspace_path: 'ws_1' }],
    }
    const originalManifest = `${JSON.stringify(projectManifest)}\n`
    await mkdir(join(root, 'ws_1'), { recursive: true })
    await writeFile(join(root, 'ecc.toml'), originalConfig)
    await writeFile(join(root, 'project.json'), originalManifest)

    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    const existingInput = request({
      projectMode: 'select',
      projectRoot: root,
      targetDirectory: join(root, 'ws_2'),
    })
    existingInput.workspaceSpec.inputs = []
    existingInput.workspaceBindings.inputs = {}

    // Simulate failure after project apply mutates ecc.toml and project.json, then retry succeeds.
    vi.restoreAllMocks()
    let failOnce = true
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'version') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            schema_version: 2,
            runtime: 'ECC CLI',
            cli_contract: 1,
          }),
        }
      }
      if (args[0] === 'project' && args[1] === 'apply') {
        await writeFile(join(root, 'ecc.toml'), `${originalConfig}# mutated\n`)
        await writeFile(
          join(root, 'project.json'),
          `${JSON.stringify({ ...projectManifest, design_name: 'gcd_changed' })}\n`,
        )
      }
      if (args[0] === 'workspace' && args[1] === 'create' && failOnce) {
        failOnce = false
        throw new Error('missing rtl/gcd.v')
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_2'),
      workspaceHandle: 'handle-2',
      workspaceRevision: 1,
    })

    await expect(service.createWorkspace(existingInput)).rejects.toThrow(
      'missing rtl/gcd.v',
    )
    expect(await readFile(join(root, 'ecc.toml'), 'utf-8')).toBe(originalConfig)
    expect(await readFile(join(root, 'project.json'), 'utf-8')).toBe(originalManifest)

    const created = await service.createWorkspace(existingInput)
    expect(created.workspaceHandle).toBe('handle-2')
  })

  it('cleans initialized files when a new project fails in an existing empty directory', async () => {
    const emptyDir = await mkdtemp(join(tmpdir(), 'ecc-empty-project-'))
    temporaryDirectories.push(emptyDir)
    let failOnce = true
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'version') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            schema_version: 2,
            runtime: 'ECC CLI',
            cli_contract: 1,
          }),
        }
      }
      if (args[0] === 'init') {
        await writeFile(join(emptyDir, 'ecc.toml'), '[design]\nname = "gcd"\n')
        await writeFile(
          join(emptyDir, 'project.json'),
          JSON.stringify({
            schema_version: 1,
            project_id: 'proj_empty',
            name: 'Empty',
            design_name: 'gcd',
            root_path: emptyDir,
            base_design: {},
            objectives: {},
            workspaces: [],
          }),
        )
      }
      if (args[0] === 'workspace' && args[1] === 'create' && failOnce) {
        failOnce = false
        throw new Error('bad param')
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })

    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(emptyDir, 'ws_1'),
      workspaceHandle: 'handle-empty-retry',
      workspaceRevision: 1,
    })
    const createInput = request({
      projectMode: 'create',
      projectRoot: emptyDir,
      targetDirectory: join(emptyDir, 'ws_1'),
    })
    createInput.workspaceSpec.inputs = []
    createInput.workspaceBindings.inputs = {}

    await expect(service.createWorkspace(createInput)).rejects.toThrow('bad param')
    // Directory itself remains, but init files are removed so retry can init again.
    await expect(readFile(join(emptyDir, 'ecc.toml'), 'utf-8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(readFile(join(emptyDir, 'project.json'), 'utf-8')).rejects.toMatchObject(
      {
        code: 'ENOENT',
      },
    )

    const retried = await service.createWorkspace(createInput)
    expect(retried.workspaceHandle).toBe('handle-empty-retry')
  })

  it('preserves a concurrently registered workspace in project.json when another create fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-concurrent-rollback-'))
    temporaryDirectories.push(root)
    await writeFile(join(root, 'ecc.toml'), '[design]\nname = "gcd"\n')
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        root_path: root,
        design_name: 'gcd',
        workspaces: [{ workspace_id: 'ws_1', workspace_path: 'ws_1' }],
      }),
    )

    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'version') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            schema_version: 2,
            runtime: 'ECC CLI',
            cli_contract: 1,
          }),
        }
      }
      if (args[0] === 'workspace' && args[1] === 'create') {
        // Simulate concurrent process B registering ws_b before A fails.
        await writeFile(
          join(root, 'project.json'),
          JSON.stringify({
            schema_version: 1,
            root_path: root,
            design_name: 'mutated_by_a',
            workspaces: [
              { workspace_id: 'ws_1', workspace_path: 'ws_1' },
              { workspace_id: 'ws_b', workspace_path: 'ws_b' },
            ],
          }),
        )
        throw new Error('ws_a failed')
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })

    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    const inputA = request({
      projectMode: 'select',
      projectRoot: root,
      targetDirectory: join(root, 'ws_a'),
    })
    inputA.workspaceSpec.inputs = []
    inputA.workspaceBindings.inputs = {}

    await expect(service.createWorkspace(inputA)).rejects.toThrow('ws_a failed')
    const manifest = JSON.parse(await readFile(join(root, 'project.json'), 'utf-8')) as {
      design_name: string
      workspaces: Array<{ workspace_id: string }>
    }
    expect(manifest.design_name).toBe('gcd')
    expect(manifest.workspaces.map((item) => item.workspace_id)).toEqual(['ws_1', 'ws_b'])
  })
})
