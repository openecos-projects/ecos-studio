import type { EccWorkspaceCreateRequest } from '@ecos-studio/shared'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EccCliCommandError, EccCliProcess } from './cliProcess'
import { EccCliRuntimeService, workspaceCreateCommands } from './runtimeService'
import { scaffoldDesignTemplate } from '../studioSourcesService'

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  )
})

const VERSION = JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 })
const TIMING_TEMPLATE = 'timing_constraints_template.tcl'
const DEFAULT_TIMING = `
primary_clocks = 'create_clock -name CLK_clk -period 10 [get_ports clk]'
generated_clocks = ''
clock_groups = ''
io_constraints = ''
timing_exceptions = ''
`

type Handler = (args: string[]) => Promise<string | Error> | string | Error

function mockCli(handler: Handler) {
  const commands: string[][] = []
  vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
    if (args[0] === 'version') return { exitCode: 0, stderr: '', stdout: VERSION }
    if (args.includes('--dry-run'))
      throw new EccCliCommandError(2, 'No such option: --dry-run', '')
    commands.push([...args])
    const reply = await handler([...args])
    if (reply instanceof Error) throw reply
    return { exitCode: 0, stderr: '', stdout: reply }
  })
  return commands
}

function manifestDocument(root: string, workspaces: unknown[] = []) {
  return {
    schema_version: 1,
    project_id: 'proj_demo_ab12cd34ef56',
    name: 'Demo',
    design_name: 'gcd',
    root_path: root,
    base_design: { top_module: 'gcd' },
    objectives: {},
    workspaces,
  }
}

function manifest(root: string, workspaces: unknown[] = []): string {
  return JSON.stringify(manifestDocument(root, workspaces))
}

async function existingProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-create-validation-'))
  roots.push(root)
  await writeFile(join(root, 'project.json'), manifest(root))
  return root
}

function request(
  projectRoot: string,
  overrides: Partial<EccWorkspaceCreateRequest> = {},
): EccWorkspaceCreateRequest {
  return {
    commandId: 'command-1',
    projectMode: 'select',
    projectRoot,
    targetDirectory: join(projectRoot, 'ws_1'),
    workspaceBindings: {
      inputs: { rtl: '/inputs/design.v', sdc: '/inputs/design.sdc' },
      pdk: { root: '/pdks/ics55' },
    },
    workspaceSpec: {
      design: { clockPort: 'clk', name: 'gcd', topModule: 'gcd' },
      flow: { flowId: 'rtl2gds', fromStepId: 'synthesis', throughStepId: 'floorplan' },
      inputs: [
        { inputId: 'rtl', role: 'rtl' },
        { inputId: 'sdc', role: 'sdc' },
      ],
      parameters: { 'design.frequency_mhz': 100 },
      pdk: { familyId: 'ics55' },
    },
    ...overrides,
  }
}

it.each(['create', 'derive'])(
  'passes canonical flow selectors to workspace %s',
  (mode) => {
    const root = '/project'
    const input = request(root)
    input.workspaceSpec.flow = { fromStepId: 'preFloorplan', throughStepId: 'Harden' }
    if (mode === 'derive') input.deriveFrom = { workspaceId: 'ws_active' }
    const command = workspaceCreateCommands(input, root).find(
      ([group]) => group === 'workspace',
    )!
    expect(command[1]).toBe(mode)
    const start = command.indexOf('--from')
    expect(command.slice(start, start + 4)).toEqual([
      '--from',
      'pre_floorplan',
      '--to',
      'harden',
    ])
  },
)

function validation(root: string, overrides: Partial<EccWorkspaceCreateRequest> = {}) {
  const { commandId: _commandId, ...value } = request(root, overrides)
  return value
}

/** The Project a command addresses: `init`'s path or the `--project` value. */
function commandProject(args: string[]): string {
  return args[0] === 'init' ? args[1]! : args[args.indexOf('--project') + 1]!
}

