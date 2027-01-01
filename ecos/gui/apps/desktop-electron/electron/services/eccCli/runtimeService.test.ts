import {
  prepareWorkspaceCreateBindingPlan,
  commitDeferredWorkspacePdkBinding,
} from '../workspacePdkBindings'
import type {
  EccWorkspaceCreateRequest,
  EccWorkspaceUpdateRequest,
} from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import {
  assertEccCliPlatformSupported,
  projectInitArgs,
  projectManifestCreateArgs,
  projectSettingsArgs,
  rtlImportArgs,
  workspaceCreateCommands,
  workspaceDefViewArgs,
  workspaceParameterValue,
  workspaceRefreshArgs,
  operationFlowMatches,
  registeredRunMatches,
  declaredWorkspaceForDirectory,
  EccCliRuntimeService,
} from './runtimeService'
import { EccCliCommandError, EccCliProcess } from './cliProcess'
import { readProjectManifest } from './persistedState'
import { workspaceLockPaths } from './workspaceReadLock'
import { withExclusiveFlock } from './workspaceReadLock.testUtils'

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

describe('legacy project migration', () => {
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

  it('returns a transient read-only projection when ECC migration is blocked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-runtime-legacy-'))
    temporaryDirectories.push(root)
    const workspace = join(root, 'runs', 'exp1')
    await mkdir(join(workspace, 'home'), { recursive: true })
    await writeFile(
      join(workspace, 'home', 'flow.json'),
      JSON.stringify({ steps: [{ name: 'Synth', state: 'Ongoing' }] }),
    )
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockImplementation(async (args) => {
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
        if (args[0] === 'migrate') {
          throw new EccCliCommandError(21, 'workspace is active', '')
        }
        throw new Error(`unexpected command: ${args.join(' ')}`)
      })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })

    await expect(service.loadProjectManifest(root)).resolves.toMatchObject({
      project_migration: { status: 'legacy-readonly' },
      workspaces: [{ workspace_id: 'exp1', status: 'running' }],
    })
    await expect(
      service.mutateProjectManifest(root, {
        type: 'delete-workspace',
        workspaceId: 'exp1',
      }),
    ).rejects.toThrow('read-only')
    expect(run).toHaveBeenCalledWith(['migrate', '--project', root, '--yes', '--plain'], {
      cwd: root,
    })
  })
})

it('projects the persisted ECC MPC66 record for Studio workspace creation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ecc-mpc66-project-'))
  temporaryDirectories.push(root)
  const mpc = {
    resource_id: 'mpc:mpc-user-kit',
    display_name: 'MPC User Kit',
    installed_version: '0.1.0',
    contract_version: 'mpc66_v1',
    interface_name: 'mpc66-v1',
    uid: 'kit-uid',
    cell_name: 'CustomTop',
    path: '/mpcs/mpc-user-kit',
    macro_path: '/mpcs/mpc-user-kit/macro.json.in',
  }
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
      workspaces: [],
      mpc,
    }),
  )

  await expect(readProjectManifest(root)).resolves.toMatchObject({
    mpc: {
      ...mpc,
      spec_path: mpc.macro_path,
      design: { index: 0, design_name: 'CustomTop' },
      core_template: { interface: 'mpc66-v1' },
    },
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

  it('keeps the Project frequency and other Workspace parameters with explicit timing', () => {
    const input = request({ projectMode: 'select' })
    const [apply, create] = workspaceCreateCommands(input, '/projects/demo', {
      existingProjectTiming: 'placeholder',
    })
    expect(apply).toContain('design.sdc=/inputs/design.sdc')
    expect(apply).toContain('design.frequency_mhz=500')
    expect(apply).not.toContain('--unset')
    expect(create).toContain('place.density=0.63')
    expect(create).not.toContain('design.frequency_mhz=500')
  })

  it('uses the new Project defaults when called without timing options', () => {
    const input = request()
    input.workspaceBindings.inputs = {}
    expect(projectSettingsArgs(input)).toContain('--unset')
    expect(projectSettingsArgs(input)).toContain('design.sdc')
    expect(workspaceCreateCommands(input, '/projects/demo')[1]).toContain(
      'design.frequency_mhz=500',
    )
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
        'derive',
        'ws_source',
        'ws_1',
        '--project',
        '/projects/demo',
        '--from',
        'diff_sizing',
        '--to',
        'harden',
        '--command-id',
        'command-1',
        '--no-wait',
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

  it('uses the same MPC66 options for workspace and Project Management creation', () => {
    const root = '/resources/mpc-user-kit/0.1.0'
    const args = projectInitArgs(
      request({
        projectMpc: {
          contractVersion: 'mpc66_v1',
          displayName: 'MPC User Kit',
          resourceId: 'mpc:mpc-user-kit',
          root,
          version: '0.1.0',
          uid: 'kit-uid',
          cellName: 'MacroTop',
        },
      }),
      '/projects/demo',
    )
    expect(args?.slice(6)).toEqual([
      '--mpc-resource-id',
      'mpc:mpc-user-kit',
      '--mpc-display-name',
      'MPC User Kit',
      '--mpc-version',
      '0.1.0',
      '--mpc-root',
      root,
      '--mpc-interface',
      'mpc66-v1',
      '--mpc-uid',
      'kit-uid',
      '--mpc-cell',
      'MacroTop',
    ])
    expect(
      projectManifestCreateArgs('/projects/demo', {
        designName: 'gcd',
        name: 'Demo Project',
        mpc: {
          contract_version: 'mpc66_v1',
          display_name: 'MPC User Kit',
          installed_version: '0.1.0',
          path: root,
          resource_id: 'mpc:mpc-user-kit',
          interface_name: 'mpc66-v1',
          uid: 'kit-uid',
          cell_name: 'MacroTop',
        },
      }),
    ).toEqual(args)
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

  it('leaves the selected installation for journal finalization after ecc init', async () => {
    const root = await mkdtemp(join(tmpdir(), 'create-pdk-'))
    temporaryDirectories.push(root)
    const bindInstallation = vi.fn()
    const commands: string[][] = []
    mockCliRun(commands)
    const plan = await prepareWorkspaceCreateBindingPlan(
      {
        pdkInventoryService: {
          bindInstallation,
          resolveBinding: vi.fn(),
          validateWorkspace: vi.fn(),
          previewWorkspaceInstallation: vi
            .fn()
            .mockResolvedValue({ id: 'selected', root: '/pdks/ics55' }),
        },
      },
      request({
        projectRoot: root,
        targetDirectory: join(root, 'ws_1'),
        pdkInstallationId: 'selected',
        pdkRequirement: { familyId: 'ics55', manualConfig: null, version: null },
      }),
    )
    expect(bindInstallation).not.toHaveBeenCalled()
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'proj_real',
        name: 'demo',
        design_name: 'top',
        root_path: root,
        base_design: {},
        objectives: {},
        workspaces: [{ workspace_id: 'ws_1', workspace_path: join(root, 'ws_1') }],
      }),
    )
    await mkdir(join(root, 'ws_1'), { recursive: true })
    const created = await service.createWorkspace(plan.request)
    expect(commands[0]).toEqual(expect.arrayContaining(['init', root]))
    expect(bindInstallation).not.toHaveBeenCalled()
    await commitDeferredWorkspacePdkBinding(
      { eccRuntimeService: service, pdkInventoryService: { bindInstallation } },
      plan.deferredPdkBinding!,
      created.directory,
    )
    expect(bindInstallation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        projectId: 'proj_real',
        installationId: 'selected',
      }),
      { preserveDifferentBinding: true },
    )
  })

  it('imports pending RTL after init and before the workspace commands', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecc-rtl-import-'))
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
      request({ projectRoot: root, targetDirectory: join(root, 'runs', 'ws_1') }),
    )

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['init', root],
      ['rtl', 'import'],
      ['project', 'apply'],
      ['workspace', 'create'],
    ])
    expect(commands[1]).toContain('--verilog')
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
      directory: join(root, 'runs', 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    const input = request({
      projectRoot: root,
      targetDirectory: join(root, 'runs', 'ws_1'),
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
      ['workspace', 'derive'],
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
    const initialize = vi.fn(async (init: () => Promise<void>) => {
      expect(commands).toEqual([])
      await init()
      expect(commands.map(([command]) => command)).toEqual(['init'])
    })
    await service.mutateProjectManifest(
      root,
      {
        type: 'create',
        name: 'Demo',
        designName: 'gcd',
        rtlImport: { verilog: ['/inputs/design.v'] },
      },
      initialize,
    )
    expect(initialize).toHaveBeenCalledOnce()

    expect(commands).toEqual([
      ['init', root, '--project-name', 'Demo', '--design-name', 'gcd'],
      ['rtl', 'import', '--project', root, '--verilog', '/inputs/design.v', '--plain'],
    ])
  })
})

