import { DesktopRtlStudioService } from '../services/ai/rtlStudioService'
import { ProjectScopeService } from '../services/projectScopeService'
import { runWithWindowScope } from '../services/windowScopeContext'
import { readProjectManifest } from '../services/eccCli/persistedState'
import { workspaceOutputs } from '../services/ai/projectSources'
import { writeStudioManifest } from '../services/ai/studioProjectFixture'
import { sha256 } from '../services/rtlPatch'
import { readFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoProject } from '../services/ai/demoTemplateService'
import { dialog, type IpcMainInvokeEvent } from 'electron'
import {
  desktopApiIpcChannels as c,
  type DesktopRtlStudioPreviewDraftResult,
} from '@ecos-studio/shared'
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
function attachScope(services: AiWorkspaceServices) {
  const scope = new ProjectScopeService({ loadProjectManifest: readProjectManifest })
  services.authorize = (root) => scope.authorizeProjectManagementReadRoot(root)
  services.managedWorkspace = () => scope.managedWorkspaceScope()
  services.managedWorkspaceRoots = () => scope.managedWorkspaceRoots()
  services.windowGeneration = () => scope.windowGeneration()
  services.recordManagedWorkspaceRoots = (owner, roots) =>
    scope.recordManagedWorkspaceRoots(owner, roots)
  return scope
}

