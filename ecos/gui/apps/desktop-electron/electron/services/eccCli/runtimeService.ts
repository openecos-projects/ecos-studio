import {
  applyForkEmir,
  includesEmir,
  withoutLegacyEmir,
  workspaceEmirSettings,
} from './workspaceEmir'
import { checkCapabilities } from '../cliSelfCheck'
import { isDeepStrictEqual } from 'node:util'
import { writeLegacyEccDbConfig } from './legacyEccDbConfig'
import {
  publishRouteSnapshot,
  type RouteSnapshotRequest,
  readEditHistory,
  runLayoutEdit,
  verificationReceipt,
} from './layoutEdits'
import { RunTelemetryTail } from './runTelemetry'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import {
  lstat,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path'
import { MPC66_V1_INTERFACE } from '@ecos-studio/shared'
import { findEccdbSnapshot } from '../eccdbSnapshotReader'
import type {
  EccLayoutEditApplyRequest,
  EccLayoutEditApplyResult,
  EccLayoutEditVerifyRequest,
  EccLayoutEditVerifyResult,
  EccLayoutEditResetRequest,
  EccLayoutEditResetResult,
  EccBackgroundOperationLogResult,
  EccBackgroundOperationProjection,
  EccEngineeringSnapshot,
  EccCandidateCapabilitiesRequest,
  EccCandidateRerunRequest,
  EccCandidateResumeRequest,
  EccProjectManifest,
  EccRuntimeEvent,
  EccRuntimeOperation,
  EccRuntimeOperationRequest,
  EccRuntimeStartFlowRequest,
  EccRuntimeStartStepRequest,
  EccWorkspaceCloseResult,
  EccWorkspaceConfigurationUpdateRequest,
  EccWorkspaceCreateRequest,
  EccWorkspaceCreateResult,
  EccWorkspaceDeriveRequest,
  EccWorkspaceDeriveResult,
  EccWorkspaceDefViewRequest,
  EccWorkspaceDefViewResult,
  EccWorkspaceExportSignoffRequest,
  EccWorkspaceExportSignoffResult,
  EccWorkspaceHandleRequest,
  EccWorkspaceInfoRequest,
  EccWorkspaceInfoResult,
  EccWorkspaceOpenRequest,
  EccWorkspaceParameterRecord,
  EccWorkspaceOpenResult,
  EccWorkspaceRefreshConfigRequest,
  EccWorkspaceRefreshConfigResult,
  EccWorkspaceResetFlowResult,
  EccWorkspaceRuntimeSnapshot,
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
  EccWorkspaceStepConfigurationReadRequest,
  EccWorkspaceStepConfigurationReadResult,
  EccWorkspaceStepConfigurationUpdateRequest,
  EccWorkspaceStepOutputsResult,
  EccWorkspaceUpdateRequest,
  EccWorkspaceUpdateResult,
  ProjectManifest,
  ProjectManifestMutation,
  ProjectRuntimeProcessEntry,
} from '@ecos-studio/shared'
import {
  assertWorkspaceCreateMaxFanout,
  eccCliFlowStepId,
  eccFlowStepKey,
} from '@ecos-studio/shared'
import type { ProjectInitializer } from '../projectManifestService'
import { electronLogger } from '../logger'
import { isPathWithinRoot } from '../pathScope'
import { normalizeWorkspacePath } from '../workspacePath'
import { readPersistedEngineeringSnapshot } from './engineeringSnapshotReader'
import {
  findLegacyWorkspaceReference,
  hasLegacyRunsLayout,
  projectNeedsCliMigration,
  readLegacyProjectManifest,
} from './legacyMigration'
import {
  assertEccCliPlatformSupported,
  processNotFound,
  EccCliCommandError,
  EccCliProcess,
  type EccCliProcessOptions,
} from './cliProcess'
import {
  createdProjectRoot,
  projectRootBeforeInit,
  removeCreatedProjectRoot,
  type CreatedProjectRoot,
} from './createdProjectRoot'
import {
  initializeScaffoldedProject,
  readScaffoldedTiming,
  scaffoldedProjectInputs,
} from './scaffoldedProjectInit'
import { parseEccLineRecords, parseJsonLiteral } from './lineRecords'
import { flowBlockOutcome, readRunFailure, terminalState } from './operationOutcome'
import { stepSubprocessArgs } from './workspaceExecution'
import {
  discoverProject,
  readProjectManifest,
  readWorkspaceCreateCommandIds,
  readWorkspaceFlow,
  workspaceDirectoryForId,
  workspaceEntryForDirectory,
  type PersistedFlow,
} from './persistedState'
import { rehearseWorkspaceCreate } from './workspaceCreateRehearsal'
import { forkWorkspace } from './workspaceFork'
import {
  inspectExistingProjectTiming,
  PROJECT_TIMING_TEMPLATE,
  type ExistingProjectTiming,
} from './workspaceCreateTiming'
import {
  watchWorkspaceOperationFiles,
  type WorkspaceOperationFileWatcher,
} from './workspaceFileWatcher'
import {
  hasWorkspaceConfigurationTransaction,
  withWorkspaceConfigurationReadLock,
  WorkspaceParameterAccess,
} from './workspaceReadLock'

export { assertEccCliPlatformSupported } from './cliProcess'

const HANDSHAKE_TIMEOUT_MS = 30_000
const WATCH_DEBOUNCE_MS = 75
const PROCESS_POLL_MS = 5_000

interface WorkspaceSession {
  directory: string
  handle: string
  projectId: string
  projectRoot: string
  workspaceId: string
  workspaceRevision: number
}

interface TrackedOperation {
  settledSteps: Map<string, string>
  telemetry?: RunTelemetryTail
  operation: EccRuntimeOperation
  projectRoot: string
  registrationPending: boolean
  session: WorkspaceSession
  requestedCancel: boolean
  poller: ReturnType<typeof setInterval> | null
  refreshSequence: number
  watcher: WorkspaceOperationFileWatcher | null
  waiters: Array<(operation: EccRuntimeOperation) => void>
}

export interface EccCliRuntimeServiceOptions extends EccCliProcessOptions {
  runtimeId?: string | (() => string)
  withWorkspaceReadLock?: typeof withWorkspaceConfigurationReadLock
  readLockTimeoutSeconds?: number
}

interface WorkspaceStepConfigurationRecovery {
  needsRecovery: true
  canonicalStep: string
  workspaceId: string
}

export class EccCliRuntimeService {
  private readonly cli: EccCliProcess
  private readonly sessions = new Map<string, WorkspaceSession>()
  private readonly parameterAccess = new WorkspaceParameterAccess()
  private readonly handleByDirectory = new Map<string, string>()
  private readonly knownProjectRoots = new Set<string>()
  /**
   * Project root -> `rtl import` argv that copied RTL during a creation whose
   * later step failed. Retrying the same import replaces those copies.
   */
  private readonly rtlImportRetries = new Map<string, string>()
  private createChecks: Promise<unknown> = Promise.resolve()
  private readonly projectMigrations = new Map<string, Promise<void>>()
  private readonly projectReconciles = new Map<string, Promise<void>>()
  private readonly legacyReadOnlyRoots = new Set<string>()
  private readonly operations = new Map<string, TrackedOperation>()
  private readonly defViewsInFlight = new Set<string>()
  private readonly forksInFlight = new Set<string>()
  private readonly outcomes: EccRuntimeOperation[] = []
  private readonly eventListeners = new Set<(event: EccRuntimeEvent) => void>()
  private readonly projectionListeners = new Set<(generation: number) => void>()
  private readonly releasedListeners = new Set<(workspaceHandle: string) => void>()
  private catalog: Record<string, unknown> | null = null
  private catalogRequest?: Promise<Record<string, unknown>>
  private readonly opening = new Map<string, Promise<EccWorkspaceOpenResult>>()
  private contractCheck: Promise<void> | null = null
  private contractRuntimeId = 'ecc-cli-contract-1'
  private supportsWorkspaceExecution = false
  private generation = 0

  constructor(private readonly options: EccCliRuntimeServiceOptions) {
    this.cli = new EccCliProcess(options)
  }

  /** Compatibility bridge for the project doctor IPC surface. The operation
   * itself is still executed by the ECC CLI; no runtime RPC is involved. */
  async callRuntime<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (method !== 'project.doctor.check' && method !== 'project.doctor.repair') {
      throw new Error(`Unsupported ECC CLI runtime method: ${method}`)
    }
    await this.ensureContract()
    const projectDir =
      isRecord(params) && typeof params.projectDir === 'string' ? params.projectDir : ''
    if (!projectDir) throw new Error('Project doctor requires a project directory.')
    const args = ['project', 'doctor', '--project', resolve(projectDir), '--plain']
    if (method === 'project.doctor.repair') args.push('--fix')
    let output = ''
    try {
      output = (await this.cli.run(args, { cwd: resolve(projectDir) })).stdout
    } catch (error) {
      if (!(error instanceof EccCliCommandError)) throw error
      output = error.stdout || error.stderr
    }
    return projectDoctorResult(output) as T
  }

  onEvent(listener: (event: EccRuntimeEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onOperationProjectionInvalidated(listener: (generation: number) => void): () => void {
    this.projectionListeners.add(listener)
    return () => this.projectionListeners.delete(listener)
  }

  onWorkspaceReleased(listener: (workspaceHandle: string) => void): () => void {
    this.releasedListeners.add(listener)
    return () => this.releasedListeners.delete(listener)
  }

  async readProjectManifest(projectRoot: string): Promise<ProjectManifest> {
    const root = await realpath(projectRoot)
    try {
      const manifest = await readProjectManifest(root)
      this.knownProjectRoots.add(root)
      return manifest
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // Only projects without an index need the existing one-time migration.
      return await this.loadProjectManifest(root)
    }
  }

  async loadProjectManifest(
    projectRoot: string,
    forceLegacyRunsMigration = false,
  ): Promise<ProjectManifest> {
    await this.ensureContract()
    const root = await realpath(projectRoot)
    this.knownProjectRoots.add(root)
    try {
      await this.migrateLegacyProjectIfNeeded(root, forceLegacyRunsMigration)
    } catch (error) {
      const fallback = await readLegacyProjectManifest(
        root,
        error instanceof Error ? error.message : String(error),
      )
      if (fallback) {
        this.legacyReadOnlyRoots.add(root)
        return fallback
      }
      throw error
    }
    this.legacyReadOnlyRoots.delete(root)
    await this.reconcileProject(root, '--no-wait')
    return await readProjectManifest(root)
  }

  private async reconcileProject(projectRoot: string, mode: '--no-wait' | '--plain') {
    if (mode === '--no-wait') {
      const existing = this.projectReconciles.get(projectRoot)
      if (existing) return await existing
      const registering = [...this.operations.values()].some(
        (tracked) => tracked.projectRoot === projectRoot && tracked.registrationPending,
      )
      if (registering) return
    }
    const reconcile = this.cli
      .run(['project', 'reconcile', '--project', projectRoot, mode], {
        cwd: projectRoot,
      })
      .then(() => undefined)
      .catch((error) => {
        // ECC uses exit code 20 for a non-fatal reconciliation finding. The
        // manifest remains readable and the next explicit operation can retry.
        if (!(error instanceof EccCliCommandError) || error.exitCode !== 20) throw error
      })
    if (mode !== '--no-wait') {
      await reconcile
      return
    }
    const tracked = reconcile.finally(() => {
      if (this.projectReconciles.get(projectRoot) === tracked) {
        this.projectReconciles.delete(projectRoot)
      }
    })
    this.projectReconciles.set(projectRoot, tracked)
    await tracked
  }

  private async migrateLegacyProjectIfNeeded(
    projectRoot: string,
    forceLegacyRunsMigration = false,
  ): Promise<void> {
    if (!forceLegacyRunsMigration && !(await projectNeedsCliMigration(projectRoot)))
      return
    const existing = this.projectMigrations.get(projectRoot)
    if (existing) return await existing

    const migration = this.cli
      .run(['migrate', '--project', projectRoot, '--yes', '--plain'], {
        cwd: projectRoot,
      })
      .then(() => undefined)
      .finally(() => {
        this.projectMigrations.delete(projectRoot)
      })
    this.projectMigrations.set(projectRoot, migration)
    await migration
  }

  async discoverProject(directory: string) {
    let target = resolve(directory)
    try {
      target = await realpath(directory)
    } catch {
      // A legacy workspace is moved by migration, so its requested path may
      // disappear before discovery is retried.
    }
    const discovered = await discoverProject(target, [...this.knownProjectRoots])
    if (discovered) this.knownProjectRoots.add(discovered.projectRoot)
    if (discovered) return discovered

    const legacyWorkspace = await findLegacyWorkspaceReference(target)
    const legacyRoot =
      legacyWorkspace?.projectRoot ??
      ((await hasLegacyRunsLayout(target)) ? target : null)
    if (!legacyRoot) return null
    const manifest = await this.loadProjectManifest(legacyRoot, true)
    this.knownProjectRoots.add(legacyRoot)
    return { projectId: manifest.project_id, projectRoot: legacyRoot }
  }

  async readWorkspaceBindingRequirement(
    directory: string,
  ): Promise<Record<string, unknown>> {
    const snapshot = await readPersistedEngineeringSnapshot(directory)
    const spec = isRecord(snapshot.workspaceSpec?.pdk) ? snapshot.workspaceSpec.pdk : {}
    const binding = snapshot.workspaceBindings?.pdk
    // Some workspace snapshots store the version only in the binding.
    return isRecord(binding) ? { ...spec, bindingVersion: binding.version } : spec
  }

  async readWorkspaceConfiguration(directory: string) {
    const snapshot = await readPersistedEngineeringSnapshot(directory)
    return {
      parameters: snapshot.parameters,
      workspaceBindings: snapshot.workspaceBindings ?? {},
      workspaceSpec: snapshot.workspaceSpec ?? {},
    }
  }

  async applyProjectSettings(
    projectRoot: string,
    sets: readonly string[],
    unsets: readonly string[],
  ): Promise<void> {
    await this.ensureContract()
    const root = await realpath(projectRoot)
    this.assertProjectWritable(root)
    await this.cli.run(
      [
        'project',
        'apply',
        '--project',
        root,
        ...sets.flatMap((value) => ['--set', value]),
        ...unsets.flatMap((value) => ['--unset', value]),
      ],
      { cwd: root },
    )
  }

  async mutateProjectManifest(
    projectRoot: string,
    mutation: ProjectManifestMutation | Record<string, unknown>,
    initialize?: ProjectInitializer,
  ): Promise<EccProjectManifest> {
    await this.ensureContract()
    const root = resolve(projectRoot)
    this.assertProjectWritable(root)
    const requested = mutation as Record<string, unknown>
    const type = requireString(requested.type)
    if (type === 'create') {
      const init = async () => {
        await this.cli.run(projectManifestCreateArgs(root, requested))
      }
      if (initialize) await initialize(init)
      else await init()
      const rtlImport = rtlImportArgs(root, rtlImportSelection(requested.rtlImport))
      if (rtlImport) await this.cli.run(rtlImport, { cwd: root })
    } else {
      const manifest = await readProjectManifest(root)
      if (type === 'register-workspace') {
        const input = requireRecord(requested.input)
        const path = requireString(input.workspacePath)
        const existing = workspaceEntryForDirectory(manifest, path)
        if (!existing) {
          await this.cli.run([
            'workspace',
            'import',
            basename(path),
            '--path',
            await realpath(path),
            '--project',
            root,
            '--no-wait',
          ])
        }
      } else if (type === 'import-workspace') {
        const input = requireRecord(requested.input)
        const path = requireString(input.workspacePath)
        await this.cli.run([
          'workspace',
          'import',
          optionalString(input.workspaceId) ?? basename(path),
          '--path',
          await realpath(path),
          '--project',
          root,
          '--no-wait',
        ])
      } else if (type === 'archive-workspace' || type === 'delete-workspace') {
        const workspaceId = requireString(requested.workspaceId)
        const snapshot = await readPersistedEngineeringSnapshot(
          workspaceDirectoryForId(manifest, workspaceId),
          workspaceId,
        )
        const args = [
          'workspace',
          type === 'archive-workspace' ? 'archive' : 'delete',
          workspaceId,
          '--project',
          root,
          '--expected-revision',
          String(snapshot.workspaceRevision),
          '--command-id',
          randomUUID(),
          '--no-wait',
        ]
        if (type === 'delete-workspace' && requested.deleteDirectory === true) {
          args.push('--delete-directory')
        }
        await this.cli.run(args)
      } else if (type === 'select-qor-baseline') {
        await this.cli.run([
          'project',
          'baseline',
          requireString(requested.workspaceId),
          '--project',
          root,
          ...(optionalString(requested.reason)
            ? ['--reason', String(requested.reason)]
            : []),
        ])
      } else if (type !== 'record-replacement-backup') {
        throw new Error(`Unsupported Project mutation: ${type}`)
      }
    }
    this.knownProjectRoots.add(await realpath(root))
    return (await readProjectManifest(root)) as EccProjectManifest
  }

  async describeWorkspaceSpec(): Promise<Record<string, unknown>> {
    await this.ensureContract()
    if (this.catalog) return this.catalog
    this.catalogRequest ??= this.loadCatalog().finally(() => {
      this.catalogRequest = undefined
    })
    return this.catalogRequest
  }

  private async loadCatalog(): Promise<Record<string, unknown>> {
    const [parameters, flows] = await Promise.all([
      this.cli.run(['param', 'list', '--all', '--plain']),
      this.cli.run(['flow', 'list', '--plain']),
    ])
    this.catalog = {
      ...buildCatalog(parameters.stdout, flows.stdout),
      workspaceExecutionConfig: this.supportsWorkspaceExecution,
    }
    return this.catalog
  }

  /**
   * Preview creation with ECC or rehearse in scratch for a new project or older runtime.
   */
  async validateWorkspaceCreate(
    request: EccWorkspaceCreateValidationRequest,
  ): Promise<EccWorkspaceCreateValidationResult> {
    assertWorkspaceCreateMaxFanout(request.workspaceSpec.parameters)
    if (!request.projectRoot?.trim()) {
      throw new Error('Workspace creation requires an existing Project root.')
    }
    try {
      await this.ensureContract()
    } catch (error) {
      return unavailableCreateCheck(error)
    }
    // The copy holds the target at the same place below the Project root.
    const targetPath = relative(
      resolve(request.projectRoot),
      resolve(request.targetDirectory),
    )
    if (
      !targetPath ||
      !isPathWithinRoot(resolve(request.targetDirectory), resolve(request.projectRoot))
    ) {
      return unavailableCreateCheck(
        new Error('The Workspace target is not inside the Project root.'),
      )
    }
    const newProject = request.projectMode === 'create'
    const createRequest = { ...request, commandId: randomUUID() }
    let projectRoot: string
    let retriesRtlImport: boolean
    let hasScaffold = false
    let scaffoldTiming: string | undefined
    try {
      projectRoot = newProject
        ? resolve(request.projectRoot)
        : await this.initializedProjectRoot(request.projectRoot)
      retriesRtlImport =
        !newProject &&
        Boolean(this.retryableRtlImport(createRequest, projectRoot)?.includes('--force'))
      const scaffold = newProject ? await scaffoldedProjectInputs(projectRoot) : null
      hasScaffold = Boolean(scaffold)
      if (scaffold) {
        scaffoldTiming = await readScaffoldedTiming(
          projectRoot,
          scaffold.sdcPath,
          inputRolePaths(request).get('sdc')?.[0],
        )
      }
    } catch (error) {
      // The Project is missing, uninitialized, or read-only, or the request
      // cannot become Create's commands; Create would stop here too.
      return unavailableCreateCheck(error)
    }
    const check = this.createChecks.then(() =>
      rehearseWorkspaceCreate(this.cli, {
        forkSourceId: request.deriveFrom?.workspaceId,
        newProject,
        hasScaffold,
        projectRoot,
        targetDirectory: resolve(request.targetDirectory),
        targetPath,
        commands: async (scratchRoot) => {
          const scratchRequest = {
            ...createRequest,
            projectRoot: scratchRoot,
            targetDirectory: join(scratchRoot, targetPath),
          }
          if (scratchRequest.deriveFrom) {
            return [
              [
                'workspace',
                'fork',
                scratchRequest.deriveFrom.workspaceId,
                basename(scratchRequest.targetDirectory),
                '--project',
                scratchRoot,
                ...workspaceFlowArgs(scratchRequest.workspaceSpec),
              ],
            ]
          }
          const init = projectInitArgs(scratchRequest, scratchRoot)
          const rtlImport = workspaceCreateRtlImport(scratchRequest, scratchRoot)
          const options = await workspaceCreateOptions(scratchRequest, scratchRoot)
          if (scaffoldTiming !== undefined) {
            options.timingInput = join(dirname(scratchRoot), 'scaffold-timing.toml')
            await writeFile(options.timingInput, scaffoldTiming, { flag: 'wx' })
          }
          return [
            ...(init ? [init] : []),
            ...(rtlImport
              ? [retriesRtlImport ? [...rtlImport, '--force'] : rtlImport]
              : []),
            ...workspaceCreateCommands(scratchRequest, scratchRoot, options),
          ]
        },
      }),
    )
    // Serialize previews so legacy scratch rehearsals cannot pile up.
    this.createChecks = check.catch(() => undefined)
    return await check
  }

  async createWorkspace(
    request: EccWorkspaceCreateRequest,
  ): Promise<EccWorkspaceCreateResult> {
    await this.ensureContract()
    this.validateWorkspaceExecution(request.workspaceSpec)
    if (!request.projectRoot?.trim()) {
      throw new Error('Workspace creation requires an existing Project root.')
    }
    const requestedProjectRoot = resolve(request.projectRoot)
    const initArgs = projectInitArgs(request, requestedProjectRoot)
    const beforeInit = initArgs ? await projectRootBeforeInit(requestedProjectRoot) : null
    const scaffold =
      initArgs && !beforeInit ? await scaffoldedProjectInputs(requestedProjectRoot) : null
    const scaffoldTiming = scaffold
      ? await readScaffoldedTiming(
          requestedProjectRoot,
          scaffold.sdcPath,
          inputRolePaths(request).get('sdc')?.[0],
        )
      : undefined
    const rollbackScaffoldInit =
      scaffold && initArgs
        ? await initializeScaffoldedProject(
            requestedProjectRoot,
            (directory) => this.cli.run(projectInitArgs(request, directory)!),
            scaffoldTiming,
          )
        : null
    if (initArgs && !rollbackScaffoldInit) await this.cli.run(initArgs)
    // Everything after `ecc init` runs under the cleanup below.
    let created: CreatedProjectRoot | null = null
    let projectRoot = requestedProjectRoot
    let running: string[] | null = null
    let imported = false
    try {
      if (beforeInit) {
        created = await createdProjectRoot(
          beforeInit,
          await realpath(requestedProjectRoot),
        )
      }
      projectRoot = await this.initializedProjectRoot(requestedProjectRoot)
      const inputs = inputRolePaths(request)
      const rtl = inputs.get('rtl')
      const inPlaceRtl =
        scaffold &&
        rtl?.length &&
        !inputs.has('filelist') &&
        rtl.every((path) =>
          scaffold.rtlPaths.includes(
            relative(projectRoot, resolve(path)).split('\\').join('/'),
          ),
        )
          ? rtl
          : undefined
      const rtlImport = inPlaceRtl ? null : this.retryableRtlImport(request, projectRoot)
      const options = await workspaceCreateOptions(request, projectRoot)
      options.inPlaceRtl = inPlaceRtl
      if (scaffoldTiming !== undefined) {
        options.timingInput = join(projectRoot, PROJECT_TIMING_TEMPLATE)
      }
      const commands = [
        ...(rtlImport ? [rtlImport] : []),
        ...workspaceCreateCommands(request, projectRoot, options),
      ]
      for (const args of commands) {
        running = args
        await this.cli.run(args, { cwd: projectRoot })
        if (args === rtlImport) imported = true
        if (request.deriveFrom && args[0] === 'workspace' && options.resolveDerivedEmir) {
          const manifest = await readProjectManifest(projectRoot)
          const target = await declaredWorkspaceForDirectory(
            manifest,
            request.targetDirectory,
          )
          if (
            target &&
            target.entry.source_workspace_id === request.deriveFrom.workspaceId &&
            target.entry.workspace_id === basename(request.targetDirectory) &&
            isPathWithinRoot(target.directory, projectRoot)
          ) {
            const snapshot = await readPersistedEngineeringSnapshot(
              target.directory,
              target.entry.workspace_id,
            )
            await applyForkEmir(this.cli, projectRoot, snapshot, request.commandId)
          }
        }
      }
    } catch (error) {
      await rollbackScaffoldInit?.().catch((cleanupError) => {
        electronLogger.warn(
          'Failed to remove metadata for a failed template Project: %s',
          cleanupError,
        )
      })
      if (running && error instanceof Error) {
        error.message = `ecc ${running.slice(0, 2).join(' ')} failed: ${error.message}`
      }
      const removed =
        created &&
        (await removeCreatedProjectRoot(requestedProjectRoot, created).catch(
          (cleanupError) => {
            electronLogger.warn(
              'Failed to remove the Project created for a failed Workspace: %s',
              cleanupError,
            )
            return false
          },
        ))
      if (!removed && imported) {
        // Remember the import without `--force`, as `retryableRtlImport` builds
        // it, so a retry that fails again is still forced next time.
        this.rtlImportRetries.set(
          projectRoot,
          JSON.stringify(workspaceCreateRtlImport(request, projectRoot)),
        )
      }
      throw error
    }
    this.rtlImportRetries.delete(projectRoot)
    this.knownProjectRoots.add(await realpath(projectRoot))
    return await this.openWorkspace({ directory: request.targetDirectory })
  }

  /** Canonical root of an initialized, writable Project. */
  private async initializedProjectRoot(
    requestedRoot: string | undefined,
  ): Promise<string> {
    if (!requestedRoot?.trim()) {
      throw new Error('Workspace creation requires an existing Project root.')
    }
    const projectRoot = await realpath(resolve(requestedRoot))
    this.assertProjectWritable(projectRoot)
    await stat(join(projectRoot, 'project.json')).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('Workspace creation requires an initialized Project.')
      }
      throw error
    })
    return projectRoot
  }

  /** The request's `rtl import`, with `--force` when it retries the same copy. */
  private retryableRtlImport(
    request: EccWorkspaceCreateRequest,
    projectRoot: string,
  ): string[] | null {
    const args = workspaceCreateRtlImport(request, projectRoot)
    if (!args || this.rtlImportRetries.get(projectRoot) !== JSON.stringify(args)) {
      return args
    }
    return [...args, '--force']
  }

  async openWorkspace(request: EccWorkspaceOpenRequest): Promise<EccWorkspaceOpenResult> {
    await this.ensureContract()
    const requestedDirectory = normalizeWorkspacePath(resolve(request.directory))
    const legacyWorkspace = await findLegacyWorkspaceReference(requestedDirectory)
    let directory = requestedDirectory
    try {
      directory = normalizeWorkspacePath(await realpath(requestedDirectory))
    } catch (error) {
      if (!legacyWorkspace || (error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
    const pending = this.opening.get(directory)
    if (pending) return { ...(await pending), reused: true }
    const opening = this.openCanonicalWorkspace(directory, legacyWorkspace)
    this.opening.set(directory, opening)
    try {
      return await opening
    } finally {
      this.opening.delete(directory)
    }
  }

  private async openCanonicalWorkspace(
    directory: string,
    legacyWorkspace: Awaited<ReturnType<typeof findLegacyWorkspaceReference>>,
  ): Promise<EccWorkspaceOpenResult> {
    const existingHandle = this.handleByDirectory.get(directory)
    if (existingHandle)
      return { ...(await this.workspaceSession(existingHandle)), reused: true }
    if (this.forksInFlight.has(directory)) {
      throw codedError('Workspace fork is still being created.', 'WORKSPACE_BUSY')
    }
    const discovered = await this.discoverProject(directory)
    if (!discovered) throw new Error('Workspace is not declared by a Project Manifest.')
    const manifest = await this.loadProjectManifest(
      discovered.projectRoot,
      legacyWorkspace?.projectRoot === discovered.projectRoot,
    )
    const declared = await declaredWorkspaceForDirectory(manifest, directory)
    const entry =
      declared?.entry ??
      (legacyWorkspace?.projectRoot === discovered.projectRoot
        ? (manifest.workspaces.find(
            (workspace) => workspace.workspace_id === legacyWorkspace.workspaceId,
          ) ?? null)
        : null)
    if (!entry) throw new Error('Project Manifest does not declare this Workspace.')
    directory =
      declared?.directory ?? normalizeWorkspacePath(await realpath(entry.workspace_path))
    const snapshot = await readPersistedEngineeringSnapshot(directory, entry.workspace_id)
    return await this.activateWorkspace(directory, manifest, snapshot)
  }

  private async activateWorkspace(
    directory: string,
    manifest: ProjectManifest,
    snapshot: Pick<EccEngineeringSnapshot, 'workspaceId' | 'workspaceRevision'>,
  ) {
    const session: WorkspaceSession = {
      directory,
      handle: randomUUID(),
      projectId: manifest.project_id,
      projectRoot: manifest.root_path,
      workspaceId: snapshot.workspaceId,
      workspaceRevision: snapshot.workspaceRevision,
    }
    this.sessions.set(session.handle, session)
    this.handleByDirectory.set(directory, session.handle)
    await this.restoreRegisteredOperation(session, manifest)
    this.emit({ type: 'runtime.ready', workspaceDirectory: directory })
    return sessionResult(session)
  }

  async workspaceSession(workspaceHandle: string): Promise<EccWorkspaceOpenResult> {
    const session = this.requireSession(workspaceHandle)
    await this.refreshSessionRevision(session)
    return sessionResult(session)
  }

  async closeWorkspace(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceCloseResult> {
    const session = this.sessions.get(request.workspaceHandle)
    if (!session) return { ok: true }
    const active = [...this.operations.values()].some(
      (tracked) =>
        tracked.session.handle === request.workspaceHandle &&
        tracked.operation.state === 'running',
    )
    if (active) return { ok: true, retained: true }
    this.sessions.delete(request.workspaceHandle)
    this.handleByDirectory.delete(session.directory)
    for (const listener of this.releasedListeners) listener(request.workspaceHandle)
    return { ok: true }
  }

  releaseWorkspace(request: EccWorkspaceHandleRequest) {
    return this.closeWorkspace(request)
  }

  async inspectWorkspaceIdentity(directory: string) {
    const snapshot = await readPersistedEngineeringSnapshot(directory)
    return {
      createCommandIds: await readWorkspaceCreateCommandIds(directory),
      workspaceId: snapshot.workspaceId,
      workspaceRevision: snapshot.workspaceRevision,
    }
  }

  async updateWorkspace(
    request: EccWorkspaceUpdateRequest,
  ): Promise<EccWorkspaceUpdateResult> {
    const session = this.requireSession(request.workspaceHandle)
    await this.ensureContract()
    this.validateWorkspaceExecution(request.workspaceSpec)
    this.assertProjectWritable(session.projectRoot)
    const [manifest, snapshot] = await Promise.all([
      readProjectManifest(session.projectRoot),
      readPersistedEngineeringSnapshot(session.directory, session.workspaceId),
    ])
    if (snapshot.workspaceRevision !== request.expectedWorkspaceRevision)
      throw new Error(
        'Workspace changed. Reopen Update Workspace to load its current settings.',
      )
    if (
      manifest.runtime_processes?.[session.workspaceId] ||
      this.isWorkspaceRuntimeActive(session.directory)
    )
      throw new Error('Stop the running flow before updating its workspace.')
    const entry = workspaceEntryForDirectory(manifest, session.directory)
    if (!entry || entry.workspace_id !== session.workspaceId)
      throw new Error('Workspace registration changed.')
    if (
      [manifest.best_workspace, manifest.qor_baseline].some(
        (pointer) => pointer?.workspace_id === session.workspaceId,
      )
    )
      throw new Error(
        'Select a different project baseline or best workspace before replacing this generation.',
      )
    const spec = request.workspaceSpec
    const design = requireRecord(spec.design)
    const flow = requireRecord(spec.flow)
    const original = inputRolePaths({
      workspaceSpec: snapshot.workspaceSpec ?? {},
      workspaceBindings: snapshot.workspaceBindings ?? {},
    })
    const inputs = inputRolePaths(request)
    const parameters = isRecord(spec.parameters) ? spec.parameters : {}
    const current = requireRecord(snapshot.workspaceSpec?.parameters)
    const pdkRoot = requireString(requireRecord(request.workspaceBindings.pdk).root)
    const priorPdk = requireRecord(snapshot.workspaceBindings?.pdk)
    if (pdkRoot !== priorPdk.root)
      throw new Error(
        'The PDK belongs to the project. Create a project to switch PDK roots.',
      )
    const savedSdc = isRecord(snapshot.parameters.sdc) ? snapshot.parameters.sdc : {}
    if (
      !inputs.has('sdc') &&
      parameters['design.frequency_mhz'] !== undefined &&
      typeof savedSdc.primary_clocks === 'string' &&
      savedSdc.primary_clocks
        .split('\n')
        .some((line) => line.trim() && !line.trimStart().startsWith('#'))
    )
      throw new Error(
        'Import revised timing constraints to change a clock defined by the workspace timing input.',
      )

    const oldSpec = requireRecord(snapshot.workspaceSpec)
    const oldDesign = requireRecord(oldSpec.design)
    const oldFlow = requireRecord(oldSpec.flow)
    const sameStructure =
      ['name', 'topModule', 'clockPort'].every((key) => oldDesign[key] === design[key]) &&
      ['fromStepId', 'throughStepId'].every((key) => oldFlow[key] === flow[key]) &&
      !inputs.has('sdc') &&
      ['rtl', 'filelist', 'netlist', 'def'].every(
        (role) =>
          JSON.stringify(original.get(role) ?? []) ===
          JSON.stringify(inputs.get(role) ?? []),
      )
    if (
      request.eccPdkConfig?.overrides &&
      JSON.stringify(request.eccPdkConfig.overrides) !==
        JSON.stringify(snapshot.parameters.pdk_overrides)
    )
      throw new Error(
        'This ECC version cannot change workspace PDK resources during rebuild. Create a workspace with the new resource selection.',
      )
    if (sameStructure) {
      const backup = request.retainBackup
        ? await this.copyWorkspaceBackup(session)
        : undefined
      let revision = snapshot.workspaceRevision
      if (
        flow.stepSubprocess !== undefined &&
        flow.stepSubprocess !== oldFlow.stepSubprocess
      ) {
        await this.runWorkspaceMutation(session, [
          'workspace',
          'execution',
          session.workspaceId,
          '--project',
          session.projectRoot,
          ...stepSubprocessArgs(flow.stepSubprocess),
          '--expected-revision',
          String(revision),
          '--command-id',
          `${request.commandId}:execution`,
          '--no-wait',
        ])
        revision = session.workspaceRevision
      }
      if (Object.keys(parameters).length)
        await this.applyWorkspaceParameters(
          session,
          parameters,
          revision,
          `${request.commandId}:parameters`,
        )
      await this.resetFlow({
        workspaceHandle: session.handle,
        expectedWorkspaceRevision: Object.keys(parameters).length
          ? session.workspaceRevision
          : revision,
      })
      return { ...updateResult(session), ...(backup ? { backupDirectory: backup } : {}) }
    }
    if (
      oldSpec.inputMode === 'def' ||
      requireRecord(oldSpec.pdk).mode === 'manual' ||
      snapshot.parameters.pdk_overrides ||
      snapshot.parameters.pdk_config
    ) {
      throw new Error(
        'ECC cannot preserve the custom inputs of this workspace during structural refresh. Update parameters in place or create a workspace with the new inputs.',
      )
    }

    // ECC refresh takes its structural inputs from a project. Give it a private
    // manifest for this invocation; never change the defaults of sibling workspaces.
    const privateRoot = await mkdtemp(join(tmpdir(), 'ecos-workspace-refresh-'))
    let backup: string | undefined
    try {
      const rtl =
        inputs.get('filelist') ??
        inputs.get('rtl') ??
        original.get('filelist') ??
        original.get('rtl') ??
        []
      await writeFile(
        join(privateRoot, 'project.json'),
        JSON.stringify({
          schema_version: manifest.schema_version,
          project_id: manifest.project_id,
          name: manifest.name,
          design_name: design.name,
          root_path: privateRoot,
          description: '',
          created_at: manifest.created_at,
          updated_at: manifest.updated_at,
          objectives: manifest.objectives,
          mpc: manifest.mpc,
          best_workspace: null,
          qor_baseline: null,
          base_design: {
            pdk: requireRecord(spec.pdk).familyId,
            pdk_root: pdkRoot,
            top_module: design.topModule,
            clock: design.clockPort,
            frequency_mhz:
              parameters['design.frequency_mhz'] ?? current['design.frequency_mhz'],
            rtl_list: rtl,
            origin_def: inputs.get('def')?.[0] ?? '',
            netlist: inputs.get('netlist')?.[0] ?? '',
            golden_netlist: original.get('goldenNetlist')?.[0] ?? '',
            spef: original.get('spef')?.[0] ?? '',
            sdc: inputs.get('sdc')?.[0] ?? '',
          },
          workspaces: [
            {
              ...entry,
              source_workspace_id: null,
              branch_from: null,
              workspace_path: session.directory,
              start_step: flow.fromStepId ?? entry.start_step,
              end_step: flow.throughStepId ?? entry.end_step,
            },
          ],
        }),
        { mode: 0o600 },
      )
      const result = await this.cli.run(
        [
          ...workspaceRefreshArgs({
            commandId: request.commandId,
            expectedWorkspaceRevision: request.expectedWorkspaceRevision,
            keepBackup: request.retainBackup === true,
            stepSubprocess: flow.stepSubprocess,
            projectRoot: privateRoot,
            workspaceId: session.workspaceId,
          }),
          '--plain',
        ],
        { cwd: privateRoot },
      )
      if (request.retainBackup) {
        const line = result.stdout
          .split(/\r?\n/)
          .find(
            (line) =>
              line.startsWith('workspace_id=') && line.includes(' status=refreshed '),
          )
        backup = line && parseEccLineRecords(`record=refresh ${line}`)[0]?.backup
        if (
          !backup ||
          dirname(backup) !== dirname(session.directory) ||
          !basename(backup).startsWith(`.${basename(session.directory)}.replace-backup-`)
        )
          throw new Error(
            'Workspace rebuilt, but ECC did not report its retained backup.',
          )
        await this.registerArchivedBackup(session, backup)
      }
    } finally {
      await rm(privateRoot, { recursive: true, force: true })
    }
    await this.refreshSessionRevision(session)
    if (Object.keys(parameters).length) {
      await this.applyWorkspaceParameters(
        session,
        parameters,
        session.workspaceRevision,
        `${request.commandId}:parameters`,
      )
    }
    return { ...updateResult(session), ...(backup ? { backupDirectory: backup } : {}) }
  }

  private async registerArchivedBackup(session: WorkspaceSession, backup: string) {
    const id = basename(backup)
    await this.cli.run([
      'workspace',
      'import',
      id,
      '--path',
      backup,
      '--project',
      session.projectRoot,
      '--no-wait',
    ])
    await this.cli.run([
      'workspace',
      'archive',
      id,
      '--project',
      session.projectRoot,
      '--no-wait',
    ])
  }

  private async copyWorkspaceBackup(session: WorkspaceSession) {
    const path = await mkdtemp(
      join(dirname(session.directory), `.${basename(session.directory)}.replace-backup-`),
    )
    try {
      // Same Linux sibling flock as ECC: a second CLI must not run midway through the copy.
      await promisify(execFile)('flock', [
        '--nonblock',
        `${session.directory}.lock`,
        'cp',
        '--archive',
        '--reflink=auto',
        '--',
        `${session.directory}/.`,
        path,
      ])
      const copy = await readPersistedEngineeringSnapshot(path)
      if (copy.workspaceRevision !== session.workspaceRevision)
        throw new Error('Workspace changed while creating its backup.')
    } catch (error) {
      await rm(path, { recursive: true, force: true })
      throw error
    }
    await this.registerArchivedBackup(session, path)
    return path
  }

  async writeLegacyEccDb(directory: string, content: string): Promise<void> {
    const handle = this.handleByDirectory.get(normalizeWorkspacePath(directory))
    const session = this.requireSession(handle ?? '')
    const discovery = await this.describeWorkspaceSpec()
    await this.parameterAccess.run(session.directory, 'write', () =>
      writeLegacyEccDbConfig(session.directory, content, discovery, () => {
        this.assertProjectWritable(session.projectRoot)
        if (
          this.sessions.get(session.handle) !== session ||
          this.isWorkspaceRuntimeActive(session.directory)
        ) {
          throw new Error('Workspace is unavailable or running.')
        }
      }),
    )
  }

  async updateWorkspaceConfiguration(
    request: EccWorkspaceConfigurationUpdateRequest,
  ): Promise<EccWorkspaceUpdateResult> {
    const session = this.requireSession(request.workspaceHandle)
    const projectFields = [
      ...Object.keys(request.configuration.design).map((key) => `design.${key}`),
      ...Object.keys(request.configuration.pdk).map((key) => `pdk.${key}`),
      ...(request.pdkRoot !== undefined ? ['pdk.root'] : []),
    ]
    if (projectFields.length) {
      throw codedError(
        `Project-level configuration must be saved with ecc project apply: ${projectFields.join(', ')}`,
        'PROJECT_CONFIGURATION_SCOPE',
      )
    }
    if (!Object.keys(request.configuration.parameters).length) {
      return updateResult(session)
    }
    const committedRevision = await this.applyWorkspaceParameters(
      session,
      request.configuration.parameters,
      request.expectedWorkspaceRevision,
      request.commandId,
    )
    return updateResult(session, committedRevision)
  }

  async updateWorkspaceStepConfiguration(
    request: EccWorkspaceStepConfigurationUpdateRequest,
  ): Promise<EccWorkspaceUpdateResult> {
    const session = this.requireSession(request.workspaceHandle)
    const committedRevision = await this.applyWorkspaceParameters(
      session,
      request.parameters,
      request.expectedWorkspaceRevision,
      request.commandId,
      request.stepId,
      request.commitStepOutput === true,
      request.unsetParameters,
    )
    return updateResult(session, committedRevision)
  }

  async verifyLayoutWireEdits(
    request: EccLayoutEditVerifyRequest,
  ): Promise<EccLayoutEditVerifyResult> {
    const session = this.requireSession(request.workspaceHandle)
    return this.parameterAccess.run(session.directory, 'read', async () =>
      verificationReceipt(
        await runLayoutEdit(this.cli, session, request.step, 'verify', request.patch),
      ),
    )
  }

  async applyLayoutWireEdits(
    request: EccLayoutEditApplyRequest,
  ): Promise<EccLayoutEditApplyResult> {
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    return this.parameterAccess.run(session.directory, 'write', async () => {
      const receipt = await runLayoutEdit(
        this.cli,
        session,
        request.step,
        'apply',
        request.patch,
        request,
      )
      const verified = verificationReceipt(receipt)
      if (!verified.ok) return { ...verified, ok: false as const }
      const count = receipt.applied_count
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
        throw new Error('Invalid ECC applied count.')
      return {
        ...verified,
        ok: true as const,
        ...(await this.adoptLayoutEditReceipt(session, receipt)),
        applied_count: count,
      }
    })
  }

  async readLayoutEditHistory(workspaceHandle: string, step: string) {
    const session = this.requireSession(workspaceHandle)
    return this.parameterAccess.run(session.directory, 'read', () =>
      readEditHistory(this.cli, session, step),
    )
  }

  async resetLayoutWireEdits(
    request: EccLayoutEditResetRequest,
  ): Promise<EccLayoutEditResetResult> {
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    return this.parameterAccess.run(session.directory, 'write', async () => {
      const receipt = await runLayoutEdit(
        this.cli,
        session,
        request.step,
        'reset',
        undefined,
        request,
      )
      return this.adoptLayoutEditReceipt(session, receipt)
    })
  }

  private async adoptLayoutEditReceipt(
    session: WorkspaceSession,
    receipt: Record<string, unknown>,
  ): Promise<EccLayoutEditResetResult> {
    const native = receipt.database_path !== undefined
    const path = native ? receipt.database_path : receipt.geometry_manifest_path
    const expected = native ? 'design.edb' : 'geometry.manifest'
    if (
      receipt.ok === false ||
      typeof path !== 'string' ||
      !isAbsolute(path) ||
      basename(path) !== expected
    )
      throw new Error('ECC did not confirm a published layout snapshot.')
    const [geometryManifest, workspaceRoot] = await Promise.all([
      realpath(path),
      realpath(session.directory),
    ])
    if (
      basename(geometryManifest) !== expected ||
      !isPathWithinRoot(geometryManifest, workspaceRoot)
    )
      throw new Error('ECC layout snapshot is outside the workspace.')
    const revision = receipt.workspace_revision
    if (revision === undefined) await this.refreshSessionRevision(session)
    else if (
      typeof revision === 'number' &&
      Number.isSafeInteger(revision) &&
      revision >= 0
    )
      session.workspaceRevision = Math.max(session.workspaceRevision, revision)
    else throw new Error('Invalid workspace revision in ECC layout edit receipt.')
    return {
      ...(native
        ? { database_path: geometryManifest }
        : { geometry_manifest_path: geometryManifest }),
      workspace_revision: revision ?? session.workspaceRevision,
    }
  }

  async publishRouteSnapshot(request: RouteSnapshotRequest) {
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    return this.parameterAccess.run(session.directory, 'write', async () => {
      const receipt = await publishRouteSnapshot(this.cli, session, request)
      session.workspaceRevision = Math.max(
        session.workspaceRevision,
        receipt.workspaceRevision,
      )
      return receipt
    })
  }

  async importMacroPlacements(request: {
    commandId: string
    commitStepOutput?: boolean
    expectedWorkspaceRevision: number
    tcl: string
    workspaceHandle: string
  }): Promise<EccWorkspaceUpdateResult> {
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    return await this.parameterAccess.run(session.directory, 'write', async () => {
      await this.cli.run(
        [
          'macro',
          'import',
          '-',
          '--project',
          session.projectRoot,
          '--workspace',
          session.workspaceId,
          '--expected-revision',
          String(request.expectedWorkspaceRevision),
          '--command-id',
          request.commandId,
          '--no-wait',
          ...(request.commitStepOutput ? ['--commit-step-output'] : []),
          '--plain',
        ],
        { cwd: session.projectRoot, stdin: request.tcl },
      )
      await this.refreshSessionRevision(session)
      return updateResult(session)
    })
  }

  async readWorkspaceStepConfiguration(
    request: EccWorkspaceStepConfigurationReadRequest,
  ): Promise<EccWorkspaceStepConfigurationReadResult> {
    const session = this.requireSession(request.workspaceHandle)
    return await this.parameterAccess.run(session.directory, 'read', () =>
      this.readWorkspaceStepConfigurationFromCli(
        session.projectRoot,
        session.directory,
        request.step,
        session.workspaceId,
      ),
    )
  }

  async readWorkspaceStepConfigurationForDirectory(
    directory: string,
    step: string,
  ): Promise<EccWorkspaceStepConfigurationReadResult> {
    const project = await this.discoverProject(directory)
    if (!project) throw new Error('Workspace project could not be discovered.')
    const manifest = await readProjectManifest(project.projectRoot)
    const declared = await declaredWorkspaceForDirectory(manifest, directory)
    if (!declared) {
      throw new Error('Project Manifest does not declare this Workspace.')
    }
    return await this.parameterAccess.run(declared.directory, 'read', () =>
      this.readWorkspaceStepConfigurationFromCli(
        project.projectRoot,
        declared.directory,
        step,
        declared.entry.workspace_id,
      ),
    )
  }

  private async readWorkspaceStepConfigurationFromCli(
    projectRoot: string,
    directory: string,
    step: string,
    expectedWorkspaceId: string,
  ): Promise<EccWorkspaceStepConfigurationReadResult> {
    const withWorkspaceReadLock =
      this.options.withWorkspaceReadLock ?? withWorkspaceConfigurationReadLock
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await withWorkspaceReadLock<
        | EccWorkspaceStepConfigurationReadResult
        | WorkspaceStepConfigurationRecovery
        | null
      >(
        directory,
        async (resolvedDir) => {
          const needsRecovery = hasWorkspaceConfigurationTransaction(resolvedDir)
          const before = await readPersistedEngineeringSnapshot(
            resolvedDir,
            expectedWorkspaceId,
          )
          if (before.workspaceId !== expectedWorkspaceId) {
            throw new Error('ENGINEERING_WORKSPACE_ID_MISMATCH')
          }
          const canonicalStep = resolveWorkspaceParameterStep(step, before)
          if (needsRecovery) {
            return {
              needsRecovery: true,
              canonicalStep,
              workspaceId: expectedWorkspaceId,
            }
          }

          const stdout = await this.listWorkspaceStepParameters(
            projectRoot,
            canonicalStep,
            expectedWorkspaceId,
          )
          if (hasWorkspaceConfigurationTransaction(resolvedDir)) return null
          const after = await readPersistedEngineeringSnapshot(
            resolvedDir,
            expectedWorkspaceId,
          )
          if (
            before.workspaceId !== after.workspaceId ||
            before.workspaceRevision !== after.workspaceRevision
          )
            return null

          const { parameters, stepId } = parseWorkspaceParameterRecords(stdout)
          if (!stepId)
            throw new Error('ECC workspace parameter records have no flow step.')
          const scope = {
            step: stepId,
            stepId,
            workspaceId: after.workspaceId,
            workspaceRevision: after.workspaceRevision,
          }
          return parameters.length === 0
            ? {
                ...scope,
                parameters: [],
                reason: 'step_configuration_unavailable',
                status: 'unavailable',
              }
            : { ...scope, parameters, status: 'available' }
        },
        { timeoutSeconds: this.options.readLockTimeoutSeconds },
      )
      if (!result) continue
      if (!('needsRecovery' in result)) return result
      // Loading an orphaned transaction takes ECC's exclusive configuration lock.
      // Discard this output and retry the read with both shared locks held.
      await this.listWorkspaceStepParameters(
        projectRoot,
        result.canonicalStep,
        result.workspaceId,
      )
    }
    throw new Error('Workspace revision changed while reading step parameters.')
  }

  private async listWorkspaceStepParameters(
    projectRoot: string,
    canonicalStep: string,
    workspaceId: string,
  ): Promise<string> {
    const { stdout } = await this.cli.run(
      [
        'param',
        'list',
        '--project',
        projectRoot,
        '--workspace',
        workspaceId,
        '--step',
        canonicalStep,
        '--all',
        '--plain',
      ],
      { cwd: projectRoot },
    )
    return stdout
  }

  async workspaceStepOutputs(
    directory: string,
    step?: string,
  ): Promise<EccWorkspaceStepOutputsResult> {
    const snapshot = await readPersistedEngineeringSnapshot(directory)
    if (!snapshot.stepOutputs) throw new Error('Workspace step outputs are unavailable.')
    return step
      ? {
          ...snapshot.stepOutputs,
          steps: snapshot.stepOutputs.steps.filter((entry) => entry.step === step),
        }
      : snapshot.stepOutputs
  }

  async workspaceInfo(request: EccWorkspaceInfoRequest): Promise<EccWorkspaceInfoResult> {
    const snapshot = await readPersistedEngineeringSnapshot(
      this.requireSession(request.workspaceHandle).directory,
    )
    const analysisStep = snapshot.analysis?.steps.find(
      (step) => step.stepId === request.step,
    )
    const info = analysisStep
      ? (analysisStep as unknown as Record<string, unknown>)[request.id]
      : null
    return { id: request.id, info: info ?? null, step: request.step }
  }

  async refreshConfig(
    request: EccWorkspaceRefreshConfigRequest,
  ): Promise<EccWorkspaceRefreshConfigResult> {
    const session = this.requireSession(request.workspaceHandle)
    const refresh = () =>
      this.runWorkspaceMutation(
        session,
        workspaceRefreshArgs({
          commandId: randomUUID(),
          expectedWorkspaceRevision: request.expectedWorkspaceRevision,
          force: request.force,
          projectRoot: session.projectRoot,
          workspaceId: session.workspaceId,
        }),
      )
    try {
      await refresh()
    } catch (error) {
      const rtlImport = await legacyOriginRtlImportArgs(error, session)
      if (!rtlImport) throw error
      await this.runWorkspaceMutation(session, rtlImport)
      await refresh()
    }
    return {
      directory: session.directory,
      refreshed: true,
      workspaceRevision: session.workspaceRevision,
    }
  }

  async resetFlow(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceResetFlowResult> {
    const session = this.requireSession(request.workspaceHandle)
    await this.runWorkspaceMutation(session, [
      'workspace',
      'reset-flow',
      session.workspaceId,
      '--project',
      session.projectRoot,
      ...(request.expectedWorkspaceRevision
        ? ['--expected-revision', String(request.expectedWorkspaceRevision)]
        : []),
      '--command-id',
      randomUUID(),
      '--no-wait',
    ])
    return { directory: session.directory, workspaceRevision: session.workspaceRevision }
  }

  async defView(request: EccWorkspaceDefViewRequest): Promise<EccWorkspaceDefViewResult> {
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    const workspaceKey = normalizeWorkspacePath(session.directory)
    if (this.defViewsInFlight.has(workspaceKey)) {
      throw codedError(
        'DEF View is already running for this Workspace.',
        'WORKSPACE_BUSY',
      )
    }
    if (this.isWorkspaceRuntimeActive(session.directory)) {
      throw codedError('Workspace already has an active ECC run.', 'WORKSPACE_BUSY')
    }
    const defPath = resolve(request.defPath)
    if (!/\.def(?:\.gz)?$/i.test(defPath)) {
      throw new Error('DEF View requires a .def or .def.gz input.')
    }
    this.defViewsInFlight.add(workspaceKey)
    try {
      const input = await stat(defPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error(`DEF input does not exist: ${defPath}`)
        }
        throw error
      })
      if (!input.isFile()) throw new Error(`DEF input is not a file: ${defPath}`)

      await this.cli.run(
        workspaceDefViewArgs({
          defPath,
          projectRoot: session.projectRoot,
          workspaceId: session.workspaceId,
        }),
        { cwd: session.projectRoot },
      )
      const directory = join(session.directory, 'defview')
      const outputDirectory = join(directory, 'output')
      const geometryManifestPath = await findEccdbSnapshot(
        outputDirectory,
        session.directory,
      )
      if (!geometryManifestPath) {
        throw new Error(
          `DEF View did not generate an authoritative ECCDB design in ${outputDirectory}.`,
        )
      }
      return {
        defPath,
        directory,
        geometryManifestPath,
        workspaceHandle: request.workspaceHandle,
      }
    } finally {
      this.defViewsInFlight.delete(workspaceKey)
    }
  }

  async exportSignoff(
    request: EccWorkspaceExportSignoffRequest,
  ): Promise<EccWorkspaceExportSignoffResult> {
    const session = this.requireSession(request.workspaceHandle)
    const additionalFiles = request.additionalFiles ?? []
    await this.cli.run(
      [
        'signoff',
        'export',
        '--project',
        session.projectRoot,
        '--workspace',
        session.workspaceId,
        '--output',
        request.outputPath,
        ...(request.expectedWorkspaceRevision !== undefined
          ? ['--expected-revision', String(request.expectedWorkspaceRevision)]
          : []),
        '--no-wait',
        ...(additionalFiles.length ? ['--additional-files', '-'] : []),
      ],
      {
        cwd: session.projectRoot,
        ...(additionalFiles.length ? { stdin: createPosixTar(additionalFiles) } : {}),
      },
    )
    return { outputPath: request.outputPath }
  }

  async engineeringSnapshot(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccEngineeringSnapshot> {
    const session = this.requireSession(request.workspaceHandle)
    return await readPersistedEngineeringSnapshot(session.directory, session.workspaceId)
  }

  async workspaceSnapshot(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceRuntimeSnapshot> {
    const session = this.requireSession(request.workspaceHandle)
    const [engineeringSnapshot, flow] = await Promise.all([
      readPersistedEngineeringSnapshot(session.directory, session.workspaceId),
      readWorkspaceFlow(session.directory),
    ])
    session.workspaceRevision = engineeringSnapshot.workspaceRevision
    return {
      configuration: {
        workspaceBindings: engineeringSnapshot.workspaceBindings ?? {},
        workspaceSpec: engineeringSnapshot.workspaceSpec ?? {},
      },
      directory: session.directory,
      engineeringSnapshot,
      flow,
      lastEventId: '',
      operations: this.operationsForSession(session.handle),
      parameters: engineeringSnapshot.parameters,
      workspaceHandle: session.handle,
    }
  }

  async startFlowOperation(request: EccRuntimeStartFlowRequest) {
    return await this.startOperation(request, 'flow')
  }

  async startStepOperation(request: EccRuntimeStartStepRequest) {
    return await this.startOperation(request, 'step')
  }

  waitForOperation(request: EccRuntimeOperationRequest): Promise<EccRuntimeOperation> {
    const tracked = this.requireOperation(request)
    if (isTerminal(tracked.operation.state))
      return Promise.resolve({ ...tracked.operation })
    return new Promise((resolveWait) => tracked.waiters.push(resolveWait))
  }

  async cancelOperation(request: EccRuntimeOperationRequest) {
    const tracked = this.requireOperation(request)
    this.assertProjectWritable(tracked.projectRoot)
    tracked.requestedCancel = true
    await this.cli.run([
      'process',
      'cancel',
      '--project',
      tracked.projectRoot,
      '--workspace',
      tracked.session.workspaceId,
      '--run-id',
      tracked.operation.operationId,
    ])
    tracked.operation = { ...tracked.operation, cancelRequested: true, updatedAt: now() }
    this.invalidate()
    return {
      accepted: true,
      operationId: tracked.operation.operationId,
      state: 'running',
    }
  }

  // Candidate optimization operations are only exposed by the ECC RPC
  // runtime; the CLI runtime has no counterpart, so fail closed here.
  async candidateCapabilities(
    _request: EccCandidateCapabilitiesRequest,
  ): Promise<unknown> {
    throw new Error('Candidate capabilities require the ECC RPC runtime.')
  }

  async candidateRerun(_request: EccCandidateRerunRequest): Promise<unknown> {
    throw new Error('Candidate rerun requires the ECC RPC runtime.')
  }

  async candidateResume(_request: EccCandidateResumeRequest): Promise<unknown> {
    throw new Error('Candidate resume requires the ECC RPC runtime.')
  }

  async deriveWorkspace(
    request: EccWorkspaceDeriveRequest & { workspaceHandle: string },
  ): Promise<EccWorkspaceDeriveResult> {
    const source = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(source.projectRoot)
    const target = resolve(request.targetDirectory)
    if (
      this.isWorkspaceRuntimeActive(source.directory) ||
      this.isWorkspaceRuntimeActive(target)
    ) {
      throw codedError('Workspace is busy.', 'WORKSPACE_BUSY')
    }
    if (this.handleByDirectory.has(target))
      throw new Error('Workspace fork target is already open.')
    this.forksInFlight.add(source.directory)
    this.forksInFlight.add(target)
    try {
      const { directory, manifest, snapshot } = await forkWorkspace(
        this.cli,
        source,
        request,
      )
      return await this.activateWorkspace(directory, manifest, snapshot)
    } finally {
      this.forksInFlight.delete(source.directory)
      this.forksInFlight.delete(target)
    }
  }

  operationProjection(): EccBackgroundOperationProjection {
    return {
      creations: [],
      finalizations: [],
      generation: this.generation,
      operations: [...this.operations.values()]
        .filter((tracked) => !isTerminal(tracked.operation.state))
        .map((tracked) => ({
          ...tracked.operation,
          projectRoot: tracked.projectRoot,
          workspaceDirectory: tracked.session.directory,
          workspaceHandle: tracked.session.handle,
        })),
      outcomes: this.outcomes.map((operation) => {
        const tracked = this.operations.get(operation.operationId)
        return {
          ...operation,
          ...(tracked ? { projectRoot: tracked.projectRoot } : {}),
          workspaceDirectory: tracked?.session.directory ?? '',
          workspaceHandle: tracked?.session.handle ?? '',
        }
      }),
      recoveries: [],
    }
  }

  async reconcileOperationProjection() {
    await Promise.allSettled(
      [...this.sessions.values()].map(async (session) => {
        const manifest = await readProjectManifest(session.projectRoot)
        await this.restoreRegisteredOperation(session, manifest)
      }),
    )
    await Promise.allSettled(
      [...this.operations.values()]
        .filter((tracked) => !isTerminal(tracked.operation.state))
        .map((tracked) => this.refreshOperation(tracked)),
    )
    return this.operationProjection()
  }

  async operationLog(
    request: EccRuntimeOperationRequest,
  ): Promise<EccBackgroundOperationLogResult> {
    const tracked = this.requireOperation(request)
    const manifest = await readProjectManifest(tracked.projectRoot)
    const path = await resolveOperationLogPath({
      workspaceDirectory: tracked.session.directory,
      operationId: tracked.operation.operationId,
      entry: manifest.runtime_processes?.[tracked.session.workspaceId],
    })
    return readOperationLogTail(path, 64 * 1024)
  }

  isWorkspaceRuntimeActive(directory: string): boolean {
    const normalized = normalizeWorkspacePath(directory)
    return (
      this.defViewsInFlight.has(normalized) ||
      this.forksInFlight.has(normalized) ||
      [...this.operations.values()].some(
        (tracked) =>
          normalizeWorkspacePath(tracked.session.directory) === normalized &&
          !isTerminal(tracked.operation.state),
      )
    )
  }

  hasActiveOperations(): boolean {
    return [...this.operations.values()].some(
      (tracked) => !isTerminal(tracked.operation.state),
    )
  }

  async isRuntimeResourceInUse(resourceId: string): Promise<boolean> {
    if (!resourceId.startsWith('tool:')) return false
    if (
      this.hasActiveOperations() &&
      runtimeResourceId(this.runtimeId()) === resourceId
    ) {
      return true
    }
    for (const projectRoot of this.knownProjectRoots) {
      const manifest = await this.loadProjectManifest(projectRoot).catch((error) => {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') return null
        throw error
      })
      if (!manifest) continue
      if (
        Object.values(manifest.runtime_processes ?? {}).some(
          (entry) => runtimeResourceId(entry.runtime_id) === resourceId,
        )
      ) {
        return true
      }
    }
    return false
  }

  waitForIdle(): Promise<void> {
    return Promise.resolve()
  }

  async flushPendingState(): Promise<void> {
    await this.reconcileOperationProjection()
  }

  async shutdown() {
    for (const tracked of this.operations.values()) {
      if (tracked.poller) clearInterval(tracked.poller)
      tracked.poller = null
      await tracked.watcher?.close()
      tracked.watcher = null
    }
    return { ok: true }
  }

  async forceShutdown(): Promise<void> {
    await this.shutdown()
  }

  retryFinalSnapshot(request: EccWorkspaceHandleRequest): Promise<boolean> {
    return this.engineeringSnapshot(request).then(() => true)
  }

  private async startOperation(
    request: EccRuntimeStartFlowRequest | EccRuntimeStartStepRequest,
    kind: 'flow' | 'step',
  ): Promise<EccRuntimeOperation> {
    await this.ensureContract()
    const session = this.requireSession(request.workspaceHandle)
    this.assertProjectWritable(session.projectRoot)
    const runId = randomUUID()
    const step =
      kind === 'step'
        ? await resolveRunStep(
            session.directory,
            (request as EccRuntimeStartStepRequest).step,
          )
        : ''
    let selector: string[]
    if (kind === 'step') {
      selector = ['--only', step, ...(request.rerun ? ['--force'] : [])]
    } else {
      const flowRequest = request as EccRuntimeStartFlowRequest
      const from =
        flowRequest.fromStep &&
        (await resolveRunStep(session.directory, flowRequest.fromStep))
      const to =
        flowRequest.toStep &&
        (await resolveRunStep(session.directory, flowRequest.toStep))
      if (flowRequest.rerun) selector = ['--from', await firstFlowStep(session)]
      else if (from) selector = ['--from', from, ...(to ? ['--to', to] : [])]
      else if (flowRequest.resume || to)
        selector = ['--resume', ...(to ? ['--to', to] : [])]
      else selector = []
    }
    const settledSteps = settledStepSignatures(
      await readWorkspaceFlow(session.directory).catch(() => undefined),
    )
    if (this.isWorkspaceRuntimeActive(session.directory)) {
      throw codedError('Workspace already has an active ECC run.', 'WORKSPACE_BUSY')
    }
    const args = [
      'run',
      '--project',
      session.projectRoot,
      '--workspace',
      session.workspaceId,
      '--expected-revision',
      String(request.expectedWorkspaceRevision),
      '--no-wait',
      '--run-id',
      runId,
      '--runtime-id',
      this.runtimeId(),
      '--log-file',
      operationLogPath(runId),
      '--command-id',
      request.idempotencyKey,
      ...selector,
    ]
    const operation = operationSnapshot(
      session,
      runId,
      kind,
      step,
      Boolean(request.rerun),
    )
    const tracked: TrackedOperation = {
      settledSteps,
      operation,
      projectRoot: session.projectRoot,
      registrationPending: true,
      requestedCancel: false,
      poller: null,
      refreshSequence: 0,
      session,
      waiters: [],
      watcher: null,
    }
    this.operations.set(runId, tracked)
    await this.projectReconciles.get(session.projectRoot)?.catch(() => undefined)
    let childExited: { code: number | null; signal: NodeJS.Signals | null } | null = null
    const child = await this.cli
      .spawnDetached(args, {
        cwd: session.projectRoot,
        logFile: join(session.directory, operationLogPath(runId)),
      })
      .catch((error: unknown) => {
        this.operations.delete(runId)
        throw error
      })
    child.once('exit', (code, signal) => {
      if (code !== 0 && this.options.onDiagnostic) {
        void resolveContainedLogPath(session.directory, operationLogPath(runId))
          .then((path) => (path ? readOperationLogTail(path, 65536) : null))
          .then((tail) => {
            if (tail) this.options.onDiagnostic?.(tail.content)
          })
          .catch(() => undefined)
      }
      childExited = { code, signal }
      tracked.registrationPending = false
      void this.refreshOperation(tracked)
    })
    try {
      await waitFor(
        async () => {
          const manifest = await readProjectManifest(session.projectRoot)
          const entry = manifest.runtime_processes?.[session.workspaceId]
          return registeredRunMatches(entry, runId, this.runtimeId())
        },
        HANDSHAKE_TIMEOUT_MS,
        () => childExited !== null,
      )
      tracked.registrationPending = false
    } catch (error) {
      if (childExited) {
        this.operations.delete(runId)
        const path = await resolveContainedLogPath(
          session.directory,
          operationLogPath(runId),
        ).catch(() => null)
        const detail = path
          ? await readOperationLogTail(path, 4096)
              .then(({ content }) => content.trim().replace(/\s+/g, ' ').slice(-280))
              .catch(() => '')
          : ''
        throw codedError(
          `ECC CLI exited before registering the run (status ${childExitStatus(childExited)})${detail ? `: ${detail}` : '.'}`,
          'ECC_RUN_START_FAILED',
        )
      }
      electronLogger.warn(
        '[runtime] ECC CLI registration is still pending after the startup deadline: %s',
        error instanceof Error ? error.message : String(error),
      )
    }
    if (isTerminal(tracked.operation.state)) return { ...tracked.operation }
    const watcher = this.watchOperation(tracked)
    tracked.watcher = watcher
    tracked.poller = this.pollOperation(tracked)
    await watcher.ready
    if (tracked.watcher === watcher) await this.refreshOperation(tracked)
    if (!tracked.operation.flow && !isTerminal(tracked.operation.state)) {
      this.invalidate()
      this.emitOperationEvent(tracked, 'operation.progress')
    }
    return { ...tracked.operation }
  }

  private async restoreRegisteredOperation(
    session: WorkspaceSession,
    manifest: ProjectManifest,
  ): Promise<void> {
    const entry = manifest.runtime_processes?.[session.workspaceId]
    if (!entry || this.operations.has(entry.run_id)) return
    const alive = await this.processIsAlive(session, entry)
    if (!alive) {
      await this.cli
        .run([
          'process',
          'reconcile',
          '--project',
          session.projectRoot,
          '--workspace',
          session.workspaceId,
          '--run-id',
          entry.run_id,
          '--no-wait',
        ])
        .catch(() => undefined)
      return
    }
    const settledSteps = settledStepSignatures(
      await readWorkspaceFlow(session.directory).catch(() => undefined),
    )
    if (this.operations.has(entry.run_id)) return
    const tracked: TrackedOperation = {
      settledSteps,
      operation: operationSnapshot(session, entry.run_id, 'flow', '', false),
      projectRoot: session.projectRoot,
      registrationPending: false,
      requestedCancel: false,
      poller: null,
      refreshSequence: 0,
      session,
      waiters: [],
      watcher: null,
    }
    this.operations.set(entry.run_id, tracked)
    const watcher = this.watchOperation(tracked)
    tracked.watcher = watcher
    tracked.poller = this.pollOperation(tracked)
    await watcher.ready
    if (tracked.watcher === watcher) await this.refreshOperation(tracked)
  }

  private watchOperation(tracked: TrackedOperation): WorkspaceOperationFileWatcher {
    return watchWorkspaceOperationFiles({
      projectRoot: tracked.projectRoot,
      workspaceDirectory: tracked.session.directory,
      debounceMs: WATCH_DEBOUNCE_MS,
      onTrigger: () => void this.refreshOperation(tracked),
      onError: (error) =>
        electronLogger.error('[runtime] ECC CLI state watcher failed: %s', error),
    })
  }

  private pollOperation(tracked: TrackedOperation): ReturnType<typeof setInterval> {
    let inspecting = false
    const poller = setInterval(() => {
      if (inspecting) return
      inspecting = true
      void this.inspectTrackedProcess(tracked).finally(() => {
        inspecting = false
      })
    }, PROCESS_POLL_MS)
    poller.unref?.()
    return poller
  }

  private async inspectTrackedProcess(tracked: TrackedOperation): Promise<void> {
    if (isTerminal(tracked.operation.state)) return
    try {
      const manifest = await readProjectManifest(tracked.projectRoot)
      const entry = manifest.runtime_processes?.[tracked.session.workspaceId]
      if (tracked.registrationPending) {
        if (!registeredRunMatches(entry, tracked.operation.operationId, this.runtimeId()))
          return
        tracked.registrationPending = false
        this.invalidate()
      }
      if (!entry || entry.run_id !== tracked.operation.operationId) {
        await this.refreshOperation(tracked)
        return
      }
      if (await this.processIsAlive(tracked.session, entry)) {
        await this.refreshOperation(tracked)
        return
      }
      await this.cli
        .run([
          'process',
          'reconcile',
          '--project',
          tracked.projectRoot,
          '--workspace',
          tracked.session.workspaceId,
          '--run-id',
          entry.run_id,
          '--no-wait',
        ])
        .catch((error) => {
          if (
            !processNotFound(error) &&
            (!(error instanceof EccCliCommandError) || error.exitCode !== 20)
          )
            throw error
        })
      await this.refreshOperation(tracked)
    } catch (error) {
      electronLogger.warn('[runtime] ECC CLI process inspection failed', error)
    }
  }

  private async refreshOperation(tracked: TrackedOperation): Promise<void> {
    if (isTerminal(tracked.operation.state)) return
    const refreshSequence = ++tracked.refreshSequence
    let manifest: ProjectManifest
    let flow: PersistedFlow
    try {
      ;[manifest, flow] = await Promise.all([
        readProjectManifest(tracked.projectRoot),
        readWorkspaceFlow(tracked.session.directory),
      ])
    } catch {
      return
    }
    const tail = (tracked.telemetry ??= new RunTelemetryTail(
      tracked.session.directory,
      tracked.operation.operationId,
      (notice) =>
        this.emit({
          type: 'operation.progress',
          method: tracked.operation.kind === 'step' ? 'flow.run_step' : 'flow.run',
          operationId: tracked.operation.operationId,
          workspaceDirectory: tracked.session.directory,
          workspaceHandle: tracked.session.handle,
          ...notice,
        }),
    ))
    const telemetry = await tail.read().catch(() => undefined)
    if (
      refreshSequence !== tracked.refreshSequence ||
      isTerminal(tracked.operation.state)
    ) {
      return
    }
    const current = manifest.runtime_processes?.[tracked.session.workspaceId]
    const committedSteps: string[] = []
    if (current?.run_id === tracked.operation.operationId) {
      const settled = settledStepSignatures(flow)
      for (const step of flow.steps) {
        const key = step.name.toLowerCase()
        if (settled.has(key) && settled.get(key) !== tracked.settledSteps.get(key))
          committedSteps.push(step.name)
      }
      if (committedSteps.length) {
        const isCurrent = () =>
          refreshSequence === tracked.refreshSequence &&
          !isTerminal(tracked.operation.state)
        await this.refreshSessionRevision(tracked.session, isCurrent).catch(
          () => undefined,
        )
        if (!isCurrent()) return
      }
      tracked.settledSteps = settled
    }
    const activeSteps = flow.steps.filter((step) => step.state === 'Ongoing')
    const ongoingSteps = activeSteps.map((s) => s.name)
    const ongoing = activeSteps[0]
    const subflows = Object.fromEntries(
      Array.from(telemetry?.stages ?? [], ([step, stages]) => [
        step,
        [...stages.values()],
      ]),
    )
    const currentStep = ongoing?.name ?? tracked.operation.currentStep
    const currentTool = ongoing?.tool ?? tracked.operation.currentTool
    const projectionChanged =
      tracked.operation.liveProgress !== telemetry?.progress ||
      JSON.stringify(subflows) !== JSON.stringify(tracked.operation.subflows ?? {}) ||
      currentStep !== tracked.operation.currentStep ||
      currentTool !== tracked.operation.currentTool ||
      !operationFlowMatches(tracked.operation.flow, flow)
    if (projectionChanged) {
      tracked.operation = {
        ...tracked.operation,
        currentStep,
        currentTool,
        ongoingSteps,
        liveProgress: telemetry?.progress,
        subflows,
        flow,
        updatedAt: now(),
      }
    }
    if (current?.run_id === tracked.operation.operationId) {
      const registrationChanged = tracked.registrationPending
      tracked.registrationPending = false
      if (!projectionChanged && !registrationChanged && !committedSteps.length) return
      this.invalidate()
      this.emitOperationEvent(tracked, 'operation.progress', committedSteps)
      return
    }
    if (tracked.registrationPending) return
    const failure = await readRunFailure(
      tracked.session.directory,
      tracked.operation.operationId,
    )
    if (
      refreshSequence !== tracked.refreshSequence ||
      isTerminal(tracked.operation.state)
    )
      return
    const ledgerState = terminalState(flow, tracked.requestedCancel)
    const terminal =
      ledgerState === 'succeeded' && (failure || telemetry?.failure)
        ? 'failed'
        : ledgerState
    const flowBlock = flowBlockOutcome(flow, tracked.operation.kind, terminal)
    tracked.operation = {
      ...tracked.operation,
      error:
        terminal === 'failed'
          ? {
              ...telemetry?.failure,
              code: failure?.code ?? telemetry?.failure?.code ?? 'flow_failed',
              message:
                failure?.message ??
                telemetry?.failure?.message ??
                (flow.steps.every((step) => step.state === 'Unstart')
                  ? 'ECC flow exited before starting any step'
                  : 'ECC flow failed.'),
            }
          : null,
      flow,
      ...(flowBlock ? { flowBlock } : {}),
      state: terminal,
      updatedAt: now(),
    }
    await tracked.watcher?.close()
    tracked.watcher = null
    if (tracked.poller) clearInterval(tracked.poller)
    tracked.poller = null
    this.outcomes.unshift({ ...tracked.operation })
    for (const expired of this.outcomes.splice(64)) {
      const entry = this.operations.get(expired.operationId)
      if (entry && isTerminal(entry.operation.state))
        this.operations.delete(expired.operationId)
    }
    for (const resolveWait of tracked.waiters.splice(0))
      resolveWait({ ...tracked.operation })
    await this.refreshSessionRevision(tracked.session).catch(() => undefined)
    this.invalidate()
    this.emitOperationEvent(
      tracked,
      terminal === 'succeeded'
        ? 'operation.completed'
        : terminal === 'cancelled'
          ? 'operation.cancelled'
          : 'operation.failed',
    )
  }

  private async processIsAlive(
    session: WorkspaceSession,
    entry: ProjectRuntimeProcessEntry,
  ): Promise<boolean> {
    return this.isProjectProcessAlive(
      session.projectRoot,
      session.workspaceId,
      entry.run_id,
    )
  }

  async isProjectProcessAlive(
    projectRoot: string,
    workspaceId: string,
    runId: string,
  ): Promise<boolean> {
    try {
      await this.cli.run([
        'process',
        'inspect',
        '--project',
        projectRoot,
        '--workspace',
        workspaceId,
        '--run-id',
        runId,
      ])
      return true
    } catch (error) {
      if (processNotFound(error)) return false
      throw error
    }
  }

  private async applyWorkspaceParameters(
    session: WorkspaceSession,
    parameters: Record<string, unknown>,
    expectedRevision: number,
    commandId: string,
    step?: string,
    commitStepOutput = false,
    unsetParameters: readonly string[] = [],
  ): Promise<number> {
    const args = [
      'param',
      'apply',
      '--project',
      session.projectRoot,
      '--workspace',
      session.workspaceId,
      '--expected-revision',
      String(expectedRevision),
      '--command-id',
      commandId,
      '--no-wait',
      '--plain',
      ...(step ? ['--step', step] : []),
      ...(commitStepOutput ? ['--commit-step-output'] : []),
      ...unsetParameters.flatMap((key) => ['--unset', key]),
      ...Object.entries(parameters).flatMap(([key, value]) => [
        '--set',
        `${key}=${encodeCliValue(value)}`,
      ]),
    ]
    return await this.parameterAccess.run(session.directory, 'write', async () => {
      // Save All already waits for each receipt. A concurrent ECC reader can
      // still own the lock between two --no-wait commands. Retry only an
      // explicit lock refusal, retaining the command ID and expected revision.
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.runWorkspaceMutation(session, args)
        } catch (error) {
          if (
            !(error instanceof EccCliCommandError) ||
            error.code !== 'workspace_busy' ||
            error.exitCode !== 20 ||
            attempt >= 4
          )
            throw error
          await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt))
        }
      }
    })
  }

  private async runWorkspaceMutation(session: WorkspaceSession, args: string[]) {
    this.assertProjectWritable(session.projectRoot)
    const { stdout } = await this.cli.run(args, { cwd: session.projectRoot })
    if (args[0] !== 'param' || args[1] !== 'apply') {
      await this.refreshSessionRevision(session)
      return session.workspaceRevision
    }
    const receiptRevision = parseWorkspaceRevisionReceipt(stdout)
    if (receiptRevision === undefined) {
      throw new Error(
        'ECC param apply did not return a committed Workspace Revision receipt.',
      )
    }
    session.workspaceRevision = receiptRevision
    return receiptRevision
  }

  private async refreshSessionRevision(
    session: WorkspaceSession,
    isCurrent = () => true,
  ) {
    const snapshot = await readPersistedEngineeringSnapshot(
      session.directory,
      session.workspaceId,
    )
    if (isCurrent()) session.workspaceRevision = snapshot.workspaceRevision
  }

  private assertProjectWritable(projectRoot: string): void {
    if (this.legacyReadOnlyRoots.has(resolve(projectRoot))) {
      throw new Error(
        'This legacy project is read-only until ECC migration succeeds. Retry migration after fixing the reported issue.',
      )
    }
  }

  private operationsForSession(workspaceHandle: string) {
    return [...this.operations.values()]
      .filter((tracked) => tracked.session.handle === workspaceHandle)
      .map((tracked) => ({ ...tracked.operation }))
  }

  private requireSession(workspaceHandle: string): WorkspaceSession {
    const session = this.sessions.get(workspaceHandle)
    if (!session) throw new Error('Workspace Session is not open.')
    return session
  }

  private requireOperation(request: EccRuntimeOperationRequest): TrackedOperation {
    const tracked = this.operations.get(request.operationId)
    if (!tracked || tracked.session.handle !== request.workspaceHandle) {
      throw new Error('ECC Operation is not owned by this Workspace Session.')
    }
    return tracked
  }

  private runtimeId(): string {
    return typeof this.options.runtimeId === 'function'
      ? this.options.runtimeId()
      : (this.options.runtimeId ?? this.contractRuntimeId)
  }

  private ensureContract(): Promise<void> {
    this.contractCheck ??= Promise.resolve()
      .then(() => assertEccCliPlatformSupported())
      .then(() => this.cli.run(['version', '--json']))
      .then(({ stdout }) => {
        const value = JSON.parse(stdout)
        if (isRecord(value) && value.cli_protocol_version !== undefined) {
          checkCapabilities(stdout)
        } else if (
          !isRecord(value) ||
          value.schema_version !== 2 ||
          value.runtime !== 'ECC CLI' ||
          value.cli_contract !== 1
        ) {
          throw codedError(
            'Installed ECC does not support CLI contract 1.',
            'ECC_CLI_INCOMPATIBLE',
          )
        }
        const version =
          typeof value.version === 'string'
            ? value.version
            : typeof value.ecc === 'string'
              ? value.ecc
              : 'unknown'
        this.supportsWorkspaceExecution = value.workspace_execution_config === 1
        this.contractRuntimeId = `tool:ecc@${version}`
          .replace(/[^A-Za-z0-9._:@+-]/g, '-')
          .slice(0, 128)
      })
      .catch((error) => {
        this.contractCheck = null
        throw error
      })
    return this.contractCheck
  }

  private validateWorkspaceExecution(spec: Record<string, unknown>): void {
    const value = isRecord(spec.flow) ? spec.flow.stepSubprocess : undefined
    if (stepSubprocessArgs(value).length && !this.supportsWorkspaceExecution) {
      throw new Error('Update ECC to configure step execution for this workspace.')
    }
  }

  private invalidate(): void {
    this.generation += 1
    for (const listener of this.projectionListeners) listener(this.generation)
  }

  private emit(event: EccRuntimeEvent): void {
    for (const listener of this.eventListeners) listener(event)
  }

  private emitOperationEvent(
    tracked: TrackedOperation,
    type:
      | 'operation.progress'
      | 'operation.completed'
      | 'operation.cancelled'
      | 'operation.failed',
    committedSteps: string[] = [],
  ): void {
    const base = {
      method: tracked.operation.kind === 'step' ? 'flow.run_step' : 'flow.run',
      operationId: tracked.operation.operationId,
      workspaceDirectory: tracked.session.directory,
      workspaceHandle: tracked.session.handle,
    }
    if (type === 'operation.progress') {
      this.emit({
        ...base,
        data: {
          state: tracked.operation.state,
          ...(committedSteps.length
            ? {
                stepCommitted: true,
                committedSteps,
                workspaceRevision: tracked.session.workspaceRevision,
              }
            : {}),
          ongoingSteps: tracked.operation.ongoingSteps,
          liveProgress: tracked.operation.liveProgress,
          subflows: tracked.operation.subflows,
        },
        message: tracked.operation.liveProgress?.message,
        phase: 'running',
        step: tracked.operation.currentStep,
        type,
      })
    } else if (type === 'operation.completed') {
      this.emit({
        ...base,
        type,
        workspaceRevision: tracked.session.workspaceRevision,
      })
    } else if (type === 'operation.cancelled') {
      this.emit({
        ...base,
        type,
        workspaceRevision: tracked.session.workspaceRevision,
      })
    } else {
      this.emit({
        ...base,
        code: tracked.operation.error?.code,
        details: tracked.operation.error,
        step: tracked.operation.error?.step,
        message: tracked.operation.error?.message ?? 'ECC flow was interrupted.',
        type,
        workspaceRevision: tracked.session.workspaceRevision,
      })
    }
  }
}