/** Create's argv as the check runs it: with ECC's parseable output format. */
function plain(args: string[]): string[] {
  return args.includes('--plain') ? args : [...args, '--plain']
}

/** `args` with the Project root replaced and the per-call command ID dropped. */
function normalized(args: string[], from: string, to: string): string[] {
  const index = args.indexOf('--command-id')
  const kept = index < 0 ? args : [...args.slice(0, index), ...args.slice(index + 2)]
  return kept.map((value) => value.split(from).join(to))
}

/** Every file below `root` with its content. */
async function tree(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile())
  return Object.fromEntries(
    await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name)
        return [path, await readFile(path, 'utf8')] as const
      }),
    ),
  )
}

const FLOW = JSON.stringify({
  schema_version: 1,
  steps: [
    { name: 'synthesis', state: 'Unstart' },
    { name: 'floorplan', state: 'Unstart' },
  ],
})

/** ECC's effect on disk, as far as these tests need it. */
async function eccEffect(args: string[]): Promise<string> {
  const project = commandProject(args)
  if (args[0] === 'init') {
    await mkdir(project, { recursive: true })
    await writeFile(join(project, 'project.json'), manifest(project))
  }
  if (args[0] === 'workspace') {
    const workspace = args[args.indexOf('--path') + 1]!
    await mkdir(join(workspace, 'home'), { recursive: true })
    await writeFile(join(workspace, 'home', 'flow.json'), FLOW)
  }
  return ''
}

function service() {
  const runtime = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
  vi.spyOn(runtime, 'openWorkspace').mockResolvedValue({
    directory: '/unused',
    workspaceHandle: 'handle-1',
    workspaceRevision: 1,
  })
  return runtime
}

describe('ICS55 EMIR workspace settings', () => {
  const key = 'emir.technology_file_path'
  it.each([
    [undefined, 'detected'],
    ['', 'detected'],
    [null, 'detected'],
    ['/old/ws/config/ics55_synthetic.tech', 'detected'],
    ['/user/chosen.tech', 'explicit'],
    ['/test/fixtures/emir/ics55_synthetic.tech', 'explicit'],
    [undefined, 'missing'],
    [undefined, 'directory'],
    [undefined, 'inherited'],
    [undefined, 'other PDK'],
    [undefined, 'short flow'],
  ] as const)('handles %s (%s) during preview and creation', async (path, scenario) => {
    const root = await existingProject()
    const pdk = join(root, 'selected PDK')
    const tech = join(pdk, 'techfile/tech/ICsprout55_TYP.tech')
    await mkdir(dirname(tech), { recursive: true })
    if (scenario === 'directory') await mkdir(tech)
    else if (scenario !== 'missing') await writeFile(tech, '')
    if (scenario === 'inherited')
      await writeFile(
        join(root, 'ecc.toml'),
        '[params.emir]\ntechnology_file_path = "/custom/process.tech"\n',
      )
    const input = request(root)
    input.workspaceBindings.pdk = { root: pdk }
    if (scenario === 'other PDK') input.workspaceSpec.pdk = { familyId: 'other' }
    if (scenario !== 'short flow')
      input.workspaceSpec.flow = {
        flowId: 'rtl2gds',
        fromStepId: 'synthesis',
        throughStepId: 'Harden',
      }
    if (path !== undefined) input.workspaceSpec.parameters = { [key]: path }
    const commands = mockCli(eccEffect)
    const runtime = service()
    const { commandId: _id, ...check } = input
    expect((await runtime.validateWorkspaceCreate(check)).availability).toBe('checked')
    await runtime.createWorkspace(input)
    const creates = commands.filter(([group]) => group === 'workspace')
    expect(creates).toHaveLength(2)
    for (const args of creates) {
      const expected = scenario === 'detected' ? tech : path
      expect(args.filter((arg) => arg.startsWith(key + '='))).toEqual(
        expected ? [key + '=' + expected] : [],
      )
    }
  })
})

