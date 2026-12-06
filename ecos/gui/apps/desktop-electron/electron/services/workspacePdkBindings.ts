import { dirname, resolve } from 'node:path'
import {
  type EccWorkspaceCreateRequest,
  type EccWorkspaceOpenRequest,
  type MpcSpecReadResult,
  type PdkBindRequest,
  type PdkBinding,
  type PdkInstallationSnapshot,
  type PdkRequirement,
  type PdkResolveBindingRequest,
  type PdkWorkspaceValidationRequest,
  type ProjectManifest,
  MPC66_V1_INTERFACE,
  isValidMpcSpecPath,
  validateMpcManifest,
} from '@ecos-studio/shared'

export interface WorkspacePdkBindingDependencies {
  workspaceService?: {
    pathExists(path: string): Promise<boolean>
    registerProjectRoot(path: string): Promise<string>
    writeProjectTextFile(path: string, content: string): Promise<void>
  }
  pdkInventoryService: {
    bindInstallation(request: PdkBindRequest): Promise<PdkBinding>
    resolveBinding(request: PdkResolveBindingRequest): Promise<PdkBinding | null>
    validateWorkspace(
      request: PdkWorkspaceValidationRequest,
    ): Promise<PdkInstallationSnapshot>
  }
  projectManagementReadService?: {
    readManifest(projectRoot: string): Promise<ProjectManifest | null>
  }
  eccRuntimeService?: {
    discoverProject(directory: string): Promise<{
      projectId: string
      projectRoot: string
    } | null>
    readWorkspaceBindingRequirement(directory: string): Promise<Record<string, unknown>>
  }
  resourceManagerService?: {
    getResource(resourceId: string): Promise<unknown>
    readMpcSpec(resourceId: string): Promise<MpcSpecReadResult>
  }
}

/**
 * Authorize the project root for a backend create. The directory and every
 * project file (ecc.toml, project.json, rtl/) are created by `ecc init` /
 * `ecc rtl import` — Electron only registers an already-existing root so
 * later reads and PDK bindings resolve the canonical path. A brand-new
 * project root is registered after creation succeeds.
 */
export async function authorizeBackendProjectRootForCreate(
  dependencies: {
    workspaceService: NonNullable<WorkspacePdkBindingDependencies['workspaceService']>
  },
  request: EccWorkspaceCreateRequest,
): Promise<void> {
  const projectRoot = request.projectRoot?.trim()
  if (!projectRoot || resolve(projectRoot) === resolve(request.targetDirectory)) return
  if (!(await dependencies.workspaceService.pathExists(resolve(projectRoot)))) return
  await dependencies.workspaceService.registerProjectRoot(projectRoot)
}

export async function prepareWorkspaceCreateBinding(
  dependencies: WorkspacePdkBindingDependencies,
  request: EccWorkspaceCreateRequest,
): Promise<EccWorkspaceCreateRequest> {
  const requirement = await createRequirement(dependencies, request)
  if (!requirement) {
    throw new Error('PDK Requirement is required for backend workspace creation')
  }

  const projectRoot = request.projectRoot ?? ''
  const projectId = request.projectId ?? ''
  const explicitInstallationId = request.pdkInstallationId?.trim()
  if (explicitInstallationId) {
    // An explicit wizard selection is authoritative: it rebinds the project
    // even when a persisted Binding points at another Installation.
    await dependencies.pdkInventoryService.bindInstallation({
      installationId: explicitInstallationId,
      requirement,
      projectId,
      projectRoot,
    })
  } else {
    const binding = await dependencies.pdkInventoryService.resolveBinding({
      projectId,
      projectRoot,
      requirement,
    })
    if (!binding) {
      throw new Error('Project PDK Requirement is unbound')
    }
  }
  const installation = await dependencies.pdkInventoryService.validateWorkspace({
    projectId,
    projectRoot,
    requirement,
  })
  const requestedMpc = request.workspaceSpec.mpc
  const mpcBinding =
    requestedMpc === undefined
      ? null
      : await resolveMpcBinding(dependencies, requestedMpc)
  if (requestedMpc !== undefined && !mpcBinding) {
    throw new Error('Project MPC Requirement is unbound')
  }
  return boundCreateRequest(request, requirement, installation.root, mpcBinding)
}

export interface WorkspacePdkBindingPreviewDependencies extends Pick<
  WorkspacePdkBindingDependencies,
  'projectManagementReadService' | 'resourceManagerService'
> {
  pdkInventoryService: {
    previewWorkspaceInstallation(
      request: PdkWorkspaceValidationRequest & { installationId?: string },
    ): Promise<PdkInstallationSnapshot>
  }
}

