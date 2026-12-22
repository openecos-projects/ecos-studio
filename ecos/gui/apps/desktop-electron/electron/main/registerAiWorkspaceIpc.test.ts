import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoProject } from '../services/ai/demoTemplateService'
import { dialog, type IpcMainInvokeEvent } from 'electron'
import { desktopApiIpcChannels as c } from '@ecos-studio/shared'
import { expect, it, vi } from 'vitest'
import {
  registerAiWorkspaceIpc,
  aiWorkspaceWrites,
  type AiWorkspaceServices,
} from './registerAiWorkspaceIpc'
vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))
vi.mock('../services/ai/demoTemplateService', () => ({ createDemoProject: vi.fn() }))
function setup() {
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, input: unknown) => unknown
  >()
  const services = {
    policy: vi.fn(async () => 'candidate'),
    authorize: vi.fn(),
    register: vi.fn(),
    cli: { run: vi.fn() },
    defaultPdk: vi.fn(async () => undefined),
    studio: { generateDraft: vi.fn() },
    closure: {
      launch: vi.fn(),
      status: vi.fn(),
      selectBaseline: vi.fn(),
      openCandidate: vi.fn(),
    },
  } as unknown as AiWorkspaceServices
  registerAiWorkspaceIpc((channel, handler) => handlers.set(channel, handler), services)
  const sender = {}
  const call = async (channel: string, input: unknown, from = sender) =>
    handlers.get(channel)!({ sender: from } as IpcMainInvokeEvent, input)
  return { call, services, handlers }
}
it('scopes native selections to the requesting window and honors cancellation', async () => {
  const { call, handlers } = setup()
  expect(handlers.size).toBe(11)
  vi.mocked(dialog.showOpenDialog)
    .mockResolvedValueOnce({ canceled: false, filePaths: ['/local/src'] })
    .mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await call(c.aiWorkspacePickLocalRtl, { kind: 'directory' })).toEqual({
    canceled: false,
    paths: ['/local/src'],
  })
  expect(await call(c.aiWorkspacePickLocalRtl, { kind: 'target' })).toEqual({
    canceled: true,
    paths: [],
  })
  await expect(
    call(c.aiWorkspaceInspectLocalRtl, { sourcePaths: ['/local/src'] }, {}),
  ).rejects.toThrow(/Choose/)
  await expect(
    call(c.aiWorkspaceCreateProjectFromIntake, {
      sourcePaths: ['/local/src'],
      targetDirectory: '/tmp',
    }),
  ).rejects.toThrow(/destination/)
})
it('fails closed on malformed picks, unauthorized apply and policy escalation', async () => {
  const { call, services } = setup()
  await expect(call(c.aiWorkspacePickLocalRtl, { kind: 'secret' })).rejects.toThrow(
    /picker/,
  )
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', files: [] }),
  ).rejects.toThrow(/Unauthorized/)
  await expect(
    call(c.aiWorkspaceLaunchAutoClosure, { policy: 'workspace-write' }),
  ).rejects.toThrow(/policy/)
  await expect(
    call(c.aiWorkspaceSelectBaseline, {
      projectRoot: '/tmp',
      workspaceId: 'victim',
    }),
  ).rejects.toThrow(/Unauthorized/)
  expect(services.closure.launch).not.toHaveBeenCalled()
  expect(services.closure.selectBaseline).not.toHaveBeenCalled()
})

it('requires a window-specific target grant for draft project creation', async () => {
  const { call } = setup()
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
    canceled: false,
    filePaths: ['/tmp'],
  })
  await call(c.aiWorkspacePickLocalRtl, { kind: 'target' })
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', newProject: {} }, {}),
  ).rejects.toThrow(/destination/)
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', newProject: {}, files: [] }),
  ).rejects.toThrow(/file count/)
})

it('requires sender-specific destination and PDK grants before creating demos', async () => {
  const { call, services } = setup()
  const channel = c.aiWorkspaceCreateDemoProject
  expect(aiWorkspaceWrites.has(channel)).toBe(true)
  const input = { templateId: 'gcd', targetDirectory: '/projects' }
  vi.mocked(dialog.showOpenDialog)
    .mockResolvedValueOnce({ canceled: false, filePaths: ['/projects'] })
    .mockResolvedValueOnce({ canceled: false, filePaths: ['/projects'] })
    .mockResolvedValueOnce({ canceled: false, filePaths: ['/pdk'] })
  await call(c.aiWorkspacePickLocalRtl, { kind: 'directory' })
  await expect(call(channel, input)).rejects.toThrow(/destination/)
  await call(c.aiWorkspacePickLocalRtl, { kind: 'target' })
  await expect(call(channel, input, {})).rejects.toThrow(/destination/)
  const custom = { ...input, pdkRoot: '/pdk' }
  await expect(call(channel, custom)).rejects.toThrow(/PDK/)
  expect(createDemoProject).not.toHaveBeenCalled()

  const result = {
    projectPath: '/projects/gcd',
    workspaceId: 'ws_gcd',
    workspacePath: '/projects/gcd/ws_gcd',
  }
  vi.mocked(services.defaultPdk).mockResolvedValue('/default')
  vi.mocked(createDemoProject).mockResolvedValue(result)
  await expect(call(channel, input)).resolves.toEqual(result)
  expect(createDemoProject).toHaveBeenCalledWith(
    { ...input, pdkRoot: '/default' },
    services.cli,
  )
  expect(services.register).toHaveBeenCalledWith(result.projectPath)

  await call(c.aiWorkspacePickLocalRtl, { kind: 'pdk' })
  vi.mocked(createDemoProject).mockRejectedValueOnce(Error('init failed'))
  await expect(call(channel, custom)).rejects.toThrow(/init failed/)
  expect(createDemoProject).toHaveBeenLastCalledWith(custom, services.cli)
  expect(services.defaultPdk).toHaveBeenCalledOnce()
  expect(services.register).toHaveBeenCalledOnce()
})

