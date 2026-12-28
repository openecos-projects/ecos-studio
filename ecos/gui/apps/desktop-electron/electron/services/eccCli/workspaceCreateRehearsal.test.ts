import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliRunOptions } from './cliProcess'
import {
  rehearseWorkspaceCreate,
  type WorkspaceCreateRehearsal,
} from './workspaceCreateRehearsal'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  )
})

// Output captured from `ecc workspace create --plain` (ECC 60d9c5ac) when the
// selected flow needs tools that are not installed.
const ENV_NOT_READY = [
  'kind=error error=env_not_ready reason="placeopt: Build ecc-placeopt." preset=rtl2gds doctor="ecc doctor --project proj"',
  'component=placeopt status=fail required=True detail="required by placement, CTS and routing" remediation="Build ecc-placeopt."',
  '',
].join('\n')

async function project(workspaces: unknown[] = []): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-rehearsal-'))
  roots.push(root)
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
      workspaces,
    }),
  )
  return root
}

function rehearsal(
  root: string,
  overrides: Partial<WorkspaceCreateRehearsal> = {},
): WorkspaceCreateRehearsal {
  return {
    commands: (scratchRoot) => [
      ['project', 'apply', '--project', scratchRoot, '--no-wait'],
      ['workspace', 'create', 'ws_1', '--project', scratchRoot, '--no-wait'],
    ],
    newProject: false,
    projectRoot: root,
    targetDirectory: join(root, 'ws_1'),
    targetPath: 'ws_1',
    ...overrides,
  }
}

/** A CLI double that answers by command and remembers the scratch directories. */
function cli(
  reply: (args: readonly string[]) => string | Error | Promise<string | Error>,
) {
  const scratchRoots: string[] = []
  const legacy = vi.fn(async (args: readonly string[]) => {
    scratchRoots.push(args[args.indexOf('--project') + 1]!)
    const value = await reply(args)
    if (value instanceof Error) throw value
    return { exitCode: 0, stderr: '', stdout: value }
  })
  return {
    legacy,
    run: (args: readonly string[]) => {
      if (args.includes('--dry-run'))
        throw new EccCliCommandError(2, 'No such option: --dry-run', '')
      return legacy(args)
    },
    scratchRoots,
  }
}

async function scratchRemoved(scratchRoot: string): Promise<boolean> {
  const parent = join(scratchRoot, '..')
  return await readdir(parent).then(
    () => false,
    () => true,
  )
}