function sessionResult(session: WorkspaceSession) {
  return {
    directory: session.directory,
    workspaceHandle: session.handle,
    workspaceId: session.workspaceId,
    workspaceRevision: session.workspaceRevision,
  }
}

function parseWorkspaceRevisionReceipt(stdout: string): number | undefined {
  const output = stdout.trim()
  let revision: unknown
  if (output.startsWith('{') || output.startsWith('[')) {
    const parsed = parseJsonLiteral(output)
    const record = (Array.isArray(parsed) ? parsed : [parsed]).find(
      (item) => isRecord(item) && Object.hasOwn(item, 'workspace_revision'),
    )
    revision = record?.workspace_revision
  } else {
    // Plain receipts use key=value fields and can quote paths containing spaces.
    const fields = output.matchAll(/(?:^|\s)([a-z_]+)=("(?:[^"\\]|\\.)*"|[^\s]*)/g)
    const field = [...fields].find(([, key]) => key === 'workspace_revision')
    if (field) revision = /^\d+$/.test(field[2]!) ? Number(field[2]) : NaN
  }
  if (revision === undefined) return undefined
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('ECC param apply returned an invalid Workspace Revision.')
  }
  return revision
}

function updateResult(
  session: WorkspaceSession,
  workspaceRevision = session.workspaceRevision,
): EccWorkspaceUpdateResult {
  return {
    directory: session.directory,
    workspaceId: session.workspaceId,
    workspaceRevision,
  }
}

