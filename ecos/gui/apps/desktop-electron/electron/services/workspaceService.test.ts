import { execFileSync } from 'node:child_process'
import { frontendReviewSettings } from '@ecos-studio/shared'
import { sha256 } from './rtlPatch'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WorkspaceService } from './workspaceService'
import { writeLegacyEccDbConfig } from './eccCli/legacyEccDbConfig'
import { withWorkspaceConfigurationReadLock } from './eccCli/workspaceReadLock'

const tempDirectories: string[] = []
type ProjectScopeProviderDouble = ConstructorParameters<
  typeof WorkspaceService
>[0]['projectScopeProvider']

async function createTempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

function createProjectScopeProvider(
  rootPath: string,
  canonicalPath: string,
): ProjectScopeProviderDouble {
  return {
    clearProjectRoot: vi.fn(),
    getProjectRoot: vi.fn().mockResolvedValue(rootPath),
    isProjectDirectory: vi.fn().mockResolvedValue(true),
    authorizeProjectManagementReadRoot: vi.fn().mockResolvedValue(canonicalPath),
    registerProjectManagementReadRoot: vi.fn(),
    registerProjectReadRoot: vi.fn(),
    registerProjectRoot: vi.fn(),
    requestProjectPathAccess: vi.fn().mockResolvedValue(canonicalPath),
    requestWritableProjectPathAccess: vi.fn().mockResolvedValue(canonicalPath),
    scanPdkDirectory: vi.fn(),
  }
}

function createWorkspaceService(
  rootPath: string,
  canonicalPath: string,
  options: {
    runtimeMutationGuard?: ConstructorParameters<
      typeof WorkspaceService
    >[0]['runtimeMutationGuard']
  } = {},
): {
  projectScopeProvider: ProjectScopeProviderDouble
  service: WorkspaceService
} {
  const projectScopeProvider = createProjectScopeProvider(rootPath, canonicalPath)
  const service = new WorkspaceService({
    projectScopeProvider,
    replacementJournalDirectory: join(rootPath, '.workspace-replacement-journals'),
    ...options,
  })

  return {
    projectScopeProvider,
    service,
  }
}