describe.skipIf(process.platform !== 'linux')(
  'ECC CLI parameter read lock integration',
  () => {
    async function createWorkspace(readLockTimeoutSeconds?: number) {
      const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-param-lock-'))
      temporaryDirectories.push(projectRoot)
      const directory = join(projectRoot, 'ws_1')
      const home = join(directory, 'home')
      await mkdir(home, { recursive: true })
      const parameterFile = join(home, 'target-density')
      const publishRevision = (workspaceRevision: number) =>
        writeFile(
          join(home, 'engineering-snapshot.json'),
          JSON.stringify({
            schemaVersion: 6,
            workspaceId: 'ws_1',
            workspaceRevision,
            cause: 'workspace.updated',
            flow: { steps: [{ name: 'placement', state: 'Pending' }] },
            parameters: {},
            metrics: [],
            artifacts: [],
            checklist: { items: [] },
            signoffAssessment: { status: 'ready', groups: [], risks: [] },
            timingPreview: { issues: [], issueCount: 0, issuesTruncated: false },
            hotspotPreview: { hotspots: [], hotspotCount: 0, hotspotsTruncated: false },
          }),
        )
      await publishRevision(11)
      await writeFile(parameterFile, '0.5')

      const service = new EccCliRuntimeService({
        resolveLaunch: vi.fn(),
        readLockTimeoutSeconds,
      })
      ;(service as any).sessions.set('handle-1', {
        directory,
        handle: 'handle-1',
        projectRoot,
        workspaceId: 'ws_1',
        workspaceRevision: 11,
      })
      const read = () =>
        service.readWorkspaceStepConfiguration({
          workspaceHandle: 'handle-1',
          step: 'place',
        })
      const listParameters = async () => ({
        exitCode: 0,
        stderr: '',
        stdout: `record=parameter step_id=placement id=place.target_density type=float applies_to=placement value_literal=${await readFile(parameterFile, 'utf8')} default_literal=0.5`,
      })
      const run = vi
        .spyOn(EccCliProcess.prototype, 'run')
        .mockImplementation(listParameters)
      return {
        listParameters,
        parameterFile,
        paths: workspaceLockPaths(directory),
        projectRoot,
        publishRevision,
        read,
        run,
        service,
      }
    }

    it('saves the next recipe step while the previous revision is being read back', async () => {
      const {
        listParameters,
        parameterFile,
        paths,
        publishRevision,
        read,
        run,
        service,
      } = await createWorkspace()
      let releaseRead!: () => void
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      run.mockImplementationOnce(async () => {
        await readGate
        return await listParameters()
      })
      run.mockImplementationOnce(async (args) => {
        expect(args).toContain('--no-wait')
        expect(
          args.slice(
            args.indexOf('--expected-revision'),
            args.indexOf('--expected-revision') + 2,
          ),
        ).toEqual(['--expected-revision', '11'])
        expect(args.slice(-4)).toEqual([
          '--step',
          'placement',
          '--set',
          'place.target_density=0.55',
        ])
        await promisify(execFile)('flock', [
          '--exclusive',
          '--nonblock',
          paths.workspaceLock,
          '/bin/true',
        ])
        await writeFile(parameterFile, '0.55')
        await publishRevision(12)
        return { exitCode: 0, stderr: '', stdout: 'status=applied workspace_revision=12' }
      })

      const reading = read()
      try {
        await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
        const saving = service.updateWorkspaceStepConfiguration({
          workspaceHandle: 'handle-1',
          commandId: 'placement-recipe',
          expectedWorkspaceRevision: 11,
          stepId: 'placement',
          parameters: { 'place.target_density': 0.55 },
        })
        const refreshed = read()
        const callsWhileReadLocked = run.mock.calls.length
        releaseRead()
        await expect(Promise.all([reading, saving, refreshed])).resolves.toMatchObject([
          { workspaceRevision: 11, parameters: [{ value: 0.5 }] },
          { workspaceRevision: 12 },
          { workspaceRevision: 12, parameters: [{ value: 0.55 }] },
        ])
        expect(callsWhileReadLocked).toBe(1)
      } finally {
        releaseRead()
        await reading
      }
    })

    it('waits for a paused writer to publish the revision for its persisted parameter', async () => {
      const { parameterFile, paths, projectRoot, publishRevision, read, run } =
        await createWorkspace(2)
      let reader: ReturnType<typeof read> | undefined
      try {
        await withExclusiveFlock(paths.configurationLock, async () => {
          await mkdir(paths.transactionBackupDir)
          await writeFile(parameterFile, '0.8')
          reader = read()
          const pending = Promise.race([reader, delay(100, 'pending')])
          await expect(pending).resolves.toBe('pending')
          // The reader acquired the outer lock and is waiting at the inner lock.
          await vi.waitFor(() =>
            expect(
              promisify(execFile)('flock', [
                '--exclusive',
                '--nonblock',
                paths.workspaceLock,
                '/bin/true',
              ]),
            ).rejects.toMatchObject({ code: 1 }),
          )
          expect(run).not.toHaveBeenCalled()

          await publishRevision(12)
          await rm(paths.transactionBackupDir, { recursive: true })
        })
        await expect(reader).resolves.toMatchObject({
          workspaceRevision: 12,
          parameters: [{ param: 'place.target_density', value: 0.8 }],
        })
        expect(run).toHaveBeenCalledExactlyOnceWith(
          [
            'param',
            'list',
            '--project',
            projectRoot,
            '--workspace',
            'ws_1',
            '--step',
            'placement',
            '--all',
            '--plain',
          ],
          { cwd: projectRoot },
        )
      } finally {
        await reader
      }
    })

    it('rejects when a paused writer holds the configuration lock past the read timeout', async () => {
      const { parameterFile, paths, read, run } = await createWorkspace(1)
      await withExclusiveFlock(paths.configurationLock, async () => {
        await mkdir(paths.transactionBackupDir)
        await writeFile(parameterFile, '0.8')
        await expect(read()).rejects.toThrow('lock wait timed out')
        expect(run).not.toHaveBeenCalled()
      })
    })

    it.each(['transactionBackupDir', 'transactionDiscardDir'] as const)(
      'releases both shared locks before ECC recovers an orphaned %s',
      async (marker) => {
        const { parameterFile, paths, publishRevision, read, run } =
          await createWorkspace()
        const orphan = paths[marker]
        const isBackup = marker === 'transactionBackupDir'
        await mkdir(orphan)
        await writeFile(parameterFile, '0.8')
        if (!isBackup) await publishRevision(12)
        run.mockImplementationOnce(async () => {
          await withExclusiveFlock(paths.workspaceLock, async () => {
            await withExclusiveFlock(paths.configurationLock, async () => {
              if (isBackup) await writeFile(parameterFile, '0.5')
              await rm(orphan, { recursive: true })
            })
          })
          return { exitCode: 0, stderr: '', stdout: '' }
        })

        await expect(read()).resolves.toMatchObject({
          workspaceRevision: isBackup ? 11 : 12,
          parameters: [{ param: 'place.target_density', value: isBackup ? 0.5 : 0.8 }],
        })
        expect(run).toHaveBeenCalledTimes(2)
      },
    )
  },
)