it('scopes native selections to the requesting window and honors cancellation', async () => {
  const { call, handlers } = setup()
  expect(handlers.size).toBe(13)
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
it.each([
  c.aiWorkspaceLoadProjectRtlContext,
  c.aiWorkspacePreviewDraft,
  c.aiWorkspaceGenerateDraft,
  c.aiWorkspaceApplyDraft,
])('authorizes %s before use', async (channel) => {
  const { call, services } = setup()
  await expect(call(channel, { projectRoot: tmpdir() })).rejects.toThrow(/Unauthorized/)
  expect(services.studio.generateDraft).not.toHaveBeenCalled()
})
it('applies the reviewed hash and reverts all changes when ECC rejects a configuration', async () => {
  const { call, services } = setup()
  const projectRoot = await mkdtemp(join(tmpdir(), 'ipc-project-'))
  try {
    await writeStudioManifest(projectRoot)
    vi.mocked(services.authorize).mockResolvedValue(projectRoot)
    const old = join(projectRoot, 'old.v')
    const toml = join(projectRoot, 'ecc.toml')
    const original = '[design]\ntop="old"\nrtl=["old.v"]'
    await writeFile(old, 'before')
    await writeFile(toml, original)
    const files = [
      { path: 'new.v', content: 'new' },
      { path: 'old.v', content: 'after' },
    ]
    const syncProjectConfig = { topModule: 'chip' }
    await expect(
      call(c.aiWorkspaceLoadProjectRtlContext, { projectRoot }),
    ).resolves.toMatchObject({ topModule: 'old' })
    const preview = (await call(c.aiWorkspacePreviewDraft, {
      projectRoot,
      files,
      syncProjectConfig,
    })) as {
      filePreviews: { baseSha256: string }[]
      eccTomlPreview: { eccTomlSha256: string; manifestSha256: string }
    }
    const {
      eccTomlSha256: expectedEccTomlSha256,
      manifestSha256: expectedManifestSha256,
    } = preview.eccTomlPreview
    expect(expectedManifestSha256).toBe(
      sha256(await readFile(join(projectRoot, 'project.json'))),
    )
    expect(expectedEccTomlSha256).toBe(sha256(original))
    const apply = (hash: string) =>
      call(c.aiWorkspaceApplyDraft, {
        projectRoot,
        files: [files[0], { ...files[1], expectedBaseSha256: hash }],
        syncProjectConfig: {
          ...syncProjectConfig,
          expectedEccTomlSha256,
          expectedManifestSha256,
        },
      })
    for (const hash of ['bad', 'a'.repeat(64)])
      await expect(apply(hash)).rejects.toThrow('FILE_CONTENT_CHANGED')
    const hash = preview.filePreviews[1].baseSha256.toUpperCase()
    await writeFile(toml, original + '\n# changed')
    await expect(apply(hash)).rejects.toThrow('FILE_CONTENT_CHANGED')
    expect(services.cli.run).not.toHaveBeenCalled()
    expect(await readFile(old, 'utf8')).toBe('before')
    await expect(readFile(join(projectRoot, 'new.v'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await readFile(toml, 'utf8')).toBe(original + '\n# changed')
    await writeFile(toml, original)
    vi.mocked(services.cli.run).mockRejectedValueOnce(Error('ECC rejected'))
    await expect(apply(hash)).rejects.toThrow('ECC project apply failed')
    expect(await readFile(old, 'utf8')).toBe('before')
    expect(await readFile(toml, 'utf8')).toBe(original)
    await expect(readFile(join(projectRoot, 'new.v'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    vi.mocked(services.cli.run).mockRejectedValueOnce(
      Object.assign(Error('missing'), { code: 'ENOENT' }),
    )
    await expect(apply(hash)).resolves.toMatchObject({
      eccTomlSynced: true,
      syncedTopModule: 'chip',
      syncedRtlFiles: ['old.v', 'new.v'],
    })
    expect(await readFile(old, 'utf8')).toBe('after')
    expect(await readFile(toml, 'utf8')).toContain('new.v')
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
})

it.each([
  'external managed workspace',
  'missing manifest',
  'local manifest',
  'canonical destination',
  'mismatched root',
])('checks every Studio operation with ProjectScopeService and a %s', async (kind) => {
  const { call, services } = setup()
  const projectRoot = await mkdtemp(join(tmpdir(), 'studio-owner-'))
  const external = kind === 'external managed workspace'
  const workspace = external
    ? await mkdtemp(join(tmpdir(), 'studio-external-'))
    : join(projectRoot, 'ws')
  try {
    if (!external) await mkdir(workspace)
    const alias = kind === 'canonical destination'
    if (alias) await symlink('ws', join(projectRoot, 'alias'))
    await writeStudioManifest(projectRoot, [
      external ? workspace : alias ? 'alias' : 'ws',
    ])
    if (kind !== 'missing manifest') await writeStudioManifest(workspace)
    const mismatch = kind === 'mismatched root'
    if (mismatch) await writeStudioManifest(projectRoot, ['ws'], { root_path: workspace })
    const scope = attachScope(services)
    await runWithWindowScope(17, async () => {
      await scope.registerProjectRoot(workspace)
      if (external) {
        await scope.registerProjectReadRoot(projectRoot)
        expect(services.managedWorkspace?.()).toMatchObject({
          projectRoot,
          workspacePath: workspace,
        })
      }
      expect(await services.authorize(workspace)).toBe(workspace)
      const files = [{ path: 'chip.v', content: 'module chip; endmodule' }]
      const input = {
        files,
        mode: 'generate',
        source: 'offline-template',
        template: 'sync_counter_8bit',
        targetContract: 'generic',
        clockMode: 'auto',
      }
      for (const channel of [
        c.aiWorkspaceLoadProjectRtlContext,
        c.aiWorkspacePreviewDraft,
        c.aiWorkspaceGenerateDraft,
        c.aiWorkspaceApplyDraft,
      ]) {
        const rejected = mismatch ? projectRoot : workspace
        expect(await services.authorize(rejected)).toBe(rejected)
        await expect(call(channel, { ...input, projectRoot: rejected })).rejects.toThrow(
          mismatch ? /Manifest is invalid/ : /Workspace outputs cannot be project roots/,
        )
        if (!mismatch) await call(channel, { ...input, projectRoot })
      }
      expect(services.studio.generateDraft).toHaveBeenCalledTimes(mismatch ? 0 : 1)
      if (mismatch) {
        await expect(readFile(join(projectRoot, 'chip.v'))).rejects.toMatchObject({
          code: 'ENOENT',
        })
        return
      }
      if (alias) {
        const path = 'ws/chip.v'
        const draft = { projectRoot, files: [{ ...files[0], path }] }
        await writeFile(join(projectRoot, 'ecc.toml'), '[design]\nrtl=["ws/output.v"]')
        await writeFile(join(workspace, 'output.v'), 'secret')
        await expect(
          call(c.aiWorkspaceLoadProjectRtlContext, { projectRoot }),
        ).resolves.toMatchObject({ files: [] })
        await expect(call(c.aiWorkspacePreviewDraft, draft)).rejects.toThrow(
          /outside workspace outputs/,
        )
        await expect(call(c.aiWorkspaceApplyDraft, draft)).rejects.toThrow(
          /outside workspace outputs/,
        )
        services.studio = new DesktopRtlStudioService()
        await expect(
          call(c.aiWorkspaceGenerateDraft, {
            ...input,
            projectRoot,
            source: 'llm',
            prompt: 'update',
            targetFiles: ['ws/output.v'],
          }),
        ).rejects.toThrow(/outside workspace outputs/)
      }
      expect(await readFile(join(projectRoot, 'chip.v'), 'utf8')).toBe(files[0].content)
      await expect(readFile(join(workspace, 'chip.v'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    })
  } finally {
    if (external) await rm(workspace, { recursive: true, force: true })
    await rm(projectRoot, { recursive: true, force: true })
  }
})

it('rejects an external sibling workspace across all four Studio channels, including after reopen', async () => {
  const { call, services } = setup()
  const owner = await mkdtemp(join(tmpdir(), 'studio-owner-'))
  const a = await mkdtemp(join(tmpdir(), 'studio-a-'))
  const b = await mkdtemp(join(tmpdir(), 'studio-b-'))
  try {
    await writeStudioManifest(owner, [a, b])
    await writeStudioManifest(a)
    await writeStudioManifest(b)
    const scope = attachScope(services)
    async function checkRoots(blocked: string[], filename: string) {
      const input = {
        files: [{ path: filename, content: 'module chip; endmodule' }],
        mode: 'generate',
        source: 'offline-template',
        template: 'sync_counter_8bit',
        targetContract: 'generic',
        clockMode: 'auto',
      }
      for (const root of blocked)
        await expect(services.authorize(root)).resolves.toBe(root)
      for (const channel of [
        c.aiWorkspaceLoadProjectRtlContext,
        c.aiWorkspacePreviewDraft,
        c.aiWorkspaceGenerateDraft,
        c.aiWorkspaceApplyDraft,
      ]) {
        for (const projectRoot of blocked)
          await expect(call(channel, { ...input, projectRoot })).rejects.toThrow(
            /Workspace outputs cannot be project roots/,
          )
        await call(channel, { ...input, projectRoot: owner })
      }
      expect(await readFile(join(owner, filename), 'utf8')).toBe(input.files[0].content)
    }
    await runWithWindowScope(17, async () => {
      await scope.registerProjectRoot(a)
      await scope.registerProjectReadRoot(owner)
      await scope.registerProjectManagementReadRoot(b)
      const signal = scope.managedWorkspaceScope()!.signal
      await scope.registerProjectReadRoot(a)
      expect(signal.aborted).toBe(true)
      expect(scope.managedWorkspaceScope()).toBeNull()
      await checkRoots([a, b], 'same-root.v')
      await scope.clearProjectRoot()
      expect(scope.managedWorkspaceRoots()).toEqual([a, b])
      await scope.registerProjectRoot(a)
      await scope.registerProjectReadRoot(owner)
      await checkRoots([a, b], 'first.v')
      await scope.registerProjectRoot(a)
      await checkRoots([a, b], 'reopened.v')
      scope.clearWindow(17)
      expect(scope.managedWorkspaceRoots()).toEqual([])
    })

    await runWithWindowScope(18, async () => {
      await scope.registerProjectRoot(a)
      await scope.registerProjectManagementReadRoot(b)

      // Refresh the same owner before the new destination exists, then
      // reopen A to force authorization to use the retained owner snapshot.
      const destination = join(owner, 'future')
      await writeStudioManifest(owner, [a, destination])
      await scope.registerProjectReadRoot(owner)
      await scope.registerProjectRoot(a)
      expect(scope.managedWorkspaceRoots()).toContain(destination)
      expect(scope.managedWorkspaceRoots()).not.toContain(b)
      await symlink(b, destination)
      await expect(services.authorize(owner)).rejects.toMatchObject({
        code: 'PROJECT_PATH_ACCESS_DENIED',
      })
      // Removing the escaping declaration restores owner access. The retained
      // workspace snapshot must still exclude its aliased outputs from edits.
      await writeStudioManifest(owner, [a])
      await checkRoots([b], 'late-alias.v')
      await writeStudioManifest(owner, [a, b])
      await scope.registerProjectRoot(b)
      await scope.registerProjectManagementReadRoot(owner)
      await checkRoots([b], 'reverse.v')
    })
    await runWithWindowScope(19, async () => {
      await scope.registerProjectRoot(a)
      await scope.registerProjectManagementReadRoot(owner)
      await scope.registerProjectManagementReadRoot(b)
      await checkRoots([a, b], 'pm-switch.v')
    })
    await runWithWindowScope(20, async () => {
      await scope.registerProjectRoot(a)
      await services.authorize(owner)
      await writeStudioManifest(owner, [a])
      await scope.registerProjectManagementReadRoot(b)
      await checkRoots([a, b], 'fallback.v')
      expect(scope.managedWorkspaceRoots()).toContain(b)
    })
    expect(services.studio.generateDraft).toHaveBeenCalledTimes(7)
  } finally {
    for (const root of [owner, a, b]) await rm(root, { recursive: true, force: true })
  }
})

it('binds IPC apply to the reviewed filelist and rolls back RTL on a stale or omitted hash', async () => {
  const { call, services } = setup()
  const projectRoot = await mkdtemp(join(tmpdir(), 'studio-list-'))
  try {
    await writeStudioManifest(projectRoot)
    vi.mocked(services.authorize).mockResolvedValue(projectRoot)
    await writeFile(join(projectRoot, 'ecc.toml'), '[design]\nrtl=["design.f"]')
    const list = join(projectRoot, 'design.f')
    await writeFile(list, 'existing.v')
    const files = [{ path: 'chip.v', content: 'module chip; endmodule' }]
    const config = { topModule: 'chip' }
    const preview = (await call(c.aiWorkspacePreviewDraft, {
      projectRoot,
      files,
      syncProjectConfig: config,
    })) as DesktopRtlStudioPreviewDraftResult
    const { eccTomlSha256, manifestSha256, filelistSha256s } = preview.eccTomlPreview!
    expect(filelistSha256s).toEqual({ 'design.f': sha256('existing.v') })
    const apply = (expectedFilelistSha256s?: Record<string, string>) =>
      call(c.aiWorkspaceApplyDraft, {
        projectRoot,
        files,
        syncProjectConfig: {
          ...config,
          expectedEccTomlSha256: eccTomlSha256,
          expectedManifestSha256: manifestSha256,
          expectedFilelistSha256s,
        },
      })
    await expect(apply()).rejects.toThrow('FILE_CONTENT_CHANGED')
    await writeFile(list, 'chip.v')
    await expect(apply(filelistSha256s)).rejects.toThrow('FILE_CONTENT_CHANGED')
    expect(services.cli.run).not.toHaveBeenCalled()
    await expect(readFile(join(projectRoot, 'chip.v'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await writeFile(list, 'existing.v')
    vi.mocked(services.cli.run).mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
    await expect(apply(filelistSha256s)).resolves.toMatchObject({ eccTomlSynced: true })
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
})

it('excludes both workspace spellings and rejects a relative symlink escape', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'studio-alias-'))
  const owner = join(parent, 'owner')
  const sub = join(parent, 'rtl/sub')
  try {
    await mkdir(owner)
    await mkdir(sub, { recursive: true })
    await symlink(sub, join(owner, 'alias'))
    await symlink(sub, join(owner, 'run'))
    const declared = 'alias/../run'
    expect(await workspaceOutputs(owner, ['run', declared])).toEqual(
      expect.arrayContaining([join(owner, 'run'), sub, join(parent, 'rtl/run')]),
    )
    await writeStudioManifest(owner, ['run'])
    const scope = new ProjectScopeService({
      async loadProjectManifest(root) {
        const manifest = await readProjectManifest(root)
        manifest.workspaces[0].workspace_path = declared
        return manifest
      },
    })
    await runWithWindowScope(23, async () => {
      await expect(scope.registerProjectManagementReadRoot(owner)).rejects.toThrow(
        'relative workspace path escape',
      )
      expect(scope.managedWorkspaceRoots()).toEqual([])
    })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

it.each([
  'management',
  'direct',
  'exact',
  'Studio',
  'symlink',
  'future symlink',
  'refresh',
])(
  'excludes overlapping outputs after %s owner verification, including through another project',
  async (mode) => {
    const { call, services } = setup()
    const scope = attachScope(services)
    services.studio = new DesktopRtlStudioService()
    const parent = await mkdtemp(join(tmpdir(), 'studio-overlap-'))
    const owner = join(parent, 'owner')
    const projectRoot = join(parent, 'project')
    const workspace = join(projectRoot, 'rtl/run')
    const output = 'rtl/run/output.v'
    const sibling = 'rtl/chip.v'
    try {
      await mkdir(owner)
      await mkdir(join(projectRoot, 'rtl'), { recursive: true })
      await writeStudioManifest(projectRoot)
      async function createWorkspace() {
        await mkdir(workspace)
        await writeStudioManifest(workspace)
        await writeFile(join(projectRoot, output), 'generated')
      }
      await writeFile(
        join(projectRoot, 'ecc.toml'),
        '[design]\nrtl=["rtl/run/output.v","rtl/chip.v"]',
      )
      if (mode !== 'future symlink') await createWorkspace()
      await writeFile(join(projectRoot, sibling), 'old')
      await runWithWindowScope(21, async () => {
        if (mode === 'Studio' || mode === 'refresh') await writeStudioManifest(owner)
        if (mode === 'exact' || mode === 'Studio' || mode === 'refresh')
          await scope.registerProjectRoot(owner)
        if (mode === 'symlink' || mode === 'future symlink') {
          const sub = join(projectRoot, 'rtl/sub')
          await mkdir(sub)
          await symlink(sub, join(owner, 'alias'))
          await writeStudioManifest(owner, [owner + '/alias/../run'])
          await expect(scope.registerProjectManagementReadRoot(owner)).rejects.toThrow(
            'workspace path escape',
          )
          expect(scope.managedWorkspaceRoots()).not.toContain(workspace)
          // An explicitly external declaration still protects overlapping outputs.
          await symlink(sub, join(parent, 'external-alias'))
          await writeStudioManifest(owner, [parent + '/external-alias/../run'])
          await scope.registerProjectManagementReadRoot(owner)
          if (mode === 'future symlink') await createWorkspace()
        } else await writeStudioManifest(owner, [workspace])
        if (mode === 'management') await scope.registerProjectManagementReadRoot(owner)
        if (mode === 'direct') await scope.registerProjectRoot(owner)
        if (mode === 'exact' || mode === 'refresh')
          await scope.authorizeProjectManagementReadRoot(owner)
        if (mode === 'Studio')
          await call(c.aiWorkspaceLoadProjectRtlContext, { projectRoot: owner })
        expect(scope.managedWorkspaceRoots()).toContain(workspace)
        await scope.registerProjectManagementReadRoot(workspace)
        for (const channel of [
          c.aiWorkspaceLoadProjectRtlContext,
          c.aiWorkspacePreviewDraft,
          c.aiWorkspaceGenerateDraft,
          c.aiWorkspaceApplyDraft,
        ]) {
          await expect(call(channel, { projectRoot: workspace })).rejects.toThrow(
            /Workspace outputs cannot be project roots/,
          )
        }
        await scope.registerProjectManagementReadRoot(projectRoot)
        await expect(
          call(c.aiWorkspaceLoadProjectRtlContext, { projectRoot }),
        ).resolves.toMatchObject({
          files: [{ path: sibling, inEccToml: true }],
          rtlFiles: [sibling],
        })
        const draft = (path: string, base: string) => ({
          projectRoot,
          files: [
            { path, content: 'module chip; endmodule', expectedBaseSha256: sha256(base) },
          ],
        })
        for (const channel of [c.aiWorkspacePreviewDraft, c.aiWorkspaceApplyDraft]) {
          await expect(call(channel, draft(output, 'generated'))).rejects.toThrow(
            /outside workspace outputs/,
          )
          await call(channel, draft(sibling, 'old'))
        }
        await expect(
          call(c.aiWorkspaceGenerateDraft, {
            projectRoot,
            mode: 'generate',
            source: 'llm',
            prompt: 'update',
            clockMode: 'auto',
            targetContract: 'generic',
            targetFiles: [output],
          }),
        ).rejects.toThrow(/outside workspace outputs/)
        expect(await readFile(join(projectRoot, output), 'utf8')).toBe('generated')
        expect(await readFile(join(projectRoot, sibling), 'utf8')).toBe(
          'module chip; endmodule',
        )
      })
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)

it.each([
  'direct',
  'management',
  'read',
  'fallback',
  'replaced',
  'fallback replaced',
  'fallback reopened',
  'exact replaced',
])(
  'discards a pending %s manifest when the window or registration changes',
  async (mode) => {
    const owner = await mkdtemp(join(tmpdir(), 'studio-pending-'))
    const workspace = join(owner, 'ws')
    try {
      await mkdir(workspace)
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const scope = new ProjectScopeService({
        async loadProjectManifest(root) {
          if (root === owner) {
            started.resolve()
            await resume.promise
          }
          return readProjectManifest(root)
        },
      })
      await runWithWindowScope(22, async () => {
        await scope.registerProjectRoot(mode === 'exact replaced' ? owner : workspace)
        await writeStudioManifest(owner, [workspace])
        const fallback = mode.startsWith('fallback')
        const pending =
          mode === 'direct'
            ? scope.registerProjectRoot(owner)
            : mode === 'management'
              ? scope.registerProjectManagementReadRoot(owner)
              : fallback || mode === 'exact replaced'
                ? scope.authorizeProjectManagementReadRoot(owner)
                : scope.registerProjectReadRoot(owner)
        await started.promise
        if (mode === 'replaced' || mode === 'fallback reopened')
          await scope.registerProjectReadRoot(workspace)
        else if (mode === 'fallback replaced' || mode === 'exact replaced') {
          const other = join(owner, 'other')
          await mkdir(other)
          await scope.registerProjectRoot(other)
        } else scope.clearWindow(22)
        resume.resolve()
        await expect(pending).rejects.toThrow(
          fallback || mode === 'exact replaced'
            ? /outside current project/
            : /Project root is not registered/,
        )
        expect(scope.managedWorkspaceRoots()).toEqual([])
      })
    } finally {
      await rm(owner, { recursive: true, force: true })
    }
  },
)
