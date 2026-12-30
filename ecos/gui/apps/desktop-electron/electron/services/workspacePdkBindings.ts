import { dirname, isAbsolute, resolve } from 'node:path'
import {
  type EccWorkspaceCreateRequest,
  type EccWorkspaceOpenRequest,
  type MpcSpecReadResult,
  type PdkInstallationSnapshot,
  type PdkRequirement,
  type PdkResolveBindingRequest,
  type PdkWorkspaceValidationRequest,
  type ProjectManifest,
  DEFAULT_ICS55_FAMILY_ID,
  MPC66_V1_INTERFACE,
  isValidMpcSpecPath,
  validateMpcManifest,
} from '@ecos-studio/shared'
import { assertForkRoot, forkSourcePdkRoot } from './forkSourcePdk'
import { isIcs55Family, isIcs55ReleaseCandidate } from './ics55Pdk'
import type {
  PdkInventoryService,
  PdkWorkspacePreviewRequest,
} from './pdkInventoryService'

export interface DeferredWorkspacePdkBinding {
  installationId: string
  requirement: PdkRequirement
}

export interface PreparedWorkspaceCreateBinding {
  request: EccWorkspaceCreateRequest
  deferredPdkBinding?: DeferredWorkspacePdkBinding
}

export interface WorkspacePdkBindingDependencies {
  workspaceService?: {
    pathExists(path: string): Promise<boolean>
    registerProjectRoot(path: string): Promise<string>
    writeProjectTextFile(path: string, content: string): Promise<void>
  }
  projectEccConfigService?: Pick<
    import('./projectEccConfigService').ProjectEccConfigService,
    'read'
  >
  pdkInventoryService: {
    importInstallation?: PdkInventoryService['importInstallation']
    bindInstallation: PdkInventoryService['bindInstallation']
    previewWorkspaceInstallation(
      request: PdkWorkspacePreviewRequest,
    ): Promise<PdkInstallationSnapshot>
    resolveBinding: PdkInventoryService['resolveBinding']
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
  return (await prepareWorkspaceCreateBindingPlan(dependencies, request)).request
}

export async function prepareWorkspaceCreateBindingPlan(
  dependencies: WorkspacePdkBindingDependencies,
  request: EccWorkspaceCreateRequest,
): Promise<PreparedWorkspaceCreateBinding> {
  // Only ecc init can assign this Project's identity. Pin the previewed
  // Installation so recovery never has to guess between eligible matches.
  if (isUninitializedProject(request)) {
    return await previewBindingPlan(dependencies, request)
  }
  const { requirement, sourceRoot, manifest } = await requireCreationPdk(
    dependencies,
    request,
  )
  const projectRoot = request.projectRoot ?? ''
  const projectId = request.projectId ?? ''
  const bindingRequest = { projectId, projectRoot, requirement }
  const explicitInstallationId = request.pdkInstallationId?.trim()
  if (explicitInstallationId) {
    // An explicit wizard selection is authoritative: it rebinds the project
    // even when a persisted Binding points at another Installation.
    const selection = { ...bindingRequest, installationId: explicitInstallationId }
    if (sourceRoot) {
      await dependencies.pdkInventoryService.bindInstallation(selection, {
        expectedRoot: sourceRoot,
      })
    } else {
      await dependencies.pdkInventoryService.bindInstallation(selection)
    }
  } else {
    const binding = sourceRoot
      ? await dependencies.pdkInventoryService.resolveBinding(bindingRequest, sourceRoot)
      : await dependencies.pdkInventoryService.resolveBinding(bindingRequest)
    if (!binding) {
      if (!request.deriveFrom || !manifest || !isIcs55Family(requirement.familyId))
        throw new Error('Project PDK Requirement is unbound')
      await bindImportedForkPdk(dependencies, bindingRequest, manifest, sourceRoot)
    }
  }
  const installation =
    await dependencies.pdkInventoryService.validateWorkspace(bindingRequest)
  assertForkRoot(sourceRoot, installation.root)
  return {
    request: await boundCreateRequest(
      dependencies,
      request,
      requirement,
      installation.root,
    ),
  }
}

async function bindImportedForkPdk(
  dependencies: WorkspacePdkBindingDependencies,
  request: PdkResolveBindingRequest,
  manifest: ProjectManifest,
  sourceRoot?: string,
) {
  const { projectRoot, requirement } = request
  const { pdkInventoryService: inventory, projectEccConfigService: config } = dependencies
  if (!inventory.importInstallation) throw new Error('Project PDK Requirement is unbound')
  let root = sourceRoot
  if (!root) {
    if (!config) throw new Error('Project PDK Requirement is unbound')
    const declared = await config.read(projectRoot)
    const family = declared.pdkName.trim() || manifest.base_design.pdk?.trim()
    if (family && !isIcs55Family(family))
      throw new Error('Project PDK family does not match the requirement')
    const configured = declared.pdkRoot.trim() || manifest.base_design.pdk_root?.trim()
    root = configured
      ? resolve(projectRoot, configured)
      : process.env.ECC_PDK_ROOT || process.env.CHIPCOMPILER_ICS55_PDK_ROOT
  }
  if (!root || !isAbsolute(root)) throw new Error('Project PDK Requirement is unbound')
  const installation = await inventory.importInstallation(
    {
      root,
      familyId: requirement.familyId,
      displayName: 'ICS55',
    },
    requirement,
  )
  assertForkRoot(sourceRoot, installation.root)
  await inventory.bindInstallation(
    { ...request, installationId: installation.id },
    { preserveDifferentBinding: true, expectedRoot: sourceRoot },
  )
}

export async function commitDeferredWorkspacePdkBinding(
  dependencies: {
    eccRuntimeService: Pick<
      NonNullable<WorkspacePdkBindingDependencies['eccRuntimeService']>,
      'discoverProject'
    >
    pdkInventoryService: Pick<
      WorkspacePdkBindingDependencies['pdkInventoryService'],
      'bindInstallation'
    >
  },
  binding: DeferredWorkspacePdkBinding,
  directory: string,
): Promise<void> {
  const project = await dependencies.eccRuntimeService.discoverProject(directory)
  if (!project?.projectId.trim() || !project.projectRoot.trim()) {
    throw new Error('Could not discover the created Project for PDK binding')
  }
  await dependencies.pdkInventoryService.bindInstallation(
    {
      installationId: binding.installationId,
      requirement: binding.requirement,
      projectId: project.projectId,
      projectRoot: project.projectRoot,
    },
    { preserveDifferentBinding: true },
  )
}

export interface WorkspacePdkBindingPreviewDependencies extends Pick<
  WorkspacePdkBindingDependencies,
  'projectManagementReadService' | 'resourceManagerService'
> {
  pdkInventoryService: Pick<
    WorkspacePdkBindingDependencies['pdkInventoryService'],
    'previewWorkspaceInstallation'
  >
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
  return (await previewBindingPlan(dependencies, request)).request
}

function isUninitializedProject(request: EccWorkspaceCreateRequest): boolean {
  return request.projectMode === 'create' && !request.projectId?.trim()
}

async function previewBindingPlan(
  dependencies: WorkspacePdkBindingPreviewDependencies,
  request: EccWorkspaceCreateRequest,
): Promise<PreparedWorkspaceCreateBinding> {
  const { requirement, sourceRoot } = await requireCreationPdk(dependencies, request)
  const deferred = isUninitializedProject(request)
  const installation =
    await dependencies.pdkInventoryService.previewWorkspaceInstallation({
      installationId: request.pdkInstallationId,
      ...(deferred
        ? { projectMode: 'create' as const }
        : { projectId: request.projectId ?? '' }),
      projectRoot: request.projectRoot ?? '',
      requirement,
    })
  assertForkRoot(sourceRoot, installation.root)
  return {
    request: await boundCreateRequest(
      dependencies,
      request,
      requirement,
      installation.root,
    ),
    ...(deferred
      ? { deferredPdkBinding: { installationId: installation.id, requirement } }
      : {}),
  }
}

async function requireCreationPdk(
  dependencies: Pick<WorkspacePdkBindingDependencies, 'projectManagementReadService'>,
  request: EccWorkspaceCreateRequest,
) {
  let requirement = request.pdkRequirement
  const projectRoot = request.projectRoot
  const manifest =
    projectRoot &&
    (request.deriveFrom || (!requirement && request.projectMode !== 'create'))
      ? await dependencies.projectManagementReadService?.readManifest(projectRoot)
      : null
  requirement ??= manifest?.base_design.pdk_requirement
  const family = manifest?.base_design.pdk?.trim()
  if (!requirement && request.deriveFrom && family)
    requirement = { familyId: family, version: null, manualConfig: null }
  if (!requirement) {
    throw new Error('PDK Requirement is required for backend workspace creation')
  }
  if (isIcs55Family(requirement.familyId)) {
    const spec = request.workspaceSpec.pdk
    const binding = request.workspaceBindings.pdk
    assertIcs55Versions(
      requirement.version,
      isRecord(spec) ? spec.version : undefined,
      isRecord(binding) ? binding.version : undefined,
    )
    requirement = { ...requirement, familyId: DEFAULT_ICS55_FAMILY_ID }
  }
  let sourceRoot: string | undefined
  if (request.deriveFrom) {
    if (!manifest || manifest.project_id !== request.projectId)
      throw new Error('Source workspace project does not match the fork request')
    sourceRoot = await forkSourcePdkRoot(
      manifest,
      request.deriveFrom.workspaceId,
      requirement.familyId,
    )
  }
  return { requirement, sourceRoot, manifest }
}

function assertIcs55Versions(...versions: unknown[]): void {
  for (const version of versions) {
    if (version == null || version === '' || version === 'unversioned') continue
    if (typeof version !== 'string' || !isIcs55ReleaseCandidate(version)) {
      throw new Error('ICS55 9T required')
    }
  }
}

async function boundCreateRequest(
  dependencies: Pick<WorkspacePdkBindingDependencies, 'resourceManagerService'>,
  request: EccWorkspaceCreateRequest,
  requirement: PdkRequirement,
  installationRoot: string,
): Promise<EccWorkspaceCreateRequest> {
  const requestedMpc = request.workspaceSpec.mpc
  const mpcBinding =
    requestedMpc === undefined
      ? null
      : await resolveMpcBinding(dependencies, requestedMpc)
  if (requestedMpc !== undefined && !mpcBinding) {
    throw new Error('Project MPC Requirement is unbound')
  }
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
  if (!pdk) return { directory }
  const ics55 = isIcs55Family(pdk.familyId || pdk.name)
  const familyId = ics55 ? DEFAULT_ICS55_FAMILY_ID : pdk.familyId
  if (typeof familyId !== 'string') return { directory }
  if (ics55) assertIcs55Versions(pdk.version, pdk.bindingVersion)

  const project = await dependencies.eccRuntimeService
    ?.discoverProject(directory)
    .catch(() => null)
  if (!project) return { directory }
  const { projectId, projectRoot } = project
  // ECC records the PDK data version. The inventory pins the release or commit.
  const pdkRequirement = {
    familyId,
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