/**
 * The request `prepareWorkspaceCreateBinding` would produce, resolved with
 * the same PDK and MPC rules but without binding the PDK or syncing a
 * drifted Requirement, so the PDK inventory stays unchanged. Throws the error
 * creation would stop with.
 */
export async function previewWorkspaceCreateBinding(
  dependencies: WorkspacePdkBindingPreviewDependencies,
  request: EccWorkspaceCreateRequest,
): Promise<EccWorkspaceCreateRequest> {
  const requirement = await createRequirement(dependencies, request)
  if (!requirement) {
    throw new Error('PDK Requirement is required for backend workspace creation')
  }
  const installation =
    await dependencies.pdkInventoryService.previewWorkspaceInstallation({
      installationId: request.pdkInstallationId,
      projectId: request.projectId ?? '',
      projectRoot: request.projectRoot ?? '',
      requirement,
    })
  const requestedMpc = request.workspaceSpec.mpc
  const mpcBinding =
    requestedMpc === undefined
      ? null
      : await resolveMpcBinding(dependencies, requestedMpc)
  if (requestedMpc !== undefined && !mpcBinding) {
    throw new Error('Project MPC Requirement is unbound')
  }
  return boundCreateRequest(request, requirement, installation.root, mpcBinding)
}

async function createRequirement(
  dependencies: Pick<WorkspacePdkBindingDependencies, 'projectManagementReadService'>,
  request: EccWorkspaceCreateRequest,
): Promise<PdkRequirement | undefined> {
  if (request.pdkRequirement) return request.pdkRequirement
  const projectRoot = request.projectRoot ?? ''
  if (!projectRoot || !dependencies.projectManagementReadService) return undefined
  const manifest =
    await dependencies.projectManagementReadService.readManifest(projectRoot)
  const requirement = manifest?.base_design.pdk_requirement
  if (requirement || !request.deriveFrom) return requirement
  const family = manifest?.base_design.pdk?.trim()
  return family ? { familyId: family, version: null, manualConfig: null } : undefined
}

function boundCreateRequest(
  request: EccWorkspaceCreateRequest,
  requirement: PdkRequirement,
  installationRoot: string,
  mpcBinding: Awaited<ReturnType<typeof resolveMpcBinding>>,
): EccWorkspaceCreateRequest {
  const {
    pdkInstallationId: _pdkInstallationId,
    pdkRequirement: _pdkRequirement,
    ...runtimeRequest
  } = request
  const { mpc: _mpc, ...workspaceBindings } = request.workspaceBindings
  const specPdk = isRecord(request.workspaceSpec.pdk) ? request.workspaceSpec.pdk : {}
  const bindingPdk = isRecord(request.workspaceBindings.pdk)
    ? request.workspaceBindings.pdk
    : {}
  return {
    ...runtimeRequest,
    workspaceBindings: {
      ...workspaceBindings,
      pdk: {
        ...bindingPdk,
        root: installationRoot,
        ...(requirement.version ? { version: requirement.version } : {}),
        ...manualPdkFiles(specPdk, requirement, installationRoot),
      },
      ...(mpcBinding ? { mpc: { template: mpcBinding.template } } : {}),
    },
    workspaceSpec: {
      ...request.workspaceSpec,
      pdk: {
        ...specPdk,
        familyId: requirement.familyId,
        ...(requirement.version ? { version: requirement.version } : {}),
      },
    },
    ...(mpcBinding ? { projectMpc: mpcBinding.projectMpc } : {}),
  }
}

export async function prepareWorkspaceOpenBinding(
  dependencies: WorkspacePdkBindingDependencies,
  directory: string,
): Promise<EccWorkspaceOpenRequest> {
  const bindingRequirement = await dependencies.eccRuntimeService
    ?.readWorkspaceBindingRequirement(directory)
    .catch(() => null)
  const pdk = bindingRequirement
  if (!pdk || typeof pdk.familyId !== 'string') return { directory }

  const project = await dependencies.eccRuntimeService
    ?.discoverProject(directory)
    .catch(() => null)
  if (!project) return { directory }
  const { projectId, projectRoot } = project
  // ECC pdk.version is the stdcell name, not the inventory package version.
  const pdkRequirement = {
    familyId: pdk.familyId,
    version: null,
    manualConfig: manualPdkConfig(pdk),
  }
  try {
    const installation = await dependencies.pdkInventoryService.validateWorkspace({
      projectId,
      projectRoot,
      requirement: pdkRequirement,
    })
    const mpcBinding = await resolveMpcBinding(dependencies, bindingRequirement?.mpc)
    return {
      directory,
      workspaceBindings: {
        inputs: {},
        pdk: {
          root: installation.root,
          ...(installation.version ? { version: installation.version } : {}),
          ...manualPdkFiles(pdk, pdkRequirement, installation.root),
        },
        ...(mpcBinding ? { mpc: { template: mpcBinding.template } } : {}),
      },
    }
  } catch {
    return { directory }
  }
}

