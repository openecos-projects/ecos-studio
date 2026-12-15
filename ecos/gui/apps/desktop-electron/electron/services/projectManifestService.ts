import { basename, isAbsolute, resolve } from 'node:path'
import { projectManifestForPresentation } from '@ecos-studio/shared'
import type {
  EccProjectManifest,
  ProjectManifest,
  ProjectManifestMutation,
  ProjectManifestMutationRequest,
  ProjectManifestMutationResult,
  WorkspaceDirectoryReplacement,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from './pathScope'
import { studioMetaService } from './studioMetaService'
import { validateProjectManifestMutation } from './projectManifestMutationValidation'
import type { FrontendProjectManifestService } from './frontendProjectManifestService'

export interface ProjectManifestScopeProvider {
  resolveProjectRoot(path: string): Promise<string>
  resolveProjectCreationRoot?(path: string): Promise<string>
}

export interface ProjectManifestReplacementProvider {
  getProjectDirectoryReplacement(replacementId: string): {
    backupPath: string
    projectRoot: string
    targetPath: string
  }
  finalizeProjectDirectoryReplacement(replacementId: string): Promise<void>
  prepareManagedProjectWorkspaceDirectoryReplacement(
    projectRoot: string,
    workspaceId: string,
    workspacePath: string,
  ): Promise<WorkspaceDirectoryReplacement | null>
  retainProjectDirectoryReplacement(replacementId: string): Promise<void>
  restoreProjectDirectoryReplacement(replacementId: string): Promise<void>
  setProjectDirectoryReplacementRecoveryMode(
    replacementId: string,
    recoveryMode: 'delete' | 'retain',
  ): Promise<void>
}

export type ProjectInitializer = (init: () => Promise<void>) => Promise<void>

export interface ProjectManifestRuntime {
  discoverProject(directory: string): Promise<{
    projectId: string
    projectRoot: string
  } | null>
  loadProjectManifest(projectRoot: string): Promise<ProjectManifest>
  readProjectManifest?(projectRoot: string): Promise<ProjectManifest>
  mutateProjectManifest(
    projectRoot: string,
    mutation: ProjectManifestMutation | Record<string, unknown>,
    initialize?: ProjectInitializer,
  ): Promise<EccProjectManifest>
}

export interface WorkspaceRegistrationEvidence {
  fingerprint: string
  projectId: string
  workspaceId: string
  workspacePath: string
}

export class ProjectManifestService {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    private readonly projectScopeProvider: ProjectManifestScopeProvider,
    private readonly replacementProvider: ProjectManifestReplacementProvider | undefined,
    private readonly runtime: ProjectManifestRuntime,
    private readonly frontend?: FrontendProjectManifestService,
  ) {}

  async mutate(
    request: ProjectManifestMutationRequest,
    initialize?: ProjectInitializer,
  ): Promise<ProjectManifestMutationResult> {
    if (!request?.projectRoot?.trim()) {
      throw new Error('Project manifest mutation requires a project root')
    }
    validateProjectManifestMutation(request.mutation)
    const projectRoot =
      request.mutation.type === 'create' &&
      this.projectScopeProvider.resolveProjectCreationRoot
        ? await this.projectScopeProvider.resolveProjectCreationRoot(request.projectRoot)
        : await this.projectScopeProvider.resolveProjectRoot(request.projectRoot)
    const mutate = () =>
      this.enqueue(projectRoot, async () => {
        if (
          (request.mutation.type === 'create' &&
            request.mutation.projectType === 'frontend') ||
          (await this.frontend?.load(projectRoot))
        ) {
          if (!this.frontend)
            throw new Error('Frontend project management is unavailable.')
          return await this.frontend.mutate(projectRoot, request.mutation)
        }
        return await this.mutateThroughRuntime(projectRoot, request.mutation, initialize)
      })
    if (
      request.mutation.type === 'delete-workspace' ||
      request.mutation.type === 'archive-workspace'
    ) {
      return await studioMetaService.withUnpinnedWorkspace(
        projectRoot,
        request.mutation.workspaceId,
        mutate,
      )
    }
    return await mutate()
  }

  async load(requestedProjectRoot: string): Promise<ProjectManifest> {
    const projectRoot =
      await this.projectScopeProvider.resolveProjectRoot(requestedProjectRoot)
    const frontendManifest = await this.frontend?.load(projectRoot)
    if (frontendManifest) return frontendManifest
    return projectManifestForPresentation(
      this.runtime.readProjectManifest
        ? await this.runtime.readProjectManifest(projectRoot)
        : await this.loadManifest(projectRoot),
      projectRoot,
    )
  }

  async importFrontendWorkspace(
    requestedProjectRoot: string,
    workspacePath: string,
    workspaceId: string,
  ): Promise<ProjectManifest> {
    const projectRoot =
      await this.projectScopeProvider.resolveProjectRoot(requestedProjectRoot)
    if (!this.frontend) throw new Error('Frontend project management is unavailable.')
    return await this.enqueue(projectRoot, () =>
      this.frontend!.importWorkspace(projectRoot, workspacePath, workspaceId),
    )
  }

  async discover(directory: string): Promise<ProjectManifest | null> {
    const frontendDiscovery = await this.frontend?.discover(directory)
    if (frontendDiscovery) return frontendDiscovery.manifest
    const discovered = await this.runtime.discoverProject(directory)
    if (!discovered) return null
    const projectRoot = await this.projectScopeProvider.resolveProjectRoot(
      discovered.projectRoot,
    )
    const manifest = await this.loadManifest(projectRoot)
    if (manifest.project_id !== discovered.projectId) {
      throw new Error('Discovered Project identity changed while loading its Manifest.')
    }
    return projectManifestForPresentation(manifest, projectRoot)
  }

  async inspectWorkspaceRegistration(
    requestedProjectRoot: string,
    workspacePath: string,
    expectedProjectId?: string,
  ): Promise<WorkspaceRegistrationEvidence | null> {
    let projectRoot: string
    try {
      projectRoot =
        await this.projectScopeProvider.resolveProjectRoot(requestedProjectRoot)
    } catch {
      // A workspace-creation journal captures registration state before
      // `ecc init` runs, when the project root and manifest do not exist
      // yet; an unresolvable root simply means there is no evidence.
      return null
    }
    return await this.enqueue(projectRoot, async () => {
      const manifest =
        (await this.frontend?.load(projectRoot).catch(() => null)) ??
        (await this.loadManifest(projectRoot).catch(() => null))
      if (!manifest) return null
      requireProjectIdentity(manifest, expectedProjectId)
      return workspaceRegistrationEvidence(manifest, workspacePath, projectRoot)
    })
  }

  async ensureWorkspaceRegistration(
    requestedProjectRoot: string,
    workspacePath: string,
    expectedProjectId?: string,
  ): Promise<WorkspaceRegistrationEvidence> {
    const projectRoot =
      await this.projectScopeProvider.resolveProjectRoot(requestedProjectRoot)
    return await this.enqueue(projectRoot, async () => {
      const manifest =
        (await this.frontend?.load(projectRoot)) ?? (await this.loadManifest(projectRoot))
      requireProjectIdentity(manifest, expectedProjectId)
      const existing = workspaceRegistrationEvidence(manifest, workspacePath, projectRoot)
      if (existing) return existing
      const mutation = {
        type: 'register-workspace' as const,
        input: { projectRoot, workspacePath },
      }
      const updated =
        manifest.project_type === 'frontend'
          ? (await this.frontend!.mutate(projectRoot, mutation)).manifest
          : await this.mutateManifest(projectRoot, mutation)
      return workspaceRegistrationEvidence(updated, workspacePath, projectRoot)!
    })
  }

  async removeWorkspaceRegistration(
    requestedProjectRoot: string,
    evidence: WorkspaceRegistrationEvidence,
  ): Promise<void> {
    const projectRoot =
      await this.projectScopeProvider.resolveProjectRoot(requestedProjectRoot)
    await this.enqueue(projectRoot, async () => {
      const manifest =
        (await this.frontend?.load(projectRoot)) ?? (await this.loadManifest(projectRoot))
      const current = workspaceRegistrationEvidence(
        manifest,
        evidence.workspacePath,
        projectRoot,
      )
      if (!current || current.fingerprint !== evidence.fingerprint) {
        throw new Error(
          'Project manifest registration changed after Workspace creation; registration was preserved.',
        )
      }
      const mutation = {
        type: 'delete-workspace' as const,
        workspaceId: evidence.workspaceId,
      }
      if (manifest.project_type === 'frontend') {
        await this.frontend!.mutate(projectRoot, mutation)
      } else {
        await this.mutateManifest(projectRoot, mutation)
      }
    })
  }

  private async mutateThroughRuntime(
    projectRoot: string,
    requestedMutation: ProjectManifestMutation,
    initialize?: ProjectInitializer,
  ): Promise<ProjectManifestMutationResult> {
    let mutation: ProjectManifestMutation | Record<string, unknown> = requestedMutation
    if (requestedMutation.type === 'record-replacement-backup') {
      // Compat path: backend updates no longer send this mutation (ECC's
      // in-place update registers the retained backup itself); the rewrite
      // stays for older renderers paired with a prepared replacement journal.
      const replacement = this.requireProjectReplacement(
        requestedMutation.input.replacementId,
        projectRoot,
      )
      mutation = {
        type: 'register-workspace',
        input: {
          lifecycle: 'archived',
          name: `${basename(replacement.targetPath)} backup`,
          workspacePath: replacement.backupPath,
        },
      }
      await this.setReplacementRecoveryMode(
        requestedMutation.input.replacementId,
        projectRoot,
        'retain',
      )
    }
    const manifest = await this.mutateManifest(projectRoot, mutation, initialize)

    let cleanupPending = false
    const replacementId =
      requestedMutation.type === 'record-replacement-backup'
        ? requestedMutation.input.replacementId
        : undefined
    if (replacementId) {
      try {
        if (requestedMutation.type === 'record-replacement-backup') {
          await this.replacementProvider!.retainProjectDirectoryReplacement(replacementId)
        }
      } catch {
        cleanupPending = true
      }
    }
    return {
      manifest: projectManifestForPresentation(manifest, projectRoot),
      ...(cleanupPending ? { cleanupPending } : {}),
    }
  }

  private loadManifest(projectRoot: string): Promise<EccProjectManifest> {
    return this.runtime.loadProjectManifest(projectRoot) as Promise<EccProjectManifest>
  }

  private mutateManifest(
    projectRoot: string,
    mutation: ProjectManifestMutation | Record<string, unknown>,
    initialize?: ProjectInitializer,
  ): Promise<EccProjectManifest> {
    return initialize
      ? this.runtime.mutateProjectManifest(projectRoot, mutation, initialize)
      : this.runtime.mutateProjectManifest(projectRoot, mutation)
  }

  private async setReplacementRecoveryMode(
    replacementId: string,
    projectRoot: string,
    recoveryMode: 'delete' | 'retain',
  ): Promise<void> {
    this.requireProjectReplacement(replacementId, projectRoot)
    await this.replacementProvider!.setProjectDirectoryReplacementRecoveryMode(
      replacementId,
      recoveryMode,
    )
  }

  private requireProjectReplacement(replacementId: string, projectRoot: string) {
    if (!this.replacementProvider) {
      throw new Error('Workspace replacement support is unavailable.')
    }
    const replacement =
      this.replacementProvider.getProjectDirectoryReplacement(replacementId)
    if (
      replacement.projectRoot !== projectRoot ||
      !isPathWithinRoot(replacement.targetPath, replacement.projectRoot) ||
      !isPathWithinRoot(replacement.backupPath, replacement.projectRoot)
    ) {
      throw new Error('Workspace replacement does not belong to this project manifest.')
    }
    return replacement
  }

  private async enqueue<T>(projectRoot: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(projectRoot) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    const queued = next.then(
      () => undefined,
      () => undefined,
    )
    this.queues.set(projectRoot, queued)
    try {
      return await next
    } finally {
      if (this.queues.get(projectRoot) === queued) this.queues.delete(projectRoot)
    }
  }
}