describe('ECC CLI Workspace configuration boundary', () => {
  function serviceWithSession(workspaceRevision = 4) {
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      withWorkspaceReadLock: (directory, read) => read(directory),
    })
    ;(service as any).sessions.set('handle-1', {
      directory: '/projects/demo/ws_1',
      handle: 'handle-1',
      projectRoot: '/projects/demo',
      workspaceId: 'ws_1',
      workspaceRevision,
    })
    return service
  }

  it('checks the signoff snapshot identity against the open workspace', async () => {
    const service = serviceWithSession()
    const read = vi
      .spyOn(
        await import('./engineeringSnapshotReader'),
        'readPersistedEngineeringSnapshot',
      )
      .mockRejectedValue(new Error('ENGINEERING_WORKSPACE_ID_MISMATCH'))
    await expect(
      service.engineeringSnapshot({ workspaceHandle: 'handle-1' }),
    ).rejects.toThrow('ENGINEERING_WORKSPACE_ID_MISMATCH')
    expect(read).toHaveBeenCalledWith('/projects/demo/ws_1', 'ws_1')
  })

  it('passes the reviewed revision to ECC even when the session is behind', async () => {
    const service = serviceWithSession(4)
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: '',
    })

    await service.exportSignoff({
      workspaceHandle: 'handle-1',
      expectedWorkspaceRevision: 9,
      outputPath: '/exports/demo.tar.gz',
    })

    const [args] = run.mock.calls[0]!
    expect(args.slice(0, 2)).toEqual(['signoff', 'export'])
    expect(args[args.indexOf('--expected-revision') + 1]).toBe('9')
  })

  it('preserves the PDK binding version when the workspace spec contains only a family name', async () => {
    const service = serviceWithSession()
    vi.spyOn(
      await import('./engineeringSnapshotReader'),
      'readPersistedEngineeringSnapshot',
    ).mockResolvedValue({
      workspaceSpec: { pdk: { name: 'icsprout55' } },
      workspaceBindings: { pdk: { root: '/pdks/icsprout55', version: '2' } },
    } as never)
    await expect(
      service.readWorkspaceBindingRequirement('/projects/demo/ws_1'),
    ).resolves.toMatchObject({
      name: 'icsprout55',
      bindingVersion: '2',
    })
  })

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

  it.each([null, 0.05])(
    'reads back the effective value %s after a set and unset',
    async (inherited) => {
      const service = serviceWithSession()
      const key = 'place.placement_initial_learning_rate_max'
      let revision = 4
      let value: number | null = inherited
      vi.spyOn(
        await import('./engineeringSnapshotReader'),
        'readPersistedEngineeringSnapshot',
      ).mockImplementation(
        async () =>
          ({
            workspaceId: 'ws_1',
            workspaceRevision: revision,
            flow: { steps: [{ name: 'pre_floorplan' }, { name: 'placement' }] },
          }) as never,
      )
      const run = vi
        .spyOn(EccCliProcess.prototype, 'run')
        .mockImplementation(async (args) => {
          if (args[1] === 'apply') {
            expect(args[args.indexOf('--expected-revision') + 1]).toBe(String(revision++))
            if (args.includes(`${key}=0.125`)) value = 0.125
            if (args.includes('--unset') && args[args.indexOf('--unset') + 1] === key)
              value = inherited
            return {
              exitCode: 0,
              stderr: '',
              stdout: `status=applied workspace_revision=${revision}\n`,
            }
          }
          expect(args.slice(0, 2)).toEqual(['param', 'list'])
          expect(args.slice(args.indexOf('--step'), args.indexOf('--step') + 2)).toEqual([
            '--step',
            'placement',
          ])
          return {
            exitCode: 0,
            stderr: '',
            stdout: `record=parameter step_id=placement id=${key} type="optional[float]" applies_to=placement source=${value === 0.125 ? 'workspace' : 'base'} value_literal=${value} default_literal=null
`,
          }
        })
      const scope = { workspaceHandle: 'handle-1' }

      await expect(
        service.updateWorkspaceStepConfiguration({
          ...scope,
          commandId: 'floorplan',
          expectedWorkspaceRevision: 4,
          stepId: 'pre_floorplan',
          parameters: { 'floorplan.ifp.thread_number': 8 },
        }),
      ).resolves.toMatchObject({ workspaceRevision: 5 })
      await expect(
        service.updateWorkspaceStepConfiguration({
          ...scope,
          commandId: 'set',
          expectedWorkspaceRevision: 5,
          stepId: 'placement',
          parameters: { [key]: 0.125 },
        }),
      ).resolves.toMatchObject({ workspaceRevision: 6 })
      await expect(
        service.readWorkspaceStepConfiguration({ ...scope, step: 'place' }),
      ).resolves.toMatchObject({
        stepId: 'placement',
        workspaceRevision: 6,
        parameters: [{ param: key, value: 0.125 }],
      })
      await expect(
        service.updateWorkspaceStepConfiguration({
          ...scope,
          commandId: 'clear',
          expectedWorkspaceRevision: 6,
          stepId: 'placement',
          parameters: { 'place.target_density': 0.6 },
          unsetParameters: [key],
        }),
      ).resolves.toMatchObject({ workspaceRevision: 7 })
      await expect(
        service.readWorkspaceStepConfiguration({ ...scope, step: 'placement' }),
      ).resolves.toMatchObject({
        stepId: 'placement',
        workspaceRevision: 7,
        parameters: [
          {
            param: key,
            value: inherited,
            source: 'base',
          },
        ],
      })
      const calls = run.mock.calls.map(([args]) => args)
      expect(calls[0]?.slice(-4)).toEqual([
        '--step',
        'pre_floorplan',
        '--set',
        'floorplan.ifp.thread_number=8',
      ])
      expect(calls[1]?.slice(-4)).toEqual([
        '--step',
        'placement',
        '--set',
        `${key}=0.125`,
      ])
      expect(calls[3]?.slice(-6)).toEqual([
        '--step',
        'placement',
        '--unset',
        key,
        '--set',
        'place.target_density=0.6',
      ])
    },
  )

  it('skips missing roots but still surfaces unexpected runtime lookup errors', async () => {
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    service['knownProjectRoots'].add('/missing')
    service['knownProjectRoots'].add('/not-directory')
    const load = vi
      .spyOn(service, 'loadProjectManifest')
      .mockRejectedValueOnce({ code: 'ENOENT' })
      .mockRejectedValueOnce({ code: 'ENOTDIR' })
    await expect(service.isRuntimeResourceInUse('tool:ecc')).resolves.toBe(false)
    expect(load).toHaveBeenCalledTimes(2)
    load.mockRejectedValueOnce({ code: 'EACCES' })
    await expect(service.isRuntimeResourceInUse('tool:ecc')).rejects.toMatchObject({
      code: 'EACCES',
    })
  })

  it('shares concurrent workspace discovery and retries after a failed open', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ecc-concurrent-open-'))
    temporaryDirectories.push(directory)
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 }),
    })
    const discovery = Promise.withResolvers<null>()
    const discover = vi
      .spyOn(service, 'discoverProject')
      .mockReturnValue(discovery.promise)
    const opens = Promise.allSettled([
      service.openWorkspace({ directory }),
      service.openWorkspace({ directory }),
    ])
    await vi.waitFor(() => expect(discover).toHaveBeenCalledOnce())
    discovery.resolve(null)
    expect(await opens).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
    expect(discover).toHaveBeenCalledOnce()
    await expect(service.openWorkspace({ directory })).rejects.toThrow('not declared')
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('keeps plain catalog support and the first reader while accepting older rows', async () => {
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    const support = {
      schemaVersion: 1,
      catalogued: true,
      native: 'unsupported',
      consumption: 'unknown',
      recommendable: false,
    }
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async ([command]) => ({
      exitCode: 0,
      stderr: '',
      stdout:
        command === 'version'
          ? JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 })
          : command === 'flow'
            ? ''
            : [
                'record=parameter id=cts.max_fanout type=int default_literal=20 applies_to=cts maps_to_literal=null',
                'record=parameter id=route.RT.-enable_timing type=int default_literal=1 applies_to=routing maps_to_literal=null first_affected=routing support_literal=' +
                  JSON.stringify(JSON.stringify(support)),
              ].join('\n'),
    }))
    const [catalog, concurrent] = await Promise.all([
      service.describeWorkspaceSpec(),
      service.describeWorkspaceSpec(),
    ])
    expect(concurrent).toBe(catalog)
    expect(
      vi
        .mocked(EccCliProcess.prototype.run)
        .mock.calls.filter(([args]) => args[0] === 'param'),
    ).toHaveLength(1)
    const { parameterCatalog } = catalog
    expect(parameterCatalog).toMatchObject([
      { id: 'cts.max_fanout' },
      { id: 'route.RT.-enable_timing', firstAffected: 'routing', support },
    ])
    expect((parameterCatalog as object[])[0]).not.toHaveProperty('support')
  })

  it('retries parameter readback and returns values from the verified revision', async () => {
    const service = serviceWithSession(11)
    let revision = 11
    const support = {
      schemaVersion: 1,
      catalogued: true,
      native: 'unknown',
      consumption: 'unknown',
      recommendable: true,
    }
    const snapshot = vi
      .spyOn(
        await import('./engineeringSnapshotReader'),
        'readPersistedEngineeringSnapshot',
      )
      .mockImplementation(
        async () =>
          ({
            workspaceId: 'ws_1',
            workspaceRevision: revision,
            flow: { steps: [{ name: 'placement' }] },
          }) as never,
      )
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async () => {
      const density = revision === 11 ? 0.5 : 0.6
      revision = 12
      return {
        exitCode: 0,
        stderr: '',
        stdout: `record=parameter step_id=placement id=place.target_density type=float applies_to=placement value_literal=${density} default_literal=0.5 first_affected=placement support_literal=${JSON.stringify(JSON.stringify(support))}`,
      }
    })

    await expect(
      service.readWorkspaceStepConfiguration({
        workspaceHandle: 'handle-1',
        step: 'placement',
      }),
    ).resolves.toMatchObject({
      workspaceRevision: 12,
      parameters: [
        {
          param: 'place.target_density',
          value: 0.6,
          firstAffected: 'placement',
          support,
        },
      ],
    })
    expect(run).toHaveBeenCalledTimes(2)
    expect(snapshot).toHaveBeenCalledTimes(4)
  })

  it.skipIf(process.platform !== 'linux')(
    'rejects directory readback if every parameter list races a revision change',
    async () => {
      const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
      const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-param-read-'))
      temporaryDirectories.push(projectRoot)
      const directory = join(projectRoot, 'ws_1')
      await mkdir(directory)
      await writeFile(
        join(projectRoot, 'project.json'),
        JSON.stringify({
          schema_version: 1,
          project_id: 'project',
          name: 'demo',
          design_name: 'gcd',
          root_path: projectRoot,
          base_design: {},
          objectives: {},
          workspaces: [
            { workspace_id: 'ws_1', workspace_path: 'ws_1', status: 'running' },
          ],
        }),
      )
      let revision = 11
      const snapshot = vi
        .spyOn(
          await import('./engineeringSnapshotReader'),
          'readPersistedEngineeringSnapshot',
        )
        .mockImplementation(
          async () =>
            ({
              workspaceId: 'ws_1',
              workspaceRevision: revision,
              flow: { steps: [{ name: 'placement' }] },
            }) as never,
        )
      const run = vi
        .spyOn(EccCliProcess.prototype, 'run')
        .mockImplementation(async () => {
          revision++
          return {
            exitCode: 0,
            stderr: '',
            stdout:
              'record=parameter step_id=placement id=place.target_density type=float applies_to=placement value_literal=0.6 default_literal=0.5',
          }
        })

      await expect(
        service.readWorkspaceStepConfigurationForDirectory(directory, 'placement'),
      ).rejects.toThrow('Workspace revision changed while reading step parameters.')
      expect(run).toHaveBeenCalledTimes(3)
      expect(snapshot).toHaveBeenCalledTimes(6)
    },
  )

  it('rejects a copied workspace directory whose manifest binding does not match before invoking ECC CLI', async () => {
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-copied-workspace-'))
    temporaryDirectories.push(projectRoot)
    const liveDir = join(projectRoot, 'ws_a')
    const copiedUndeclaredDir = join(projectRoot, 'ws_a_copy')
    const declaredOtherDir = join(projectRoot, 'ws_b')
    await mkdir(join(projectRoot, 'home'), { recursive: true })
    await mkdir(join(liveDir, 'home'), { recursive: true })
    await mkdir(join(copiedUndeclaredDir, 'home'), { recursive: true })
    await mkdir(join(declaredOtherDir, 'home'), { recursive: true })
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project',
        name: 'demo',
        design_name: 'gcd',
        root_path: projectRoot,
        base_design: {},
        objectives: {},
        workspaces: [
          { workspace_id: 'ws_a', workspace_path: 'ws_a', status: 'running' },
          { workspace_id: 'ws_b', workspace_path: 'ws_b', status: 'running' },
        ],
      }),
    )
    const copiedSnapshot = JSON.stringify({
      schemaVersion: 6,
      workspaceId: 'ws_a',
      workspaceRevision: 11,
      cause: 'workspace.updated',
      flow: { steps: [{ name: 'placement', state: 'Pending' }] },
      parameters: {},
      metrics: [],
      artifacts: [],
      checklist: { items: [] },
      signoffAssessment: { status: 'ready', groups: [], risks: [] },
      timingPreview: { issues: [], issueCount: 0, issuesTruncated: false },
      hotspotPreview: { hotspots: [], hotspotCount: 0, hotspotsTruncated: false },
    })
    await writeFile(
      join(projectRoot, 'home', 'engineering-snapshot.json'),
      copiedSnapshot,
    )
    await writeFile(
      join(copiedUndeclaredDir, 'home', 'engineering-snapshot.json'),
      copiedSnapshot,
    )
    await writeFile(
      join(declaredOtherDir, 'home', 'engineering-snapshot.json'),
      copiedSnapshot,
    )
    const run = vi.spyOn(EccCliProcess.prototype, 'run')

    await expect(
      service.readWorkspaceStepConfigurationForDirectory(
        copiedUndeclaredDir,
        'placement',
      ),
    ).rejects.toThrow('Workspace project could not be discovered.')
    await expect(
      service.readWorkspaceStepConfigurationForDirectory(projectRoot, 'placement'),
    ).rejects.toThrow('Project Manifest does not declare this Workspace.')
    await expect(
      service.readWorkspaceStepConfigurationForDirectory(declaredOtherDir, 'placement'),
    ).rejects.toThrow('ENGINEERING_WORKSPACE_ID_MISMATCH')
    expect(run).not.toHaveBeenCalled()
  })

  it('retries a transient workspace lock with the identical revision and command', async () => {
    const service = serviceWithSession(10)
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockRejectedValueOnce(
        new EccCliCommandError(20, '', 'kind=error error=workspace_busy'),
      )
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: 'status=applied workspace_revision=11',
      })
    await expect(
      service.updateWorkspaceStepConfiguration({
        commandId: 'save',
        expectedWorkspaceRevision: 10,
        workspaceHandle: 'handle-1',
        stepId: 'placement',
        parameters: { 'place.target_density': 0.6 },
      }),
    ).resolves.toMatchObject({ workspaceRevision: 11 })
    expect(run.mock.calls[1]).toEqual(run.mock.calls[0])
  })

  it.each(['', 'status=applied\n'])(
    'rejects a missing param apply revision receipt (%j) without adopting the disk revision',
    async (stdout) => {
      const service = serviceWithSession(10)
      let diskRevision = 10
      const snapshot = vi
        .spyOn(
          await import('./engineeringSnapshotReader'),
          'readPersistedEngineeringSnapshot',
        )
        .mockImplementation(async () => ({ workspaceRevision: diskRevision }) as never)
      vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async () => {
        // The requested commit is followed by another writer before ECC exits.
        diskRevision = 12
        return { exitCode: 0, stderr: '', stdout }
      })

      await expect(
        service.updateWorkspaceStepConfiguration({
          commandId: 'first-batch',
          expectedWorkspaceRevision: 10,
          workspaceHandle: 'handle-1',
          stepId: 'placement',
          parameters: { 'place.target_density': 0.6 },
        }),
      ).rejects.toThrow(
        'ECC param apply did not return a committed Workspace Revision receipt.',
      )
      expect(diskRevision).toBe(12)
      expect(snapshot).not.toHaveBeenCalled()
      await expect(
        service.updateWorkspaceConfiguration({
          commandId: 'check-session',
          expectedWorkspaceRevision: 10,
          workspaceHandle: 'handle-1',
          configuration: { design: {}, parameters: {}, pdk: {} },
        }),
      ).resolves.toMatchObject({ workspaceRevision: 10 })
    },
  )

  it.each([
    'status=applied workspace="/projects/demo workspace_revision=999" workspace_revision=11',
    '[{"status":"applied","workspace_revision":11}]',
  ])('returns the revision committed under the workspace lock (%s)', async (stdout) => {
    const service = serviceWithSession()
    let diskRevision = 10
    const snapshot = vi
      .spyOn(
        await import('./engineeringSnapshotReader'),
        'readPersistedEngineeringSnapshot',
      )
      .mockImplementation(async () => ({ workspaceRevision: diskRevision }) as never)
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      const expectedRevision = Number(args[args.indexOf('--expected-revision') + 1])
      if (expectedRevision !== diskRevision) {
        throw new EccCliCommandError(21, '', 'kind=error error=revision_conflict')
      }
      expect(expectedRevision).toBe(10)
      // ECC committed 11, released the lock, and another writer committed 12
      // before the process returned its receipt.
      diskRevision = 12
      return { exitCode: 0, stderr: '', stdout }
    })
    const request = {
      workspaceHandle: 'handle-1',
      stepId: 'placement',
      parameters: { 'place.target_density': 0.6 },
      commandId: 'first-batch',
      expectedWorkspaceRevision: 10,
    }
    const first = await service.updateWorkspaceStepConfiguration(request)
    expect(first.workspaceRevision).toBe(11)
    expect(snapshot).not.toHaveBeenCalled()
    await expect(
      service.updateWorkspaceStepConfiguration({
        ...request,
        commandId: 'second-batch',
        expectedWorkspaceRevision: first.workspaceRevision,
      }),
    ).rejects.toMatchObject({ code: 'revision_conflict', exitCode: 21 })
    expect(diskRevision).toBe(12)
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
      stepId: 'macro_placement',
      workspaceHandle: 'handle-1',
    })

    expect(runWorkspaceMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        '--step',
        'macro_placement',
        '--commit-step-output',
        '--set',
        'macro.placements=[]',
      ]),
    )
  })

  it('reads ECCDB history and adopts a restored database without a legacy manifest', async () => {
    const service = serviceWithSession()
    const directory = await mkdtemp(join(tmpdir(), 'ecc-route-restore-'))
    temporaryDirectories.push(directory)
    ;(service as any).sessions.get('handle-1').directory = directory
    const db = join(directory, 'design.edb')
    await writeFile(db, 'EDB')
    const result = { database_path: db, workspace_revision: 5, ok: true }
    const history = {
      schema_version: 2,
      step: 'routing',
      backend: 'eccdb',
      ops: [
        { revision: 1, applied_count: 2 },
        { revision: 3, applied_count: 1 },
      ],
    }
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify([history]),
      })
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: JSON.stringify([result]) })
    await expect(service.readLayoutEditHistory('handle-1', 'routing')).resolves.toEqual({
      count: 3,
      revisions: [1, 3],
    })
    await expect(
      service.resetLayoutWireEdits({
        workspaceHandle: 'handle-1',
        step: 'routing',
        commandId: 'undo-1',
        expectedWorkspaceRevision: 4,
        previous: true,
      }),
    ).resolves.toMatchObject({ database_path: db, workspace_revision: 5 })
    expect(run.mock.calls[1]?.[0].slice(0, 3)).toEqual(['edit', 'reset', '--previous'])
  })

  it('passes wire patches on stdin, verifies without mutation, and adopts committed revisions', async () => {
    const service = serviceWithSession()
    const directory = await mkdtemp(join(tmpdir(), 'ecc-wire-edit-'))
    temporaryDirectories.push(directory)
    ;(service as any).sessions.get('handle-1').directory = directory
    const manifest = join(directory, 'geometry.manifest')
    await writeFile(manifest, '')
    const result = {
      applied_count: 1,
      diagnostics: [],
      summary: { wires_added: 1 },
      geometry_manifest_path: manifest,
      workspace_revision: 5,
    }
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: JSON.stringify([result]) })
    const scope = { workspaceHandle: 'handle-1', step: 'routing' }
    const patch = {
      schema_version: 1,
      units: 'dbu',
      ops: [
        {
          op: 'add_wire',
          domain: 'net',
          net: 'clk',
          layer: 'M1',
          points: [
            [10, 20],
            [30, 20],
          ],
        },
      ],
    } satisfies import('@ecos-studio/shared').EccLayoutEditPatch
    const mutation = { ...scope, expectedWorkspaceRevision: 4, commandId: 'wire-1' }
    const args = [
      '--project',
      '/projects/demo',
      '--workspace',
      'ws_1',
      '--step',
      'routing',
    ]
    const options = { cwd: '/projects/demo', stdin: JSON.stringify(patch) }
    await expect(
      service.verifyLayoutWireEdits({ ...scope, patch }),
    ).resolves.toMatchObject({ ok: true, summary: { wires_added: 1 } })
    expect(run).toHaveBeenLastCalledWith(
      ['edit', 'verify', '-', ...args, '--json'],
      options,
    )
    expect((service as any).sessions.get('handle-1').workspaceRevision).toBe(4)
    await expect(
      service.applyLayoutWireEdits({ ...mutation, patch }),
    ).resolves.toMatchObject(result)
    expect(run).toHaveBeenLastCalledWith(
      [
        'edit',
        'apply',
        '-',
        ...args,
        '--commit-step-output',
        '--expected-revision',
        '4',
        '--command-id',
        'wire-1',
        '--no-wait',
        '--json',
      ],
      options,
    )
    expect((service as any).sessions.get('handle-1').workspaceRevision).toBe(5)
    run.mockResolvedValueOnce({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ ...result, workspace_revision: 6 }),
    })
    await expect(
      service.resetLayoutWireEdits({
        ...mutation,
        expectedWorkspaceRevision: 5,
        commandId: 'reset-1',
      }),
    ).resolves.toMatchObject({ workspace_revision: 6 })
    expect(run).toHaveBeenLastCalledWith(
      [
        'edit',
        'reset',
        ...args,
        '--expected-revision',
        '5',
        '--command-id',
        'reset-1',
        '--no-wait',
        '--json',
      ],
      { cwd: '/projects/demo' },
    )
    expect((service as any).sessions.get('handle-1').workspaceRevision).toBe(6)
  })

  it('preserves structured verification failures from ECC', async () => {
    const service = serviceWithSession()
    const result = {
      kind: 'error',
      ok: false,
      diagnostics: [
        { severity: 'error', code: 'target_not_found', message: 'Unknown target' },
      ],
      summary: {},
    }
    vi.spyOn(EccCliProcess.prototype, 'run').mockRejectedValue(
      new EccCliCommandError(1, '', JSON.stringify([result])),
    )
    const request = {
      workspaceHandle: 'handle-1',
      step: 'routing',
      patch: { schema_version: 1 as const, units: 'dbu' as const, ops: [] },
    }
    await expect(service.verifyLayoutWireEdits(request)).resolves.toMatchObject({
      ok: false,
      diagnostics: result.diagnostics,
    })
    await expect(
      service.applyLayoutWireEdits({
        ...request,
        commandId: 'bad',
        expectedWorkspaceRevision: 4,
      }),
    ).resolves.toMatchObject({ ok: false, diagnostics: result.diagnostics })
    expect((service as any).sessions.get('handle-1').workspaceRevision).toBe(4)
  })

  it.each([20, 21, 2])(
    'preserves ECC edit failure %s and the previous revision',
    async (code) => {
      const service = serviceWithSession()
      const label =
        code === 20 ? 'workspace_busy' : code === 21 ? 'revision_conflict' : 'invalid'
      const error = new EccCliCommandError(
        code,
        'loader warning',
        JSON.stringify([{ kind: 'error', error: label, reason: 'layout edit failed' }]),
      )
      expect(error).toMatchObject({
        code: label,
        exitCode: code,
        message: label + ': layout edit failed',
      })
      vi.spyOn(EccCliProcess.prototype, 'run').mockRejectedValue(error)
      await expect(
        service.applyLayoutWireEdits({
          workspaceHandle: 'handle-1',
          step: 'routing',
          patch: { schema_version: 1, units: 'dbu', ops: [] },
          expectedWorkspaceRevision: 4,
          commandId: 'wire-1',
        }),
      ).rejects.toBe(error)
      expect((service as any).sessions.get('handle-1').workspaceRevision).toBe(4)
    },
  )

  it('imports viewer macro placements without requiring a previously published macro_placement step output', async () => {
    const service = serviceWithSession()
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    vi.spyOn(service as any, 'refreshSessionRevision').mockResolvedValue(undefined)

    await service.importMacroPlacements({
      commandId: 'viewer-save-1',
      commitStepOutput: true,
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
        '--plain',
      ],
      {
        cwd: '/projects/demo',
        stdin: 'placeInstance u_ram0 10 20 R0\n',
      },
    )
  })
})