function manualPdkConfig(pdk: Record<string, unknown>): PdkRequirement['manualConfig'] {
  const files = pdk.files
  if (pdk.mode !== 'manual' || !Array.isArray(files)) return null
  const byRole = (role: string) =>
    files.flatMap((value) => {
      if (
        !isRecord(value) ||
        value.role !== role ||
        typeof value.reference !== 'string'
      ) {
        return []
      }
      return [value.reference]
    })
  const tech = byRole('tech')[0]
  const cellLefs = byRole('lef')
  const liberty = byRole('liberty')
  return tech && cellLefs.length && liberty.length
    ? { techLef: tech, cellLefs, liberty }
    : null
}

async function resolveMpcBinding(
  dependencies: Pick<WorkspacePdkBindingDependencies, 'resourceManagerService'>,
  value: unknown,
): Promise<{
  projectMpc: NonNullable<EccWorkspaceCreateRequest['projectMpc']>
  template: Record<string, unknown>
} | null> {
  if (!isRecord(value) || !dependencies.resourceManagerService) return null
  const resourceId = value.resourceId
  const version = value.version
  const designId = value.designId
  if (typeof resourceId !== 'string' || typeof version !== 'string') {
    return null
  }
  try {
    const resource = await dependencies.resourceManagerService.getResource(resourceId)
    if (
      !isRecord(resource) ||
      resource.installed_version !== version ||
      (resource.status !== 'installed' && resource.status !== 'update_available')
    ) {
      return null
    }
    const result = await dependencies.resourceManagerService.readMpcSpec(resourceId)
    if (result.resource_id !== resourceId || result.installed_version !== version)
      return null
    const contractVersion = result.contract_version
    if (
      value.contractVersion !== undefined &&
      value.contractVersion !== contractVersion
    ) {
      return null
    }
    const root =
      result.mpc_root ??
      (contractVersion === 'mpc66_v1'
        ? dirname(result.spec_path)
        : dirname(dirname(result.spec_path)))
    if (!isValidMpcSpecPath(root, result.spec_path, contractVersion)) return null
    const spec = validateMpcManifest(result.spec, contractVersion)
    const design =
      contractVersion === 'mpc66_v1'
        ? spec.designs[0]
        : spec.designs.find(
            (candidate) =>
              typeof designId === 'string' && candidate.design.design_name === designId,
          )
    if (!design) return null
    return {
      projectMpc: {
        ...(contractVersion ? { contractVersion } : {}),
        ...(contractVersion === 'mpc66_v1'
          ? {
              interfaceName:
                typeof value.interfaceName === 'string'
                  ? value.interfaceName
                  : MPC66_V1_INTERFACE,
              uid:
                typeof value.uid === 'string'
                  ? value.uid
                  : typeof spec.source.uid === 'string'
                    ? spec.source.uid
                    : undefined,
              cellName:
                typeof value.cellName === 'string'
                  ? value.cellName
                  : typeof spec.source.cell === 'string'
                    ? spec.source.cell
                    : String(design.design.design_name),
            }
          : { designIndex: design.index }),
        displayName: resourceId.replace(/^mpc:/, ''),
        resourceId,
        root,
        version,
      },
      template: design.coreTemplate,
    }
  } catch {
    return null
  }
}

function manualPdkFiles(
  pdk: Record<string, unknown>,
  requirement: PdkRequirement,
  root: string,
): { files?: Record<string, string> } {
  if (pdk.mode !== 'manual' || !Array.isArray(pdk.files) || !requirement.manualConfig) {
    return {}
  }
  const files: Record<string, string> = {}
  let lefIndex = 0
  let libertyIndex = 0
  for (const value of pdk.files) {
    if (!isRecord(value) || typeof value.fileId !== 'string') continue
    if (value.role === 'tech') {
      files[value.fileId] = resolve(root, requirement.manualConfig.techLef)
    }
    if (value.role === 'lef') {
      files[value.fileId] = resolve(
        root,
        requirement.manualConfig.cellLefs[lefIndex++] ?? '',
      )
    }
    if (value.role === 'liberty') {
      files[value.fileId] = resolve(
        root,
        requirement.manualConfig.liberty[libertyIndex++] ?? '',
      )
    }
  }
  return Object.keys(files).length ? { files } : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
