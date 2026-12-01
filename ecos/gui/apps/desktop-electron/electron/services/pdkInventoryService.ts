import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { mkdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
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
import { assertManualPdkConfiguration } from './pdkManualConfiguration'
import { ResourceMetadataRestoreError } from './resourceInstallErrors'
import { EccCliCommandError } from './eccCli/cliProcess'

const PDK_VERIFICATION_TTL_MS = 5_000
type PdkVerification = Pick<
  PdkInstallationSnapshot,
  'readiness' | 'reason' | 'supportsEccDefaults' | 'defaultResources'
>

export interface PdkInventoryServiceOptions {
  inventoryPath?: string
  legacyManifestPath?: string
  managedRoot?: string
  jsonWriter?: typeof writeJsonAtomic
  legacyCleaner?: () => Promise<void>
  verifyDefaults?: (installation: PdkInstallationRecord) => Promise<void>
  verifyIcs55Root?: (root: string) => Promise<ManualPdkConfiguration>
}

export interface ManagedPdkInstallationRequest extends PdkImportRequest {
  id: string
  registrySha256: string
  version: string
}

export class PdkInventoryService {
  private readonly verification = new Map<
    string,
    {
      key: string
      expiresAt: number
      result: Promise<PdkVerification & { dataVersion?: string | null }>
    }
  >()
  private operation: Promise<void> = Promise.resolve()
  private legacyCleanupComplete = false
  private readonly options: Required<
    Omit<
      PdkInventoryServiceOptions,
      'legacyCleaner' | 'verifyDefaults' | 'verifyIcs55Root'
    >
  > &
    Pick<
      PdkInventoryServiceOptions,
      'legacyCleaner' | 'verifyDefaults' | 'verifyIcs55Root'
    >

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
      verifyDefaults: options.verifyDefaults,
      verifyIcs55Root: options.verifyIcs55Root,
    }
  }

  async importInstallation(request: PdkImportRequest): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const root = await canonicalDirectory(request.root)
      const inventory = await this.readInventory()
      const existing = inventory.installations.find(
        (installation) => installation.root === root,
      )
      if (existing) return await this.snapshot(existing)

      const installation: PdkInstallationRecord = {
        id: localInstallationId(request.familyId, root),
        familyId: requiredText(request.familyId, 'PDK Family ID'),
        displayName: requiredText(request.displayName, 'PDK display name'),
        version: request.version?.trim() || null,
        root,
        ownership: 'imported',
        registrySha256: null,
      }
      inventory.installations.push(installation)
      await this.writeInventory(inventory)
      return await this.snapshot(installation)
    })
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
      let installation = inventory.installations.find(
        (candidate) => candidate.id === request.id || candidate.root === root,
      )
      if (installation) {
        installation.familyId = requiredText(request.familyId, 'PDK Family ID')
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
          familyId: requiredText(request.familyId, 'PDK Family ID'),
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
        const result = await this.snapshot(installation)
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

  async resolveBinding(request: PdkResolveBindingRequest): Promise<PdkBinding | null> {
    return await this.withLock(async () => {
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const resolution = await this.bindingResolution(
        inventory,
        projectId,
        projectRoot,
        request.requirement,
      )
      if (!resolution) return null
      if (resolution.action === 'keep') return publicBinding(resolution.binding)
      if (resolution.action === 'sync') {
        // The Requirement drifted but the bound Installation still satisfies
        // it; sync the stored Requirement instead of failing validation later.
        resolution.binding.requirement = request.requirement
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
        requirement: request.requirement,
      }
      inventory.bindings.push(binding)
      await this.writeInventory(inventory)
      return publicBinding(binding)
    })
  }

  async bindInstallation(request: PdkBindRequest): Promise<PdkBinding> {
    return await this.withLock(async () => {
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const installation = await this.bindableInstallation(
        inventory,
        request.installationId,
        request.requirement,
      )
      const binding: PdkInventoryBinding = {
        projectId,
        projectRoot,
        installationId: installation.id,
        requirement: request.requirement,
      }
      inventory.bindings = inventory.bindings.filter(
        (candidate) =>
          candidate.projectId !== projectId || candidate.projectRoot !== projectRoot,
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
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const inventory = await this.readInventory()
      const binding = inventory.bindings.find(
        (candidate) =>
          candidate.projectId === request.projectId.trim() &&
          candidate.projectRoot === projectRoot,
      )
      if (!binding?.installationId) throw new Error('Project PDK Requirement is unbound')
      return await this.workspaceInstallation(
        inventory,
        binding.installationId,
        request.requirement,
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
    request: PdkWorkspaceValidationRequest & {
      installationId?: string
      newProject?: boolean
    },
  ): Promise<PdkInstallationSnapshot> {
    return await this.withLock(async () => {
      const projectRoot = await normalizedProjectRoot(request.projectRoot)
      const projectId = request.newProject
        ? null
        : requiredText(request.projectId, 'Project ID')
      const inventory = await this.readInventory()
      const installationId = request.installationId?.trim()
      if (installationId) {
        await this.bindableInstallation(inventory, installationId, request.requirement)
        return await this.workspaceInstallation(
          inventory,
          installationId,
          request.requirement,
        )
      }
      const resolution = await this.bindingResolution(
        inventory,
        projectId,
        projectRoot,
        request.requirement,
      )
      if (!resolution) throw new Error('Project PDK Requirement is unbound')
      return await this.workspaceInstallation(
        inventory,
        resolution.action === 'bind'
          ? resolution.installation.id
          : requiredText(resolution.binding.installationId ?? '', 'PDK Installation ID'),
        request.requirement,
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
    projectId: string | null,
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

    const matching: PdkInstallationRecord[] = []
    for (const installation of inventory.installations) {
      if (installation.familyId !== requirement.familyId) continue
      const snapshot = await this.snapshot(installation)
      if (!installationSatisfiesRequirement(snapshot, requirement)) {
        continue
      }
      const { readiness } = snapshot
      if (
        readiness !== 'missing' &&
        (readiness !== 'invalid' || requirement.manualConfig)
      ) {
        matching.push(installation)
      }
    }
    if (matching.length !== 1) return null
    return { action: 'bind', installation: matching[0]!, replaces: existing }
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
    if (
      readiness === 'missing' ||
      (readiness === 'invalid' && !requirement.manualConfig)
    ) {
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
    if (
      snapshot.readiness === 'missing' ||
      (snapshot.readiness === 'invalid' && !requirement.manualConfig)
    ) {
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
  ): Promise<
    Pick<
      PdkInstallationSnapshot,
      'readiness' | 'reason' | 'supportsEccDefaults' | 'defaultResources'
    > & { dataVersion: string | null }
  > {
    const marker = (
      await readFile(join(root, 'VERSION'), 'utf8').catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
      })
    ).trim()
    try {
      const major = release?.match(/^([12])\./)?.[1]
      if (major && (marker || 'ics55-v1') !== `ics55-v${major}`) {
        throw new Error(
          `PDK VERSION ${marker || '(missing)'} does not match registry version ${release}`,
        )
      }
      if (!this.options.verifyIcs55Root)
        throw new Error('ECC PDK verification is unavailable')
      const defaultResources = await this.options.verifyIcs55Root(root)
      return {
        dataVersion: marker || null,
        readiness: 'ready',
        reason: null,
        supportsEccDefaults: true,
        defaultResources,
      }
    } catch (error) {
      return {
        dataVersion: marker || null,
        readiness: 'invalid',
        reason: error instanceof Error ? error.message : String(error),
        supportsEccDefaults: false,
      }
    }
  }

  private async snapshot(
    installation: PdkInstallationRecord,
  ): Promise<PdkInstallationSnapshot> {
    const rootStats = await stat(installation.root).catch(() => null)
    if (!rootStats?.isDirectory()) {
      this.verification.delete(installation.id)
      return {
        ...installation,
        readiness: 'missing',
        reason: 'PDK root is unavailable',
        supportsEccDefaults: false,
      }
    }
    const key = JSON.stringify([
      installation.familyId,
      installation.root,
      installation.version,
      installation.registrySha256,
      rootStats.ino,
      rootStats.mtimeMs,
    ])
    let cached = this.verification.get(installation.id)
    if (cached?.key !== key || cached.expiresAt <= Date.now()) {
      const pending = {
        key,
        expiresAt: Infinity,
        result: this.verify(installation),
      }
      cached = pending
      this.verification.set(installation.id, pending)
      void pending.result.then(({ readiness }) => {
        if (this.verification.get(installation.id) !== pending) return
        if (readiness === 'unverified') this.verification.delete(installation.id)
        else pending.expiresAt = Date.now() + PDK_VERIFICATION_TTL_MS
      })
    }
    const { dataVersion, ...health } = await cached.result
    return {
      ...installation,
      version: installation.version ?? dataVersion ?? null,
      ...health,
    }
  }

  private async verify(
    installation: PdkInstallationRecord,
  ): Promise<PdkVerification & { dataVersion?: string | null }> {
    try {
      if (installation.familyId === 'ics55' && this.options.verifyIcs55Root) {
        return await this.inspectIcs55Root(
          installation.root,
          installation.ownership === 'managed'
            ? (installation.version ?? undefined)
            : undefined,
        )
      }
      if (!this.options.verifyDefaults)
        throw new Error('ECC PDK verification is unavailable')
      await this.options.verifyDefaults(installation)
      return {
        readiness: 'ready',
        reason: null,
        supportsEccDefaults: true,
      }
    } catch (error) {
      return {
        readiness: error instanceof EccCliCommandError ? 'invalid' : 'unverified',
        reason: error instanceof Error ? error.message : String(error),
        supportsEccDefaults: false,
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
      return value as PdkInventoryFile
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const inventory = await migrateLegacyPdkInventory(this.options)
        this.legacyCleanupComplete = true
        return inventory
      }
      throw error
    }
  }

  private async writeInventory(inventory: PdkInventoryFile): Promise<void> {
    const ids = new Set(inventory.installations.map(({ id }) => id))
    for (const id of this.verification.keys()) {
      if (!ids.has(id)) this.verification.delete(id)
    }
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

function installationSatisfiesRequirement(
  installation: PdkInstallationRecord,
  requirement: PdkResolveBindingRequest['requirement'],
): boolean {
  return (
    installation.familyId === requiredText(requirement.familyId, 'PDK Family ID') &&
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
