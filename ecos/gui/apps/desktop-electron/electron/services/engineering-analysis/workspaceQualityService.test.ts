import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi, type TestContext } from 'vitest'
import { QUALITY_ANALYSIS_LIMITS, type QualityAnalysisRequest } from '@ecos-studio/shared'
import { qualityReportFixture } from '../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData.ts'
import { BackendProjectComparisonService } from '../backendProjectComparisonService'
import { BackendWorkspaceService } from '../backendWorkspaceService'
import {
  EccCliCommandError,
  EccCliProcess,
  type EccCliResult,
} from '../eccCli/cliProcess'
import { readProjectManifest } from '../eccCli/persistedState'
import { ProjectScopeService } from '../projectScopeService'
import { runWithWindowScope } from '../windowScopeContext'
import { WorkspaceQualityService } from './workspaceQualityService'

const workspaceId = 'main.1'
const siblingId = 'prior-2'
const revision = 9

function output(report = qualityReportFixture(workspaceId, revision)): EccCliResult {
  return {
    exitCode: 0,
    stdout: JSON.stringify([{ report: 'quality', quality: report }]),
    stderr: '',
  }
}

async function fixture(ctx: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-quality-')))
  ctx.onTestFinished(() => rm(root, { force: true, recursive: true }))
  const projectRoot = join(root, 'example project')
  const workspacePath = join(projectRoot, workspaceId)
  const other = join(projectRoot, siblingId)
  await mkdir(workspacePath, { recursive: true })
  await mkdir(other)
  const manifest = {
    schema_version: 1,
    project_id: 'test-project',
    root_path: projectRoot,
    name: 'example',
    design_name: 'top',
    base_design: {},
    objectives: {},
    workspaces: [
      { workspace_id: workspaceId, workspace_path: workspaceId },
      { workspace_id: siblingId, workspace_path: other },
    ],
  }
  const save = () =>
    writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))
  await save()
  const scopes = new ProjectScopeService({ loadProjectManifest: readProjectManifest })
  const register = (windowId: number) =>
    runWithWindowScope(windowId, async () => {
      await scopes.registerProjectRoot(workspacePath)
      await scopes.registerProjectReadRoot(projectRoot)
    })
  await register(1)
  const cli = { run: vi.fn<EccCliProcess['run']>().mockResolvedValue(output()) }
  const qualityService = new WorkspaceQualityService(cli, scopes)
  const projectManagementReadService = {
    readManifest: vi.fn(),
    readEngineeringSnapshot: vi.fn(),
  }
  const backend = new BackendWorkspaceService({
    workspaceRootProvider: scopes,
    projectManagementReadService,
    qualityService,
  })
  function request(input: unknown, windowId = 1) {
    return runWithWindowScope(windowId, () => backend.readQualityAnalysis(input))
  }
  const read = (query: QualityAnalysisRequest = {}, windowId = 1) =>
    request({ workspacePath, query }, windowId)
  return {
    root,
    projectRoot,
    workspacePath,
    other,
    register,
    scopes,
    manifest,
    save,
    projectManagementReadService,
    cli,
    backend,
    request,
    read,
  }
}