export async function declaredWorkspaceForDirectory(
  manifest: ProjectManifest,
  directory: string,
): Promise<{
  directory: string
  entry: ProjectManifest['workspaces'][number]
} | null> {
  let target: string
  try {
    target = normalizeWorkspacePath(await realpath(directory))
  } catch {
    // Automatic legacy migration can move runs/<id> between discovery and
    // this comparison. The caller still has the stable Workspace ID and can
    // resolve the manifest's newly canonical path.
    return null
  }
  for (const entry of manifest.workspaces) {
    let declared: string
    try {
      declared = normalizeWorkspacePath(await realpath(entry.workspace_path))
    } catch {
      continue
    }
    if (declared === target) return { directory: declared, entry }
  }
  return null
}

function operationSnapshot(
  session: WorkspaceSession,
  operationId: string,
  kind: 'flow' | 'step',
  step: string,
  rerun: boolean,
): EccRuntimeOperation {
  const timestamp = now()
  return {
    createdAt: timestamp,
    currentStep: step,
    currentTool: '',
    error: null,
    interruptibility: 'safe',
    kind,
    operationId,
    origin: 'gui',
    rerun,
    result: null,
    safeToStop: true,
    state: 'running',
    step,
    updatedAt: timestamp,
    workspaceId: session.workspaceId,
    workspaceRevision: session.workspaceRevision,
  }
}