describe('ECC CLI Workspace creation validation', () => {
  it('reports only create, derive and refresh command IDs and none for a missing or invalid ledger', async () => {
    const root = await existingProject()
    const home = join(root, 'home')
    await mkdir(home)
    const ledger = join(home, 'workspace-commands.json')
    const identity = { workspaceId: 'ws_1', workspaceRevision: 1 }
    vi.spyOn(
      await import('./engineeringSnapshotReader'),
      'readPersistedEngineeringSnapshot',
    ).mockResolvedValue(identity as never)
    const runtime = service()
    for (const content of [undefined, '{', '{"schemaVersion":1,"commands":[]}']) {
      if (content !== undefined) await writeFile(ledger, content)
      await expect(runtime.inspectWorkspaceIdentity(root)).resolves.toEqual({
        ...identity,
        createCommandIds: [],
      })
    }
    await writeFile(
      ledger,
      JSON.stringify({
        schemaVersion: 1,
        commands: {
          first: { metadata: { operation: 'create' } },
          fork: { metadata: { operation: 'derive' } },
          replace: { metadata: { operation: 'refresh' } },
          update: { metadata: { operation: 'update' } },
          delete: { metadata: { operation: 'delete' } },
          invalid: null,
          second: { metadata: { operation: 'create' } },
        },
      }),
    )
    await expect(runtime.inspectWorkspaceIdentity(root)).resolves.toEqual({
      ...identity,
      createCommandIds: ['first', 'fork', 'replace', 'second'],
    })
  })

  it('derives a Workspace with inherited inputs and only a PDK binding', async () => {
    const root = await existingProject()
    const input = request(root, {
      deriveFrom: { workspaceId: 'ws_active' },
      workspaceBindings: { pdk: { root: '/pdks/ics55' } },
    })
    delete input.workspaceSpec.inputs
    const commands = mockCli(() => '')
    const runtime = service()

    await runtime.createWorkspace(input)

    expect(commands[0]?.slice(0, 4)).toEqual(['workspace', 'derive', 'ws_active', 'ws_1'])
    expect(runtime.openWorkspace).toHaveBeenCalledWith({
      directory: input.targetDirectory,
    })
  })

  it('applies a reviewed hold setting to the derived workspace only', async () => {
    const root = await existingProject()
    const input = request(root, {
      deriveFrom: { workspaceId: 'ws_active' },
      workspaceBindings: { pdk: { root: '/pdks/ics55' } },
    })
    delete input.workspaceSpec.inputs
    input.workspaceSpec.flow = {
      flowId: 'rtl2gds',
      fromStepId: 'timing_optimization',
      throughStepId: 'harden',
    }
    input.workspaceSpec.parameters = { 'timing_opt.hold_margin': 0.07 }
    const commands = mockCli(() => '')
    await service().createWorkspace(input)
    expect(commands[0]?.slice(0, 4)).toEqual(['workspace', 'derive', 'ws_active', 'ws_1'])
    expect(commands[0]).toContain('timing_optimization')
    expect(commands[0]).not.toContain('--set')
    expect(commands[1]?.slice(0, 2)).toEqual(['param', 'apply'])
    expect(commands[1]).toEqual(
      expect.arrayContaining([
        '--workspace',
        'ws_1',
        '--set',
        'timing_opt.hold_margin=0.07',
      ]),
    )
    expect(commands[1]).not.toContain('ws_active')
  })

  it('rejects a derived Workspace with declared inputs and no input bindings', async () => {
    const root = await existingProject()
    const input = request(root, {
      deriveFrom: { workspaceId: 'ws_active' },
      workspaceBindings: { pdk: { root: '/pdks/ics55' } },
    })
    const commands = mockCli(() => '')

    await expect(service().createWorkspace(input)).rejects.toThrow(
      'Required object is missing.',
    )
    expect(commands).toEqual([])
  })

  it('runs the commands Create runs on a copy of the Project', async () => {
    const root = await existingProject()
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        ...manifestDocument(root, [
          { workspace_id: 'ws_0', workspace_path: join(root, 'ws_0') },
        ]),
        runtime_processes: [
          {
            workspace_id: 'ws_0',
            workspace_path: join(root, 'ws_0'),
            pid: 4242,
            command: 'run',
          },
        ],
      }),
    )
    await writeFile(join(root, 'ecc.toml'), '[design]\nname = "gcd"\n')
    await mkdir(join(root, 'rtl'))
    await writeFile(join(root, 'rtl', 'gcd.v'), 'module gcd; endmodule\n')
    await mkdir(join(root, 'constraints'))
    await writeFile(join(root, 'constraints', 'top.sdc'), 'create_clock\n')
    for (const workspace of ['ws_0', 'orphan']) {
      await mkdir(join(root, workspace, 'home'), { recursive: true })
      await writeFile(join(root, workspace, 'home', 'flow.json'), FLOW)
    }
    await writeFile(join(root, 'ws_0.lock'), '')
    await writeFile(join(root, '.manifest.lock'), '')
    const before = await tree(root)
    const runtime = service()

    let copy: { entries: string[]; manifest: unknown } | null = null
    const checked = mockCli(async (args) => {
      if (args[0] === 'project') {
        const scratch = commandProject(args)
        copy = {
          entries: (await readdir(scratch)).sort(),
          manifest: JSON.parse(await readFile(join(scratch, 'project.json'), 'utf8')),
        }
      }
      return await eccEffect(args)
    })
    const result = await runtime.validateWorkspaceCreate(validation(root))
    const scratchRoot = commandProject(checked[0]!)
    vi.restoreAllMocks()
    const created = mockCli(eccEffect)
    vi.spyOn(runtime, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await runtime.createWorkspace(request(root))

    expect(checked.map((args) => normalized(args, scratchRoot, root))).toEqual(
      created.map((args) => normalized(plain(args), root, root)),
    )
    expect(created[1]).toContain('design.sdc=/inputs/design.sdc')
    expect(created[1]).toContain('design.frequency_mhz=100')
    expect(created[1]).not.toContain('--unset')
    expect(created[2]).not.toContain('design.frequency_mhz=100')
    expect(scratchRoot).not.toBe(root)
    expect(copy).toEqual({
      entries: ['constraints', 'ecc.toml', 'project.json', 'rtl'],
      manifest: { ...manifestDocument(scratchRoot), workspaces: [] },
    })
    expect(result).toEqual({
      availability: 'checked',
      issues: [],
      plan: { steps: ['synthesis', 'floorplan'] },
    })
    await expect(stat(dirname(scratchRoot))).rejects.toMatchObject({ code: 'ENOENT' })
    const after = await tree(root)
    delete after[join(root, 'ws_1', 'home', 'flow.json')]
    expect(after).toEqual(before)
  })

  it.each([
    {
      name: 'untouched template',
      sdc: TIMING_TEMPLATE,
      timing: DEFAULT_TIMING,
      unset: true,
      override: true,
    },
    {
      name: 'edited template',
      sdc: TIMING_TEMPLATE,
      timing: DEFAULT_TIMING.replace('-period 10', '-period 20'),
      unset: false,
      override: false,
    },
    {
      name: 'custom timing path',
      sdc: 'constraints/top.sdc',
      timing: DEFAULT_TIMING,
      unset: false,
      override: false,
    },
    {
      name: 'absent timing input',
      sdc: undefined,
      timing: DEFAULT_TIMING,
      unset: false,
      override: true,
    },
  ])(
    'uses the same timing policy for rehearsal and Create with $name',
    async ({ sdc, timing, unset, override }) => {
      const root = await existingProject()
      await writeFile(
        join(root, 'ecc.toml'),
        sdc ? `[design]\nsdc = '${sdc}'\n` : '[design]\n',
      )
      await writeFile(join(root, TIMING_TEMPLATE), timing)
      const input = request(root)
      input.workspaceBindings.inputs = {}
      input.workspaceSpec.parameters = { 'design.frequency_mhz': 50 }
      input.workspaceSpec.design = {
        ...(input.workspaceSpec.design as object),
        clockPort: 'core_clk',
      }
      const runtime = service()
      const commands = mockCli(eccEffect)
      const { commandId: _commandId, ...checkRequest } = input

      const result = await runtime.validateWorkspaceCreate(checkRequest)
      expect(result).toMatchObject({
        availability: 'checked',
        issues: [],
        plan: { steps: ['synthesis', 'floorplan'] },
      })
      await runtime.createWorkspace(input)

      const [checkApply, checkCreate, apply, create] = commands
      const scratchRoot = commandProject(checkApply!)
      expect(commands.map((args) => args.slice(0, 2))).toEqual([
        ['project', 'apply'],
        ['workspace', 'create'],
        ['project', 'apply'],
        ['workspace', 'create'],
      ])
      expect(normalized(checkApply!, scratchRoot, root)).toEqual(plain(apply!))
      expect(normalized(checkCreate!, scratchRoot, root)).toEqual(
        normalized(plain(create!), root, root),
      )
      expect(apply).toContain('design.frequency_mhz=50')
      expect(apply).toContain('design.clock_port=core_clk')
      expect(apply?.includes('--unset')).toBe(unset)
      expect(apply?.includes('design.sdc')).toBe(unset)
      expect(create?.includes('design.frequency_mhz=50')).toBe(override)
    },
  )

  it('reports the first failing command with real Project paths', async () => {
    const root = await existingProject()
    const runtime = service()
    const commands = mockCli(async (args) => {
      const scratch = commandProject(args)
      if (args[0] === 'rtl') {
        return (
          'kind=warning warning=rtl_renamed reason="renamed" path=' +
          scratch +
          '/rtl/a.v\n'
        )
      }
      if (args[0] === 'project') {
        return new EccCliCommandError(
          1,
          '',
          `kind=error error=invalid_project_value key=design.frequency_mhz reason="design.frequency_mhz must be greater than zero" path=${scratch}/ecc.toml\n`,
        )
      }
      return await eccEffect(args)
    })

    const input = validation(root)
    input.workspaceSpec.parameters = { 'design.frequency_mhz': -5 }
    const result = await runtime.validateWorkspaceCreate(input)

    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['rtl', 'import'],
      ['project', 'apply'],
    ])
    expect(commands[1]).toContain('design.frequency_mhz=-5')
    expect(result).toEqual({
      availability: 'checked',
      issues: [
        {
          code: 'rtl_renamed',
          details: { path: `${root}/rtl/a.v`, reason: 'renamed' },
          path: 'rtl import',
          severity: 'warning',
        },
        {
          code: 'invalid_project_value',
          details: {
            key: 'design.frequency_mhz',
            path: `${root}/ecc.toml`,
            reason: 'design.frequency_mhz must be greater than zero',
          },
          path: 'project apply',
          severity: 'error',
        },
      ],
    })
  })

  it('checks a new Project in a temporary Project of the same name', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-create-validation-'))
    roots.push(base)
    const root = join(base, 'demo')
    const runtime = service()
    const input = request(root, { projectMode: 'create', projectName: 'Demo' })
    input.workspaceBindings.inputs = { rtl: '/inputs/design.v' }
    input.workspaceSpec.parameters = { 'design.frequency_mhz': 50 }
    const { commandId: _commandId, ...checkRequest } = input

    const checked = mockCli(eccEffect)
    const result = await runtime.validateWorkspaceCreate(checkRequest)
    const scratchRoot = commandProject(checked[0]!)
    expect(await readdir(base)).toEqual([])
    vi.restoreAllMocks()
    const created = mockCli(eccEffect)
    vi.spyOn(runtime, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await runtime.createWorkspace(input)

    expect(scratchRoot).toMatch(/\/demo$/)
    expect(checked.map((args) => normalized(args, scratchRoot, root))).toEqual(
      created.map((args) => normalized(plain(args), root, root)),
    )
    expect(checked.map((args) => args[0])).toEqual([
      'init',
      'rtl',
      'project',
      'workspace',
    ])
    expect(created[2]).toContain('--unset')
    expect(created[2]).toContain('design.sdc')
    expect(created[2]).toContain('design.frequency_mhz=50')
    expect(created[3]).toContain('design.frequency_mhz=50')
    expect(result.availability).toBe('checked')
  })

  it('keeps a nested target in place and skips nested Workspaces', async () => {
    const root = await existingProject()
    await writeFile(
      join(root, 'project.json'),
      manifest(root, [
        { workspace_id: 'ws_0', workspace_path: join(root, 'runs', 'ws_0') },
      ]),
    )
    await mkdir(join(root, 'runs', 'ws_0', 'home'), { recursive: true })
    await writeFile(join(root, 'runs', 'ws_0', 'home', 'flow.json'), FLOW)
    await writeFile(join(root, 'runs', 'ws_0.lock'), '')
    await writeFile(join(root, 'runs', 'notes.txt'), 'keep')
    await writeFile(join(root, 'runs', '.defs.vh'), '`define WIDTH 8\n')
    // Only lock files are ECC state; a directory named like one is not.
    await mkdir(join(root, 'runs', 'design.lock'))
    await writeFile(join(root, 'runs', 'design.lock', 'top.v'), 'module top; endmodule\n')
    const runtime = service()
    const target = { targetDirectory: join(root, 'runs', 'ws_1') }

    let copied: string[] = []
    const checked = mockCli(async (args) => {
      if (args[0] === 'project') {
        copied = (await readdir(join(commandProject(args), 'runs'))).sort()
      }
      return await eccEffect(args)
    })
    const result = await runtime.validateWorkspaceCreate(validation(root, target))
    const scratchRoot = commandProject(checked[0]!)
    vi.restoreAllMocks()
    const created = mockCli(eccEffect)
    vi.spyOn(runtime, 'openWorkspace').mockResolvedValue({
      directory: target.targetDirectory,
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })
    await runtime.createWorkspace(request(root, target))

    expect(checked.at(-1)).toContain(join(scratchRoot, 'runs', 'ws_1'))
    expect(checked.map((args) => normalized(args, scratchRoot, root))).toEqual(
      created.map((args) => normalized(plain(args), root, root)),
    )
    // Hidden entries below the Project root can be design inputs.
    expect(copied).toEqual(['.defs.vh', 'design.lock', 'notes.txt'])
    expect(result).toEqual({
      availability: 'checked',
      issues: [],
      plan: { steps: ['synthesis', 'floorplan'] },
    })
  })

  it('is unavailable for a target outside the Project or when ECC cannot start', async () => {
    const root = await existingProject()
    const runtime = service()
    const checked = mockCli(eccEffect)

    await expect(
      runtime.validateWorkspaceCreate(
        validation(root, { targetDirectory: join(dirname(root), 'elsewhere', 'ws_1') }),
      ),
    ).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'The Workspace target is not inside the Project root.',
    })
    expect(checked).toEqual([])

    vi.restoreAllMocks()
    vi.spyOn(EccCliProcess.prototype, 'run').mockRejectedValue(
      new Error('spawn ecc ENOENT'),
    )
    await expect(
      new EccCliRuntimeService({ resolveLaunch: vi.fn() }).validateWorkspaceCreate(
        validation(root),
      ),
    ).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'spawn ecc ENOENT',
    })
  })

  it('runs one check at a time', async () => {
    const root = await existingProject()
    const runtime = service()
    let active = 0
    let peak = 0
    mockCli(async (args) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setImmediate(resolve))
      active -= 1
      return await eccEffect(args)
    })

    await Promise.all([
      runtime.validateWorkspaceCreate(validation(root)),
      runtime.validateWorkspaceCreate(validation(root)),
    ])

    expect(peak).toBe(1)
  })

  it('reports legacy fork previews and unusable Projects as unavailable', async () => {
    const root = await existingProject()
    const empty = await mkdtemp(join(tmpdir(), 'ecos-create-validation-'))
    roots.push(empty)
    const removed = await existingProject()
    await rm(removed, { recursive: true })
    const runtime = service()
    const checked = mockCli(eccEffect)

    await expect(
      runtime.validateWorkspaceCreate(
        validation(root, { deriveFrom: { workspaceId: 'ws_0' } }),
      ),
    ).resolves.toMatchObject({ availability: 'unavailable' })
    await expect(runtime.validateWorkspaceCreate(validation(empty))).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'Workspace creation requires an initialized Project.',
    })
    await expect(
      runtime.validateWorkspaceCreate(validation(removed)),
    ).resolves.toMatchObject({
      availability: 'unavailable',
      issues: [],
      reason: expect.stringContaining('ENOENT'),
    })
    await expect(
      runtime.validateWorkspaceCreate(
        validation(root, {
          workspaceBindings: {
            inputs: { filelist: '/inputs/files.f', rtl: '/inputs/design.v' },
          },
          workspaceSpec: {
            ...validation(root).workspaceSpec,
            inputs: [
              { inputId: 'filelist', role: 'filelist' },
              { inputId: 'rtl', role: 'rtl' },
            ],
          },
        }),
      ),
    ).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason:
        'RTL import accepts a filelist, Verilog files or an ECC-FE handoff, not several.',
    })
    expect(checked).toEqual([])
  })
})