it('uses the registered roots, exact argv and a bounded read-only sidecar', async (ctx) => {
  const { projectRoot, workspacePath, read, cli, projectManagementReadService } =
    await fixture(ctx)
  const report = qualityReportFixture(workspaceId, revision)
  report.comparison.baselineId = siblingId
  report.history.workspaces.push({
    ...report.history.workspaces[0],
    workspaceId: siblingId,
    match: 'observational',
  })
  report.history.sampled = report.history.total = 2
  const constraint = {
    metric: 'hold_wns',
    operator: '>=' as const,
    value: 0.08,
    unit: 'ns',
  }
  const query = {
    compare: siblingId,
    overrides: ['timing_opt.hold_margin=0.05', 'label=one; touch unexpected'],
    objectives: ['power'],
    constraints: [constraint],
    expectedRevision: revision,
    historyLimit: 5,
  }
  const expected = [
    'report',
    'quality',
    '--project',
    projectRoot,
    '--workspace',
    workspaceId,
    '--json',
    '--compare',
    siblingId,
    '--set',
    query.overrides[0],
    '--set',
    query.overrides[1],
    '--objective',
    'power',
    '--constraint',
    JSON.stringify(constraint),
    '--expected-revision',
    String(revision),
    '--history-limit',
    '5',
  ]
  const runner = new EccCliProcess({
    resolveLaunch: () => ({
      command: process.execPath,
      args: [
        '-e',
        [
          `if (JSON.stringify(process.argv.slice(1)) !== ${JSON.stringify(JSON.stringify(expected))}) process.exit(2)`,
          `process.stdout.write(${JSON.stringify(output(report).stdout)})`,
        ].join('\n'),
      ],
    }),
  })
  cli.run.mockImplementation(runner.run.bind(runner))
  await expect(read(query)).resolves.toEqual({ ok: true, report })
  expect(cli.run).toHaveBeenCalledExactlyOnceWith(expected, {
    cwd: projectRoot,
    signal: expect.any(AbortSignal),
    maxStdoutBytes: QUALITY_ANALYSIS_LIMITS.reportBytes,
    maxStderrBytes: expect.any(Number),
  })
  expect(await readdir(workspacePath)).toEqual([])
  expect((await readdir(projectRoot)).sort()).toEqual([
    workspaceId,
    siblingId,
    'project.json',
  ])
  expect(projectManagementReadService.readManifest).not.toHaveBeenCalled()
  expect(projectManagementReadService.readEngineeringSnapshot).not.toHaveBeenCalled()
})

it('rejects paths, unregistered comparisons and execution controls before launch', async (ctx) => {
  const { request, cli, other, workspacePath } = await fixture(ctx)
  for (const value of [
    null,
    { workspacePath },
    { workspacePath: other, query: {} },
    { workspacePath: 'wsA', query: {} },
    { workspacePath: workspacePath + '/nested/..', query: {} },
    { workspacePath, query: {}, projectRoot: other },
    ...[
      { compare: workspaceId },
      { compare: 'not-registered' },
      { compare: '../target' },
      { apply: true },
      { overrides: ['--output=owned'] },
      { overrides: ['rtl=/other/file'] },
      { overrides: ['floorplan:pdk.root=other'] },
      { overrides: ['a:b:c=1'] },
      { expectedRevision: -1 },
      { historyLimit: QUALITY_ANALYSIS_LIMITS.historyLimit + 1 },
    ].map((query) => ({ workspacePath, query })),
  ]) {
    await expect(request(value)).resolves.toEqual({ ok: false, error: 'invalid' })
  }
  expect(cli.run).not.toHaveBeenCalled()
})

it('rejects escaped or duplicate project entries and rechecks symlinks', async (ctx) => {
  const { read, cli, root, other, manifest, save } = await fixture(ctx)
  const outside = join(root, 'outside')
  await mkdir(outside)
  manifest.workspaces[1].workspace_path = outside
  await save()
  await expect(read({ compare: siblingId })).resolves.toEqual({
    ok: false,
    error: 'invalid',
  })
  manifest.workspaces[1].workspace_path = other
  manifest.workspaces[1].workspace_id = workspaceId
  await save()
  await expect(read()).resolves.toEqual({ ok: false, error: 'invalid' })
  manifest.workspaces[1].workspace_id = siblingId
  await save()
  await rm(other, { recursive: true })
  await symlink(outside, other)
  await expect(read({ compare: siblingId })).resolves.toEqual({
    ok: false,
    error: 'invalid',
  })
  expect(cli.run).not.toHaveBeenCalled()
})

it('does not authorize quality work from another window or a project browser', async (ctx) => {
  const { read, scopes, workspacePath, projectRoot, cli } = await fixture(ctx)
  await runWithWindowScope(2, async () => {
    await scopes.registerProjectRoot(workspacePath)
    await scopes.registerProjectManagementReadRoot(projectRoot)
  })
  await expect(read({}, 2)).resolves.toEqual({ ok: false, error: 'unavailable' })
  expect(cli.run).not.toHaveBeenCalled()
})