export function operationFlowMatches(
  current: EccRuntimeOperation['flow'],
  next: PersistedFlow,
): boolean {
  if (!current || current.steps.length !== next.steps.length) return false
  return current.steps.every((step, index) => {
    const candidate = next.steps[index]
    return (
      candidate !== undefined &&
      step.name === candidate.name &&
      step.tool === candidate.tool &&
      step.state === candidate.state &&
      step.runtime === candidate.runtime &&
      step.peakMemory === candidate.peakMemory &&
      isDeepStrictEqual(step.failure, candidate.failure) &&
      isDeepStrictEqual(step.notices, candidate.notices)
    )
  })
}

export function registeredRunMatches(
  entry: ProjectRuntimeProcessEntry | undefined,
  runId: string,
  runtimeId: string,
): boolean {
  // The launch command may be a process supervisor such as `uv run`, so its
  // PID can differ from the ECC process that owns and registers the run.
  return entry?.run_id === runId && entry.runtime_id === runtimeId
}

function isTerminal(state: EccRuntimeOperation['state']): boolean {
  return ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(state)
}

function parameterCapability(record: Record<string, string>) {
  return {
    ...(record.support_literal !== undefined
      ? { support: parseJsonLiteral(record.support_literal) }
      : {}),
    ...(record.first_affected ? { firstAffected: record.first_affected } : {}),
  }
}

