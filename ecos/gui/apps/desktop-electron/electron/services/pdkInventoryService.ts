import { createHash, randomUUID } from 'node:crypto'
import { compareReleaseVersions } from './ecosup/ecosupUpdates'
import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { mkdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DEFAULT_ICS55_DATA_VERSION, DEFAULT_ICS55_FAMILY_ID } from '@ecos-studio/shared'
import type {
  ManualPdkConfiguration,
  PdkBindRequest,
  PdkBinding,
  PdkImportRequest,
  PdkInstallationRecord,
  PdkInstallationSnapshot,
  PdkLocateRequest,
  PdkRequirement,
  PdkResolveBindingRequest,
  PdkWorkspaceValidationRequest,
} from '@ecos-studio/shared'
import {
  migrateLegacyPdkInventory,
  resumeLegacyPdkMigration,
  writeJsonAtomic,
  type PdkInventoryFile,
  type PdkInventoryBinding,
} from './pdkInventoryMigration'
import {
  canonicalPdkFamilyId,
  ics55DataVersion,
  isIcs55Family,
  isIcs55ReleaseCandidate,
} from './ics55Pdk'
import { assertForkRoot } from './forkSourcePdk'
import { assertManualPdkConfiguration } from './pdkManualConfiguration'
import { ResourceMetadataRestoreError } from './resourceInstallErrors'

export type PdkWorkspacePreviewRequest = Omit<
  PdkWorkspaceValidationRequest,
  'projectId'
> & { installationId?: string } & (
    | { projectMode: 'create'; projectId?: string }
    | { projectMode?: 'select'; projectId: string }
  )

export interface PdkInventoryServiceOptions {
  inventoryPath?: string
  legacyManifestPath?: string
  managedRoot?: string
  jsonWriter?: typeof writeJsonAtomic
  legacyCleaner?: () => Promise<void>
  verifyIcs55Root?: (root: string, refresh?: boolean) => Promise<ManualPdkConfiguration>
}

export interface ManagedPdkInstallationRequest extends PdkImportRequest {
  id: string
  registrySha256: string
  version: string
}

export function selectDefaultIcs55Pdk(installations: PdkInstallationSnapshot[]) {
  return installations
    .filter(
      (pdk) =>
        isIcs55Family(pdk.familyId) &&
        pdk.readiness === 'ready' &&
        pdk.supportsEccDefaults &&
        (!pdk.version || isIcs55ReleaseCandidate(pdk.version)),
    )
    .sort(
      (a, b) =>
        Number(b.ownership === 'managed') - Number(a.ownership === 'managed') ||
        comparePdkVersions(b.version, a.version),
    )[0]
}

function comparePdkVersions(a: string | null, b: string | null) {
  if (!a || !b) return Number(Boolean(a)) - Number(Boolean(b))
  try {
    return compareReleaseVersions(a, b)
  } catch {
    return a.localeCompare(b, 'en', { numeric: true })
  }
}

export class PdkInventoryService {
  private activeEcosupRoot?: string

  setActiveEcosupRoot(root?: string) {
    this.activeEcosupRoot = root
  }

  private operation: Promise<void> = Promise.resolve()
  private legacyCleanupComplete = false
  private readonly options: Required<
    Omit<PdkInventoryServiceOptions, 'legacyCleaner' | 'verifyIcs55Root'>
  > &
    Pick<PdkInventoryServiceOptions, 'legacyCleaner' | 'verifyIcs55Root'>

  constructor(options: PdkInventoryServiceOptions = {}) {
    const stateRoot = process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state')
    const dataRoot = process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share')
    const resourcesRoot = join(stateRoot, 'ecos-studio', 'resources')
    const inventoryPath =
      options.inventoryPath ?? join(resourcesRoot, 'pdk-inventory.json')
    this.options = {
      inventoryPath,
      legacyManifestPath:
        options.legacyManifestPath ?? join(dirname(inventoryPath), 'manifest.json'),
      managedRoot: options.managedRoot ?? join(dataRoot, 'ecos-studio', 'pdks'),
      jsonWriter: options.jsonWriter ?? writeJsonAtomic,
      legacyCleaner: options.legacyCleaner,
      verifyIcs55Root: options.verifyIcs55Root,
    }
  }