describe('ECC CLI DEF View', () => {
  it.each(['design.edb', 'layout.edb', 'geometry/geometry.manifest'])(
    'reuses the open Workspace and returns DEF View geometry from %s',
    async (filename) => {
      const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-defview-'))
      temporaryDirectories.push(projectRoot)
      const workspaceDirectory = join(projectRoot, 'ws_1')
      const defPath = join(projectRoot, 'selected.def.gz')
      const geometryManifestPath = join(workspaceDirectory, 'defview', 'output', filename)
      await writeFile(defPath, 'VERSION 5.8 ;\n')
      const commands: string[][] = []
      vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
        commands.push([...args])
        await mkdir(join(workspaceDirectory, 'defview', 'output', 'geometry'), {
          recursive: true,
        })
        await writeFile(geometryManifestPath, 'geometry')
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

      const result = service.defView({ defPath, workspaceHandle: 'handle-1' })
      if (filename.endsWith('.edb')) {
        await expect(result).resolves.toEqual({
          defPath,
          directory: join(workspaceDirectory, 'defview'),
          geometryManifestPath,
          workspaceHandle: 'handle-1',
        })
      } else {
        await expect(result).rejects.toThrow(
          'DEF View did not generate an authoritative ECCDB design',
        )
      }
      expect(commands).toEqual([
        workspaceDefViewArgs({ defPath, projectRoot, workspaceId: 'ws_1' }),
      ])
    },
  )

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
      'design.edb',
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
        await writeFile(geometryManifestPath, 'fixture design')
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

    releaseFirst()
    await expect(first).resolves.toMatchObject({ geometryManifestPath })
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

  it.each([false, true])(
    'updates execution in place with parameter changes = %s',
    async (withParameters) => {
      const input = request()
      const oldSpec = {
        ...input.workspaceSpec,
        inputs: [],
        flow: { stepSubprocess: !withParameters },
      }
      const workspaceSpec = {
        ...oldSpec,
        flow: { stepSubprocess: withParameters },
        parameters: withParameters ? { 'place.density': 0.5 } : {},
      }
      vi.spyOn(await import('./persistedState'), 'readProjectManifest').mockResolvedValue(
        {
          workspaces: [{ workspace_id: 'ws_1', workspace_path: '/projects/demo/ws_1' }],
        } as never,
      )
      let revision = 4
      const run = vi
        .spyOn(EccCliProcess.prototype, 'run')
        .mockImplementation(async (args) => {
          if (args[0] === 'version') return contract
          expect(args[args.indexOf('--expected-revision') + 1]).toBe(String(revision++))
          return {
            exitCode: 0,
            stderr: '',
            stdout:
              args[0] === 'param' && args[1] === 'apply'
                ? `status=applied workspace_revision=${revision}\n`
                : '',
          }
        })
      vi.spyOn(
        await import('./engineeringSnapshotReader'),
        'readPersistedEngineeringSnapshot',
      ).mockImplementation(
        async () =>
          ({
            parameters: {},
            workspaceRevision: revision,
            workspaceSpec: oldSpec,
            workspaceBindings: input.workspaceBindings,
          }) as never,
      )
      await serviceWithSession().updateWorkspace({
        commandId: 'update',
        workspaceHandle: 'handle-1',
        expectedWorkspaceRevision: 4,
        retainBackup: false,
        workspaceSpec,
        workspaceBindings: input.workspaceBindings,
      })
      const args = run.mock.calls.map(([args]) => args)
      expect(args[1]).toEqual([
        'workspace',
        'execution',
        'ws_1',
        '--project',
        '/projects/demo',
        withParameters ? '--step-subprocess' : '--no-step-subprocess',
        '--expected-revision',
        '4',
        '--command-id',
        'update:execution',
        '--no-wait',
      ])
      expect(args.map((args) => args.slice(0, 2))).toEqual([
        ['version', '--json'],
        ['workspace', 'execution'],
        ...(withParameters ? [['param', 'apply']] : []),
        ['workspace', 'reset-flow'],
      ])
    },
  )

  it('refreshes from selected inputs without changing the owning project and registers its backup', async () => {
    const input = request()
    vi.spyOn(await import('./persistedState'), 'readProjectManifest').mockResolvedValue({
      project_id: 'demo',
      workspaces: [{ workspace_id: 'ws_1', workspace_path: '/projects/demo/ws_1' }],
    } as never)
    const commands: string[][] = []
    vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'version') return contract
      commands.push([...args])
      if (args[1] === 'refresh') {
        const root = args[args.indexOf('--project') + 1]!
        expect(root).not.toBe('/projects/demo')
        const declarations = JSON.parse(
          await readFile(join(root, 'project.json'), 'utf8'),
        )
        expect(declarations.base_design).toMatchObject({
          sdc: '/inputs/design.sdc',
          rtl_list: ['/inputs/design.v'],
          top_module: 'gcd_top',
        })
        return {
          exitCode: 0,
          stderr: '',
          stdout:
            'workspace_id=ws_1 status=refreshed workspace=/projects/demo/ws_1 workspace_revision=5 backup=/projects/demo/.ws_1.replace-backup-1\n',
        }
      }
      if (args[0] === 'param' && args[1] === 'apply') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: 'status=applied workspace_revision=6\n',
        }
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    })
    const readSnapshot = vi.spyOn(
      await import('./engineeringSnapshotReader'),
      'readPersistedEngineeringSnapshot',
    )
    readSnapshot
      .mockResolvedValueOnce({
        parameters: {},
        workspaceBindings: input.workspaceBindings,
        workspaceRevision: 4,
        workspaceSpec: input.workspaceSpec,
      } as never)
      .mockResolvedValueOnce({ workspaceRevision: 5 } as never)
    const update: EccWorkspaceUpdateRequest = {
      commandId: 'update-1',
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
      ['workspace', 'refresh'],
      ['workspace', 'import'],
      ['workspace', 'archive'],
      ['param', 'apply'],
    ])
    expect(commands[0]).toContain('--keep-backup')
    expect(commands[0]).not.toContain('--force')
    expect(commands[3]).toEqual([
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
      '--plain',
      '--set',
      'design.frequency_mhz=500',
      '--set',
      'place.density=0.63',
    ])
  })
})