function buildCatalog(
  parameterOutput: string,
  flowOutput: string,
): Record<string, unknown> {
  const parameterCatalog = parseEccLineRecords(parameterOutput).map((record) => {
    requireRecordKind(record, 'parameter')
    for (const key of [
      'id',
      'type',
      'default_literal',
      'applies_to',
      'maps_to_literal',
    ]) {
      requireString(record[key])
    }
    return {
      id: record.id,
      type: record.type,
      default: parseJsonLiteral(record.default_literal),
      appliesTo: record.applies_to,
      backendMapping: parseJsonLiteral(record.maps_to_literal),
      ...parameterCapability(record),
      ...(record.display_key ? { display_key: record.display_key } : {}),
      ...(record.knob_id ? { knob_id: record.knob_id } : {}),
      ...(record.range_literal ? { range: parseJsonLiteral(record.range_literal) } : {}),
      ...(record.choices_literal
        ? { choices: parseJsonLiteral(record.choices_literal) }
        : {}),
      ...(record.unit ? { unit: record.unit } : {}),
      ...(record.description ? { description: record.description } : {}),
    }
  })
  const grouped = new Map<
    string,
    Array<{
      defaultSkipped: boolean
      ordinal: number
      skippable: boolean
      stepId: string
    }>
  >()
  for (const record of parseEccLineRecords(flowOutput)) {
    requireRecordKind(record, 'flow_step')
    const ordinal = parseInteger(record.ordinal)
    const entry = {
      defaultSkipped: parseBoolean(record.default_skipped),
      ordinal,
      skippable: parseBoolean(record.skippable),
      stepId: requireString(record.step_id),
    }
    const flowId = requireString(record.flow_id)
    grouped.set(flowId, [...(grouped.get(flowId) ?? []), entry])
  }
  const flowDefinitions = [...grouped].map(([flowId, entries]) => {
    entries.sort((left, right) => left.ordinal - right.ordinal)
    if (!entries.length || entries.some((entry, index) => entry.ordinal !== index)) {
      throw new Error(`ECC flow catalog ordinals are invalid: ${flowId}`)
    }
    return {
      flowId,
      stepIds: entries.map((entry) => entry.stepId),
      skippableStepIds: entries
        .filter((entry) => entry.skippable)
        .map((entry) => entry.stepId),
      defaultSkippedStepIds: entries
        .filter((entry) => entry.defaultSkipped)
        .map((entry) => entry.stepId),
    }
  })
  return { schemaVersion: 1, parameterCatalog, flowDefinitions }
}

