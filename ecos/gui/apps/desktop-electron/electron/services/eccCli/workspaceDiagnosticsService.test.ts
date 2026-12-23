import { mkdir, mkdtemp, rm, symlink, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'
import { WorkspaceDiagnosticsService } from './workspaceDiagnosticsService'

let projectPath: string, workspacePath: string
const run = vi.fn<EccCliProcess['run']>()
const authorize = vi.fn(async (path: string) => {
  if (path !== projectPath) throw new Error('Denied')
  return path
})
const service = new WorkspaceDiagnosticsService({ run }, authorize)
beforeEach(async () => {
  run.mockReset()
  projectPath = await mkdtemp(join(tmpdir(), 'ecos-check-'))
  workspacePath = join(projectPath, 'ws')
  await mkdir(workspacePath)
  await writeFile(
    join(projectPath, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'demo',
      name: 'demo',
      design_name: 'demo',
      root_path: projectPath,
      base_design: {},
      objectives: {},
      workspaces: [{ workspace_id: 'ws', workspace_path: 'ws' }],
    }),
  )
})
afterEach(() => rm(projectPath, { recursive: true, force: true }))
it.each(['fast', 'deep'] as const)('reads a blocked %s check on exit 1', async (mode) => {
  const payload = {
    schema_version: 1,
    project: projectPath,
    workspace: workspacePath,
    workspace_id: 'ws',
    mode,
    status: 'blocked',
    checks: [],
    diagnostics: [],
  }
  run.mockRejectedValue(new EccCliCommandError(1, '', JSON.stringify(payload)))
  expect(
    await service.checkWorkspaceReadiness({ projectPath, workspacePath, mode }),
  ).toMatchObject({ availability: 'checked', status: 'blocked' })
  expect(run).toHaveBeenCalledExactlyOnceWith(
    ['workspace', 'check', 'ws', '--project', projectPath, '--mode', mode, '--json'],
    { timeoutMs: mode === 'fast' ? 15000 : 45000 },
  )
  expect(await readdir(workspacePath)).toEqual([])
})
it('rejects unregistered, out-of-scope and escaping paths before invoking ECC', async () => {
  await expect(
    service.checkWorkspaceReadiness({ projectPath, workspacePath, workspaceId: 'other' }),
  ).rejects.toThrow('Workspace is not registered')
  await symlink(tmpdir(), join(projectPath, 'escape'))
  await expect(
    service.checkWorkspaceReadiness({
      projectPath,
      workspacePath: join(projectPath, 'escape'),
    }),
  ).rejects.toThrow('Workspace is outside')
  await expect(
    service.repairProjectDoctor({ projectPath: tmpdir(), action: 'fix' }),
  ).rejects.toThrow('Denied')
  expect(run).not.toHaveBeenCalled()
})
it('degrades on an older binary or malformed output', async () => {
  for (const e of [
    new EccCliCommandError(2, "No such command 'check'", ''),
    new EccCliCommandError(1, '', '['),
  ]) {
    run.mockRejectedValue(e)
    expect(
      await service.checkWorkspaceReadiness({ projectPath, workspacePath }),
    ).toMatchObject({ availability: 'unavailable', reason: expect.any(String) })
  }
})
it('parses the doctor report, fix and reconcile audit records', async () => {
  const head = { doctor: 'project', status: 'failed', checked: 0, inconsistent: 1 }
  const finding = {
    check: 'missing-directory',
    status: 'fail',
    workspace_id: 'old',
    workspace: '/p/old',
    detail: 'Missing',
  }
  run.mockRejectedValueOnce(
    new EccCliCommandError(1, '', JSON.stringify([head, finding])),
  )
  expect((await service.inspectProjectDoctor({ projectPath })).findings).toEqual([
    finding,
  ])
  run.mockResolvedValueOnce({
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify([
      { ...head, status: 'fixed', fixed: 1 },
      { ...finding, fix: 'removed' },
    ]),
  })
  expect(await service.repairProjectDoctor({ projectPath, action: 'fix' })).toMatchObject(
    { status: 'fixed', fixed: 1 },
  )
  run.mockRejectedValueOnce(
    new EccCliCommandError(
      20,
      '',
      JSON.stringify([
        {
          project: 'reconcile',
          status: 'busy',
          busy: ['ws'],
          repairs: ['runtime:old'],
          errors: [],
        },
      ]),
    ),
  )
  expect(
    await service.repairProjectDoctor({ projectPath, action: 'reconcile' }),
  ).toMatchObject({
    status: 'failed',
    reconcile: { busy: ['ws'], repairs: ['runtime:old'] },
  })
  expect(run.mock.calls.map(([args]) => args)).toEqual([
    ['project', 'doctor', '--project', projectPath, '--json'],
    ['project', 'doctor', '--project', projectPath, '--fix', '--json'],
    ['project', 'reconcile', '--project', projectPath, '--json'],
  ])
})
it('uses plain records only after a rejected JSON option, preserving partial repairs', async () => {
  run
    .mockRejectedValueOnce(new EccCliCommandError(2, 'No such option: --json', ''))
    .mockRejectedValueOnce(
      new EccCliCommandError(
        1,
        '',
        'doctor=project status=failed checked=2 inconsistent=1 fixed=0\ncheck=invalid-workspace status=fail workspace_id=ws workspace=/p/ws detail="Missing flow" fix=failed fix_detail="Restore files"',
      ),
    )
  expect(await service.repairProjectDoctor({ projectPath, action: 'fix' })).toMatchObject(
    {
      status: 'failed',
      fixed: 0,
      findings: [{ check: 'invalid-workspace', fix_detail: 'Restore files' }],
    },
  )
  expect(run.mock.calls.at(-1)?.[0]).toEqual([
    'project',
    'doctor',
    '--project',
    projectPath,
    '--fix',
    '--plain',
  ])
})
it('pins the fork plan to the selected workspace and handles busy apply responses', async () => {
  const request = {
    projectPath,
    workspacePath,
    action: 'set_param',
    params: { key: 'place.target_density', value: 0.55 },
    targetWorkspace: 'ws_fix',
  }
  const payload = {
    schema_version: 1,
    action: request.action,
    tier: 'guided',
    project: projectPath,
    workspace: 'ws',
    target_workspace: 'ws_fix',
    fingerprint: 'abc',
    changes: [],
    invalidates_steps: [],
    warnings: [],
  }
  run.mockResolvedValueOnce({
    exitCode: 0,
    stdout: JSON.stringify({ ...payload, mode: 'dry_run', status: 'planned' }),
    stderr: '',
  })
  expect(await service.previewWorkspaceRepair(request)).toMatchObject({
    status: 'planned',
    fingerprint: 'abc',
  })
  const args = [
    'workspace',
    'repair',
    'ws',
    '--project',
    projectPath,
    '--action',
    'set_param',
    '--params',
    JSON.stringify(request.params),
  ]
  expect(run.mock.calls[0]?.[0]).toEqual([
    ...args,
    '--target-workspace',
    'ws_fix',
    '--dry-run',
    '--json',
  ])
  run.mockRejectedValueOnce(
    new EccCliCommandError(
      20,
      '',
      JSON.stringify({
        ...payload,
        mode: 'apply',
        status: 'rejected',
        error: 'workspace_busy',
      }),
    ),
  )
  expect(
    await service.applyWorkspaceRepair({ ...request, expectedFingerprint: 'abc' }),
  ).toMatchObject({ status: 'rejected', reason: 'workspace_busy' })
  expect(run.mock.calls[1]?.[0]).toEqual([
    ...args,
    '--expected-fingerprint',
    'abc',
    '--target-workspace',
    'ws_fix',
    '--apply',
    '--json',
  ])
  for (const patch of [
    { targetWorkspace: '../escape' },
    { params: { x: NaN } },
    { action: '--help' },
    { expectedFingerprint: '' },
  ]) {
    await expect(service.applyWorkspaceRepair({ ...request, ...patch })).rejects.toThrow(
      /Invalid/,
    )
  }
  expect(run).toHaveBeenCalledTimes(2)
  run.mockRejectedValueOnce(new EccCliCommandError(2, "No such command 'repair'", ''))
  expect(await service.previewWorkspaceRepair(request)).toMatchObject({
    availability: 'unavailable',
    changes: [],
  })
})
it('exports exclusively to the native save destination and skips ECC on cancellation', async () => {
  const save = vi
    .fn()
    .mockResolvedValueOnce({ canceled: true })
    .mockResolvedValueOnce({ canceled: false, filePath: '/chosen/report.json' })
  const exporter = new WorkspaceDiagnosticsService({ run }, authorize, save)
  expect(await exporter.exportDiagnosticBundle({ projectPath, workspacePath })).toEqual({
    exported: false,
    cancelled: true,
  })
  expect(run).not.toHaveBeenCalled()
  run.mockRejectedValueOnce(
    new EccCliCommandError(6, '', JSON.stringify({ status: 'blocked' })),
  )
  expect(await exporter.exportDiagnosticBundle({ projectPath, workspacePath })).toEqual({
    exported: true,
    path: '/chosen/report.json',
  })
  expect(save).toHaveBeenCalledWith('ecc-diagnostic-ws.json')
  expect(run.mock.calls[0]?.[0]).toEqual([
    'diagnose',
    '--project',
    projectPath,
    '--workspace',
    'ws',
    '--bundle',
    '/chosen/report.json',
    '--json',
  ])
  expect(await readdir(workspacePath)).toEqual([])
})