describe('WorkspaceService', () => {
  afterEach(async () => {
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it('merges only edited Review keys and rejects outdated or malformed settings', async () => {
    const root = await createTempDir('ecos-fe-review-')
    await mkdir(join(root, 'home'))
    const path = join(root, 'home', 'parameters.json')
    const data = {
      'Design Tool': 'frontend',
      review_timing_corners: ['slow.lib'],
      review_sync_groups: ['a:b'],
      userData: { untouched: true },
    }
    await writeFile(path, JSON.stringify(data))
    const { service } = createWorkspaceService(root, path)
    const previous = frontendReviewSettings(data)
    const settings = {
      ...previous,
      review_liberty: 'lib/tt.lib',
      review_rtl_buddy_cdc: false,
    }
    const update = { root, previous, settings }
    await expect(
      service.updateFrontendReview({
        ...update,
        settings: { ...settings, review_power: true },
      }),
    ).rejects.toThrow('SDC')
    await expect(
      service.updateFrontendReview({
        ...update,
        settings: { ...settings, other: 1 } as typeof settings,
      }),
    ).rejects.toThrow('Invalid')
    await service.updateFrontendReview(update)
    await expect(
      service.updateFrontendReview({
        ...update,
        settings: { ...settings, review_sdc: 'clk.sdc' },
      }),
    ).rejects.toThrow('changed')
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      ...data,
      review_liberty: 'lib/tt.lib',
      review_rtl_buddy_cdc: false,
    })
    expect(await readdir(join(root, 'home'))).toEqual(['parameters.json'])
  })
  it('creates a new local Review SDC without overwriting a user file or accepting arbitrary Tcl', async () => {
    const root = await createTempDir('ecos-review-sdc-')
    const home = join(root, 'home')
    await mkdir(home)
    const path = join(home, 'parameters.json')
    const raw = JSON.stringify({ 'Design Tool': 'frontend', other: 123 })
    await writeFile(path, raw)
    const { service } = createWorkspaceService(root, path)
    const previous = frontendReviewSettings({})
    const name = 'review-412fd348-9543-4577-a6ce-8d9d60d5c152.sdc'
    const target = join(home, name)
    const generatedSdc = {
      clock: 'clk',
      frequencyMHz: 100,
      inputDelayNs: 1,
      outputDelayNs: 1,
      inputs: ['reset', 'data*'],
    }
    const settings = { ...previous, review_sdc: target }
    const update = { root, previous, settings, generatedSdc }
    await expect(
      service.updateFrontendReview({
        ...update,
        settings: { ...settings, review_sdc: join(root, name) },
      }),
    ).rejects.toThrow('path')
    await expect(
      service.updateFrontendReview({
        ...update,
        generatedSdc: { ...generatedSdc, clock: 'clk; exit' },
      }),
    ).rejects.toThrow('ports')
    await writeFile(target, 'user constraints')
    await expect(service.updateFrontendReview(update)).rejects.toThrow('EEXIST')
    expect(await readFile(target, 'utf8')).toBe('user constraints')
    expect(await readFile(path, 'utf8')).toBe(raw)
    const newTarget = target.replace('412fd348', '612fd348')
    await service.updateFrontendReview({
      ...update,
      settings: { ...settings, review_sdc: newTarget },
    })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      ...JSON.parse(raw),
      review_sdc: newTarget,
    })
    expect(await readFile(newTarget, 'utf8')).toContain(
      'create_clock -name CLK_clk -period 10 [get_ports clk]',
    )
  })
  it('discards a newly created SDC if the workspace changes before commit', async () => {
    const root = await createTempDir('ecos-review-race-')
    const home = join(root, 'home')
    await mkdir(home)
    const path = join(home, 'parameters.json')
    const raw = JSON.stringify({ 'Design Tool': 'frontend' })
    await writeFile(path, raw)
    const { service, projectScopeProvider } = createWorkspaceService(root, path)
    vi.mocked(projectScopeProvider.getProjectRoot)
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce('/other')
    const previous = frontendReviewSettings({})
    await expect(
      service.updateFrontendReview({
        root,
        previous,
        settings: {
          ...previous,
          review_sdc: join(home, 'review-412fd348-9543-4577-a6ce-8d9d60d5c152.sdc'),
        },
        generatedSdc: {
          clock: 'clock',
          frequencyMHz: 100,
          inputDelayNs: 1,
          outputDelayNs: 1,
          inputs: ['en'],
        },
      }),
    ).rejects.toThrow('workspace changed')
    expect(await readFile(path, 'utf8')).toBe(raw)
    expect(await readdir(home)).toEqual(['parameters.json'])
  })
  it('blocks Review edits in a running workspace, another workspace, and a saved CLI run', async () => {
    const project = await createTempDir('ecos-fe-review-lock-')
    const root = join(project, 'runs', 'full')
    const path = join(root, 'home', 'parameters.json')
    const { service } = createWorkspaceService(root, path, {
      runtimeMutationGuard: { isWorkspaceRuntimeActive: vi.fn().mockReturnValue(true) },
    })
    const previous = frontendReviewSettings({})
    const update = { root, previous, settings: { ...previous, review_sdc: 'clk.sdc' } }
    await expect(
      service.updateFrontendReview({ ...update, root: project }),
    ).rejects.toThrow('workspace changed')
    await expect(service.updateFrontendReview(update)).rejects.toThrow(
      'workspace flow is running',
    )
    await mkdir(join(project, '.ecc-fe', 'template'), { recursive: true })
    await writeFile(join(project, 'ecc-fe.toml'), '')
    await expect(service.updateFrontendReview(update)).rejects.toThrow('read only')
  })
  it('applies only a matching RTL snapshot and refuses escaping paths', async () => {
    const projectRoot = await createTempDir('rtl-patch-')
    const outside = await createTempDir('rtl-outside-')
    const { service } = createWorkspaceService(projectRoot, projectRoot)
    const patch = {
      projectRoot,
      relativePath: 'top.sv',
      content: 'first',
      baseSha256: sha256(''),
    }
    expect(await service.applyRtlPatch(patch)).toEqual({
      ok: true,
      nextSha256: sha256('first'),
    })
    expect(await service.applyRtlPatch({ ...patch, content: 'second' })).toMatchObject({
      ok: false,
      code: 'FILE_CONTENT_CHANGED',
      currentSha256: sha256('first'),
    })
    expect(await readFile(join(projectRoot, 'top.sv'), 'utf8')).toBe('first')
    await symlink(outside, join(projectRoot, 'escape'))
    for (const relativePath of [
      '../outside.sv',
      'escape/out.sv',
      'config/top.sv',
      'ecc.toml',
    ])
      await expect(service.applyRtlPatch({ ...patch, relativePath })).rejects.toThrow(
        /path|symlink|Protected/,
      )
    const results = await Promise.all(
      ['a', 'b'].map((content) =>
        service.applyRtlPatch({
          ...patch,
          content,
          baseSha256: sha256('first').toUpperCase(),
        }),
      ),
    )
    expect(results.filter((r) => r.ok)).toHaveLength(1)
  })
  it('reads project-scoped text through the validated canonical path', async () => {
    const directory = await createTempDir('ecos-workspace-service-')
    const filePath = join(directory, 'flow.json')
    await writeFile(filePath, '{"steps":[]}', 'utf8')

    const { projectScopeProvider, service } = createWorkspaceService(directory, filePath)

    await expect(
      (
        service as WorkspaceService & {
          readProjectTextFile(path: string): Promise<string>
        }
      ).readProjectTextFile('/workspace/home/flow.json'),
    ).resolves.toBe('{"steps":[]}')
    expect(projectScopeProvider.requestProjectPathAccess).toHaveBeenCalledWith(
      '/workspace/home/flow.json',
    )
  })

  it('rejects non-regular files for full and incremental project text reads', async () => {
    const root = await createTempDir('ecos-text-input-')
    const path = join(root, 'constraints.sdc')
    if (process.platform === 'win32') await mkdir(path)
    else execFileSync('mkfifo', [path], { stdio: 'ignore' })
    const { service } = createWorkspaceService(root, path)
    await expect(service.readProjectTextFile(path)).rejects.toThrow('regular file')
    await expect(service.readOptionalProjectTextFile(path)).rejects.toThrow(
      'regular file',
    )
    await expect(service.readOptionalProjectTextFileChunk(path, 0, 20)).rejects.toThrow(
      'regular file',
    )
    await expect(service.readOptionalProjectTextFileTail(path, 20)).rejects.toThrow(
      'regular file',
    )
  })

  it('reads optional metadata only inside an authorized discovered project', async () => {
    const root = await createTempDir('optional-metadata-')
    const { service, projectScopeProvider } = createWorkspaceService(root, root)
    vi.mocked(projectScopeProvider.requestProjectPathAccess).mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'PROJECT_PATH_ACCESS_DENIED' }),
    )
    const path = join(root, 'ecc.toml')
    await writeFile(path, '[design]')
    expect(await service.readOptionalProjectTextFile(path)).toBe('[design]')
    expect(projectScopeProvider.authorizeProjectManagementReadRoot).toHaveBeenCalledWith(
      root,
    )
    await symlink(path, join(root, 'project.json'))
    await expect(
      service.readOptionalProjectTextFile(join(root, 'project.json')),
    ).rejects.toThrow('denied')
    await expect(
      service.readOptionalProjectTextFile(join(root, 'other.txt')),
    ).rejects.toThrow('denied')
  })

  it('allows parameter comparisons for declared workspaces before activation', async () => {
    const root = await createTempDir('hub-comparison-')
    const { service, projectScopeProvider } = createWorkspaceService(root, root)
    vi.mocked(projectScopeProvider.requestProjectPathAccess).mockRejectedValue(
      Object.assign(new Error('no active root'), { code: 'PROJECT_ROOT_NOT_REGISTERED' }),
    )
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        schema_version: 1,
        project_id: 'demo',
        name: 'demo',
        design_name: 'top',
        root_path: root,
        base_design: {},
        objectives: {},
        workspaces: [
          { workspace_id: 'ws', workspace_path: join(root, 'ws'), status: 'active' },
        ],
      }),
    )
    const path = join(root, 'ws/home/params.toml')
    await mkdir(join(root, 'ws/home'), { recursive: true })
    await writeFile(path, '[params]')
    expect(await service.readOptionalProjectTextFile(path)).toBe('[params]')
    await expect(
      service.readOptionalProjectTextFile(join(root, 'other/home/params.toml')),
    ).rejects.toThrow('no active root')
  })

  it('returns null for optional project text reads when the file is absent', async () => {
    const directory = await createTempDir('ecos-workspace-service-optional-')
    const filePath = join(directory, 'Synthesis_yosys', 'log', 'Synthesis.log')

    const { projectScopeProvider, service } = createWorkspaceService(directory, filePath)

    await expect(
      service.readOptionalProjectTextFile('/workspace/Synthesis_yosys/log/Synthesis.log'),
    ).resolves.toBeNull()
    expect(projectScopeProvider.requestProjectPathAccess).toHaveBeenCalledWith(
      '/workspace/Synthesis_yosys/log/Synthesis.log',
    )
  })

  it('reads UTF-8 project text in bounded sequential chunks', async () => {
    const directory = await createTempDir('ecos-workspace-service-chunk-')
    const filePath = join(directory, 'fixFanout_ecc', 'log', 'fixFanout.log')
    await mkdir(join(directory, 'fixFanout_ecc', 'log'), { recursive: true })
    await writeFile(filePath, 'ab中cd', 'utf8')

    const { service } = createWorkspaceService(directory, filePath)
    const first = await service.readOptionalProjectTextFileChunk(
      '/workspace/fixFanout_ecc/log/fixFanout.log',
      0,
      4,
    )
    const second = await service.readOptionalProjectTextFileChunk(
      '/workspace/fixFanout_ecc/log/fixFanout.log',
      first?.nextOffsetBytes ?? 0,
      4,
    )
    const third = await service.readOptionalProjectTextFileChunk(
      '/workspace/fixFanout_ecc/log/fixFanout.log',
      second?.nextOffsetBytes ?? 0,
      4,
    )

    expect(first).toEqual({
      content: 'ab',
      eof: false,
      nextOffsetBytes: 2,
      sizeBytes: Buffer.byteLength('ab中cd'),
    })
    expect(second).toEqual({
      content: '中c',
      eof: false,
      nextOffsetBytes: 6,
      sizeBytes: Buffer.byteLength('ab中cd'),
    })
    expect(third).toEqual({
      content: 'd',
      eof: true,
      nextOffsetBytes: Buffer.byteLength('ab中cd'),
      sizeBytes: Buffer.byteLength('ab中cd'),
    })
  })

  it('caps a project text chunk to the desktop bridge byte limit', async () => {
    const directory = await createTempDir('ecos-workspace-service-chunk-limit-')
    const filePath = join(directory, 'Route_openroad', 'log', 'Route.log')
    await mkdir(join(directory, 'Route_openroad', 'log'), { recursive: true })
    await writeFile(filePath, 'x'.repeat(300 * 1024), 'utf8')

    const { service } = createWorkspaceService(directory, filePath)
    const chunk = await service.readOptionalProjectTextFileChunk(
      '/workspace/Route_openroad/log/Route.log',
      0,
      Number.MAX_SAFE_INTEGER,
    )

    expect(chunk).toMatchObject({
      eof: false,
      nextOffsetBytes: 256 * 1024,
      sizeBytes: 300 * 1024,
    })
    expect(chunk?.content).toHaveLength(256 * 1024)
  })

  it('reads only the tail of a project-scoped text file', async () => {
    const directory = await createTempDir('ecos-workspace-service-tail-')
    const filePath = join(directory, 'Synthesis_yosys', 'log', 'Synthesis.log')
    await mkdir(join(directory, 'Synthesis_yosys', 'log'), { recursive: true })
    await writeFile(filePath, 'first line\nsecond line\nthird line', 'utf8')

    const { projectScopeProvider, service } = createWorkspaceService(directory, filePath)

    await expect(
      service.readOptionalProjectTextFileTail(
        '/workspace/Synthesis_yosys/log/Synthesis.log',
        10,
      ),
    ).resolves.toMatchObject({ content: 'third line' })
    expect(projectScopeProvider.requestProjectPathAccess).toHaveBeenCalledWith(
      '/workspace/Synthesis_yosys/log/Synthesis.log',
    )
  })

  it('returns tail metadata for optional project-scoped text reads', async () => {
    const directory = await createTempDir('ecos-workspace-service-tail-meta-')
    const filePath = join(directory, 'Synthesis_yosys', 'log', 'Synthesis.log')
    await mkdir(join(directory, 'Synthesis_yosys', 'log'), { recursive: true })
    await writeFile(filePath, 'first line\nsecond line\nthird line', 'utf8')

    const { service } = createWorkspaceService(directory, filePath)

    await expect(
      service.readOptionalProjectTextFileTail(
        '/workspace/Synthesis_yosys/log/Synthesis.log',
        10,
      ),
    ).resolves.toEqual({
      content: 'third line',
      truncated: true,
      sizeBytes: Buffer.byteLength('first line\nsecond line\nthird line'),
    })
  })

  it('returns null for tail reads when the project-scoped file is absent', async () => {
    const directory = await createTempDir('ecos-workspace-service-tail-missing-')
    const filePath = join(directory, 'Synthesis_yosys', 'log', 'Synthesis.log')

    const { service } = createWorkspaceService(directory, filePath)

    await expect(
      service.readOptionalProjectTextFileTail(
        '/workspace/Synthesis_yosys/log/Synthesis.log',
        10,
      ),
    ).resolves.toBeNull()
  })

  it('reads project-scoped binary through the validated canonical path', async () => {
    const directory = await createTempDir('ecos-workspace-service-bin-')
    const filePath = join(directory, 'cells.bin')
    await writeFile(filePath, Buffer.from([0x45, 0x43, 0x4f, 0x53]))

    const { projectScopeProvider, service } = createWorkspaceService(directory, filePath)

    await expect(
      (
        service as WorkspaceService & {
          readProjectBinaryFile(path: string): Promise<Uint8Array>
        }
      ).readProjectBinaryFile('/workspace/output/preview.bin'),
    ).resolves.toEqual(Uint8Array.from([0x45, 0x43, 0x4f, 0x53]))
    expect(projectScopeProvider.requestProjectPathAccess).toHaveBeenCalledWith(
      '/workspace/output/preview.bin',
    )
  })

  it('writes project-scoped text through the validated canonical path', async () => {
    const directory = await createTempDir('ecos-workspace-service-write-')
    const filePath = join(directory, 'parameters.json')

    const { projectScopeProvider, service } = createWorkspaceService(directory, filePath)

    await expect(
      (
        service as WorkspaceService & {
          writeProjectTextFile(path: string, content: string): Promise<void>
        }
      ).writeProjectTextFile('/workspace/home/parameters.json', '{"PDK":"ics55"}'),
    ).resolves.toBeUndefined()

    await expect(readFile(filePath, 'utf8')).resolves.toBe('{"PDK":"ics55"}')
    expect(projectScopeProvider.requestWritableProjectPathAccess).toHaveBeenCalledWith(
      '/workspace/home/parameters.json',
    )
  })

  it('imports macro location Tcl to the fixed workspace target', async () => {
    const workspace = await createTempDir('ecos-workspace-service-macro-import-')
    const sourceRoot = await createTempDir('ecos-workspace-service-macro-source-')
    const sourcePath = join(sourceRoot, 'custom-placement.tcl')
    const targetPath = join(workspace, 'config', 'macro_location.tcl')
    await writeFile(sourcePath, 'placeInstance MACRO 10 20 R0\n', 'utf8')

    const { projectScopeProvider, service } = createWorkspaceService(
      workspace,
      targetPath,
    )

    await expect(service.importMacroLocationFile(sourcePath)).resolves.toBeUndefined()

    await expect(readFile(targetPath, 'utf8')).resolves.toBe(
      'placeInstance MACRO 10 20 R0\n',
    )
    expect(projectScopeProvider.requestWritableProjectPathAccess).toHaveBeenCalledWith(
      join(workspace, 'config', 'macro_location.tcl'),
    )
  })

  it('rejects non-Tcl macro location sources without touching the target', async () => {
    const workspace = await createTempDir('ecos-workspace-service-macro-invalid-')
    const sourceRoot = await createTempDir('ecos-workspace-service-macro-invalid-source-')
    const sourcePath = join(sourceRoot, 'placement.txt')
    const targetPath = join(workspace, 'config', 'macro_location.tcl')
    await mkdir(join(workspace, 'config'), { recursive: true })
    await writeFile(targetPath, 'existing\n', 'utf8')
    await writeFile(sourcePath, 'replacement\n', 'utf8')

    const { service } = createWorkspaceService(workspace, targetPath)

    await expect(service.importMacroLocationFile(sourcePath)).rejects.toThrow(
      '.tcl extension',
    )
    await expect(readFile(targetPath, 'utf8')).resolves.toBe('existing\n')
  })

  it('rejects macro location imports while the workspace runtime is active', async () => {
    const workspace = await createTempDir('ecos-workspace-service-macro-active-')
    const sourceRoot = await createTempDir('ecos-workspace-service-macro-active-source-')
    const sourcePath = join(sourceRoot, 'placement.tcl')
    const targetPath = join(workspace, 'config', 'macro_location.tcl')
    await writeFile(sourcePath, 'replacement\n', 'utf8')
    await mkdir(join(workspace, 'home'), { recursive: true })
    await writeFile(join(workspace, 'home', 'workspace.toml'), '', 'utf8')

    const { service } = createWorkspaceService(workspace, targetPath, {
      runtimeMutationGuard: { isWorkspaceRuntimeActive: vi.fn().mockResolvedValue(true) },
    })

    await expect(service.importMacroLocationFile(sourcePath)).rejects.toThrow(
      /while the workspace flow is running/,
    )
    await expect(readFile(targetPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('discards an incomplete failed workspace create but refuses complete workspaces', async () => {
    const projectRoot = await createTempDir('ecos-workspace-service-discard-root-')
    const failedWorkspace = join(projectRoot, 'ws_0036')
    await mkdir(failedWorkspace, { recursive: true })

    const { projectScopeProvider, service } = createWorkspaceService(
      projectRoot,
      failedWorkspace,
    )
    vi.mocked(projectScopeProvider.isProjectDirectory).mockResolvedValue(false)

    await expect(service.pathExists(failedWorkspace)).resolves.toBe(true)
    await expect(service.discardFailedWorkspaceCreate(failedWorkspace)).resolves.toBe(
      true,
    )
    await expect(service.pathExists(failedWorkspace)).resolves.toBe(false)

    const completeWorkspace = join(projectRoot, 'ws_complete')
    await mkdir(join(completeWorkspace, 'home'), { recursive: true })
    vi.mocked(projectScopeProvider.isProjectDirectory).mockResolvedValueOnce(true)
    await expect(service.discardFailedWorkspaceCreate(completeWorkspace)).rejects.toThrow(
      /complete ECOS workspace/,
    )
  })

  it('deletes only the committed engineering snapshot of a real workspace', async () => {
    const workspace = await createTempDir('ecos-workspace-service-snapshot-')
    await mkdir(join(workspace, 'home'), { recursive: true })
    const snapshotPath = join(workspace, 'home', 'engineering-snapshot.json')
    await writeFile(snapshotPath, 'not json', 'utf8')
    await writeFile(join(workspace, 'home', 'checklist.json'), '{}', 'utf8')

    const { service } = createWorkspaceService(workspace, workspace)

    await expect(service.deleteEngineeringSnapshot(workspace)).resolves.toBe(true)
    await expect(service.pathExists(snapshotPath)).resolves.toBe(false)
    await expect(
      service.pathExists(join(workspace, 'home', 'checklist.json')),
    ).resolves.toBe(true)
    // Idempotent: a missing snapshot is already in the rebuilt-ready state.
    await expect(service.deleteEngineeringSnapshot(workspace)).resolves.toBe(false)
  })

  it('refuses to delete a snapshot outside an ECOS workspace', async () => {
    const directory = await createTempDir('ecos-workspace-service-snapshot-refuse-')
    await mkdir(join(directory, 'home'), { recursive: true })
    await writeFile(join(directory, 'home', 'engineering-snapshot.json'), '{}', 'utf8')

    const { projectScopeProvider, service } = createWorkspaceService(directory, directory)
    vi.mocked(projectScopeProvider.isProjectDirectory).mockResolvedValue(false)

    await expect(service.deleteEngineeringSnapshot(directory)).rejects.toThrow(
      /outside an ECOS workspace/,
    )
    await expect(
      service.pathExists(join(directory, 'home', 'engineering-snapshot.json')),
    ).resolves.toBe(true)
  })

  it('refuses to delete a snapshot while the workspace runtime is active', async () => {
    const workspace = await createTempDir('ecos-workspace-service-snapshot-active-')
    await mkdir(join(workspace, 'home'), { recursive: true })
    await writeFile(join(workspace, 'home', 'engineering-snapshot.json'), '{}', 'utf8')

    const { service } = createWorkspaceService(workspace, workspace, {
      runtimeMutationGuard: { isWorkspaceRuntimeActive: vi.fn().mockResolvedValue(true) },
    })

    await expect(service.deleteEngineeringSnapshot(workspace)).rejects.toThrow(
      /while the workspace flow is running/,
    )
    await expect(
      service.pathExists(join(workspace, 'home', 'engineering-snapshot.json')),
    ).resolves.toBe(true)
  })

  it('refuses a snapshot symlink escaping the workspace root', async () => {
    const workspace = await createTempDir('ecos-workspace-service-snapshot-link-')
    const outside = await createTempDir('ecos-workspace-service-snapshot-outside-')
    const outsideTarget = join(outside, 'engineering-snapshot.json')
    await writeFile(outsideTarget, '{}', 'utf8')
    await mkdir(join(workspace, 'home'), { recursive: true })
    await symlink(outsideTarget, join(workspace, 'home', 'engineering-snapshot.json'))

    const { service } = createWorkspaceService(workspace, workspace)

    await expect(service.deleteEngineeringSnapshot(workspace)).rejects.toThrow(
      /outside the workspace/,
    )
    await expect(service.pathExists(outsideTarget)).resolves.toBe(true)
  })

  it('prepares a workspace directory replacement by moving the current workspace aside', async () => {
    const directory = await createTempDir('ecos-workspace-service-replace-dir-')
    const workspaceDirectory = join(directory, 'ws_0001')
    const filePath = join(workspaceDirectory, 'origin', 'top.v')
    await mkdir(join(workspaceDirectory, 'origin'), { recursive: true })
    await writeFile(filePath, 'module top; endmodule', 'utf8')

    const { projectScopeProvider, service } = createWorkspaceService(
      directory,
      workspaceDirectory,
    )

    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')

    expect(replacement?.targetPath).toBe(workspaceDirectory)
    expect(replacement?.backupPath).toContain('.ws_0001.replace-backup-')
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(join(replacement?.backupPath ?? '', 'origin', 'top.v'), 'utf8'),
    ).resolves.toBe('module top; endmodule')
    expect(projectScopeProvider.requestWritableProjectPathAccess).toHaveBeenCalledWith(
      '/project/ws_0001',
    )
  })

  it('refuses to prepare a replacement for a directory that is not an ECOS workspace', async () => {
    const directory = await createTempDir('ecos-workspace-service-non-workspace-')
    const targetPath = join(directory, 'origin')
    await mkdir(targetPath, { recursive: true })
    const { projectScopeProvider, service } = createWorkspaceService(
      directory,
      targetPath,
    )
    vi.mocked(projectScopeProvider.isProjectDirectory).mockResolvedValueOnce(false)

    await expect(
      service.prepareProjectDirectoryReplacement('/project/origin'),
    ).rejects.toThrow('not an ECOS workspace')
    await expect(readdir(targetPath)).resolves.toEqual([])
  })

  it('prepares an incomplete manifest-owned workspace without relying on active scope', async () => {
    const directory = await createTempDir('ecos-workspace-service-managed-replacement-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'partial.txt'), 'partial workspace', 'utf8')
    const { projectScopeProvider, service } = createWorkspaceService(
      directory,
      targetPath,
    )
    vi.mocked(projectScopeProvider.isProjectDirectory).mockResolvedValueOnce(false)

    const replacement = await service.prepareManagedProjectWorkspaceDirectoryReplacement(
      directory,
      'ws_0001',
      targetPath,
    )

    expect(replacement?.targetPath).toBe(targetPath)
    await expect(readFile(join(targetPath, 'partial.txt'), 'utf8')).rejects.toMatchObject(
      {
        code: 'ENOENT',
      },
    )
    await expect(
      readFile(join(replacement?.backupPath ?? '', 'partial.txt'), 'utf8'),
    ).resolves.toBe('partial workspace')
    expect(projectScopeProvider.isProjectDirectory).not.toHaveBeenCalled()
  })

  it('refuses a manifest workspace path outside its direct project child directory', async () => {
    const directory = await createTempDir('ecos-workspace-service-managed-path-')
    const outsidePath = await createTempDir('ecos-workspace-service-managed-outside-')
    const { service } = createWorkspaceService(directory, join(directory, 'ws_0001'))

    await expect(
      service.prepareManagedProjectWorkspaceDirectoryReplacement(
        directory,
        'ws_0001',
        outsidePath,
      ),
    ).rejects.toThrow('not a direct child')
  })

  it('refuses to replace a workspace while its runtime flow is active', async () => {
    const directory = await createTempDir('ecos-workspace-service-running-replacement-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    const runtimeMutationGuard = {
      isWorkspaceRuntimeActive: vi.fn().mockResolvedValue(true),
    }
    const { service } = createWorkspaceService(directory, targetPath, {
      runtimeMutationGuard,
    })

    await expect(
      service.prepareProjectDirectoryReplacement('/project/ws_0001'),
    ).rejects.toThrow('flow is running')
    await expect(readdir(targetPath)).resolves.toEqual([])
    expect(runtimeMutationGuard.isWorkspaceRuntimeActive).toHaveBeenCalledWith(targetPath)
  })

  it('refuses to discard a symlink even when the destination is missing', async () => {
    const root = await createTempDir('ecos-discard-symlink-')
    const link = join(root, 'ws')
    await symlink(join(root, 'missing'), link, 'dir')
    const { service } = createWorkspaceService(root, link)
    await expect(service.discardFailedWorkspaceCreate(link)).rejects.toThrow(
      'symbolic link',
    )
  })

  it.each(['delete', 'retain', 'rollback'] as const)(
    'defers %s recovery without losing the journal when project.json is unreadable',
    async (mode) => {
      const root = await createTempDir('ecos-recovery-corrupt-')
      const target = join(root, 'ws_0001')
      const journals = join(root, '.workspace-replacement-journals')
      await mkdir(target)
      await writeFile(join(target, 'marker'), 'old')
      const { service } = createWorkspaceService(root, target)
      const replacement = await service.prepareProjectDirectoryReplacement(target)
      if (!replacement) throw new Error('Expected replacement token')
      if (mode !== 'rollback')
        await service.setProjectDirectoryReplacementRecoveryMode(replacement.id, mode)
      await mkdir(target)
      await writeFile(join(target, 'marker'), 'new')
      await writeFile(join(root, 'project.json'), '{')
      const restarted = createWorkspaceService(root, target).service
      await restarted.recoverProjectDirectoryReplacements()
      expect(await readdir(journals)).toHaveLength(1)
      expect(await readFile(join(replacement.backupPath, 'marker'), 'utf8')).toBe('old')
      expect(await readFile(join(target, 'marker'), 'utf8')).toBe('new')
      await writeFile(join(root, 'project.json'), '{"workspaces":[]}')
      await restarted.recoverProjectDirectoryReplacements()
      expect(await readdir(journals)).toEqual([])
    },
  )

  it('restores an uncommitted replacement from its durable journal after restart', async () => {
    const directory = await createTempDir('ecos-workspace-service-recovery-rollback-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'original', 'utf8')
    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')

    const { service: restartedService } = createWorkspaceService(directory, targetPath)
    await restartedService.recoverProjectDirectoryReplacements()

    await expect(readFile(join(targetPath, 'marker.txt'), 'utf8')).resolves.toBe(
      'original',
    )
    await expect(
      readFile(join(replacement.backupPath, 'marker.txt'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('finalizes a manifest-committed deletion during restart recovery', async () => {
    const directory = await createTempDir('ecos-workspace-service-recovery-delete-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'original', 'utf8')
    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    await service.setProjectDirectoryReplacementRecoveryMode(replacement.id, 'delete')
    await writeFile(
      join(directory, 'project.json'),
      JSON.stringify({ workspaces: [] }),
      'utf8',
    )

    const { service: restartedService } = createWorkspaceService(directory, targetPath)
    await restartedService.recoverProjectDirectoryReplacements()

    await expect(readFile(join(targetPath, 'marker.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      readFile(join(replacement.backupPath, 'marker.txt'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('retains a manifest-recorded replacement backup during restart recovery', async () => {
    const directory = await createTempDir('ecos-workspace-service-recovery-retain-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'original', 'utf8')
    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'replacement', 'utf8')
    await service.setProjectDirectoryReplacementRecoveryMode(replacement.id, 'retain')
    await writeFile(
      join(directory, 'project.json'),
      JSON.stringify({
        workspaces: [{ workspace_path: replacement.backupPath }],
      }),
      'utf8',
    )

    const { service: restartedService } = createWorkspaceService(directory, targetPath)
    await restartedService.recoverProjectDirectoryReplacements()

    await expect(readFile(join(targetPath, 'marker.txt'), 'utf8')).resolves.toBe(
      'replacement',
    )
    await expect(
      readFile(join(replacement.backupPath, 'marker.txt'), 'utf8'),
    ).resolves.toBe('original')
  })

  it('continues recovering valid replacements when another journal is malformed', async () => {
    const directory = await createTempDir('ecos-workspace-service-recovery-isolation-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'original', 'utf8')
    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    const journalDirectory = join(directory, '.workspace-replacement-journals')
    await writeFile(join(journalDirectory, 'broken.json'), '{', 'utf8')

    const { service: restartedService } = createWorkspaceService(directory, targetPath)
    await expect(restartedService.recoverProjectDirectoryReplacements()).rejects.toThrow(
      'Unable to read workspace replacement journal',
    )
    await expect(readFile(join(targetPath, 'marker.txt'), 'utf8')).resolves.toBe(
      'original',
    )
  })

  it('recovers a journal whose backup child begins with two dots', async () => {
    const directory = await createTempDir('ecos-workspace-service-recovery-dot-child-')
    const targetPath = join(directory, '.ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'original', 'utf8')
    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/.ws_0001')
    if (!replacement) throw new Error('Expected replacement token')

    expect(replacement.backupPath).toMatch(/\/\.\.ws_0001\.replace-backup-/)

    const { service: restartedService } = createWorkspaceService(directory, targetPath)
    await restartedService.recoverProjectDirectoryReplacements()

    await expect(readFile(join(targetPath, 'marker.txt'), 'utf8')).resolves.toBe(
      'original',
    )
  })

  it('restores a prepared replacement by replacing a partial target with the backup', async () => {
    const directory = await createTempDir('ecos-workspace-service-restore-dir-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(join(targetPath, 'home'), { recursive: true })
    await writeFile(join(targetPath, 'origin.v'), 'module top; endmodule', 'utf8')

    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    await mkdir(join(targetPath, 'home'), { recursive: true })
    await writeFile(join(targetPath, 'home', 'parameters.json'), '{}', 'utf8')

    await expect(
      service.restoreProjectDirectoryReplacement(replacement.id),
    ).resolves.toBeUndefined()

    await expect(readFile(join(targetPath, 'origin.v'), 'utf8')).resolves.toBe(
      'module top; endmodule',
    )
    await expect(
      readFile(join(replacement.backupPath, 'origin.v'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('refuses to restore when the replacement backup is missing', async () => {
    const directory = await createTempDir(
      'ecos-workspace-service-restore-missing-backup-',
    )
    const targetPath = join(directory, 'ws_0001')
    await mkdir(join(targetPath, 'home'), { recursive: true })
    await writeFile(join(targetPath, 'origin.v'), 'module top; endmodule', 'utf8')

    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    await mkdir(join(targetPath, 'home'), { recursive: true })
    await writeFile(join(targetPath, 'home', 'parameters.json'), '{}', 'utf8')
    await rm(replacement.backupPath, { force: true, recursive: true })

    await expect(
      service.restoreProjectDirectoryReplacement(replacement.id),
    ).rejects.toThrow('Workspace replacement backup is missing')

    await expect(
      readFile(join(targetPath, 'home', 'parameters.json'), 'utf8'),
    ).resolves.toBe('{}')
  })

  it('finalizes a prepared replacement by removing the backup directory', async () => {
    const directory = await createTempDir('ecos-workspace-service-finalize-dir-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(join(targetPath, 'origin'), { recursive: true })
    await writeFile(join(targetPath, 'origin', 'top.v'), 'module top; endmodule', 'utf8')

    const { service } = createWorkspaceService(directory, targetPath)
    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')

    await expect(
      service.finalizeProjectDirectoryReplacement(replacement.id),
    ).resolves.toBeUndefined()

    await expect(
      readFile(join(replacement.backupPath, 'origin', 'top.v'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects unknown or previously consumed replacement ids', async () => {
    const directory = await createTempDir('ecos-workspace-service-replacement-id-')
    const targetPath = join(directory, 'ws_0001')
    await mkdir(targetPath, { recursive: true })
    await writeFile(join(targetPath, 'marker.txt'), 'retained', 'utf8')

    const { service } = createWorkspaceService(directory, targetPath)
    await expect(service.finalizeProjectDirectoryReplacement('unknown')).rejects.toThrow(
      'Workspace replacement is missing',
    )

    const replacement =
      await service.prepareProjectDirectoryReplacement('/project/ws_0001')
    if (!replacement) throw new Error('Expected replacement token')
    await service.retainProjectDirectoryReplacement(replacement.id)

    await expect(
      service.restoreProjectDirectoryReplacement(replacement.id),
    ).rejects.toThrow('Workspace replacement is missing')
    await expect(
      readFile(join(replacement.backupPath, 'marker.txt'), 'utf8'),
    ).resolves.toBe('retained')
  })

  it('blocks configuration writes while the workspace runtime is active', async () => {
    const directory = await createTempDir('ecos-workspace-service-write-lock-')
    const filePath = join(directory, 'home', 'parameters.json')
    const runtimeMutationGuard = {
      isWorkspaceRuntimeActive: vi.fn().mockReturnValue(true),
    }

    const { service } = createWorkspaceService(directory, filePath, {
      runtimeMutationGuard,
    })

    await expect(
      service.writeProjectTextFile('/workspace/home/parameters.json', '{"PDK":"ics55"}'),
    ).rejects.toThrow('workspace flow is running')

    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(runtimeMutationGuard.isWorkspaceRuntimeActive).toHaveBeenCalledWith(directory)
  })

  it('blocks step config writes while the workspace runtime is active', async () => {
    const directory = await createTempDir('ecos-workspace-service-step-config-lock-')
    const filePath = join(directory, 'config', 'cts_ecc.json')
    const runtimeMutationGuard = {
      isWorkspaceRuntimeActive: vi.fn().mockReturnValue(true),
    }

    const { service } = createWorkspaceService(directory, filePath, {
      runtimeMutationGuard,
    })

    await expect(
      service.writeProjectTextFile(
        '/workspace/config/cts_ecc.json',
        '{"skew_bound":0.1}',
      ),
    ).rejects.toThrow('workspace flow is running')

    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(runtimeMutationGuard.isWorkspaceRuntimeActive).toHaveBeenCalledWith(directory)
  })

  it('permits only missing ECC DB parameters in an idle, exclusively locked workspace', async () => {
    const directory = await createTempDir('ecos-ecc-db-')
    await mkdir(join(directory, 'home'))
    await writeFile(join(directory, 'home', 'workspace.toml'), 'format = 1\n')
    await mkdir(join(directory, 'config'))
    const path = join(directory, 'config', 'db_ecc.json')
    const original = {
      INPUT: { thread_number: 4, spef_path: '', tech_lef_path: 'tech.lef' },
      OUTPUT: { output_dir_path: 'out' },
      extension: true,
    }
    await writeFile(path, JSON.stringify(original))
    const guard = {
      isWorkspaceRuntimeActive: vi.fn().mockReturnValue(false),
      writeLegacyEccDb: (root: string, text: string) =>
        writeLegacyEccDbConfig(
          root,
          text,
          { parameterCatalog: [{ id: 'db.spef_path' }] },
          () => {},
        ),
    }
    const { service } = createWorkspaceService(directory, path, {
      runtimeMutationGuard: guard,
    })
    const save = (changes: Record<string, unknown>) =>
      service.writeProjectTextFile(
        path,
        JSON.stringify({ ...original, INPUT: { ...original.INPUT, ...changes } }),
      )
    await expect(save({ thread_number: 257 })).rejects.toThrow('Invalid db.thread_number')
    await expect(save({ tech_lef_path: 'replacement' })).rejects.toThrow('Unexpected')
    await expect(save({ spef_path: 'native.spef' })).rejects.toThrow('Unexpected')
    guard.isWorkspaceRuntimeActive.mockReturnValueOnce(true)
    await expect(save({ thread_number: 8 })).rejects.toThrow('flow is running')
    await withWorkspaceConfigurationReadLock(directory, async () => {
      await expect(save({ thread_number: 8 })).rejects.toThrow('exclusive ECC')
    })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(original)
    const changes = { thread_number: 8, vcd_path: 'activity.vcd' }
    await save(changes)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      ...original,
      INPUT: { ...original.INPUT, ...changes },
    })
  })

  it('blocks direct configuration writes for an idle descriptor Workspace', async () => {
    const directory = await createTempDir('ecos-workspace-service-domain-write-')
    await mkdir(join(directory, 'home'), { recursive: true })
    await writeFile(join(directory, 'home', 'workspace.toml'), 'format = 1\n')
    const filePath = join(directory, 'home', 'parameters.json')
    const runtimeMutationGuard = {
      isWorkspaceRuntimeActive: vi.fn().mockReturnValue(false),
    }
    const { service } = createWorkspaceService(directory, filePath, {
      runtimeMutationGuard,
    })

    await expect(
      service.writeProjectTextFile('/workspace/home/parameters.json', '{}'),
    ).rejects.toThrow('must be changed through an ECC configuration command')
    expect(runtimeMutationGuard.isWorkspaceRuntimeActive).not.toHaveBeenCalled()
  })
})