function resolveWorkspaceParameterStep(
  step: string,
  snapshot: EccEngineeringSnapshot,
): string {
  const steps = snapshot.flow.steps
  const resolved = Array.isArray(steps)
    ? steps.find(
        (entry) =>
          isRecord(entry) &&
          typeof entry.name === 'string' &&
          eccFlowStepKey(entry.name) === eccFlowStepKey(step),
      )
    : undefined
  return isRecord(resolved) && typeof resolved.name === 'string' ? resolved.name : step
}

function parseWorkspaceParameterRecords(output: string): {
  parameters: EccWorkspaceParameterRecord[]
  stepId: string
} {
  let stepId: string | undefined
  const parameters = parseEccLineRecords(output).flatMap((record) => {
    const recordStepId = record.step_id
    if (recordStepId) {
      if (stepId && stepId !== recordStepId) {
        throw new Error('ECC workspace parameter records disagree on the flow step.')
      }
      stepId = recordStepId
    }
    if (record.record === 'parameter_list') return []
    requireRecordKind(record, 'parameter')
    for (const key of ['id', 'type', 'value_literal', 'default_literal', 'applies_to']) {
      requireString(record[key])
    }
    const range = record.range_literal
      ? parseJsonLiteral(record.range_literal)
      : undefined
    const choices = record.choices_literal
      ? parseJsonLiteral(record.choices_literal)
      : undefined
    return [
      {
        applies: record.applies_to!,
        ...(Array.isArray(choices) ? { choices } : {}),
        default: parseJsonLiteral(record.default_literal!),
        description: record.description ?? '',
        param: record.id!,
        ...parameterCapability(record),
        ...(Array.isArray(range) ? { range } : {}),
        ...(record.source ? { source: record.source } : {}),
        type: record.type!,
        ...(record.unit ? { unit: record.unit } : {}),
        value: parseJsonLiteral(record.value_literal!),
      },
    ]
  })
  return { parameters, stepId: stepId ?? '' }
}