  async importInstallation(
    request: PdkImportRequest & Pick<PdkInstallationRecord, 'origin'>,
    forkRequirement?: PdkRequirement,
  ): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const root = await canonicalDirectory(request.root)
      const inventory = await this.readInventory()
      const existing = inventory.installations.find(
        (installation) => installation.root === root,
      )
      if (existing && forkRequirement) {
        if (
          existing.origin?.provider === 'ecosup' &&
          existing.root !== this.activeEcosupRoot
        )
          throw new Error('Cannot fork with an archived PDK Installation')
        return this.checkedForkInstallation(existing, forkRequirement)
      }
      if (existing) {
        if (request.origin && !isDeepStrictEqual(existing.origin, request.origin)) {
          existing.origin = request.origin
          await this.writeInventory(inventory)
        }
        return await this.snapshot(existing)
      }

      const familyId = canonicalPdkFamilyId(
        requiredText(request.familyId, 'PDK Family ID'),
      )
      const installation: PdkInstallationRecord = {
        ...(request.origin && { origin: request.origin }),
        id: localInstallationId(familyId, root),
        familyId,
        displayName: requiredText(request.displayName, 'PDK display name'),
        version: request.version?.trim() || null,
        root,
        ownership: 'imported',
        registrySha256: null,
      }
      const checked =
        forkRequirement &&
        (await this.checkedForkInstallation(installation, forkRequirement))
      inventory.installations.push(installation)
      await this.writeInventory(inventory)
      return checked ?? (await this.snapshot(installation))
    })
  }

  // Automatic imports must prove readiness before changing the user's inventory.
  private async checkedForkInstallation(
    installation: PdkInstallationRecord,
    requirement: PdkRequirement,
  ) {
    const snapshot = await this.snapshot(installation)
    if (
      snapshot.readiness !== 'ready' ||
      !installationSatisfiesRequirement(snapshot, requirement)
    )
      throw new Error(
        'Project PDK is not ready or does not match the requirement. ' +
          (snapshot.reason ?? describeRequirementMismatch(snapshot, requirement)),
      )
    if (requirement.manualConfig)
      await assertManualPdkConfiguration(installation.root, requirement.manualConfig)
    return snapshot
  }

  async registerManagedInstallation(
    request: ManagedPdkInstallationRequest,
    signal?: AbortSignal,
  ): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      throwIfAborted(signal)
      const root = await canonicalDirectory(request.root)
      throwIfAborted(signal)
      await mkdir(this.options.managedRoot, { recursive: true })
      const managedRoot = await realpath(resolve(this.options.managedRoot))
      throwIfAborted(signal)
      const relativePath = relative(managedRoot, root)
      if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
        throw new Error('Managed PDK Installation is outside the managed root')
      }
      const inventory = await this.readInventory()
      throwIfAborted(signal)
      const originalInventory = structuredClone(inventory)
      const familyId = canonicalPdkFamilyId(
        requiredText(request.familyId, 'PDK Family ID'),
      )
      let installation = inventory.installations.find(
        (candidate) => candidate.id === request.id || candidate.root === root,
      )
      if (installation) {
        installation.familyId = familyId
        installation.displayName = requiredText(request.displayName, 'PDK display name')
        installation.version = request.version.trim() || null
        installation.root = root
        installation.ownership = 'managed'
        installation.registrySha256 = requiredText(
          request.registrySha256,
          'PDK registry SHA256',
        ).toLowerCase()
      } else {
        installation = {
          id: requiredText(request.id, 'PDK Installation ID'),
          familyId,
          displayName: requiredText(request.displayName, 'PDK display name'),
          version: request.version.trim() || null,
          root,
          ownership: 'managed',
          registrySha256: requiredText(
            request.registrySha256,
            'PDK registry SHA256',
          ).toLowerCase(),
        }
        inventory.installations.push(installation)
      }
      throwIfAborted(signal)
      await this.writeInventory(inventory)
      try {
        throwIfAborted(signal)
        const result = await this.snapshot(installation, true)
        throwIfAborted(signal)
        return result
      } catch (error) {
        if (!signal?.aborted) throw error
        try {
          await this.writeInventory(originalInventory)
        } catch (rollbackError) {
          throw new ResourceMetadataRestoreError(
            [error, rollbackError],
            'PDK installation was cancelled but its inventory could not be restored',
          )
        }
        throw error
      }
    })
  }

  async listInstallations(): Promise<PdkInstallationSnapshot[]> {
    return await this.withLock(async () => {
      const inventory = await this.readInventory()
      return await Promise.all(
        inventory.installations.map((installation) => this.snapshot(installation)),
      )
    })
  }

  async listBindings(): Promise<PdkBinding[]> {
    return await this.withLock(async () => {
      const inventory = await this.readInventory()
      return inventory.bindings
        .filter((binding) => binding.installationId !== null)
        .map(publicBinding)
    })
  }

  async resolveBinding(
    request: PdkResolveBindingRequest,
    expectedRoot?: string,
  ): Promise<PdkBinding | null> {
    return await this.withLock(async () => {
      const requirement = canonicalRequirement(request.requirement)
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const resolution = await this.bindingResolution(
        inventory,
        projectId,
        projectRoot,
        requirement,
      )
      if (!resolution) return null
      if (expectedRoot) {
        const installation =
          resolution.action === 'bind'
            ? resolution.installation
            : inventory.installations.find(
                (item) => item.id === resolution.binding.installationId,
              )
        assertForkRoot(expectedRoot, installation?.root)
      }
      if (resolution.action === 'keep') return publicBinding(resolution.binding)
      if (resolution.action === 'sync') {
        // The Requirement drifted but the bound Installation still satisfies
        // it; sync the stored Requirement instead of failing validation later.
        resolution.binding.requirement = requirement
        await this.writeInventory(inventory)
        return publicBinding(resolution.binding)
      }
      inventory.bindings = inventory.bindings.filter(
        (candidate) => candidate !== resolution.replaces,
      )
      const binding: PdkInventoryBinding = {
        projectId,
        projectRoot,
        installationId: resolution.installation.id,
        requirement,
      }
      inventory.bindings.push(binding)
      await this.writeInventory(inventory)
      return publicBinding(binding)
    })
  }

  async bindInstallation(
    request: PdkBindRequest,
    options?: { preserveDifferentBinding?: boolean; expectedRoot?: string },
  ): Promise<PdkBinding> {
    return await this.withLock(async () => {
      const requirement = canonicalRequirement(request.requirement)
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const installation = await this.bindableInstallation(
        inventory,
        request.installationId,
        requirement,
      )
      assertForkRoot(options?.expectedRoot, installation.root)
      const matchesProject = (candidate: PdkInventoryBinding) =>
        candidate.projectId === projectId && candidate.projectRoot === projectRoot
      if (options?.preserveDifferentBinding) {
        const existing = inventory.bindings.find(matchesProject)
        if (existing?.installationId) {
          if (
            existing.installationId === installation.id &&
            isDeepStrictEqual(existing.requirement, requirement)
          ) {
            return publicBinding(existing)
          }
          throw new Error(
            'Project PDK Binding already points to another Installation or Requirement',
          )
        }
      }
      const binding: PdkInventoryBinding = {
        projectId,
        projectRoot,
        installationId: installation.id,
        requirement,
      }
      inventory.bindings = inventory.bindings.filter(
        (candidate) => !matchesProject(candidate),
      )
      inventory.bindings.push(binding)
      await this.writeInventory(inventory)
      return publicBinding(binding)
    })
  }

  async validateWorkspace(
    request: PdkWorkspaceValidationRequest,
  ): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const requirement = canonicalRequirement(request.requirement)
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const binding = inventory.bindings.find(
        (candidate) =>
          candidate.projectId === projectId && candidate.projectRoot === projectRoot,
      )
      if (!binding?.installationId) throw new Error('Project PDK Requirement is unbound')
      return await this.workspaceInstallation(
        inventory,
        binding.installationId,
        requirement,
      )
    })
  }

  /**
   * The Installation workspace creation would use: what `bindInstallation`
   * (with `installationId`) or `resolveBinding` would bind, checked as
   * `validateWorkspace` checks it, without writing the inventory. Throws the
   * error creation would stop with.
   */
  async previewWorkspaceInstallation(
    request: PdkWorkspacePreviewRequest,
  ): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const requirement = canonicalRequirement(request.requirement)
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId =
        request.projectMode === 'create' && !request.projectId?.trim()
          ? undefined
          : requiredText(request.projectId ?? '', 'Project ID')
      const inventory = await this.readInventory()
      const installationId = request.installationId?.trim()
      if (installationId) {
        await this.bindableInstallation(inventory, installationId, requirement)
        return await this.workspaceInstallation(inventory, installationId, requirement)
      }
      if (!projectId) {
        const installation = await this.uniqueEligibleInstallation(inventory, requirement)
        if (!installation) throw new Error('Project PDK Requirement is unbound')
        return await this.workspaceInstallation(inventory, installation.id, requirement)
      }
      const resolution = await this.bindingResolution(
        inventory,
        projectId,
        projectRoot,
        requirement,
      )
      if (!resolution) throw new Error('Project PDK Requirement is unbound')
      return await this.workspaceInstallation(
        inventory,
        resolution.action === 'bind'
          ? resolution.installation.id
          : requiredText(resolution.binding.installationId ?? '', 'PDK Installation ID'),
        requirement,
      )
    })
  }

  /**
   * How `resolveBinding` resolves a Requirement for a Project, without
   * writing: keep the Binding, keep it and sync its stored Requirement, bind
   * the one eligible Installation (replacing `replaces`), or nothing.
   */
  private async bindingResolution(
    inventory: PdkInventoryFile,
    projectId: string,
    projectRoot: string,
    requirement: PdkRequirement,
  ): Promise<
    | { action: 'keep'; binding: PdkInventoryBinding }
    | { action: 'sync'; binding: PdkInventoryBinding }
    | {
        action: 'bind'
        installation: PdkInstallationRecord
        replaces: PdkInventoryBinding | undefined
      }
    | null
  > {
    const existing = inventory.bindings.find(
      (binding) => binding.projectId === projectId && binding.projectRoot === projectRoot,
    )
    if (existing?.installationId) {
      if (isDeepStrictEqual(existing.requirement, requirement)) {
        return { action: 'keep', binding: existing }
      }
      const bound = inventory.installations.find(
        (candidate) => candidate.id === existing.installationId,
      )
      if (
        bound &&
        installationSatisfiesRequirement(await this.snapshot(bound), requirement)
      ) {
        return { action: 'sync', binding: existing }
      }
      // The bound Installation no longer satisfies the Requirement; fall
      // through and try to re-resolve a unique replacement. The stale
      // Binding is replaced only when exactly one match exists.
    } else if (existing && isDeepStrictEqual(existing.requirement, requirement)) {
      return null
    }

    const installation = await this.uniqueEligibleInstallation(inventory, requirement)
    return installation ? { action: 'bind', installation, replaces: existing } : null
  }

  private async uniqueEligibleInstallation(
    inventory: PdkInventoryFile,
    requirement: PdkRequirement,
  ): Promise<PdkInstallationRecord | null> {
    const matching: PdkInstallationRecord[] = []
    for (const installation of inventory.installations) {
      if (installation.familyId !== requirement.familyId) continue
      if (
        installation.origin?.provider === 'ecosup' &&
        installation.root !== this.activeEcosupRoot
      )
        continue
      const snapshot = await this.snapshot(installation)
      if (!installationSatisfiesRequirement(snapshot, requirement)) {
        continue
      }
      const { readiness } = snapshot
      if (readiness === 'ready' || readiness === 'unverified') {
        matching.push(installation)
      }
    }
    const active = matching.find((item) => item.root === this.activeEcosupRoot)
    return active ?? (matching.length === 1 ? matching[0]! : null)
  }

  /** The Installation `bindInstallation` binds, after its eligibility checks. */
  private async bindableInstallation(
    inventory: PdkInventoryFile,
    installationId: string,
    requirement: PdkRequirement,
  ): Promise<PdkInstallationRecord> {
    const installation = inventory.installations.find(
      (candidate) => candidate.id === installationId,
    )
    if (!installation) throw new Error('PDK Installation was not found')
    const snapshot = await this.snapshot(installation)
    if (!installationSatisfiesRequirement(snapshot, requirement)) {
      throw new Error(
        `PDK Installation does not satisfy the Project Requirement (${describeRequirementMismatch(snapshot, requirement)})`,
      )
    }
    const { readiness } = snapshot
    if (readiness !== 'ready' && readiness !== 'unverified') {
      throw new Error('PDK Installation is not eligible for Binding')
    }
    return installation
  }

  /** The bound Installation after the checks of `validateWorkspace`. */
  private async workspaceInstallation(
    inventory: PdkInventoryFile,
    installationId: string,
    requirement: PdkRequirement,
  ): Promise<PdkInstallationSnapshot> {
    const installation = inventory.installations.find(
      (candidate) => candidate.id === installationId,
    )
    if (!installation) throw new Error('Bound PDK Installation was not found')
    const snapshot = await this.snapshot(installation)
    if (!installationSatisfiesRequirement(snapshot, requirement)) {
      throw new Error(
        `Bound PDK Installation does not satisfy the Project Requirement (${describeRequirementMismatch(snapshot, requirement)})`,
      )
    }
    if (snapshot.readiness === 'missing' || snapshot.readiness === 'invalid') {
      throw new Error(snapshot.reason ?? 'Bound PDK Installation is not usable')
    }
    if (snapshot.readiness === 'unverified' && !requirement.manualConfig) {
      throw new Error('Manual PDK Configuration is required')
    }
    if (requirement.manualConfig) {
      await assertManualPdkConfiguration(installation.root, requirement.manualConfig)
    }
    return snapshot
  }

  async locateInstallation(request: PdkLocateRequest): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const inventory = await this.readInventory()
      const installation = inventory.installations.find(
        (candidate) => candidate.id === request.installationId,
      )
      if (!installation) throw new Error('PDK Installation was not found')
      if (installation.origin?.provider === 'ecosup')
        throw new Error('This PDK view is managed by ecosup')
      if ((await this.snapshot(installation)).readiness !== 'missing') {
        throw new Error('Only a Missing PDK Installation can be located')
      }
      const root = await canonicalDirectory(request.root)
      const existing = inventory.installations.find(
        (candidate) => candidate.id !== installation.id && candidate.root === root,
      )
      if (existing) {
        if (
          existing.familyId !== installation.familyId ||
          existing.version !== installation.version
        ) {
          throw new Error('Located PDK Installation does not match Family and version')
        }
        inventory.bindings = inventory.bindings.map((binding) =>
          binding.installationId === installation.id
            ? { ...binding, installationId: existing.id }
            : binding,
        )
        inventory.installations = inventory.installations.filter(
          (candidate) => candidate.id !== installation.id,
        )
        await this.writeInventory(inventory)
        return await this.snapshot(existing)
      }
      installation.root = root
      await this.writeInventory(inventory)
      return await this.snapshot(installation)
    })
  }

  async removeInstallation(
    installationId: string,
  ): Promise<{ unboundProjectIds: string[] }> {
    return await this.withLock(async () => {
      const inventory = await this.readInventory()
      const installation = inventory.installations.find(
        (candidate) => candidate.id === installationId,
      )
      if (!installation) throw new Error('PDK Installation was not found')
      if (installation.origin?.provider === 'ecosup')
        throw new Error('This PDK view is managed by ecosup')
      const removedBindings = inventory.bindings.filter(
        (binding) => binding.installationId === installation.id,
      )
      inventory.bindings = inventory.bindings.filter(
        (binding) => binding.installationId !== installation.id,
      )
      inventory.bindings.push(
        ...removedBindings.map(({ projectId, projectRoot, requirement }) => ({
          projectId,
          projectRoot,
          installationId: null,
          requirement: requirement ?? {
            familyId: installation.familyId,
            version: installation.version,
            manualConfig: null,
          },
        })),
      )
      inventory.installations = inventory.installations.filter(
        (candidate) => candidate.id !== installation.id,
      )

      let stagedManagedRoot: string | null = null
      if (installation.ownership === 'managed') {
        const managedRoot = resolve(this.options.managedRoot)
        const installationRoot = resolve(installation.root)
        const relativePath = relative(managedRoot, installationRoot)
        if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
          throw new Error('Managed PDK Installation is outside the managed root')
        }
        if (await stat(installationRoot).catch(() => null)) {
          stagedManagedRoot = join(managedRoot, `.remove-${randomUUID()}`)
          await rename(installationRoot, stagedManagedRoot)
        }
      }

      try {
        await this.writeInventory(inventory)
      } catch (error) {
        if (stagedManagedRoot) await rename(stagedManagedRoot, installation.root)
        throw error
      }
      if (stagedManagedRoot) {
        await rm(stagedManagedRoot, { force: true, recursive: true })
      }
      return {
        unboundProjectIds: [
          ...new Set(removedBindings.map((binding) => binding.projectId)),
        ],
      }
    })
  }

  async inspectIcs55Root(
    root: string,
    release?: string,
    refresh = false,
  ): Promise<
    Pick<
      PdkInstallationSnapshot,
      'readiness' | 'reason' | 'supportsEccDefaults' | 'defaultResources'
    > & { dataVersion: string | null }
  > {
    let dataVersion: string | null = null
    try {
      dataVersion = await ics55DataVersion(root)
      if (release && !isIcs55ReleaseCandidate(release)) {
        throw new Error(`Unsupported ICS55 release ${release}`)
      }
      if (dataVersion !== DEFAULT_ICS55_DATA_VERSION) {
        throw new Error(
          `Expected ${DEFAULT_ICS55_DATA_VERSION}, found PDK VERSION ${dataVersion || '(missing)'}`,
        )
      }
      if (!this.options.verifyIcs55Root)
        throw new Error('ECC PDK verification is unavailable')
      const defaultResources = await this.options.verifyIcs55Root(root, refresh)
      return {
        dataVersion,
        readiness: 'ready',
        reason: null,
        supportsEccDefaults: true,
        defaultResources,
      }
    } catch (error) {
      return {
        dataVersion,
        readiness: 'invalid',
        reason: error instanceof Error ? error.message : String(error),
        supportsEccDefaults: false,
      }
    }
  }

  private async snapshot(
    installation: PdkInstallationRecord,
    refresh = false,
  ): Promise<PdkInstallationSnapshot> {
    try {
      const rootStats = await stat(installation.root)
      if (!rootStats.isDirectory()) {
        return {
          ...installation,
          readiness: 'missing',
          reason: 'PDK root is unavailable',
          supportsEccDefaults: installation.familyId === DEFAULT_ICS55_FAMILY_ID,
        }
      }
      if (installation.familyId !== DEFAULT_ICS55_FAMILY_ID) {
        return {
          ...installation,
          readiness: 'unverified',
          reason: null,
          supportsEccDefaults: false,
        }
      }
      const { dataVersion, ...health } = await this.inspectIcs55Root(
        installation.root,
        installation.version ?? undefined,
        refresh,
      )
      return {
        ...installation,
        version: installation.version ?? dataVersion,
        ...health,
      }
    } catch {
      return {
        ...installation,
        readiness: 'missing',
        reason: 'PDK root is unavailable',
        supportsEccDefaults: installation.familyId === DEFAULT_ICS55_FAMILY_ID,
      }
    }
  }

  private async readInventory(): Promise<PdkInventoryFile> {
    try {
      const value = JSON.parse(
        await readFile(this.options.inventoryPath, 'utf8'),
      ) as Partial<PdkInventoryFile>
      if (
        value.schemaVersion !== 1 ||
        !Array.isArray(value.installations) ||
        !Array.isArray(value.bindings)
      ) {
        throw new Error('Invalid PDK Inventory')
      }
      if (!this.legacyCleanupComplete) {
        await resumeLegacyPdkMigration(this.options)
        this.legacyCleanupComplete = true
      }
      return canonicalizeFamilies(value as PdkInventoryFile)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const inventory = await migrateLegacyPdkInventory(this.options)
        this.legacyCleanupComplete = true
        return canonicalizeFamilies(inventory)
      }
      throw error
    }
  }

  private async writeInventory(inventory: PdkInventoryFile): Promise<void> {
    await this.options.jsonWriter(this.options.inventoryPath, inventory)
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operation
    let release!: () => void
    this.operation = new Promise<void>((resolvePromise) => {
      release = resolvePromise
    })
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
    }
  }
}