describe('ECC CLI workspace refresh legacy RTL recovery', () => {
  async function serviceWithLegacyWorkspace() {
    const root = await mkdtemp(join(tmpdir(), 'ecc-refresh-recovery-'))
    temporaryDirectories.push(root)
    const workspace = join(root, 'ws_1')
    await mkdir(join(workspace, 'origin'), { recursive: true })
    await writeFile(join(workspace, 'origin', 'gcd.v'), 'module gcd(); endmodule')
    await writeFile(join(workspace, 'origin', 'gcd.sdc'), 'create_clock')
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    ;(service as any).sessions.set('handle-1', {
      directory: workspace,
      handle: 'handle-1',
      projectRoot: root,
      workspaceId: 'ws_1',
      workspaceRevision: 36,
    })
    vi.spyOn(
      await import('./engineeringSnapshotReader'),
      'readPersistedEngineeringSnapshot',
    ).mockResolvedValue({ workspaceRevision: 37 } as never)
    return { root, workspace, service }
  }

  const MISSING_RTL_ERROR = () =>
    new EccCliCommandError(
      1,
      'kind=error error=step_input_missing step_input_missing: Synthesis requires design.rtl',
      '',
    )

  it('imports workspace origin RTL into the project and retries the refresh', async () => {
    const { root, workspace, service } = await serviceWithLegacyWorkspace()
    let refreshAttempts = 0
    const run = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockImplementation(async (args) => {
        if (args[0] === 'workspace' && args[1] === 'refresh') {
          refreshAttempts += 1
          if (refreshAttempts === 1) throw MISSING_RTL_ERROR()
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      })

    await expect(
      service.refreshConfig({ workspaceHandle: 'handle-1' }),
    ).resolves.toMatchObject({
      directory: workspace,
      refreshed: true,
      workspaceRevision: 37,
    })
    expect(refreshAttempts).toBe(2)
    expect(run).toHaveBeenCalledWith(
      [
        'rtl',
        'import',
        '--project',
        root,
        '--verilog',
        join(workspace, 'origin', 'gcd.v'),
        '--plain',
      ],
      { cwd: root },
    )
  })

  it('surfaces unrelated refresh failures without importing RTL', async () => {
    const { service } = await serviceWithLegacyWorkspace()
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async () => {
      throw new EccCliCommandError(1, 'kind=error error=derived_configs_modified', '')
    })

    await expect(service.refreshConfig({ workspaceHandle: 'handle-1' })).rejects.toThrow(
      'derived_configs_modified',
    )
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls.some((call) => call[0][0] === 'rtl')).toBe(false)
  })

  it('keeps the original failure when the workspace has no origin RTL', async () => {
    const { workspace, service } = await serviceWithLegacyWorkspace()
    const { rm } = await import('node:fs/promises')
    await rm(join(workspace, 'origin', 'gcd.v'), { force: true })
    const run = vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async () => {
      throw MISSING_RTL_ERROR()
    })

    await expect(service.refreshConfig({ workspaceHandle: 'handle-1' })).rejects.toThrow(
      'requires design.rtl',
    )
    expect(run).toHaveBeenCalledTimes(1)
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
  it('does not overlap slow process inspections and resumes on the next tick', async () => {
    vi.useFakeTimers()
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    const inspection = Promise.withResolvers<void>()
    const inspect = vi.fn(() => inspection.promise)
    service['inspectTrackedProcess'] = inspect
    const poller = service['pollOperation'](
      {} as Parameters<(typeof service)['pollOperation']>[0],
    )
    try {
      await vi.advanceTimersByTimeAsync(15_000)
      expect(inspect).toHaveBeenCalledOnce()
      inspection.resolve()
      await vi.advanceTimersByTimeAsync(5000)
      expect(inspect).toHaveBeenCalledTimes(2)
    } finally {
      clearInterval(poller)
      vi.useRealTimers()
    }
  })
  const entry = {
    run_id: 'run-1',
    runtime_id: 'runtime-1',
    pid: 222,
  } as import('@ecos-studio/shared').ProjectRuntimeProcessEntry

  it.each([
    ['Synthesis', 'synthesis'],
    ['MacroPlacement', 'macro_placement'],
    ['Route', 'routing'],
    ['Sizer', 'timing_optimization'],
    ['custom', 'custom'],
  ])(
    'passes the workspace step for %s to --only and reports early CLI stderr',
    async (requested, expected) => {
      const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-step-launch-'))
      temporaryDirectories.push(projectRoot)
      const directory = join(projectRoot, 'ws_1')
      await mkdir(join(directory, 'home'), { recursive: true })
      await writeFile(
        join(projectRoot, 'project.json'),
        JSON.stringify({
          schema_version: 1,
          project_id: 'project',
          name: 'demo',
          design_name: 'demo',
          root_path: projectRoot,
          base_design: {},
          objectives: {},
          workspaces: [],
        }),
      )
      await writeFile(
        join(directory, 'home', 'flow.json'),
        JSON.stringify({
          schema_version: 1,
          steps: [
            'pre_floorplan',
            'macro_placement',
            'synthesis',
            'routing',
            'timing_optimization',
          ].map((name) => ({ name, state: 'Pending' })),
        }),
      )
      vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          schema_version: 2,
          runtime: 'ECC CLI',
          cli_contract: 1,
        }),
      })
      const service = new EccCliRuntimeService({
        resolveLaunch: async () => ({
          command: process.execPath,
          args: [
            '-e',
            "console.error('Cannot run', process.argv[process.argv.indexOf('--only') + 1]); process.exitCode = 2",
            '--',
          ],
        }),
      })
      service['sessions'].set('handle', {
        handle: 'handle',
        projectId: 'project-1',
        workspaceId: 'ws_1',
        workspaceRevision: 1,
        projectRoot,
        directory,
      })
      await expect(
        service.startStepOperation({
          workspaceHandle: 'handle',
          step: requested,
          expectedWorkspaceRevision: 1,
          idempotencyKey: 'test',
        }),
      ).rejects.toMatchObject({
        code: 'ECC_RUN_START_FAILED',
        message: `ECC CLI exited before registering the run (status 2): Cannot run ${expected}`,
      })
    },
  )

  it.each([
    [{ resume: true }, ['--resume']],
    [
      { fromStep: 'preFloorplan', toStep: 'route' },
      ['--from', 'pre_floorplan', '--to', 'routing'],
    ],
    [{ toStep: 'drc' }, ['--resume', '--to', 'drc']],
  ] as const)('launches managed flow with selectors %j', async (options, selector) => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-selectors-'))
    temporaryDirectories.push(projectRoot)
    const directory = join(projectRoot, 'ws_1')
    await mkdir(join(directory, 'home'), { recursive: true })
    await writeFile(
      join(directory, 'home', 'flow.json'),
      JSON.stringify({
        schema_version: 1,
        steps: ['pre_floorplan', 'routing', 'drc'].map((name) => ({
          name,
          state: 'Unstart',
        })),
      }),
    )
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'test-runtime',
    })
    vi.spyOn(service as any, 'ensureContract').mockResolvedValue(undefined)
    service['sessions'].set('handle', {
      directory,
      projectId: 'project-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
      handle: 'handle',
    })
    const spawn = vi
      .spyOn(EccCliProcess.prototype, 'spawnDetached')
      .mockRejectedValue(new Error('captured launch'))
    await expect(
      service.startFlowOperation({
        workspaceHandle: 'handle',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'test',
        ...options,
      }),
    ).rejects.toThrow('captured launch')
    expect(service.isWorkspaceRuntimeActive(directory)).toBe(false)
    const args = spawn.mock.calls[0]![0]
    const runId = args[args.indexOf('--run-id') + 1]
    expect(runId).toBeTruthy()
    expect(args).toEqual([
      'run',
      '--project',
      projectRoot,
      '--workspace',
      'ws_1',
      '--expected-revision',
      '1',
      '--no-wait',
      '--run-id',
      runId,
      '--runtime-id',
      'test-runtime',
      '--log-file',
      `log/${runId}.log`,
      '--command-id',
      'test',
      ...selector,
    ])
  })

  it('deduplicates project reconcile and waits for it before starting a run', async () => {
    const projectRoot = await realpath(await mkdtemp(join(tmpdir(), 'ecc-reconcile-')))
    temporaryDirectories.push(projectRoot)
    const directory = join(projectRoot, 'ws_1')
    await mkdir(join(directory, 'home'), { recursive: true })
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'project-1',
        name: 'demo',
        design_name: 'gcd',
        root_path: projectRoot,
        base_design: {},
        objectives: {},
        workspaces: [{ workspace_id: 'ws_1', workspace_path: directory }],
      }),
    )
    await writeFile(
      join(directory, 'home', 'flow.json'),
      JSON.stringify({ steps: [{ name: 'macro_placement', state: 'Unstart' }] }),
    )
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'test-runtime',
    })
    vi.spyOn(service as any, 'ensureContract').mockResolvedValue(undefined)
    service['sessions'].set('handle', {
      directory,
      projectId: 'project-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
      handle: 'handle',
    })
    let finishReconcile!: () => void
    const reconcileGate = new Promise<void>((resolve) => {
      finishReconcile = resolve
    })
    const events: string[] = []
    const runSpy = vi
      .spyOn(EccCliProcess.prototype, 'run')
      .mockImplementation(async (args) => {
        if (args[0] === 'project' && args[1] === 'reconcile') {
          events.push('reconcile:start')
          await reconcileGate
          events.push('reconcile:end')
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      })
    const spawnSpy = vi
      .spyOn(EccCliProcess.prototype, 'spawnDetached')
      .mockImplementation(async () => {
        events.push('run:spawn')
        throw new Error('captured launch')
      })

    const loadA = service.loadProjectManifest(projectRoot)
    const loadB = service.loadProjectManifest(projectRoot)
    await vi.waitFor(() => expect(events).toEqual(['reconcile:start']))
    const runPromise = service
      .startStepOperation({
        workspaceHandle: 'handle',
        expectedWorkspaceRevision: 1,
        idempotencyKey: 'step-1',
        step: 'macro_placement',
      })
      .catch((error: Error) => error)

    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(
      runSpy.mock.calls.filter(
        ([args]) => args[0] === 'project' && args[1] === 'reconcile',
      ),
    ).toHaveLength(1)

    finishReconcile()
    const [manifestA, manifestB, runError] = await Promise.all([loadA, loadB, runPromise])
    expect(manifestA.project_id).toBe('project-1')
    expect(manifestB.project_id).toBe('project-1')
    expect(runError).toBeInstanceOf(Error)
    expect((runError as Error).message).toBe('captured launch')
    expect(events).toEqual(['reconcile:start', 'reconcile:end', 'run:spawn'])
  })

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
        name: 'Synthesis',
        peakMemory: 68.3,
        runtime: '0:0:19',
        state: 'Success',
        tool: 'yosys',
      },
      {
        name: 'place',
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
          step.name === 'place'
            ? { ...step, peakMemory: 190.2, runtime: '0:0:48', state: 'Success' }
            : step,
        ),
      }),
    ).toBe(false)
  })

  it('reports an exited ECC process as idle and propagates other inspection failures', async () => {
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'runtime-1',
    })
    const inspect = () => service.isProjectProcessAlive('/project', 'ws_1', 'run-1')
    const run = vi.spyOn(EccCliProcess.prototype, 'run')
    for (const error of [
      new EccCliCommandError(22, '', ''),
      new EccCliCommandError(1, 'process_not_found', ''),
      new EccCliCommandError(1, '', '[{"kind":"error","error":"process_not_found"}]'),
    ]) {
      run.mockRejectedValueOnce(error)
      await expect(inspect()).resolves.toBe(false)
    }
    const failure = new EccCliCommandError(1, 'permission denied', '')
    run.mockRejectedValueOnce(failure)
    await expect(inspect()).rejects.toBe(failure)
  })

  it.each(['run record', 'telemetry'])(
    'refreshes through polling and settles failure from the %s',
    async (failureSource) => {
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
      const writeFlow = (steps: unknown[]) =>
        writeFile(
          join(workspaceDirectory, 'home', 'flow.json'),
          JSON.stringify({ schema_version: 1, steps }),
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
      vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
        exitCode: 0,
        stderr: '',
        stdout: '',
      })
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

      const events = vi.fn()
      service.onEvent(events)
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

      const tracked = (service as any).operations.get(runId)
      await tracked.watcher.close()
      tracked.watcher = null
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'operation.progress',
          data: expect.not.objectContaining({ stepCommitted: true }),
        }),
      )
      events.mockClear()
      await mkdir(join(workspaceDirectory, 'log'), { recursive: true })
      await writeFile(
        join(workspaceDirectory, 'log', runId + '.events.jsonl'),
        JSON.stringify({
          schema_version: 1,
          run_id: runId,
          event: 'stage.updated',
          step: 'Synthesis',
          message: 'mapping',
          data: { name: 'map', state: 'Ongoing' },
        }) + '\n',
      )
      await (service as any).refreshOperation(tracked)
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({ phase: 'stage.updated' }),
      )
      expect(events).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ stepCommitted: true }),
        }),
      )
      events.mockClear()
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
        { name: 'drc', state: 'Ongoing', tool: 'ecc' },
      ])

      await (service as any).inspectTrackedProcess(tracked)
      expect(service.operationProjection().operations).toEqual([
        expect.objectContaining({
          currentStep: 'place',
          ongoingSteps: ['place', 'drc'],
          flow: {
            steps: [
              expect.objectContaining({ name: 'Synthesis', state: 'Success' }),
              expect.objectContaining({
                name: 'place',
                peakMemory: 120,
                state: 'Ongoing',
              }),
              expect.objectContaining({ name: 'drc', state: 'Ongoing' }),
            ],
          },
        }),
      ])
      expect(events).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: 'operation.progress',
          data: expect.objectContaining({
            stepCommitted: true,
            committedSteps: ['Synthesis'],
            workspaceRevision: expect.any(Number),
          }),
        }),
      )
      events.mockClear()
      await (service as any).refreshOperation(tracked)
      expect(events).not.toHaveBeenCalled()
      clearInterval(tracked.poller)
      const manifest = JSON.parse(
        await readFile(join(projectRoot, 'project.json'), 'utf8'),
      )
      manifest.runtime_processes = {}
      await writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))
      const error = { code: 'flow_failed', message: 'Missing RTL input' }
      if (failureSource === 'run record') {
        await writeFlow([{ name: 'Synthesis', state: 'Unstart', tool: 'yosys' }])
        await writeFile(
          join(workspaceDirectory, 'log', runId + '.run.json'),
          JSON.stringify({ run_id: runId, state: 'failed', error }),
        )
      } else {
        await writeFlow([{ name: 'Synthesis', state: 'Success', tool: 'yosys' }])
        await writeFile(
          join(workspaceDirectory, 'log', runId + '.events.jsonl'),
          JSON.stringify({
            schema_version: 1,
            run_id: runId,
            event: 'step.finished',
            step: 'Synthesis',
            data: { failure: error },
          }) + '\n',
          { flag: 'a' },
        )
      }
      // Fill the history; finishing this run should evict only its oldest outcome.
      for (let i = 0; i < 64; i++) {
        const operation = {
          ...tracked.operation,
          operationId: `past-${i}`,
          state: 'failed',
        }
        service['outcomes'].push(operation)
        service['operations'].set(operation.operationId, {
          ...tracked,
          operation,
          poller: null,
        })
      }
      await (service as any).refreshOperation(tracked)
      expect(service['operations'].has('past-63')).toBe(false)
      expect(service['operations'].has('past-62')).toBe(true)
      expect(service['operations'].has(runId)).toBe(true)
      expect(service['operations'].size).toBe(64)
      expect(service.operationProjection().outcomes[0]).toMatchObject({
        state: 'failed',
        error,
      })
      await service.shutdown()
    },
  )

  it.each([
    ['cancelled', true, 'Ongoing'],
    ['interrupted', false, 'Incomplete'],
  ] as const)(
    'preserves %s terminal state even when run record reports failure',
    async (expectedState, requestedCancel, stepState) => {
      const projectRoot = await mkdtemp(
        join(tmpdir(), 'ecc-runtime-terminal-precedence-'),
      )
      temporaryDirectories.push(projectRoot)
      const workspaceDirectory = join(projectRoot, 'ws_1')
      await mkdir(join(workspaceDirectory, 'home'), { recursive: true })
      await mkdir(join(workspaceDirectory, 'log'), { recursive: true })
      const runId = '33333333-3333-4333-8333-333333333333'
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
      await writeFile(
        join(workspaceDirectory, 'home', 'flow.json'),
        JSON.stringify({
          schema_version: 1,
          steps: [{ name: 'macro_placement', state: 'Ongoing', tool: 'ecc' }],
        }),
      )
      vi.spyOn(EccCliProcess.prototype, 'run').mockResolvedValue({
        exitCode: 0,
        stderr: '',
        stdout: '',
      })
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
      const tracked = (service as any).operations.get(runId)
      await tracked.watcher.close()
      tracked.watcher = null
      clearInterval(tracked.poller)
      tracked.requestedCancel = requestedCancel

      const manifest = JSON.parse(
        await readFile(join(projectRoot, 'project.json'), 'utf8'),
      )
      manifest.runtime_processes = {}
      await writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))
      await writeFile(
        join(workspaceDirectory, 'home', 'flow.json'),
        JSON.stringify({
          schema_version: 1,
          steps: [{ name: 'macro_placement', state: stepState, tool: 'ecc' }],
        }),
      )
      await writeFile(
        join(workspaceDirectory, 'log', runId + '.run.json'),
        JSON.stringify({
          run_id: runId,
          state: 'failed',
          error: { code: 'flow_failed', message: 'Manual macro placement is required' },
        }),
      )
      await (service as any).refreshOperation(tracked)
      expect(service.operationProjection().outcomes[0]).toMatchObject({
        state: expectedState,
        error: null,
      })
      await service.shutdown()
    },
  )

  it('adopts a registered CLI flow when the background projection refreshes', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecc-runtime-adopt-flow-'))
    temporaryDirectories.push(projectRoot)
    const workspaceDirectory = join(projectRoot, 'ws_1')
    await mkdir(join(workspaceDirectory, 'home'), { recursive: true })
    const runId = '22222222-2222-4222-8222-222222222222'
    const timestamp = '2026-09-28T00:00:00.000Z'
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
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
      }),
    )
    await writeFile(
      join(workspaceDirectory, 'home', 'flow.json'),
      JSON.stringify({
        schema_version: 1,
        steps: [
          {
            name: 'Synthesis',
            state: 'Ongoing',
            tool: 'yosys',
            runtime: '',
            'peak memory (mb)': 64,
          },
        ],
      }),
    )
    const service = new EccCliRuntimeService({
      resolveLaunch: vi.fn(),
      runtimeId: 'runtime-1',
    })
    vi.spyOn(service as any, 'processIsAlive').mockResolvedValue(true)
    ;(service as any).sessions.set('handle-1', {
      directory: workspaceDirectory,
      handle: 'handle-1',
      projectRoot,
      workspaceId: 'ws_1',
      workspaceRevision: 1,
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
})
