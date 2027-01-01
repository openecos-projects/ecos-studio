import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EccCliCommandError, EccCliProcess } from './cliProcess'
import { EccCliRuntimeService } from './runtimeService'

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

async function workspace(
  directory: string,
  workspaceId: string,
  revision: number,
  cause = workspaceId === 'source' ? 'workspace.created' : 'workspace.derived',
) {
  const home = join(directory, 'home')
  await mkdir(home, { recursive: true })
  const flow = {
    schema_version: 3,
    steps: [
      ['synthesis', 'yosys', 'PNR'],
      ['placement', 'placeopt', 'PNR'],
      ['lec@placement', 'kepler_formal', 'CHECKER'],
    ].map(([name, tool, category], index) => ({
      name,
      tool,
      category,
      directory: `0${index + 1}_${name}_${tool}`,
      state: 'Success',
    })),
  }
  await writeFile(join(home, 'flow.json'), JSON.stringify(flow))
  await writeFile(
    join(home, 'engineering-snapshot.json'),
    JSON.stringify({
      schemaVersion: 7,
      workspaceId,
      workspaceRevision: revision,
      cause,
      flow,
      parameters: {},
      metrics: [],
      artifacts: [],
      checklist: { items: [] },
      signoffAssessment: { status: 'ready', groups: [], risks: [] },
      timingPreview: { issues: [], issueCount: 0, issuesTruncated: false },
      hotspotPreview: { hotspots: [], hotspotCount: 0, hotspotsTruncated: false },
    }),
  )
}

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'ecc-fork-'))
  roots.push(root)
  const directory = join(root, 'original')
  const targetDirectory = join(root, 'trial')
  const source = { workspace_id: 'source', workspace_path: 'original', status: 'success' }
  const target = {
    workspace_id: 'trial',
    workspace_path: 'trial',
    source_workspace_id: 'source',
    branch_from: { source_workspace_id: 'source', source_step: 'placement' },
  }
  const manifest = (workspaces: unknown[], projectId = 'project') =>
    writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: projectId,
        name: 'Demo',
        design_name: 'gcd',
        root_path: root,
        base_design: {},
        objectives: {},
        workspaces,
      }),
    )
  await manifest([source])
  await workspace(directory, 'source', 4)

  const fork = vi.fn(async (_args: readonly string[]) => {
    await workspace(targetDirectory, 'trial', 1)
    await manifest([source, target])
  })
  vi.spyOn(EccCliProcess.prototype, 'run').mockImplementation(async (args) => {
    if (args[0] === 'workspace') await fork(args)
    else if (!['version', 'migrate', 'project'].includes(args[0] ?? ''))
      throw new Error(args.join(' '))
    const stdout =
      args[0] === 'version'
        ? JSON.stringify({ schema_version: 2, runtime: 'ECC CLI', cli_contract: 1 })
        : ''
    return { exitCode: 0, stdout, stderr: '' }
  })
  const runtime = new EccCliRuntimeService({ resolveLaunch: vi.fn() })
  const { workspaceHandle } = await runtime.openWorkspace({ directory })
  const request = {
    directory,
    targetDirectory,
    workspaceHandle,
    commandId: 'fork-1',
    resetFromStep: 'placement',
  }
  return { root, request, runtime, fork, manifest, source, target }
}