describe('Workspace creation rehearsal', () => {
  it('folds preflight component records into the error they explain', async () => {
    const root = await project()
    const fake = cli((args) =>
      args[0] === 'workspace' ? new EccCliCommandError(1, '', ENV_NOT_READY) : '',
    )

    expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toEqual({
      availability: 'checked',
      issues: [
        {
          code: 'env_not_ready',
          details: {
            doctor: 'ecc doctor --project proj',
            preset: 'rtl2gds',
            reason: 'placeopt: Build ecc-placeopt.',
            records: [
              {
                component: 'placeopt',
                detail: 'required by placement, CTS and routing',
                remediation: 'Build ecc-placeopt.',
                required: 'True',
                status: 'fail',
              },
            ],
          },
          path: 'workspace create',
          severity: 'error',
        },
      ],
    })
    expect(await scratchRemoved(fake.scratchRoots[0]!)).toBe(true)
  })

  it('reports a failure without ECC records by its error code and stderr', async () => {
    const root = await project()
    const fake = cli((args) =>
      args[0] === 'project'
        ? new EccCliCommandError(1, 'Traceback (most recent call last):\n', '')
        : '',
    )

    const result = await rehearseWorkspaceCreate(fake, rehearsal(root))

    expect(result.issues).toEqual([
      {
        code: 'ecc_failed',
        details: { reason: 'Traceback (most recent call last):' },
        path: 'project apply',
        severity: 'error',
      },
    ])
    expect(fake.legacy).toHaveBeenCalledTimes(1)
  })

  it('is unavailable and removes the copy when ECC cannot run', async () => {
    const root = await project()
    const fake = cli(() => new Error('ECC CLI terminated by SIGTERM'))

    expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'ECC CLI terminated by SIGTERM',
    })
    expect(await scratchRemoved(fake.scratchRoots[0]!)).toBe(true)
  })

  it('does not run ECC on a copy with links that leave the Project', async () => {
    const root = await project()
    const outside = await mkdtemp(join(tmpdir(), 'ecos-rehearsal-outside-'))
    roots.push(outside)
    await mkdir(join(root, 'config'))
    await writeFile(join(root, 'config', 'design.toml'), '[design]\n')
    await symlink(join(root, 'config', 'design.toml'), join(root, 'ecc.toml'))
    await mkdir(join(root, 'rtl'))
    await writeFile(join(root, 'rtl', 'gcd.v'), 'module gcd; endmodule\n')
    await symlink('gcd.v', join(root, 'rtl', 'alias.v'))
    await symlink(outside, join(root, 'rtl', 'ip'))
    await symlink('missing.v', join(root, 'rtl', 'broken.v'))
    // Read as text, `inc` stays inside; followed through `a/up`, it leaves.
    await mkdir(join(root, 'a'))
    await symlink('..', join(root, 'a', 'up'))
    await symlink('a/up/../../victim', join(root, 'inc'))
    const fake = cli(() => '')

    expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toEqual({
      availability: 'unavailable',
      issues: [],
      reason:
        'ECC could write through links that leave the Project or are broken (ecc.toml, inc, rtl/broken.v, rtl/ip), so the check did not run.',
    })
    expect(fake.legacy).not.toHaveBeenCalled()
    expect(await readFile(join(root, 'config', 'design.toml'), 'utf8')).toBe('[design]\n')
  })

  it('runs ECC on a copy whose links stay inside the Project', async () => {
    const root = await project()
    await mkdir(join(root, 'rtl'))
    await writeFile(join(root, 'rtl', 'gcd.v'), 'module gcd; endmodule\n')
    await symlink('gcd.v', join(root, 'rtl', 'alias.v'))
    let copiedLink = ''
    const fake = cli(async (args) => {
      if (args[0] === 'project') {
        const scratch = args[args.indexOf('--project') + 1]!
        copiedLink = await readlink(join(scratch, 'rtl', 'alias.v'))
      }
      return ''
    })

    const result = await rehearseWorkspaceCreate(fake, rehearsal(root))

    expect(result).toEqual({ availability: 'checked', issues: [] })
    expect(fake.legacy).toHaveBeenCalledTimes(2)
    expect(copiedLink).toBe('gcd.v')
  })

  it('runs init in the temporary parent and later commands in the temporary Project', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-rehearsal-'))
    roots.push(base)
    const root = join(base, 'demo')
    const run = vi.fn(async (args: readonly string[], _options?: EccCliRunOptions) => {
      if (args[0] === 'init') await mkdir(args[1]!)
      return { exitCode: 0, stderr: '', stdout: '' }
    })

    await rehearseWorkspaceCreate(
      { run },
      rehearsal(root, {
        commands: (scratchRoot) => [
          ['init', scratchRoot, '--project-name', 'demo'],
          ['rtl', 'import', '--project', scratchRoot, '--verilog', 'inputs/top.v'],
        ],
        newProject: true,
      }),
    )

    const scratchRoot = run.mock.calls[0]![0][1]!
    expect(run.mock.calls.map(([args, options]) => [args[0], options?.cwd])).toEqual([
      ['init', dirname(scratchRoot)],
      ['rtl', scratchRoot],
    ])
  })

  it('is unavailable when the Project or the temporary directory cannot be used', async () => {
    const invalid = await project()
    await writeFile(join(invalid, 'project.json'), '{"schema_version":1}')
    const fake = cli(() => '')
    const tmp = process.env.TMPDIR

    expect(await rehearseWorkspaceCreate(fake, rehearsal(invalid))).toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'Project Manifest is invalid.',
    })
    const root = await project()
    process.env.TMPDIR = join(root, 'missing-tmp')
    try {
      expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toMatchObject({
        availability: 'unavailable',
        issues: [],
        reason: expect.stringContaining('ENOENT'),
      })
    } finally {
      if (tmp === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = tmp
    }
    expect(fake.legacy).not.toHaveBeenCalled()
  })

  it('reports a new Project root it cannot read as unavailable, not as non-empty', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-rehearsal-'))
    roots.push(base)
    const root = join(base, 'demo')
    await writeFile(root, 'not a directory')
    const fake = cli(() => '')

    expect(
      await rehearseWorkspaceCreate(
        fake,
        rehearsal(root, {
          commands: (scratchRoot) => [['init', scratchRoot]],
          newProject: true,
        }),
      ),
    ).toMatchObject({
      availability: 'unavailable',
      issues: [],
      reason: expect.stringContaining('ENOTDIR'),
    })
    expect(fake.legacy).not.toHaveBeenCalled()
  })

  it('blocks an occupied target without running ECC', async () => {
    const root = await project()
    await mkdir(join(root, 'ws_1'))
    const fake = cli(() => '')

    expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toEqual({
      availability: 'checked',
      issues: [
        {
          code: 'run_exists',
          details: {
            path: join(root, 'ws_1'),
            reason: 'Workspace target already exists',
          },
          path: 'workspace create',
          severity: 'error',
        },
      ],
    })
    expect(fake.legacy).not.toHaveBeenCalled()
  })

  it('warns that a registered name at the target refreshes that Workspace', async () => {
    const root = await project()
    // The registration points at the requested target itself.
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
        workspaces: [{ workspace_id: 'ws_1', workspace_path: join(root, 'ws_1') }],
      }),
    )
    await mkdir(join(root, 'ws_1'))
    const fake = cli(() => '')

    const result = await rehearseWorkspaceCreate(fake, rehearsal(root))

    expect(result).toEqual({
      availability: 'checked',
      issues: [
        {
          code: 'workspace_registered',
          details: {
            reason:
              'Workspace ws_1 is already registered; Create would refresh it instead of making a new one',
          },
          path: 'workspace create',
          severity: 'warning',
        },
      ],
    })
    expect(fake.legacy).toHaveBeenCalledTimes(2)
  })

  it('blocks a registered name declared at another path without running ECC', async () => {
    const root = await project([
      { workspace_id: 'ws_1', workspace_path: '/elsewhere/ws_1' },
    ])
    const fake = cli(() => '')

    expect(await rehearseWorkspaceCreate(fake, rehearsal(root))).toEqual({
      availability: 'checked',
      issues: [
        {
          code: 'workspace_id_conflict',
          details: {
            path: '/elsewhere/ws_1',
            reason: 'Workspace ws_1 is already declared at /elsewhere/ws_1',
          },
          path: 'workspace create',
          severity: 'error',
        },
      ],
    })
    expect(fake.legacy).not.toHaveBeenCalled()
  })

  it('blocks a new Project in a non-empty directory without running ECC', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ecos-rehearsal-'))
    roots.push(base)
    const root = join(base, 'demo')
    await mkdir(root)
    await writeFile(join(root, 'notes.txt'), 'keep')
    const fake = cli(() => '')

    const result = await rehearseWorkspaceCreate(
      fake,
      rehearsal(root, {
        commands: (scratchRoot) => [['init', scratchRoot, '--project-name', 'demo']],
        newProject: true,
      }),
    )

    expect(result.issues).toEqual([
      {
        code: 'already_exists',
        details: { path: root, reason: 'Project directory is not empty' },
        path: 'init',
        severity: 'error',
      },
    ])
    expect(fake.legacy).not.toHaveBeenCalled()
  })
})