describe('ECC CLI Workspace creation failure', () => {
  it('rehearses and creates a scaffolded project without reimporting or deleting its RTL', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'ecos-create-template-')))
    roots.push(root)
    const scaffold = await scaffoldDesignTemplate(root, 'gcd')
    const inputs = { rtl: scaffold.rtlFiles[0]!, sdc: scaffold.sdcFile }
    const input = request(root, {
      projectMode: 'create',
      workspaceBindings: { inputs, pdk: { root: '/pdks/ics55' } },
    })
    const { commandId: _commandId, ...check } = input
    const original = await tree(root)
    let failCreate = false
    const commands = mockCli(async (args) => {
      if (args[0] === 'init') {
        const stage = commandProject(args)
        expect(stage).not.toBe(root)
        await eccEffect(args)
        await writeFile(join(stage, 'ecc.toml'), '[design]\n')
        await writeFile(join(stage, TIMING_TEMPLATE), DEFAULT_TIMING)
        return ''
      }
      if (args[0] === 'workspace' && failCreate) {
        return new EccCliCommandError(1, '', 'kind=error error=env_not_ready\n')
      }
      return eccEffect(args)
    })
    const runtime = service()

    await expect(runtime.validateWorkspaceCreate(check)).resolves.toMatchObject({
      availability: 'checked',
      issues: [],
    })
    expect(await tree(root)).toEqual(original)

    commands.length = 0
    failCreate = true
    await expect(runtime.createWorkspace(input)).rejects.toThrow(
      'ecc workspace create failed',
    )
    expect(await tree(root)).toEqual(original)

    commands.length = 0
    failCreate = false
    await runtime.createWorkspace(input)
    expect(commands.map((args) => args[0])).toEqual(['init', 'project', 'workspace'])
    expect(commands[1]).toContain(`design.rtl=${JSON.stringify([inputs.rtl])}`)
    expect(commands[1]).toContain(`design.sdc=${join(root, TIMING_TEMPLATE)}`)
    expect(await readFile(join(root, TIMING_TEMPLATE), 'utf8')).toContain(
      'primary_clocks = """\ncreate_clock -name clk -period 10 [get_ports {clk}]\n"""',
    )
    expect(JSON.parse(await readFile(join(root, 'project.json'), 'utf8'))).toMatchObject({
      root_path: root,
    })
    for (const [file, content] of Object.entries(original)) {
      expect(await readFile(file, 'utf8')).toBe(content)
    }
  })

  it('removes the new Project when a later command fails', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-create-failure-'))
    roots.push(base)
    const root = join(base, 'demo')
    const commands = mockCli(async (args) => {
      if (args[0] === 'init') {
        await mkdir(join(root, 'rtl'), { recursive: true })
        await writeFile(join(root, 'project.json'), manifest(root))
        return ''
      }
      if (args[0] === 'rtl') {
        await writeFile(join(root, 'rtl', 'design.v'), 'module gcd; endmodule\n')
        return ''
      }
      if (args[0] === 'project') {
        return new EccCliCommandError(
          1,
          '',
          'kind=error error=invalid_value reason="design.frequency_mhz must be positive"\n',
        )
      }
      throw new Error('workspace create must not run')
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })

    const failure = service.createWorkspace(
      request(root, { projectMode: 'create', projectName: 'Demo' }),
    )

    await expect(failure).rejects.toThrow(
      'ecc project apply failed: kind=error error=invalid_value',
    )
    await expect(failure).rejects.toMatchObject({ code: 'invalid_value', exitCode: 1 })
    expect(commands.map((args) => args.slice(0, 2))).toEqual([
      ['init', root],
      ['rtl', 'import'],
      ['project', 'apply'],
    ])
    expect(await readdir(base)).toEqual([])
  })

  it('removes the new Project when the request fails after init', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-create-failure-'))
    roots.push(base)
    const root = join(base, 'demo')
    const commands = mockCli(eccEffect)
    const runtime = service()
    const input = request(root, { projectMode: 'create', projectName: 'Demo' })
    const { flow: _flow, ...workspaceSpec } = input.workspaceSpec

    await expect(runtime.createWorkspace({ ...input, workspaceSpec })).rejects.toThrow(
      'Required object is missing.',
    )
    expect(commands.map((args) => args[0])).toEqual(['init'])
    expect(await readdir(base)).toEqual([])
  })

  it('keeps an existing Project and replaces its own RTL copy on every retry', async () => {
    const root = await existingProject()
    let failCreate = true
    const commands = mockCli((args) => {
      if (args[0] === 'workspace' && failCreate) {
        return new EccCliCommandError(1, '', 'kind=error error=env_not_ready\n')
      }
      return ''
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })

    await expect(service.createWorkspace(request(root))).rejects.toThrow(
      'ecc workspace create failed: kind=error error=env_not_ready',
    )
    expect(await readdir(root)).toEqual(['project.json'])
    // The forced retry fails at a later command too.
    await expect(
      service.createWorkspace(request(root, { commandId: 'command-2' })),
    ).rejects.toThrow('ecc workspace create failed')
    await service.validateWorkspaceCreate(validation(root))
    failCreate = false
    await service.createWorkspace(request(root, { commandId: 'command-3' }))
    await service.createWorkspace(request(root, { commandId: 'command-4' }))

    const rtlImports = commands.filter((args) => args[0] === 'rtl')
    expect(
      rtlImports.map((args) => [commandProject(args) === root, ...args.slice(6)]),
    ).toEqual([
      [true, '--plain'],
      [true, '--plain', '--force'],
      [false, '--plain', '--force'],
      [true, '--plain', '--force'],
      [true, '--plain'],
    ])
  })

  it('does not retry with --force when the RTL import itself failed', async () => {
    const root = await existingProject()
    let failImport = true
    const commands = mockCli((args) => {
      if (args[0] === 'rtl' && failImport) {
        return new EccCliCommandError(1, '', 'kind=error error=rtl_target_exists\n')
      }
      return ''
    })
    const service = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
    vi.spyOn(service, 'openWorkspace').mockResolvedValue({
      directory: join(root, 'ws_1'),
      workspaceHandle: 'handle-1',
      workspaceRevision: 1,
    })

    await expect(service.createWorkspace(request(root))).rejects.toThrow(
      'ecc rtl import failed',
    )
    failImport = false
    await service.createWorkspace(request(root, { commandId: 'command-2' }))

    expect(
      commands
        .filter((args) => args[0] === 'rtl')
        .map((args) => args.includes('--force')),
    ).toEqual([false, false])
  })
})