it('authorizes existing project roots for project-reused intake inspection and workspace creation', async () => {
  const { call, services } = setup()
  await expect(
    call(c.aiWorkspaceInspectLocalRtl, { projectRoot: '/tmp', sourcePaths: [] }),
  ).rejects.toThrow(/Unauthorized/)
  await expect(
    call(c.aiWorkspaceCreateProjectFromIntake, {
      existingProjectRoot: '/tmp',
      projectName: 'demo',
      targetDirectory: '/tmp',
      importMode: 'reference',
      sourcePaths: [],
      topModule: 'top',
      noClock: true,
      mpcContract: 'generic',
    }),
  ).rejects.toThrow(/Unauthorized/)
  expect(services.cli.run).not.toHaveBeenCalled()
})

it('canonicalizes trailing slashes and symlink aliases in authorize and allows baseline promotion independent of Copilot policy', async () => {
  const { call, services } = setup()
  const base = await mkdtemp(join(tmpdir(), 'ai-ipc-'))
  try {
    const realProject = join(base, 'proj')
    const linkProject = join(base, 'proj-link')
    await mkdir(realProject, { recursive: true })
    await symlink(realProject, linkProject)

    vi.mocked(services.policy).mockResolvedValue('read-only')
    vi.mocked(services.authorize).mockImplementation(async (root) =>
      root === realProject ? realProject : '/other',
    )
    const status = {
      candidates: [],
      bestWorkspaceId: null,
      baselineWorkspaceId: 'ws_best',
    }
    vi.mocked(services.closure.selectBaseline).mockResolvedValue(status)

    await expect(
      call(c.aiWorkspaceSelectBaseline, {
        projectRoot: realProject + '/',
        workspaceId: 'ws_best',
      }),
    ).resolves.toEqual(status)
    expect(services.authorize).toHaveBeenCalledWith(realProject)
    expect(services.closure.selectBaseline).toHaveBeenCalledWith(realProject, 'ws_best')

    await expect(
      call(c.aiWorkspaceAutoClosureStatus, { projectRoot: linkProject + '/' }),
    ).resolves.toBeUndefined()
    expect(services.closure.status).toHaveBeenCalledWith(realProject)

    vi.mocked(services.authorize).mockResolvedValueOnce('/different')
    await expect(
      call(c.aiWorkspaceAutoClosureStatus, { projectRoot: linkProject }),
    ).rejects.toThrow(/Unauthorized/)

    await expect(
      call(c.aiWorkspaceLaunchAutoClosure, {
        projectRoot: realProject,
        policy: 'candidate',
        prefix: 'closure',
      }),
    ).rejects.toThrow(/policy/)
    expect(services.closure.launch).not.toHaveBeenCalled()
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('guards applyDraft against workspace paths using path containment rather than raw prefix', async () => {
  const { call, services } = setup()
  const project = await mkdtemp(join(tmpdir(), 'ai-ipc-draft-'))
  try {
    await mkdir(join(project, 'runs', 'ws_main'), { recursive: true })
    await writeFile(
      join(project, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'demo',
        name: 'demo',
        design_name: 'demo',
        root_path: project,
        base_design: {},
        objectives: {},
        workspaces: [{ workspace_id: 'ws_main', workspace_path: 'runs/ws_main' }],
      }),
    )
    vi.mocked(services.authorize).mockResolvedValue(project)

    await expect(
      call(c.aiWorkspaceApplyDraft, {
        projectRoot: project + '/',
        files: [{ path: 'runs/ws_main/rtl.v', content: 'module a; endmodule\n' }],
      }),
    ).rejects.toThrow(/outside workspace outputs/)

    await expect(
      call(c.aiWorkspaceApplyDraft, {
        projectRoot: project,
        files: [{ path: 'runs/ws_main', content: 'module a; endmodule\n' }],
      }),
    ).rejects.toThrow(/outside workspace outputs/)

    const applied = await call(c.aiWorkspaceApplyDraft, {
      projectRoot: project + '/',
      files: [{ path: 'runs/ws_main_extra/rtl.v', content: 'module a; endmodule\n' }],
    })
    expect(applied).toMatchObject({
      written: [expect.objectContaining({ path: 'runs/ws_main_extra/rtl.v' })],
    })
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