it.each([true, false])(
  'runs native dry-run with ready=%s without touching the project',
  async (ready) => {
    const root = await project()
    await symlink('/outside', join(root, 'external'))
    const diagnostic = {
      schema_version: 1,
      id: 'a',
      scope: 'workspace',
      kind: 'pdk',
      code: 'pdk.map',
      confidence: 'confirmed',
      severity: 'blocker',
      summary: 'Missing map',
      fingerprint: 'a',
      cause_step: 'filler',
      hint: 'Select map',
      actions: [],
    }
    const payload = {
      schema_version: 1,
      dry_run: true,
      operation: 'workspace.create',
      ready,
      project: root,
      workspace_id: 'ws_1',
      workspace_path: join(root, 'ws_1'),
      plan: { steps: ['filler'], kept_steps: [], rerun_steps: [] },
      diagnostics: ready ? [] : [diagnostic],
    }
    const run = vi.fn(async () => {
      const stdout = JSON.stringify(payload)
      if (!ready) throw new EccCliCommandError(1, '', stdout)
      return { exitCode: 0, stdout, stderr: '' }
    })
    const result = await rehearseWorkspaceCreate({ run }, rehearsal(root))
    expect(run).toHaveBeenCalledExactlyOnceWith(
      [
        'workspace',
        'create',
        'ws_1',
        '--project',
        root,
        '--no-wait',
        '--dry-run',
        '--json',
      ],
      expect.objectContaining({ cwd: root }),
    )
    expect(result).toMatchObject({
      availability: 'checked',
      plan: { steps: ['filler'] },
      issues: ready
        ? []
        : [
            {
              severity: 'error',
              code: 'pdk.map',
              details: {
                reason: 'Missing map',
                step: 'filler',
                hint: 'Select map',
                actions: [],
              },
            },
          ],
    })
  },
)
it('does not fall back for malformed JSON or unrelated usage errors', async () => {
  const root = await project()
  for (const value of ['[]', new EccCliCommandError(2, 'No such option: --from', '')]) {
    const run = vi.fn(async () => {
      if (value instanceof Error) throw value
      return { exitCode: 0, stdout: value, stderr: '' }
    })
    expect((await rehearseWorkspaceCreate({ run }, rehearsal(root))).availability).toBe(
      'unavailable',
    )
    expect(run).toHaveBeenCalledOnce()
  }
})
it('previews a fork with the source and requested range', async () => {
  const root = await project()
  const args = [
    'workspace',
    'fork',
    'source',
    'ws_1',
    '--project',
    root,
    '--from',
    'floorplan',
  ]
  const run = vi.fn(async () => ({
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify({
      schema_version: 1,
      dry_run: true,
      ready: true,
      operation: 'workspace.fork',
      project: root,
      workspace_id: 'ws_1',
      workspace_path: join(root, 'ws_1'),
      plan: {
        steps: ['synthesis', 'floorplan'],
        kept_steps: ['synthesis'],
        rerun_steps: ['floorplan'],
      },
      diagnostics: [],
    }),
  }))
  expect(
    await rehearseWorkspaceCreate({ run }, rehearsal(root, { commands: () => [args] })),
  ).toMatchObject({
    availability: 'checked',
    plan: { steps: ['synthesis', 'floorplan'] },
  })
  expect(run.mock.calls).toHaveLength(1)
  expect(run).toHaveBeenCalledWith([...args, '--dry-run', '--json'], expect.anything())
})