describe('ECC CLI Workspace fork', () => {
  it('keeps historical workspaces readable and refuses reset, fork, archive and delete', async () => {
    const { root, request, runtime, fork } = await project()
    const path = join(request.directory, 'home/flow.json')
    const ledger = JSON.stringify({
      schema_version: 3,
      steps: [
        {
          name: 'placement',
          directory: '06_placement_dreamplace',
          state: 'Success',
          tool: 'dreamplace',
        },
      ],
    })
    await writeFile(path, ledger)
    await expect(
      runtime.workspaceSession(request.workspaceHandle),
    ).resolves.toMatchObject({ workspaceId: 'source' })
    await expect(runtime.resetFlow(request)).rejects.toThrow('read-only')
    await expect(runtime.deriveWorkspace(request)).rejects.toThrow('read-only')
    for (const type of ['archive-workspace', 'delete-workspace'] as const) {
      await expect(
        runtime.mutateProjectManifest(root, { type, workspaceId: 'source' }),
      ).rejects.toThrow('Historical ECC workspaces are read-only')
    }
    expect(fork).not.toHaveBeenCalled()
    expect(await readFile(path, 'utf8')).toBe(ledger)
  })
  it('forks from the recorded step without bounding the flow and opens a fresh target session', async () => {
    const { root, request, runtime, fork } = await project()
    const result = await runtime.deriveWorkspace(request)
    expect(fork).toHaveBeenCalledExactlyOnceWith([
      'workspace',
      'fork',
      'source',
      'trial',
      '--project',
      root,
      '--from',
      'placement',
      '--command-id',
      'fork-1',
      '--no-wait',
      '--plain',
    ])
    expect(result).toEqual({
      directory: request.targetDirectory,
      workspaceHandle: expect.any(String),
      workspaceId: 'trial',
      workspaceRevision: 1,
    })
    expect(result.workspaceHandle).not.toBe(request.workspaceHandle)
    await expect(runtime.workspaceSession(result.workspaceHandle)).resolves.toEqual(
      result,
    )
    await expect(
      runtime.workspaceSession(request.workspaceHandle),
    ).resolves.toMatchObject({
      workspaceId: 'source',
      workspaceRevision: 4,
    })
  })

  it.each([
    ['place', 'placement'],
    ['lec@placement', 'lec@placement'],
    ['', ''],
  ])(
    'uses the persisted spelling for "%s" and supports a full reset',
    async (resetFromStep, actual) => {
      const { root, request, runtime, fork, source, target, manifest } = await project()
      fork.mockImplementationOnce(async () => {
        await workspace(request.targetDirectory, 'trial', 1)
        await manifest([
          source,
          {
            ...target,
            branch_from: {
              source_workspace_id: 'source',
              ...(actual ? { source_step: actual } : {}),
            },
          },
        ])
      })
      await runtime.deriveWorkspace({ ...request, resetFromStep, commandId: '' })
      expect(fork).toHaveBeenCalledExactlyOnceWith([
        'workspace',
        'fork',
        'source',
        'trial',
        '--project',
        root,
        ...(actual ? ['--from', actual] : []),
        '--command-id',
        expect.stringMatching(/^[0-9a-f-]{36}$/),
        '--no-wait',
        '--plain',
      ])
    },
  )

  it('refuses unowned, unsafe, invalid or occupied targets before running ECC', async () => {
    const { root, request, runtime, fork, source, target, manifest } = await project()
    const other = join(root, 'other')
    await mkdir(other)
    const unsafe = join(root, 'unsafe')
    await symlink(join(root, '..', 'outside'), unsafe)
    for (const override of [
      { workspaceHandle: 'closed' },
      { directory: other },
      { targetDirectory: request.directory },
      { targetDirectory: other },
      { targetDirectory: join(other, 'trial') },
      { targetDirectory: join(root, '..', 'outside') },
      { targetDirectory: unsafe },
      { targetDirectory: join(root, '--help') },
      { targetDirectory: join(root, 'source') },
      { targetDirectory: join(root, 'runs') },
      { resetFromStep: 'missing-step' },
      { resetFromStep: '--placement' },
      { commandId: '   ' },
      { commandId: '--help' },
      { cause: 'workspace.created' },
    ]) {
      await expect(runtime.deriveWorkspace({ ...request, ...override })).rejects.toThrow(
        /Workspace/i,
      )
    }
    for (const registered of [
      { ...target, workspace_id: 'other' },
      { ...target, workspace_path: 'elsewhere' },
    ]) {
      await manifest([source, registered])
      await expect(runtime.deriveWorkspace(request)).rejects.toThrow(/already/i)
    }
    await manifest([{ ...source, workspace_path: 'other' }])
    await expect(runtime.deriveWorkspace(request)).rejects.toThrow(/registration/i)
    await manifest([source], 'different-project')
    await expect(runtime.deriveWorkspace(request)).rejects.toThrow(/registration/i)
    await manifest([source])
    await workspace(request.directory, 'replaced', 1)
    await expect(runtime.deriveWorkspace(request)).rejects.toThrow(
      'ENGINEERING_WORKSPACE_ID_MISMATCH',
    )
    expect(fork).not.toHaveBeenCalled()
  })

  it('rejects a busy source and concurrent forks, and releases reservations on failure', async () => {
    const { request, runtime, fork, source, manifest } = await project()
    await manifest([{ ...source, status: 'running' }])
    await expect(runtime.deriveWorkspace(request)).rejects.toMatchObject({
      code: 'WORKSPACE_BUSY',
    })
    expect(fork).not.toHaveBeenCalled()
    await manifest([source])
    const busy = new EccCliCommandError(20, '', 'kind=error error=workspace_busy')
    fork.mockImplementationOnce(async () => {
      await expect(runtime.deriveWorkspace(request)).rejects.toMatchObject({
        code: 'WORKSPACE_BUSY',
      })
      throw busy
    })
    await expect(runtime.deriveWorkspace(request)).rejects.toBe(busy)
    await expect(runtime.deriveWorkspace(request)).resolves.toMatchObject({
      workspaceId: 'trial',
    })
    expect(fork).toHaveBeenCalledTimes(2)
  })

  it.each([
    'unregistered',
    'misregistered',
    'running target',
    'wrong identity',
    'old snapshot',
    'wrong cause',
    'failed command',
  ])(
    'preserves the target and reports recovery details for a fork with %s',
    async (problem) => {
      const { request, runtime, fork, source, target, manifest } = await project()
      const events = vi.fn()
      runtime.onEvent(events)
      fork.mockImplementationOnce(async () => {
        await workspace(
          request.targetDirectory,
          problem === 'wrong identity' ? 'source' : 'trial',
          problem === 'old snapshot' ? 2 : 1,
          problem === 'wrong cause' ? 'workspace.created' : 'workspace.derived',
        )
        if (problem === 'failed command')
          throw new EccCliCommandError(20, '', 'kind=error error=workspace_busy')
        if (problem !== 'unregistered') {
          await manifest([
            source,
            {
              ...target,
              ...(problem === 'misregistered' ? { source_workspace_id: 'other' } : {}),
              ...(problem === 'running target' ? { status: 'running' } : {}),
            },
          ])
        }
      })
      await expect(runtime.deriveWorkspace(request)).rejects.toMatchObject({
        code: 'WORKSPACE_FORK_INCOMPLETE',
        targetDirectory: request.targetDirectory,
      })
      expect(events).not.toHaveBeenCalled()
      await expect(
        readFile(join(request.targetDirectory, 'home/engineering-snapshot.json'), 'utf8'),
      ).resolves.toContain('workspaceId')
      await expect(
        runtime.workspaceSession(request.workspaceHandle),
      ).resolves.toMatchObject({ workspaceId: 'source' })
    },
  )
})
