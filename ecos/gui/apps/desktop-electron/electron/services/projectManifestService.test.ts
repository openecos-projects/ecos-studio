import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { studioMetaService } from './studioMetaService'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ProjectManifestService,
  type ProjectManifestReplacementProvider,
} from './projectManifestService'

const projectRoot = '/projects/gcd'
const emptyManifest = {
  schema_version: 1 as const,
  project_id: 'proj_gcd',
  name: 'gcd',
  design_name: 'gcd',
  description: '',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  objectives: { primary: 'timing', directions: {} },
  workspaces: [],
  mpc: null,
  best_workspace: null,
  qor_baseline: null,
}

function createService(
  callRuntime = vi.fn(),
  replacement?: ProjectManifestReplacementProvider,
) {
  const runtime = {
    discoverProject: (directory: string) =>
      callRuntime('project.discover', { directory }),
    loadProjectManifest: (root: string) =>
      callRuntime('project.manifest.load', { projectRoot: root }),
    mutateProjectManifest: (root: string, mutation: unknown) =>
      callRuntime('project.manifest.mutate', { projectRoot: root, mutation }),
  }
  return {
    callRuntime,
    service: new ProjectManifestService(
      { resolveProjectRoot: async (path) => path },
      replacement,
      runtime,
    ),
  }
}