it('rehearses older forks against a scratch source registration and removes the copy', async () => {
  const root = await project([{ workspace_id: 'base', workspace_path: 'base' }])
  await mkdir(join(root, 'base', 'home'), { recursive: true })
  await writeFile(join(root, 'base', 'home', 'flow.json'), '{}')
  const fake = cli(async (args) => {
    const scratch = args[args.indexOf('--project') + 1]!
    expect(scratch).not.toBe(root)
    expect(
      JSON.parse(await readFile(join(scratch, 'project.json'), 'utf8')).workspaces,
    ).toMatchObject([{ workspace_id: 'base', workspace_path: join(scratch, 'base') }])
    expect(await readFile(join(scratch, 'base', 'home', 'flow.json'), 'utf8')).toBe('{}')
    return ''
  })
  const result = await rehearseWorkspaceCreate(
    fake,
    rehearsal(root, {
      forkSourceId: 'base',
      commands: (path) => [['workspace', 'fork', 'base', 'ws_1', '--project', path]],
    }),
  )
  expect(result).toEqual({ availability: 'checked', issues: [] })
  expect(fake.legacy).toHaveBeenCalledOnce()
  expect(await scratchRemoved(fake.scratchRoots[0]!)).toBe(true)
})

it('rehearses in scratch when project apply carries pending pdk.root changes not yet in ecc.toml', async () => {
  const root = await project()
  await writeFile(join(root, 'ecc.toml'), '[design]\nname = "gcd"\n')
  const executed: string[][] = []
  const run = vi.fn(async (args: readonly string[]) => {
    executed.push([...args])
    expect(args).not.toContain('--dry-run')
    const scratch = args[args.indexOf('--project') + 1]!
    expect(scratch).not.toBe(root)
    if (args[0] === 'workspace' && args[1] === 'create') {
      await mkdir(join(scratch, 'ws_1', 'home'), { recursive: true })
      await writeFile(
        join(scratch, 'ws_1', 'home', 'flow.json'),
        JSON.stringify({
          schema_version: 1,
          steps: [
            { name: 'synthesis', state: 'Unstart', tool: 'yosys' },
            { name: 'harden', state: 'Unstart', tool: 'ecc' },
          ],
        }),
      )
    }
    return { exitCode: 0, stderr: '', stdout: '' }
  })

  const result = await rehearseWorkspaceCreate(
    { run },
    rehearsal(root, {
      commands: (scratchRoot) => [
        [
          'project',
          'apply',
          '--project',
          scratchRoot,
          '--no-wait',
          '--set',
          'pdk.root=/pdks/ics55',
        ],
        ['workspace', 'create', 'ws_1', '--project', scratchRoot, '--no-wait'],
      ],
    }),
  )

  expect(result).toEqual({
    availability: 'checked',
    issues: [],
    plan: { steps: ['synthesis', 'harden'] },
  })
  expect(executed.map((args) => args.slice(0, 2))).toEqual([
    ['project', 'apply'],
    ['workspace', 'create'],
  ])
  expect(await readFile(join(root, 'ecc.toml'), 'utf8')).toBe('[design]\nname = "gcd"\n')
})