it('keeps only the verified report grant during same-workspace file registration', async (ctx) => {
  const { read, scopes, workspacePath, projectRoot, backend, cli } = await fixture(ctx)
  const reRegister = () =>
    runWithWindowScope(1, async () => {
      await scopes.registerProjectRoot(workspacePath)
      backend.clearWindow(1)
      await expect(
        scopes.requestProjectPathAccess(join(projectRoot, 'project.json')),
      ).rejects.toThrow('outside current project root')
    })
  await reRegister()
  cli.run.mockImplementationOnce(async (_args, options) => {
    await reRegister()
    await scopes.registerProjectReadRoot(projectRoot)
    expect(options?.signal?.aborted).toBe(false)
    return output()
  })
  await expect(read()).resolves.toMatchObject({ ok: true })
  expect(cli.run).toHaveBeenCalledTimes(1)
})

it('revokes in-flight reads on a root switch or explicit read-scope withdrawal, even if reopened', async (ctx) => {
  const { read, scopes, workspacePath, register, other, cli } = await fixture(ctx)
  for (const replace of [
    () => scopes.registerProjectRoot(other),
    () => scopes.registerProjectReadRoot(workspacePath),
    () => scopes.clearProjectRoot(),
  ]) {
    cli.run.mockImplementationOnce(async (_args, options) => {
      await replace()
      expect(options?.signal?.aborted).toBe(true)
      await register(1)
      return output()
    })
    await expect(read()).resolves.toEqual({ ok: false, error: 'stale' })
  }
  await expect(read()).resolves.toMatchObject({ ok: true })
})

it('drops mismatched revisions and undeclared report sources', async (ctx) => {
  const { read, cli } = await fixture(ctx)
  const stale = { ok: false, error: 'stale' }
  const malformed = { ok: false, error: 'unavailable' }
  await expect(read({ expectedRevision: revision + 1 })).resolves.toEqual(stale)
  await expect(read({ compare: siblingId })).resolves.toEqual(malformed)
  cli.run.mockResolvedValueOnce(output(qualityReportFixture(siblingId, revision)))
  await expect(read()).resolves.toEqual(malformed)
  const report = qualityReportFixture(workspaceId, revision)
  report.history.workspaces[0].workspaceId = 'foreign'
  cli.run.mockResolvedValueOnce(output(report))
  await expect(read()).resolves.toEqual(malformed)
})

it('discards results if the active project or registration changes during the read', async (ctx) => {
  const { read, scopes, cli, manifest, save } = await fixture(ctx)
  cli.run.mockImplementationOnce(async () => {
    manifest.project_id = 'different'
    await save()
    return output()
  })
  await expect(read()).resolves.toEqual({ ok: false, error: 'stale' })
  cli.run.mockImplementationOnce(async () => {
    await scopes.clearProjectRoot()
    return output()
  })
  await expect(read()).resolves.toEqual({ ok: false, error: 'stale' })
})

it('rechecks an unsampled parent directory referenced by the result', async (ctx) => {
  const { read, cli, root, other } = await fixture(ctx)
  const report = qualityReportFixture(workspaceId, revision)
  report.history.workspaces[0].sourceWorkspaceId = siblingId
  cli.run.mockResolvedValue(output(report))
  await expect(read()).resolves.toMatchObject({ ok: true })
  const outside = join(root, 'outside')
  await mkdir(outside)
  await rm(other, { recursive: true })
  await symlink(outside, other)
  await expect(read()).resolves.toEqual({ ok: false, error: 'stale' })
})

it('shares identical reads, supersedes old previews and cancels on window close', async (ctx) => {
  const { read, register, cli, scopes } = await fixture(ctx)
  await register(2)
  const waitForAbort: EccCliProcess['run'] = async (_args, options) =>
    new Promise((_, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    })
  cli.run.mockImplementationOnce(waitForAbort)
  const first = read()
  const duplicate = read({})
  await vi.waitFor(() => expect(cli.run).toHaveBeenCalledTimes(1))
  await expect(read({}, 2)).resolves.toMatchObject({ ok: true })
  expect(cli.run.mock.calls[0][1]?.signal?.aborted).toBe(false)
  await expect(read({ expectedRevision: revision })).resolves.toMatchObject({ ok: true })
  await expect(first).resolves.toEqual({ ok: false, error: 'stale' })
  await expect(duplicate).resolves.toEqual({ ok: false, error: 'stale' })
  cli.run.mockImplementationOnce(waitForAbort)
  const last = read()
  await vi.waitFor(() => expect(cli.run).toHaveBeenCalledTimes(4))
  scopes.clearWindow(1)
  await expect(last).resolves.toEqual({ ok: false, error: 'stale' })
})