describe('ProjectManifestService', () => {
  it('uses the read-only index path for browsing an existing backend Project', async () => {
    const readProjectManifest = vi.fn(async () => emptyManifest as never)
    const loadProjectManifest = vi.fn()
    const service = new ProjectManifestService(
      { resolveProjectRoot: async (path) => path },
      undefined,
      {
        readProjectManifest,
        loadProjectManifest,
        discoverProject: vi.fn(),
        mutateProjectManifest: vi.fn(),
      },
    )
    await expect(service.load(projectRoot)).resolves.toMatchObject({
      project_id: 'proj_gcd',
    })
    expect(readProjectManifest).toHaveBeenCalledWith(projectRoot)
    expect(loadProjectManifest).not.toHaveBeenCalled()
  })

  it('discovers a nested Workspace through the ECC Runtime', async () => {
    const { callRuntime, service } = createService(
      vi
        .fn()
        .mockResolvedValueOnce({ projectId: 'proj_gcd', projectRoot })
        .mockResolvedValueOnce(emptyManifest),
    )

    await expect(service.discover(`${projectRoot}/runs/ws-1`)).resolves.toMatchObject({
      project_id: 'proj_gcd',
      root_path: projectRoot,
    })
    expect(callRuntime.mock.calls).toEqual([
      ['project.discover', { directory: `${projectRoot}/runs/ws-1` }],
      ['project.manifest.load', { projectRoot }],
    ])
  })

  it('delegates Manifest mutation to the ECC Runtime', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-manifest-mutation-'))
    onTestFinished(() => rm(projectRoot, { recursive: true, force: true }))
    const { callRuntime, service } = createService(
      vi.fn().mockResolvedValue(emptyManifest),
    )

    const result = await service.mutate({
      projectRoot,
      mutation: { type: 'archive-workspace', workspaceId: 'ws-1' },
    })

    expect(callRuntime).toHaveBeenCalledWith('project.manifest.mutate', {
      projectRoot,
      mutation: { type: 'archive-workspace', workspaceId: 'ws-1' },
    })
    expect(result.manifest).toMatchObject({
      project_id: emptyManifest.project_id,
      root_path: projectRoot,
      workspaces: [],
    })
  })

  it('blocks both deletion and archive of a pinned workspace before calling ECC', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-manifest-pin-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const { callRuntime, service } = createService(
      vi.fn().mockResolvedValue(emptyManifest),
    )
    await studioMetaService.update(root, {
      workspaceAnnotations: { 'ws-1': { note: '', tags: [], pinned: true } },
    })
    for (const type of ['archive-workspace', 'delete-workspace'] as const) {
      await expect(
        service.mutate({ projectRoot: root, mutation: { type, workspaceId: 'ws-1' } }),
      ).rejects.toThrow('Unlock workspace')
    }
    expect(callRuntime).not.toHaveBeenCalled()
  })

  it('resolves a new project through the creation path without requiring the directory', async () => {
    const callRuntime = vi.fn().mockResolvedValue(emptyManifest)
    const resolveProjectRoot = vi.fn(async (path: string) => path)
    const resolveProjectCreationRoot = vi.fn(async (path: string) => `${path}/canonical`)
    const service = new ProjectManifestService(
      { resolveProjectRoot, resolveProjectCreationRoot },
      undefined,
      {
        discoverProject: vi.fn(),
        loadProjectManifest: vi.fn(),
        mutateProjectManifest: (root, mutation) =>
          callRuntime('project.manifest.mutate', { projectRoot: root, mutation }),
      },
    )

    await service.mutate({
      projectRoot: '/projects/new-gcd',
      mutation: { type: 'create', name: 'new-gcd', designName: 'gcd' },
    })

    expect(resolveProjectCreationRoot).toHaveBeenCalledWith('/projects/new-gcd')
    expect(resolveProjectRoot).not.toHaveBeenCalled()
    expect(callRuntime).toHaveBeenCalledWith('project.manifest.mutate', {
      projectRoot: '/projects/new-gcd/canonical',
      mutation: { type: 'create', name: 'new-gcd', designName: 'gcd' },
    })
  })

  it('registers a missing Workspace through the ECC Runtime', async () => {
    const registered = {
      ...emptyManifest,
      workspaces: [
        {
          workspace_id: 'ws-1',
          name: 'ws-1',
          workspace_path: 'ws-1',
          source_workspace_id: null,
          lifecycle: 'active',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    }
    const callRuntime = vi
      .fn()
      .mockResolvedValueOnce(emptyManifest)
      .mockResolvedValueOnce(registered)
    const service = createService(callRuntime).service

    const evidence = await service.ensureWorkspaceRegistration(
      projectRoot,
      `${projectRoot}/ws-1`,
      'proj_gcd',
    )

    expect(callRuntime).toHaveBeenLastCalledWith('project.manifest.mutate', {
      projectRoot,
      mutation: {
        type: 'register-workspace',
        input: { projectRoot, workspacePath: `${projectRoot}/ws-1` },
      },
    })
    expect(evidence).toMatchObject({
      projectId: 'proj_gcd',
      workspaceId: 'ws-1',
      workspacePath: `${projectRoot}/ws-1`,
    })
  })

  it('accepts a CLI Workspace whose stable id differs from its directory name', async () => {
    const registered = {
      ...emptyManifest,
      workspaces: [
        {
          workspace_id: 'baseline',
          name: 'Baseline',
          workspace_path: 'runs/default',
        },
      ],
    }
    const { service } = createService(vi.fn().mockResolvedValue(registered))

    await expect(
      service.inspectWorkspaceRegistration(
        projectRoot,
        `${projectRoot}/runs/default`,
        'proj_gcd',
      ),
    ).resolves.toMatchObject({
      projectId: 'proj_gcd',
      workspaceId: 'baseline',
      workspacePath: `${projectRoot}/runs/default`,
    })
  })

  it('preserves a changed registration during recovery cleanup', async () => {
    const changed = {
      ...emptyManifest,
      workspaces: [
        {
          workspace_id: 'ws-1',
          name: 'changed',
          workspace_path: 'ws-1',
        },
      ],
    }
    const { service } = createService(vi.fn().mockResolvedValue(changed))

    await expect(
      service.removeWorkspaceRegistration(projectRoot, {
        fingerprint: 'old',
        projectId: 'proj_gcd',
        workspaceId: 'ws-1',
        workspacePath: `${projectRoot}/ws-1`,
      }),
    ).rejects.toThrow('registration changed')
  })

  it('delegates backend directory deletion entirely to ECC CLI', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-manifest-mutation-'))
    onTestFinished(() => rm(projectRoot, { recursive: true, force: true }))
    const callRuntime = vi
      .fn()
      .mockResolvedValueOnce({
        ...emptyManifest,
        workspaces: [{ workspace_id: 'ws-1', name: 'ws-1', workspace_path: 'ws-1' }],
      })
      .mockResolvedValueOnce(emptyManifest)
    const replacement: ProjectManifestReplacementProvider = {
      getProjectDirectoryReplacement: vi.fn(() => ({
        backupPath: `${projectRoot}/.backup/ws-1`,
        projectRoot,
        targetPath: `${projectRoot}/ws-1`,
      })),
      prepareManagedProjectWorkspaceDirectoryReplacement: vi.fn(async () => ({
        backupPath: `${projectRoot}/.backup/ws-1`,
        id: 'replace-1',
        projectRoot,
        targetPath: `${projectRoot}/ws-1`,
      })),
      setProjectDirectoryReplacementRecoveryMode: vi.fn(async () => undefined),
      finalizeProjectDirectoryReplacement: vi.fn(async () => undefined),
      restoreProjectDirectoryReplacement: vi.fn(async () => undefined),
      retainProjectDirectoryReplacement: vi.fn(async () => undefined),
    }
    const service = createService(callRuntime, replacement).service

    await service.mutate({
      projectRoot,
      mutation: { type: 'delete-workspace', workspaceId: 'ws-1', deleteDirectory: true },
    })

    expect(
      replacement.prepareManagedProjectWorkspaceDirectoryReplacement,
    ).not.toHaveBeenCalled()
    expect(callRuntime).toHaveBeenLastCalledWith('project.manifest.mutate', {
      projectRoot,
      mutation: {
        type: 'delete-workspace',
        workspaceId: 'ws-1',
        deleteDirectory: true,
      },
    })
    expect(replacement.finalizeProjectDirectoryReplacement).not.toHaveBeenCalled()
  })
})