function workspaceFlowArgs(spec: Record<string, unknown>): string[] {
  const flow = isRecord(spec.flow) ? spec.flow : {}
  return [
    ...(typeof flow.fromStepId === 'string'
      ? ['--from', eccCliFlowStepId(flow.fromStepId)]
      : []),
    ...(typeof flow.throughStepId === 'string'
      ? ['--to', eccCliFlowStepId(flow.throughStepId)]
      : []),
  ]
}

/**
 * Absolute source paths of the request's design inputs, keyed by input role.
 */
export function inputRolePaths(
  request: Pick<EccWorkspaceCreateRequest, 'workspaceSpec' | 'workspaceBindings'>,
): Map<string, string[]> {
  const spec = request.workspaceSpec
  const bindings = request.workspaceBindings
  const inputs = Array.isArray(spec.inputs) ? spec.inputs : []
  const byRole = new Map<string, string[]>()
  if (bindings.inputs === undefined && inputs.length === 0) return byRole
  const inputBindings = requireRecord(bindings.inputs)
  for (const value of inputs) {
    if (!isRecord(value)) continue
    const inputId = optionalString(value.inputId)
    const role = optionalString(value.role)
    const path = inputId ? optionalString(inputBindings[inputId]) : null
    if (!role || !path) continue
    byRole.set(role, [...(byRole.get(role) ?? []), path])
  }
  return byRole
}

/** A Workspace creation check that could not run, with the reason. */
function unavailableCreateCheck(error: unknown): EccWorkspaceCreateValidationResult {
  return {
    availability: 'unavailable',
    issues: [],
    reason: error instanceof Error ? error.message : String(error),
  }
}

/**
 * Build the `ecc rtl import` argv that copies the request's pending RTL
 * selection into the project rtl/ directory. RTL/filelist inputs on a
 * non-derived create mean "import into the project"; reuse sends none. An
 * ECC-FE handoff manifest imports through `--from-fe`, which carries the
 * frontend's verified RTL, constraints and filelist.
 */
export function rtlImportArgs(
  projectRoot: string,
  selection: {
    filelist?: string | null
    verilog?: string[] | null
    feHandoff?: string | null
  },
): string[] | null {
  const feHandoff =
    typeof selection.feHandoff === 'string' && selection.feHandoff.trim()
      ? selection.feHandoff
      : null
  const filelist =
    typeof selection.filelist === 'string' && selection.filelist.trim()
      ? selection.filelist
      : null
  const verilog = (selection.verilog ?? []).filter(
    (path) => typeof path === 'string' && path.trim(),
  )
  const sources =
    Number(feHandoff !== null) + Number(filelist !== null) + Number(verilog.length > 0)
  if (sources > 1) {
    throw new Error(
      'RTL import accepts a filelist, Verilog files or an ECC-FE handoff, not several.',
    )
  }
  if (feHandoff) {
    return ['rtl', 'import', '--project', projectRoot, '--from-fe', feHandoff, '--plain']
  }
  if (filelist) {
    return ['rtl', 'import', '--project', projectRoot, '--filelist', filelist, '--plain']
  }
  if (!verilog.length) return null
  return [
    'rtl',
    'import',
    '--project',
    projectRoot,
    ...verilog.flatMap((path) => ['--verilog', path]),
    '--plain',
  ]
}

function workspaceCreateRtlImport(
  request: EccWorkspaceCreateRequest,
  projectRoot: string,
): string[] | null {
  if (request.deriveFrom) return null
  const byRole = inputRolePaths(request)
  return rtlImportArgs(projectRoot, {
    filelist: byRole.get('filelist')?.[0],
    verilog: byRole.get('rtl') ?? [],
  })
}

interface WorkspaceCreateOptions {
  resolveDerivedEmir?: boolean
  settings?: readonly string[]
  existingProjectTiming?: ExistingProjectTiming
  inPlaceRtl?: string[]
  timingInput?: string
}

async function workspaceCreateOptions(
  request: EccWorkspaceCreateRequest,
  projectRoot: string,
): Promise<WorkspaceCreateOptions> {
  const spec = request.workspaceSpec
  const flow = requireRecord(spec.flow)
  const selection = {
    family: requireString(requireRecord(spec.pdk).familyId),
    preset: optionalString(flow.flowId) ?? undefined,
    from: optionalString(flow.fromStepId) ?? undefined,
    to: optionalString(flow.throughStepId) ?? undefined,
  }
  const sets = parameterSets(spec.parameters)
  if (request.deriveFrom) {
    if (!includesEmir(selection)) return { settings: sets }
    const settings = withoutLegacyEmir(sets)
    return {
      settings,
      resolveDerivedEmir: !settings.some((set) =>
        set.startsWith('emir.technology_file_path='),
      ),
    }
  }
  const settings = await workspaceEmirSettings(projectRoot, sets, {
    ...selection,
    pdkRoot: requireString(requireRecord(request.workspaceBindings.pdk).root),
  })
  if (request.projectMode === 'create' || inputRolePaths(request).has('sdc')) {
    return { settings }
  }
  return {
    settings,
    existingProjectTiming: await inspectExistingProjectTiming(projectRoot),
  }
}

export function projectSettingsArgs(
  request: Pick<
    EccWorkspaceCreateRequest,
    'workspaceSpec' | 'workspaceBindings' | 'eccPdkConfig' | 'projectMode'
  >,
  options?: WorkspaceCreateOptions,
): string[] {
  const spec = request.workspaceSpec
  const bindings = request.workspaceBindings
  const design = requireRecord(spec.design)
  const pdk = requireRecord(spec.pdk)
  const flow = requireRecord(spec.flow)
  const pdkBindings = requireRecord(bindings.pdk)
  const byRole = inputRolePaths(request)
  const sdc = options?.timingInput ?? byRole.get('sdc')?.[0]
  const unsetSdc =
    !sdc &&
    (request.projectMode === 'create' || options?.existingProjectTiming === 'placeholder')
  const parameters = isRecord(spec.parameters) ? spec.parameters : {}
  const set = (key: string, value: unknown): string[] => {
    if (typeof value === 'string' && value.trim()) return ['--set', `${key}=${value}`]
    if (typeof value === 'number' && Number.isFinite(value)) {
      return ['--set', `${key}=${String(value)}`]
    }
    if (Array.isArray(value) && value.length) {
      return ['--set', `${key}=${JSON.stringify(value)}`]
    }
    return []
  }
  const pdkConfig = request.eccPdkConfig
  // Pending RTL is normally imported. Template files already in rtl/ can
  // be registered directly in the project without copying them onto themselves.
  return [
    ...set('design.name', design.name),
    ...set('design.top', design.topModule),
    ...set('design.rtl', options?.inPlaceRtl),
    ...set('design.clock_port', design.clockPort),
    ...set('design.frequency_mhz', parameters['design.frequency_mhz']),
    ...set('design.netlist', byRole.get('netlist')?.[0]),
    ...set('design.def', byRole.get('def')?.[0]),
    ...(unsetSdc ? ['--unset', 'design.sdc'] : set('design.sdc', sdc)),
    ...set('pdk.name', pdk.familyId),
    ...set('pdk.root', pdkBindings.root),
    ...set('pdk.external_paths', pdkConfig?.externalPaths),
    ...set('pdk.overrides.tech', pdkConfig?.overrides?.tech),
    ...set('pdk.overrides.lefs', pdkConfig?.overrides?.lefs),
    ...set('pdk.overrides.libs', pdkConfig?.overrides?.libs),
    ...set('flow.preset', flow.flowId),
  ]
}

export function projectInitArgs(
  request: EccWorkspaceCreateRequest,
  requestedProjectRoot: string,
): string[] | null {
  if (request.projectMode !== 'create') return null
  if (request.deriveFrom) {
    throw new Error('A derived Workspace requires an existing Project.')
  }
  const design = requireRecord(requireRecord(request.workspaceSpec).design)
  const args = [
    'init',
    requestedProjectRoot,
    '--project-name',
    request.projectName?.trim() || basename(requestedProjectRoot),
    '--design-name',
    requireString(design.name),
  ]
  if (request.projectMpc) {
    args.push(
      '--mpc-resource-id',
      request.projectMpc.resourceId,
      '--mpc-display-name',
      request.projectMpc.displayName,
      '--mpc-version',
      request.projectMpc.version,
      '--mpc-root',
      request.projectMpc.root,
    )
    args.push(...mpcSelectionArgs(request.projectMpc))
  }
  return args
}

export function projectManifestCreateArgs(
  projectRoot: string,
  mutation: Record<string, unknown>,
): string[] {
  const args = [
    'init',
    projectRoot,
    '--project-name',
    requireString(mutation.name),
    '--design-name',
    requireString(mutation.designName),
  ]
  if (mutation.mpc === undefined || mutation.mpc === null) return args
  const mpc = requireRecord(mutation.mpc)
  args.push(
    '--mpc-resource-id',
    requireString(mpc.resource_id),
    '--mpc-display-name',
    requireString(mpc.display_name),
    '--mpc-version',
    requireString(mpc.installed_version),
    '--mpc-root',
    requireString(mpc.path),
  )
  args.push(
    ...mpcSelectionArgs({
      contractVersion: mpc.contract_version,
      designIndex:
        mpc.contract_version === 'mpc66_v1' ? undefined : requireRecord(mpc.design).index,
      interfaceName: mpc.interface_name,
      uid: mpc.uid,
      cellName: mpc.cell_name,
    }),
  )
  return args
}