function workspaceRegistrationEvidence(
  manifest: EccProjectManifest,
  workspacePath: string,
  projectRoot: string,
): WorkspaceRegistrationEvidence | null {
  const normalizedPath = normalizePath(workspacePath)
  const workspaceId = basename(normalizedPath)
  const candidates = manifest.workspaces.filter(
    (workspace) =>
      workspace.workspace_id === workspaceId ||
      absoluteWorkspacePath(projectRoot, workspace.workspace_path) === normalizedPath,
  )
  if (candidates.length === 0) return null
  const matchingPaths = candidates.filter(
    (candidate) =>
      absoluteWorkspacePath(projectRoot, candidate.workspace_path) === normalizedPath,
  )
  if (matchingPaths.length !== 1 || candidates.length !== 1) {
    throw new Error(
      'Project manifest has a conflicting Workspace identity or path; registration was preserved.',
    )
  }
  const workspace = matchingPaths[0]!
  return {
    fingerprint: JSON.stringify(workspace),
    projectId: manifest.project_id,
    workspaceId: workspace.workspace_id,
    workspacePath: normalizedPath,
  }
}

function absoluteWorkspacePath(projectRoot: string, workspacePath: string): string {
  return normalizePath(
    isAbsolute(workspacePath) ? workspacePath : resolve(projectRoot, workspacePath),
  )
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.length > 1 ? normalized.replace(/\/+$/g, '') : normalized
}

function requireProjectIdentity(
  manifest: EccProjectManifest,
  expectedProjectId?: string,
): void {
  if (expectedProjectId && manifest.project_id !== expectedProjectId) {
    throw new Error(
      'Project manifest identity changed after Workspace creation; registration was preserved.',
    )
  }
}