it('protects an explicitly sized die during candidate and in-place repair', async () => {
  const home = join(workspacePath, 'home')
  await mkdir(home)
  await writeFile(join(home, 'params.toml'), '[params.die]\nsize = [220,233]\n')
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'fork_candidate',
      params: { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.45 } },
      targetWorkspace: 'fork',
    }),
  ).rejects.toThrow('Fixed die outline')
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'set_param',
      params: { key: 'floorplan.core_util', value: 0.45 },
    }),
  ).rejects.toThrow('Fixed die outline')
  expect(run).not.toHaveBeenCalled()
})
it('rejects a retired native option in a legacy repair action', async () => {
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'set_param',
      params: { key: 'route.RT.-enable_timing', value: '1' },
    }),
  ).rejects.toThrow('not supported')
  expect(run).not.toHaveBeenCalled()
})
it('blocks a utilization rescue on a fixed MPC frame before invoking ECC', async () => {
  await writeFile(
    join(projectPath, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'demo',
      name: 'demo',
      design_name: 'demo',
      root_path: projectPath,
      base_design: {},
      objectives: {},
      mpc: { resource_id: 'mpc-frame' },
      workspaces: [{ workspace_id: 'ws', workspace_path: 'ws' }],
    }),
  )
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'fork_candidate',
      params: { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.55 } },
      targetWorkspace: 'fork',
    }),
  ).rejects.toThrow('Fixed MPC frame')
  expect(run).not.toHaveBeenCalled()
})