function mpcSelectionArgs(mpc: {
  contractVersion?: unknown
  designIndex?: unknown
  interfaceName?: unknown
  uid?: unknown
  cellName?: unknown
}): string[] {
  if (mpc.contractVersion !== 'mpc66_v1') {
    return ['--mpc-design-index', String(requireNonNegativeInteger(mpc.designIndex))]
  }
  const uid = optionalString(mpc.uid)
  const cellName = optionalString(mpc.cellName)
  return [
    '--mpc-interface',
    optionalString(mpc.interfaceName) ?? MPC66_V1_INTERFACE,
    ...(uid ? ['--mpc-uid', uid] : []),
    ...(cellName ? ['--mpc-cell', cellName] : []),
  ]
}

export function workspaceCreateCommands(
  request: EccWorkspaceCreateRequest,
  projectRoot: string,
  options?: WorkspaceCreateOptions,
): string[][] {
  const workspaceId = basename(resolve(request.targetDirectory))
  const executionArgs = stepSubprocessArgs(
    requireRecord(request.workspaceSpec.flow).stepSubprocess,
  )
  if (request.deriveFrom) {
    const flow = requireRecord(request.workspaceSpec.flow)
    if (
      typeof flow.fromStepId !== 'string' ||
      !flow.fromStepId.trim() ||
      typeof flow.throughStepId !== 'string' ||
      !flow.throughStepId.trim()
    ) {
      throw new Error('Creating from output requires a continuation step and endpoint.')
    }
    const parameters = (
      options?.settings ?? parameterSets(request.workspaceSpec.parameters)
    ).flatMap((set) => ['--set', set])
    return [
      [
        'workspace',
        'derive',
        request.deriveFrom.workspaceId,
        workspaceId,
        '--project',
        projectRoot,
        ...workspaceFlowArgs(request.workspaceSpec),
        '--command-id',
        request.commandId,
        '--no-wait',
        ...executionArgs,
      ],
      ...(parameters.length
        ? [
            [
              'param',
              'apply',
              '--project',
              projectRoot,
              '--workspace',
              workspaceId,
              '--no-wait',
              ...parameters,
            ],
          ]
        : []),
    ]
  }
  // A timing input can own the clock even when project apply stores a frequency.
  const preserveSdc =
    inputRolePaths(request).has('sdc') ||
    (request.projectMode !== 'create' && options?.existingProjectTiming === 'preserve')
  return [
    [
      'project',
      'apply',
      '--project',
      projectRoot,
      ...projectSettingsArgs(request, options),
      '--no-wait',
    ],
    [
      'workspace',
      'create',
      workspaceId,
      '--project',
      projectRoot,
      '--path',
      resolve(request.targetDirectory),
      '--command-id',
      request.commandId,
      '--no-wait',
      ...workspaceFlowArgs(request.workspaceSpec),
      ...executionArgs,
      ...(options?.settings ?? parameterSets(request.workspaceSpec.parameters))
        .filter((set) => !preserveSdc || !set.startsWith('design.frequency_mhz='))
        .flatMap((set) => ['--set', set]),
    ],
  ]
}

export function workspaceRefreshArgs(options: {
  commandId: string
  expectedWorkspaceRevision?: number
  force?: boolean
  keepBackup?: boolean
  projectRoot: string
  workspaceId: string
  stepSubprocess?: unknown
}): string[] {
  return [
    'workspace',
    'refresh',
    options.workspaceId,
    '--project',
    options.projectRoot,
    ...(options.expectedWorkspaceRevision !== undefined
      ? ['--expected-revision', String(options.expectedWorkspaceRevision)]
      : []),
    '--command-id',
    options.commandId,
    '--no-wait',
    ...(options.force ? ['--force'] : []),
    ...(options.keepBackup ? ['--keep-backup'] : []),
    ...stepSubprocessArgs(options.stepSubprocess),
  ]
}

export function workspaceDefViewArgs(options: {
  defPath: string
  projectRoot: string
  workspaceId: string
}): string[] {
  return [
    'defview',
    '--project',
    options.projectRoot,
    '--workspace',
    options.workspaceId,
    '--def',
    resolve(options.defPath),
    '--plain',
  ]
}

const ORIGIN_RTL_SUFFIXES = new Set(['.v', '.sv', '.svh', '.vh'])

/**
 * Legacy projects predate project-level `design.rtl`: their RTL sources only
 * exist inside the workspace `origin/` directory, so `ecc workspace refresh`
 * fails its step-input preflight with `step_input_missing`. Recover by
 * importing those origin sources into the project through `ecc rtl import`
 * (ECC remains the only writer of project configuration), then the caller
 * retries the refresh.
 */
async function legacyOriginRtlImportArgs(
  error: unknown,
  session: WorkspaceSession,
): Promise<string[] | null> {
  if (
    !(error instanceof EccCliCommandError) ||
    error.code !== 'step_input_missing' ||
    !error.message.includes('requires design.rtl')
  ) {
    return null
  }
  const originDirectory = join(session.directory, 'origin')
  let entries: string[]
  try {
    entries = await readdir(originDirectory)
  } catch {
    return null
  }
  const verilog = entries
    .filter((name) => ORIGIN_RTL_SUFFIXES.has(extname(name).toLowerCase()))
    .map((name) => join(originDirectory, name))
    .sort()
  return rtlImportArgs(session.projectRoot, { verilog })
}

function parameterSets(value: unknown): string[] {
  if (!isRecord(value)) return []
  return Object.entries(value)
    .filter(
      ([key, parameter]) => key !== 'emir.technology_file_path' || parameter != null,
    )
    .map(([key, parameter]) => `${key}=${encodeCliValue(parameter)}`)
}

function encodeCliValue(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function settledStepSignatures(flow?: PersistedFlow): Map<string, string> {
  const settled = new Map<string, string>()
  for (const step of flow?.steps ?? []) {
    if (step.state !== 'Unstart' && step.state !== 'Ongoing') {
      settled.set(
        step.name.toLowerCase(),
        `${step.state}|${step.runtime}|${step.peakMemory}`,
      )
    }
  }
  return settled
}

async function firstFlowStep(session: WorkspaceSession): Promise<string> {
  const first = (await readWorkspaceFlow(session.directory)).steps[0]?.name
  if (!first) throw new Error('Workspace flow does not contain a first step.')
  return first
}

export function workspaceParameterValue(
  parameters: Record<string, unknown>,
  entry: Record<string, unknown>,
): unknown {
  const directKeys = [entry.id, entry.backendMapping, entry.display_key]
  for (const key of directKeys) {
    if (typeof key === 'string' && Object.hasOwn(parameters, key)) {
      return parameters[key]
    }
  }
  if (isRecord(entry.backendMapping)) {
    for (const [section, key] of Object.entries(entry.backendMapping)) {
      const values = parameters[section]
      if (typeof key === 'string' && isRecord(values) && Object.hasOwn(values, key)) {
        return values[key]
      }
    }
  }
  return entry.default
}

async function resolveRunStep(directory: string, requested: string): Promise<string> {
  const flow = await readWorkspaceFlow(directory).catch(() => null)
  if (!flow || flow.steps.some(({ name }) => name === requested)) return requested
  const key = eccFlowStepKey(requested)
  return flow.steps.find(({ name }) => eccFlowStepKey(name) === key)?.name ?? requested
}

async function readOperationLogTail(path: string, maxBytes: number) {
  const info = await stat(path)
  if (!info.isFile()) throw new Error('Expected an ECC operation log file.')
  const offset = Math.max(0, info.size - maxBytes)
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(info.size, maxBytes))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    return {
      content: buffer.subarray(0, bytesRead).toString('utf8'),
      truncated: offset > 0,
    }
  } finally {
    await handle.close()
  }
}

function operationLogPath(runId: string): string {
  return `log/${runId}.log`
}

/**
 * Resolve the log file for one operation. The registry log_path is advisory:
 * only trust it while it belongs to this exact run and resolves inside the
 * workspace without crossing symlinks; anything else falls back to the
 * run-id-derived default path (the Workspace-root log contract).
 */
export async function resolveOperationLogPath(options: {
  workspaceDirectory: string
  operationId: string
  entry: { log_path?: string; run_id: string } | null | undefined
}): Promise<string> {
  const fallback = resolve(
    options.workspaceDirectory,
    operationLogPath(options.operationId),
  )
  if (
    options.entry &&
    options.entry.run_id === options.operationId &&
    typeof options.entry.log_path === 'string'
  ) {
    const authorized = await resolveContainedLogPath(
      options.workspaceDirectory,
      options.entry.log_path,
    )
    if (authorized) return authorized
  }
  return fallback
}

/**
 * Resolve a workspace-relative manifest path to a real file path that stays
 * inside the workspace directory. Returns null when the path is absolute,
 * traverses outside the workspace, or crosses a symlink (either itself or an
 * ancestor), so callers can fall back to an authorized default.
 */
async function resolveContainedLogPath(
  workspaceDirectory: string,
  relativePath: string,
): Promise<string | null> {
  if (isAbsolute(relativePath)) return null
  const root = resolve(workspaceDirectory)
  const target = resolve(root, relativePath)
  if (!isPathWithinRoot(target, root)) return null
  let probe = target
  // Reject symlinked targets or symlinked ancestors; the file may not exist
  // yet while the nearest existing ancestor still must stay inside the root.
  while (true) {
    try {
      const stats = await lstat(probe)
      if (stats.isSymbolicLink()) return null
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
    }
    const parent = dirname(probe)
    if (parent === probe) return null
    probe = parent
  }
  const [resolvedProbe, resolvedRoot] = await Promise.all([
    realpath(probe),
    realpath(root),
  ])
  return isPathWithinRoot(resolvedProbe, resolvedRoot) ? target : null
}

function runtimeResourceId(runtimeId: string): string | null {
  if (!runtimeId.startsWith('tool:')) return null
  return runtimeId.split('@', 1)[0] ?? null
}

function createPosixTar(
  files: readonly { archivePath: string; content: string }[],
): Uint8Array {
  if (files.length > 256) throw new Error('Signoff additional file count exceeds 256.')
  const seen = new Set<string>()
  const chunks: Buffer[] = []
  let total = 0
  for (const file of files) {
    const path = file.archivePath
    if (
      !path ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.includes('\0') ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    ) {
      throw new Error(`Invalid signoff additional file path: ${path}`)
    }
    if (seen.has(path)) throw new Error(`Duplicate signoff additional file path: ${path}`)
    seen.add(path)
    const content = Buffer.from(file.content, 'utf8')
    if (content.length > 16 * 1024 * 1024) {
      throw new Error(`Signoff additional file exceeds 16 MiB: ${path}`)
    }
    total += content.length
    if (total > 64 * 1024 * 1024) {
      throw new Error('Signoff additional files exceed 64 MiB.')
    }
    chunks.push(createTarHeader(path, content.length), content)
    const padding = (512 - (content.length % 512)) % 512
    if (padding) chunks.push(Buffer.alloc(padding))
  }
  chunks.push(Buffer.alloc(1024))
  return Buffer.concat(chunks)
}

function createTarHeader(path: string, size: number): Buffer {
  const header = Buffer.alloc(512)
  const encoded = Buffer.from(path, 'utf8')
  let name = encoded
  let prefix = Buffer.alloc(0)
  if (encoded.length > 100) {
    const split = path.lastIndexOf('/')
    if (split <= 0) throw new Error(`Signoff additional file path is too long: ${path}`)
    prefix = Buffer.from(path.slice(0, split), 'utf8')
    name = Buffer.from(path.slice(split + 1), 'utf8')
  }
  if (name.length > 100 || prefix.length > 155) {
    throw new Error(`Signoff additional file path is too long: ${path}`)
  }
  name.copy(header, 0)
  writeTarOctal(header, 100, 8, 0o600)
  writeTarOctal(header, 108, 8, 0)
  writeTarOctal(header, 116, 8, 0)
  writeTarOctal(header, 124, 12, size)
  writeTarOctal(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header[156] = 0x30
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  prefix.copy(header, 345)
  const checksum = header.reduce((sum, value) => sum + value, 0)
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function writeTarOctal(
  target: Buffer,
  offset: number,
  length: number,
  value: number,
): void {
  const encoded = value.toString(8)
  if (encoded.length > length - 1) throw new Error('Signoff tar numeric field overflow.')
  target.write(`${encoded.padStart(length - 1, '0')}\0`, offset, length, 'ascii')
}

function requireRecordKind(record: Record<string, string>, expected: string): void {
  if (record.record !== expected)
    throw new Error(`Unexpected ECC catalog record: ${record.record}`)
}

function projectDoctorResult(output: string): Record<string, unknown> {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return { doctor: 'project', status: 'not_applicable' }
  const records = parseEccLineRecords(
    lines.map((line) => `record=project_doctor ${line}`).join('\n'),
  )
  const primary = records.find((record) => record.doctor === 'project')
  if (!primary) return { doctor: 'project', status: 'not_applicable' }
  const findings = records.filter((record) => record.check)
  return {
    doctor: 'project',
    status: primary.status,
    checked: primary.checked ? parseInteger(primary.checked) : 0,
    inconsistent: primary.inconsistent ? parseInteger(primary.inconsistent) : 0,
    ...(primary.fixed ? { fixed: parseInteger(primary.fixed) } : {}),
    findings,
  }
}

function parseInteger(value: unknown): number {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error('ECC catalog integer is invalid.')
  }
  const result = Number(value)
  if (!Number.isSafeInteger(result)) throw new Error('ECC catalog integer is too large.')
  return result
}

function requireNonNegativeInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error('Expected a non-negative integer.')
  }
  return Number(value)
}

/**
 * Normalize an untyped create-mutation `rtlImport` record into the selection
 * shape consumed by rtlImportArgs. Shape validity is enforced upstream by
 * validateProjectManifestMutation.
 */
function rtlImportSelection(value: unknown): {
  filelist?: string | null
  verilog?: string[] | null
  feHandoff?: string | null
} {
  if (!isRecord(value)) return {}
  const filelist = optionalString(value.filelist)
  const feHandoff = optionalString(value.feHandoff)
  const verilog = Array.isArray(value.verilog)
    ? value.verilog.filter((item): item is string => typeof item === 'string')
    : []
  return { filelist, feHandoff, verilog }
}

function parseBoolean(value: unknown): boolean {
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error('ECC catalog boolean is invalid.')
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error('Required value is missing.')
  return value
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Required object is missing.')
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

function now(): number {
  return Date.now() / 1000
}

async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  aborted: () => boolean,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    if (aborted()) throw new Error('ECC CLI exited before its process registration.')
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
  }
  throw new Error('Timed out waiting for ECC CLI process registration.')
}

function childExitStatus(value: {
  code: number | null
  signal: NodeJS.Signals | null
}): string | number {
  return value.code ?? value.signal ?? 'unknown'
}
