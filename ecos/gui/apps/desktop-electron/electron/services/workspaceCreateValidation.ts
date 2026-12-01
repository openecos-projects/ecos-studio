import { isAbsolute, resolve } from 'node:path'
import type {
  EccWorkspaceCreateRequest,
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
  ProjectManifest,
} from '@ecos-studio/shared'
import { readProjectManifest } from './eccCli/persistedState'
import {
  previewWorkspaceCreateBinding,
  type WorkspacePdkBindingPreviewDependencies,
} from './workspacePdkBindings'

export interface WorkspaceCreateValidationDependencies extends WorkspacePdkBindingPreviewDependencies {
  eccRuntimeService: {
    validateWorkspaceCreate(
      request: EccWorkspaceCreateValidationRequest,
    ): Promise<EccWorkspaceCreateValidationResult>
  }
}

/**
 * Check a Workspace creation request before Create by running Create's ECC
 * commands on a temporary copy of the Project. The PDK binding is resolved
 * read-only and the Project root is not registered.
 */
export async function validateWorkspaceCreate(
  dependencies: WorkspaceCreateValidationDependencies,
  value: unknown,
): Promise<EccWorkspaceCreateValidationResult> {
  const request = readValidationRequest(value)
  if (request.deriveFrom) {
    return unavailable('Derived Workspaces are checked when they are created.')
  }
  if (resolve(request.projectRoot!) === resolve(request.targetDirectory)) {
    return unavailable(
      'A Workspace that is its own Project is checked when it is created.',
    )
  }
  let prepared: EccWorkspaceCreateRequest
  try {
    prepared = await previewWorkspaceCreateBinding(
      // The stored Requirement comes from project.json alone: the Project
      // management reader migrates a legacy Project, which a check must not.
      { ...dependencies, projectManagementReadService: { readManifest: storedManifest } },
      { ...request, commandId: '' },
    )
  } catch (error) {
    // Create resolves the PDK and MPC first and stops with this error there.
    return unavailable(error instanceof Error ? error.message : String(error))
  }
  const { commandId: _commandId, ...runtimeRequest } = prepared
  return await dependencies.eccRuntimeService.validateWorkspaceCreate(runtimeRequest)
}

async function storedManifest(projectRoot: string): Promise<ProjectManifest | null> {
  return await readProjectManifest(projectRoot).catch(() => null)
}

function unavailable(reason: string): EccWorkspaceCreateValidationResult {
  return { availability: 'unavailable', issues: [], reason }
}

function readValidationRequest(value: unknown): EccWorkspaceCreateValidationRequest {
  if (
    !isRecord(value) ||
    typeof value.targetDirectory !== 'string' ||
    !isAbsolute(value.targetDirectory) ||
    typeof value.projectRoot !== 'string' ||
    !isAbsolute(value.projectRoot) ||
    !isRecord(value.workspaceBindings) ||
    !isRecord(value.workspaceSpec) ||
    (value.projectId !== undefined && typeof value.projectId !== 'string') ||
    (value.projectMode !== undefined &&
      value.projectMode !== 'create' &&
      value.projectMode !== 'select') ||
    (value.eccPdkConfig !== undefined && !isRecord(value.eccPdkConfig))
  ) {
    throw new Error('Invalid Workspace creation validation request')
  }
  return value as unknown as EccWorkspaceCreateValidationRequest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
