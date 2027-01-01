import { mkdir, mkdtemp, rm, symlink, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'
import { ProjectScopeService } from '../projectScopeService'
import { WorkspaceService } from '../workspaceService'
import { runWithWindowScope } from '../windowScopeContext'
import { readProjectManifest } from './persistedState'
import { WorkspaceDiagnosticsService } from './workspaceDiagnosticsService'

let projectPath: string, workspacePath: string
const run = vi.fn<EccCliProcess['run']>()
const authorize = vi.fn(async (path: string) => {
  if (path !== projectPath) throw new Error('Denied')
  return path
})
const service = new WorkspaceDiagnosticsService({ run }, authorize)
const supported = {
  schemaVersion: 1,
  catalogued: true,
  recommendable: true,
  native: 'supported',
  consumption: 'unknown',
}
function catalog(...rows: object[]) {
  run.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify(rows) })
}
const placement = { param: 'placement:place.target_density', support: supported }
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
      base_design: { sdc: 'inputs/design.sdc' },
      objectives: {},
      workspaces: [{ workspace_id: 'ws', workspace_path: 'ws' }],
    }),
  )
})
afterEach(() => rm(projectPath, { recursive: true, force: true }))
it('keeps doctor and optional metadata scoped across import, activation and reopen', async () => {
  const scope = new ProjectScopeService({ loadProjectManifest: readProjectManifest })
  const files = new WorkspaceService({
    projectScopeProvider: scope,
    replacementJournalDirectory: projectPath,
  })
  const diagnostics = new WorkspaceDiagnosticsService({ run }, (path) =>
    files.authorizeProjectManagementReadRoot(path),
  )
  run.mockResolvedValue({
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify([
      { doctor: 'project', status: 'ok', checked: 1, inconsistent: 0 },
    ]),
  })
  await writeFile(join(projectPath, 'ecc.toml'), '[design]')
  await mkdir(join(workspacePath, 'home'))
  const params = join(workspacePath, 'home/params.toml')
  await writeFile(params, '[params]')
  await runWithWindowScope(7, async () => {
    await files.registerProjectRoot(projectPath)
    await files.registerProjectManagementReadRoot(projectPath)
    await files.clearProjectRoot()
    async function check() {
      expect(await diagnostics.inspectProjectDoctor({ projectPath })).toMatchObject({
        availability: 'checked',
      })
      expect(await files.readOptionalProjectTextFile(join(projectPath, 'ecc.toml'))).toBe(
        '[design]',
      )
      expect(await files.readOptionalProjectTextFile(params)).toBe('[params]')
    }
    await check()
    await files.registerProjectRoot(workspacePath)
    await files.registerProjectReadRoot(projectPath)
    await mkdir(join(projectPath, 'inputs'))
    const sdc = join(projectPath, 'inputs/design.sdc')
    await writeFile(sdc, 'create_clock')
    expect(await files.readOptionalProjectTextFile(sdc)).toBe('create_clock')
    await expect(
      files.readOptionalProjectTextFile(join(projectPath, 'inputs/other.sdc')),
    ).rejects.toMatchObject({ code: 'PROJECT_PATH_ACCESS_DENIED' })
    await rm(sdc)
    await symlink(join(projectPath, 'ecc.toml'), sdc)
    await expect(files.readOptionalProjectTextFile(sdc)).rejects.toMatchObject({
      code: 'PROJECT_PATH_ACCESS_DENIED',
    })
    await check()
    await files.registerProjectRoot(workspacePath)
    await check()
    await expect(
      diagnostics.inspectProjectDoctor({ projectPath: tmpdir() }),
    ).rejects.toMatchObject({ code: 'PROJECT_PATH_ACCESS_DENIED' })
    await expect(
      files.readOptionalProjectTextFile(join(tmpdir(), 'ecc.toml')),
    ).rejects.toMatchObject({ code: 'PROJECT_PATH_ACCESS_DENIED' })
    await symlink(join(projectPath, 'ecc.toml'), join(workspacePath, 'escape'))
    await expect(
      files.readOptionalProjectTextFile(join(workspacePath, 'escape')),
    ).rejects.toMatchObject({ code: 'PROJECT_PATH_ACCESS_DENIED' })
  })
  await runWithWindowScope(8, async () => {
    await expect(diagnostics.inspectProjectDoctor({ projectPath })).rejects.toMatchObject(
      { code: 'PROJECT_PATH_ACCESS_DENIED' },
    )
    await expect(files.readOptionalProjectTextFile(params)).rejects.toMatchObject({
      code: 'PROJECT_ROOT_NOT_REGISTERED',
    })
  })
})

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
  catalog(placement)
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
    'param',
    'list',
    '--all',
    '--project',
    projectPath,
    '--json',
  ])
  expect(run.mock.calls[1]?.[0]).toEqual([
    ...args,
    '--target-workspace',
    'ws_fix',
    '--dry-run',
    '--json',
  ])
  catalog(placement)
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
  expect(run.mock.calls[3]?.[0]).toEqual([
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
  expect(run).toHaveBeenCalledTimes(4)
  catalog(placement)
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
  catalog({ param: 'route.RT.-enable_timing' })
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'set_param',
      params: { key: 'route.RT.-enable_timing', value: '1' },
    }),
  ).rejects.toThrow('not supported')
  expect(run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([['param', 'list']])
})
it.each(['step', 'from_step'])(
  'refuses flat utilization edits under a fixed outline (%s)',
  async (field) => {
    await mkdir(join(workspacePath, 'home'))
    await writeFile(
      join(workspacePath, 'home/params.toml'),
      '[params.die]\nsize = [250,275]\n',
    )
    await expect(
      service.applyWorkspaceRepair({
        projectPath,
        workspacePath,
        action: 'fork_candidate',
        targetWorkspace: 'other',
        params: { [field]: 'pre_floorplan', 'pre_floorplan:floorplan.core_util': 0.4 },
      }),
    ).rejects.toThrow('Fixed die outline')
    expect(run).not.toHaveBeenCalled()
  },
)
it.each([
  { action: 'set_param', params: { key: 'timing_opt.vt_suffixes', value: ['_9TSVT'] } },
  {
    action: 'fork_candidate',
    params: {
      from_step: 'synthesis',
      'timing_opt.vt_suffixes': ['_9TSVT'],
      'placement:place.target_density': 0.55,
    },
  },
  {
    action: 'fork_candidate',
    params: {
      step: 'synthesis',
      params: { 'timing_optimization:timing_opt.vt_suffixes': ['_9TSVT'] },
    },
  },
])(
  'checks all settings in both modes including retired calibration %j',
  async (request) => {
    for (const mode of ['previewWorkspaceRepair', 'applyWorkspaceRepair'] as const) {
      for (const support of [
        undefined,
        { ...supported, recommendable: false },
        { ...supported, native: 'unsupported' },
        { ...supported, consumption: 'not_consumed' },
      ]) {
        catalog(placement, { param: 'timing_opt.vt_suffixes', support })
        await expect(
          service[mode]({ projectPath, workspacePath, ...request }),
        ).rejects.toThrow('not supported')
      }
    }
    expect(run.mock.calls.every(([args]) => args[0] === 'param')).toBe(true)
  },
)
it.each([
  {
    from_step: 'synthesis',
    params: { 'placement:place.target_density': 0.5 },
    'timing_opt.vt_suffixes': [],
  },
  { step: 'synthesis', params: null },
  { step: 'synthesis', params: ['floorplan.core_util'] },
  { step: 'synthesis', params: {} },
  { step: 'synthesis', 'design.paths': '../../other' },
])('rejects ambiguous or malformed repair settings before ECC %j', async (params) => {
  await expect(
    service.previewWorkspaceRepair({
      projectPath,
      workspacePath,
      action: 'fork_candidate',
      params,
    }),
  ).rejects.toThrow('Invalid repair parameters')
  expect(run).not.toHaveBeenCalled()
})
it('permits a newly supported option and revalidates it on apply after the tool changes', async () => {
  const param = 'route.RT.-enable_timing'
  const request = {
    projectPath,
    workspacePath,
    action: 'fork_candidate',
    params: { from_step: 'routing', [param]: 1 },
    targetWorkspace: 'try_route',
  }
  catalog({ param, support: supported })
  run.mockResolvedValueOnce({
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify({
      schema_version: 1,
      action: request.action,
      tier: 'guided',
      project: projectPath,
      workspace: 'ws',
      target_workspace: 'try_route',
      fingerprint: 'verified',
      changes: [],
      invalidates_steps: [],
      warnings: [],
      mode: 'dry_run',
      status: 'planned',
    }),
  })
  expect(await service.previewWorkspaceRepair(request)).toMatchObject({
    status: 'planned',
    fingerprint: 'verified',
  })
  catalog({ param, support: { ...supported, recommendable: false } })
  await expect(
    service.applyWorkspaceRepair({ ...request, expectedFingerprint: 'verified' }),
  ).rejects.toThrow('not supported')
  expect(run.mock.calls.map(([args]) => args[0])).toEqual(['param', 'workspace', 'param'])
})
it.each(['sta.max_parallel_corners', 'design.frequency_mhz'])(
  'preserves an isolated manual %s recovery without accepting an unsupported or mixed action',
  async (key) => {
    const request = {
      projectPath,
      workspacePath,
      action: 'set_param',
      params: { key, value: 2 },
    }
    const row = { param: key, support: { ...supported, recommendable: false } }
    catalog(row)
    run.mockRejectedValueOnce(new EccCliCommandError(2, 'not installed', ''))
    expect(await service.previewWorkspaceRepair(request)).toMatchObject({
      availability: 'unavailable',
    })
    expect(run.mock.calls[1]?.[0].slice(0, 2)).toEqual(['workspace', 'repair'])
    catalog({ ...row, support: { ...row.support, native: 'unsupported' } })
    await expect(service.previewWorkspaceRepair(request)).rejects.toThrow('not supported')
    catalog(row, placement)
    await expect(
      service.previewWorkspaceRepair({
        ...request,
        action: 'fork_candidate',
        params: { step: 'synthesis', [key]: 2, 'placement:place.target_density': 0.55 },
      }),
    ).rejects.toThrow('not supported')
    expect(run.mock.calls.filter(([args]) => args[0] === 'workspace')).toHaveLength(1)
  },
)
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