// Keep existing IDs and paths stable, including the references in project bindings.
function canonicalizeFamilies(inventory: PdkInventoryFile): PdkInventoryFile {
  for (const item of inventory.installations)
    item.familyId = canonicalPdkFamilyId(item.familyId)
  for (const { requirement } of inventory.bindings) {
    if (requirement) requirement.familyId = canonicalPdkFamilyId(requirement.familyId)
  }
  return inventory
}

async function canonicalDirectory(path: string): Promise<string> {
  const root = await realpath(resolve(requiredText(path, 'PDK root')))
  if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${path}`)
  return root
}

function requiredText(value: string, label: string): string {
  const text = value.trim()
  if (!text) throw new Error(`${label} is required`)
  return text
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw new DOMException('The operation was aborted.', 'AbortError')
}

async function normalizedProjectRoot(path: string): Promise<string> {
  const root = resolve(requiredText(path, 'Project root'))
  return await realpath(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return root
    throw error
  })
}

function publicBinding(binding: PdkInventoryBinding): PdkBinding {
  return {
    projectId: binding.projectId,
    projectRoot: binding.projectRoot,
    installationId: requiredText(binding.installationId ?? '', 'PDK Installation ID'),
  }
}

function canonicalRequirement(requirement: PdkRequirement): PdkRequirement {
  return {
    ...requirement,
    familyId: canonicalPdkFamilyId(requiredText(requirement.familyId, 'PDK Family ID')),
  }
}

function installationSatisfiesRequirement(
  installation: PdkInstallationRecord,
  requirement: PdkResolveBindingRequest['requirement'],
): boolean {
  return (
    installation.familyId === requirement.familyId &&
    (!requirement.version || installation.version === requirement.version)
  )
}

function describeRequirementMismatch(
  installation: PdkInstallationRecord,
  requirement: PdkResolveBindingRequest['requirement'],
): string {
  const installed = `${installation.familyId}@${installation.version ?? 'unknown'}`
  const required = `${requirement.familyId}@${requirement.version ?? 'any'}`
  return `installation: ${installed}, required: ${required}`
}

function localInstallationId(familyId: string, root: string): string {
  const digest = createHash('sha256').update(root).digest('hex').slice(0, 12)
  return `pdk:${requiredText(familyId, 'PDK Family ID')}:local:${digest}`
}