it('reports the analysis deadline separately from a superseding read', async (ctx) => {
  const { read, cli } = await fixture(ctx)
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  ctx.onTestFinished(() => {
    timeout.mockRestore()
  })
  cli.run.mockImplementationOnce(async (_args, options) => {
    deadline.abort()
    options?.signal?.throwIfAborted()
    return output()
  })
  await expect(read()).resolves.toEqual({ ok: false, error: 'timeout' })
  expect(timeout).toHaveBeenCalledWith(expect.any(Number))
})

it('converts old, busy, malformed and failed CLI output into safe statuses', async (ctx) => {
  const { read, cli } = await fixture(ctx)
  const failures = [
    [
      'unsupported',
      new EccCliCommandError(
        2,
        '',
        '{"ecos_error":{"message":"No such command \'quality\'."}}',
      ),
    ],
    [
      'stale',
      new EccCliCommandError(1, '', '[{"error":"QUALITY_STALE","path":"/private"}]'),
    ],
    ['invalid', new EccCliCommandError(1, '', '[{"error":"QUALITY_INVALID"}]')],
    ['busy', new EccCliCommandError(20, '', 'kind=error error=workspace_busy')],
    [
      'unavailable',
      new EccCliCommandError(1, 'unexpected /private/rtl', output().stdout),
    ],
    ['unavailable', new Error('runtime missing /private/path')],
  ] as const
  for (const [error, reason] of failures) {
    cli.run.mockRejectedValueOnce(reason)
    await expect(read()).resolves.toEqual({ ok: false, error })
  }
  for (const stdout of ['[', '[]', '[{"report":"quality","quality":{"foo":1}}]']) {
    cli.run.mockResolvedValueOnce({ ...output(), stdout })
    await expect(read()).resolves.toEqual({ ok: false, error: 'unavailable' })
  }
})

it('limits Hub history to the selected project in this window and revokes pending reads on close', async (ctx) => {
  const { projectRoot, other, cli, scopes } = await fixture(ctx)
  const comparison = new BackendProjectComparisonService({
    readManifest: readProjectManifest,
    readEngineeringSnapshot: vi.fn(),
  })
  ctx.onTestFinished(() => comparison.disposeWindow(2))
  const selected = await comparison.selectProject(2, { projectRootLocator: projectRoot })
  if (!selected.ok) throw Error('selection failed')
  const service = new WorkspaceQualityService(cli, scopes, comparison)
  const read = (
    query: QualityAnalysisRequest = {},
    windowId = 2,
    workspacePath = other,
  ) => runWithWindowScope(windowId, () => service.read({ workspacePath, query }))
  expect(await read({}, 3)).toEqual({ ok: false, error: 'unavailable' })
  expect(await read({}, 2, join(projectRoot, 'unknown'))).toEqual({
    ok: false,
    error: 'unavailable',
  })
  expect(await read({ overrides: ['timing_opt.hold_margin=0.1'] })).toEqual({
    ok: false,
    error: 'invalid',
  })
  expect(cli.run).not.toHaveBeenCalled()
  const result = output(qualityReportFixture(siblingId, revision))
  cli.run.mockResolvedValue(result)
  expect(await read()).toMatchObject({ ok: true, report: { workspaceId: siblingId } })
  const deferred = Promise.withResolvers<EccCliResult>()
  cli.run.mockReturnValueOnce(deferred.promise)
  const pending = read()
  await vi.waitFor(() => expect(cli.run).toHaveBeenCalledTimes(2))
  await comparison.closeProject(2, selected.projectComparisonContextId)
  deferred.resolve(result)
  expect(await pending).toEqual({ ok: false, error: 'stale' })
  expect(await read()).toEqual({ ok: false, error: 'unavailable' })
})
