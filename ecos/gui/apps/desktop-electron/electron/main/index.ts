import { TimingEstimateService } from '../services/timingEstimateService'
import { AreaEstimateService } from '../services/areaEstimateService'
import { randomUUID } from 'node:crypto'
import type { AiWorkspaceServices } from './registerAiWorkspaceIpc'
import { createIntakeWorkspace } from '../services/ai/localRtlIntakeService'
import { createPpaPreflight } from '../services/ai/ppaPreflight'
import { DesktopRtlStudioService } from '../services/ai/rtlStudioService'
import { AutoClosureService } from '../services/ai/autoClosureService'
import { AiRunnerService } from '../services/aiRunner/runnerService'
import { EccCliAdapter } from '../services/aiRunner/eccExecutionAdapter'
import { DesktopAgentPriorsLoader } from '../services/aiRunner/agentPriorsLoader'
import type { PdkTierService } from '../services/ecosup/pdkTierService'
import { applyEcosupBindingEnv } from '../services/ecosup/ecosupRuntimeEnv'
import { createStudioRuntime } from '../services/ecosup/studioRuntime'
import { app, dialog, BrowserWindow, ipcMain, protocol } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runAfterAppReady } from './appReady'
import { resolveCliPassthrough } from '../services/ecosup/cliPassthrough'
import { applyHeadlessDisplayHint, parseCliInvocation, runCliCommand } from './cliEntry'
import { createMainWindow } from './createMainWindow'
import { configureGpuMode } from './gpuMode'
import { registerIpc } from './registerIpc'
import { installProcessDiagnostics, reportPreviousCrashDumps } from './processDiagnostics'
import {
  ChipViewerHealthStateMachine,
  ProcessSupervisor,
  type SidecarName,
} from '../services/processSupervisor'
import { logShutdownFailure, type ShutdownCoordinator } from './shutdownCoordinator'
import { createShutdownCoordinator } from './createShutdownCoordinator'
import { handleSecondInstance } from '../services/appSecondInstance'
import { AppInfoService } from '../services/appInfoService'
import { EccCliCommandError, EccCliProcess } from '../services/eccCli/cliProcess'
import {
  createCachedPdkVerifier,
  verifyIcs55PdkRoot,
} from '../services/eccCli/verifyPdkRoot'
import {
  EnvironmentDoctorService,
  environmentDoctorLimits,
} from '../services/environmentDoctorService'
import { BackendWorkspaceService } from '../services/backendWorkspaceService'
import { WorkspaceQualityService } from '../services/engineering-analysis/workspaceQualityService'
import { ProjectComparisonFileWatcher } from '../services/projectComparisonFileWatcher'
import { BackendProjectComparisonService } from '../services/backendProjectComparisonService'
import { ProjectWorkspaceFlowService } from '../services/projectWorkspaceFlowService'
import { prepareDesktopLogs } from '../services/desktopLogPaths'
import {
  createEccRuntimeEnv,
  resolveDurableEccExecutable,
  resolveEccExecutable,
  resolveExternalEccBinDir,
} from '../services/eccCli/runtimeEnv'
import type { EccRuntimeEnvOptions } from '../services/eccCli/runtimeEnv'
import { EccRpcRuntimeService } from '../services/frontendRpc/runtimeService'
import { resolveEccSidecarLogDirectory } from '../services/frontendRpc/sidecarLogDirectory'
import { EccRpcSidecarProcess } from '../services/frontendRpc/sidecarProcess'
import {
  declaredWorkspaceForDirectory,
  EccCliRuntimeService,
} from '../services/eccCli/runtimeService'
import { readPersistedEngineeringSnapshot } from '../services/eccCli/engineeringSnapshotReader'
import { discoverProject, readProjectManifest } from '../services/eccCli/persistedState'
import { trustedAgentPath } from '../services/agentDiscovery'
import { ByokMcpCopilotAdapter } from '../services/copilot/byokMcpCopilotAdapter'
import { CopilotHistoryStore } from '../services/copilot/copilotHistoryStore'
import { executeChipViewerProtectedRun } from '../services/chipViewer/chipViewerRunExecution'
import { CopilotService } from '../services/copilot/copilotService'
import { CopilotSecretStore } from '../services/copilot/copilotSecretStore'
import { discoverLocalModels } from '../services/copilot/localModelDiscovery'
import { LocalCliCopilotAdapter } from '../services/copilot/localCliCopilotAdapter'
import {
  createFrontendRpcLaunchResolver,
  frontendRuntimeEventFromNotification,
} from '../services/frontendRpcRuntime'
import { FrontendRpcRuntimeService } from '../services/frontendRpcRuntimeService'
import { ChipViewerService } from '../services/chipViewerService'
import { CliInstallerService } from '../services/cliInstallerService'
import { EcosAgentDiscoveryService } from '../services/eccMcpDiscoveryService'
import { desktopApiEventChannels, type DesignTool } from '@ecos-studio/shared'
import { configureElectronLoggerFile, electronLogger } from '../services/logger'
import {
  applyWindowMenuState,
  clearWindowMenuState,
  registerApplicationMenu,
} from '../services/menuService'
import { ProjectScopeService } from '../services/projectScopeService'
import { ProjectReadGrantStore } from '../services/projectReadGrantStore'
import { ProjectManifestService } from '../services/projectManifestService'
import { WorkspaceDiagnosticsService } from '../services/eccCli/workspaceDiagnosticsService'
import { ProjectDoctorService } from '../services/projectDoctorService'
import { FrontendProjectManifestService } from '../services/frontendProjectManifestService'
import {
  ProjectManagementReadService,
  type ProjectWorkspaceConfiguration,
} from '../services/projectManagementReadService'
import { ProjectWorkspaceImportService } from '../services/projectWorkspaceImportService'
import { ResourceManagerService } from '../services/resourceManagerService'
import { ResourceUpdateScheduler } from '../services/resourceUpdateScheduler'
import {
  selectDefaultIcs55Pdk,
  type PdkInventoryService,
} from '../services/pdkInventoryService'
import { ProjectEccConfigService } from '../services/projectEccConfigService'
import { SettingsStore } from '../services/settingsStore'
import { ShellPtyService } from '../services/shellPtyService'
import {
  registerSurferProtocolSchemes,
  SurferProtocolService,
} from '../services/surferProtocolService'
import { bindWindowEvents } from '../services/windowService'
import {
  createReviewCapabilities,
  createReviewDoctor,
  createReviewScopeReader,
} from '../services/frontendReviewScope'
import { WorkspaceResourceService } from '../services/workspaceResourceService'
import { WorkspaceService } from '../services/workspaceService'
import { WorkspaceCreationJournal } from '../services/workspaceCreationJournal'
import { commitDeferredWorkspacePdkBinding } from '../services/workspacePdkBindings'
import {
  workspaceWindowRegistry,
  type WorkspaceWindowLike,
} from '../services/workspaceWindowRegistry'

/**
 * CLI pass-through launches (`--cli ecc ...`) are dispatched before the
 * single-instance lock is consulted: they run as independent processes,
 * including on headless machines and while the GUI is running.
 */
const cliInvocation = parseCliInvocation(process.argv)
if (cliInvocation) {
  applyHeadlessDisplayHint(process.env)
}

const gotSingleInstanceLock = cliInvocation || app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
}

let ipcRegistered = false
let workspaceReplacementRecoveryComplete = false
let workspaceReplacementRecovery: Promise<void> | null = null
let projectScopeService: ProjectScopeService | null = null
let services: {
  aiWorkspace: AiWorkspaceServices
  appInfoService: AppInfoService
  environmentDoctorService: EnvironmentDoctorService
  backendWorkspaceService: BackendWorkspaceService
  backendProjectComparisonService: BackendProjectComparisonService
  projectWorkspaceFlowService: ProjectWorkspaceFlowService
  tiers: PdkTierService
  cliInstallerService: CliInstallerService
  areaEstimate: AreaEstimateService
  timingEstimate: TimingEstimateService
  aiRunner: AiRunnerService
  copilotService: CopilotService
  eccMcpDiscoveryService: EcosAgentDiscoveryService
  eccRuntimeService: EccCliRuntimeService
  frontendRpcRuntimeService: FrontendRpcRuntimeService
  projectManagementReadService: ProjectManagementReadService
  projectWorkspaceImportService: ProjectWorkspaceImportService
  projectManifestService: ProjectManifestService
  workspaceDiagnostics: WorkspaceDiagnosticsService
  projectDoctorService: ProjectDoctorService
  settingsStore: SettingsStore
  resourceManagerService: ResourceManagerService
  resourceUpdateScheduler: ResourceUpdateScheduler
  pdkInventoryService: PdkInventoryService
  projectEccConfigService: ProjectEccConfigService
  chipViewerService: ChipViewerService
  shellService: ShellPtyService
  surferProtocolService: SurferProtocolService
  workspaceResourceService: WorkspaceResourceService
  workspaceService: WorkspaceService
  workspaceCreationJournal: WorkspaceCreationJournal
  shutdownCoordinator: ShutdownCoordinator
  sidecarSupervisors: Record<SidecarName, ProcessSupervisor>
  chipViewerHealth: ChipViewerHealthStateMachine
} | null = null

function readHostInfo(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

configureGpuMode({
  app,
  env: process.env,
  hostProductName: readHostInfo('/sys/class/dmi/id/product_name'),
  hostVendor: readHostInfo('/sys/class/dmi/id/sys_vendor'),
  isPackaged: app.isPackaged,
  platform: process.platform,
})

const { mainLogFile, sessionDirectory: logSessionDirectory } = prepareDesktopLogs()
configureElectronLoggerFile(mainLogFile)
// P1-N16: Wire Studio process diagnostics, fatal signal handler, and previous crash dump reporting at startup.
installProcessDiagnostics(app, {
  sessionLogPath: mainLogFile,
  onTerminationSignal: (sig) => {
    electronLogger.warn('[desktop] Graceful termination initiated on %s', sig)
    if (services) {
      for (const supervisor of Object.values(services.sidecarSupervisors)) {
        supervisor.markStopping()
      }
    }
    app.quit()
  },
})
try {
  reportPreviousCrashDumps(app.getPath('crashDumps'))
} catch {
  // crashDumps path may be unavailable before app initialization in headless/test runs.
}
electronLogger.status('[desktop] Logs: %s', mainLogFile)
electronLogger.status('[runtime] Runtime: ECC CLI + frontend RPC (ECC-FE only)')
registerSurferProtocolSchemes(protocol)

if (process.env.ECOS_ELECTRON_SMOKE === '1') {
  ipcMain.on('ecos-smoke:complete', () => {
    app.exit(0)
  })
  ipcMain.on('ecos-smoke:failed', (_event, message) => {
    electronLogger.error('[desktop] Smoke test failed: %s', String(message))
    app.exit(1)
  })
}

function getDesktopServices() {
  if (services) {
    return services
  }

  // P1-N16: Instantiate unified ProcessSupervisor across all 5 Studio sidecars + ChipViewer health state machine
  // BEFORE creating runtime services so every sidecar binds real start/ready/stderr/exit lifecycle hooks.
  const makeSupervisor = (name: SidecarName) =>
    new ProcessSupervisor({
      name,
      onStateChange: (snapshot) => {
        electronLogger.info(
          '[supervisor] sidecar=%s state=%s restarts=%d/%d',
          snapshot.name,
          snapshot.state,
          snapshot.restartCount,
          snapshot.maxRestarts,
        )
      },
    })
  const sidecarSupervisors: Record<SidecarName, ProcessSupervisor> = {
    'ecc-backend': makeSupervisor('ecc-backend'),
    'ecc-frontend': makeSupervisor('ecc-frontend'),
    'chip-viewer': makeSupervisor('chip-viewer'),
    'ecos-agent': makeSupervisor('ecos-agent'),
    'shell-pty': makeSupervisor('shell-pty'),
  }
  const chipViewerHealth = new ChipViewerHealthStateMachine()

  const settingsStore = new SettingsStore({
    filePath: join(app.getPath('userData'), 'settings.json'),
  })
  const projectReadGrantStore = new ProjectReadGrantStore({
    filePath: join(app.getPath('userData'), 'project-read-grants.json'),
  })
  const eccRuntimeOptions = {
    appPath: app.getAppPath(),
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...(app.isPackaged ? { ECOS_ELECTRON_RESOURCES_PATH: process.resourcesPath } : {}),
    },
    isPackaged: app.isPackaged,
    platform: process.platform,
    userDataPath: app.getPath('userData'),
    externalEccBinDir: resolveExternalEccOverride(),
  }
  const runtimeEnv = createEccRuntimeEnv(eccRuntimeOptions)
  const eccExecutable = resolveEccExecutable(eccRuntimeOptions)
  if (eccExecutable) {
    electronLogger.info('[runtime] Using ECC executable %s', eccExecutable)
  } else {
    electronLogger.warn(
      '[runtime] ECC executable is unavailable on this platform or installation',
    )
  }
  const appInfoService = new AppInfoService({
    appVersionProvider: () => app.getVersion(),
    envProvider: () => eccEnvironment(),
    resolveCommand: () => resolveDurableEccExecutable(eccRuntimeOptions),
  })
  const resourceInUse = (resourceId: string) =>
    ((areaEstimate.running || timingEstimate.running || assess.isRunning()) &&
      (resourceId === 'tool:ecc' || resourceId.startsWith('pdk:'))) ||
    eccRuntimeService.isRuntimeResourceInUse(resourceId)
  const runtimeInUse = async (): Promise<boolean> =>
    (await resourceInUse('tool:ecc')) ||
    frontendRpcCore.activeWorkspaceDirectory !== null ||
    frontendRpcCore.hasActiveOperations() ||
    frontendRpcCore.hasPendingRuntimeWork()
  const frontendLaunchOptions = {
    env: app.isPackaged ? {} : runtimeEnv,
    frontendRootSearchRoots: app.isPackaged ? [] : [process.cwd(), app.getAppPath()],
  }
  const resourceManagerService: ResourceManagerService = new ResourceManagerService({
    frontendLaunchOptions,
    verifyIcs55Root: createCachedPdkVerifier(
      () => resolveDurableEccExecutable(eccRuntimeOptions),
      (root, command) =>
        verifyIcs55PdkRoot(
          new EccCliProcess({
            resolveLaunch: () => ({ command }),
            onDiagnostic: (text) => tiers.report(text),
            envProvider: () => eccEnvironment(),
          }),
          root,
        ),
    ),
    resourceInUse,
  })
  // Broadcast detected updates to every window: automatic checks run outside
  // any IPC request, so the renderer relies on this push channel.
  const resourceUpdateScheduler = new ResourceUpdateScheduler({
    resourceManagerService,
    emit: (event) => {
      const windows = BrowserWindow.getAllWindows().filter(
        (window) =>
          !window.isDestroyed() &&
          !window.webContents.isLoadingMainFrame() &&
          window.webContents.getURL(),
      )
      for (const window of windows) {
        window.webContents.send(desktopApiEventChannels.resourcesUpdatesDetected, event)
      }
      return windows.length > 0
    },
  })
  const pdkInventoryService = resourceManagerService.getPdkInventoryService()
  const cliInstallerService = new CliInstallerService({
    resourceManager: resourceManagerService,
    env: process.env,
    platform: process.platform,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    userDataPath: app.getPath('userData'),
    externalBinDir: resolveExternalEccOverride(),
    runtimeInUse: () => resourceInUse('tool:ecc'),
  })
  const {
    tiers,
    resolveLaunch,
    profileEnv,
    profileBinding,
    agentEnvironment: bindAgentEnv,
  } = createStudioRuntime(
    eccRuntimeOptions,
    runtimeEnv.CHIPCOMPILER_ECC_PLACEOPT_ROOT,
    resourceManagerService,
    cliInstallerService,
    runtimeInUse,
  )
  const runtimeEnvProvider = async (designTool: DesignTool = 'backend') => {
    // Rebuild the base env on every resolution so a bundle acquired (or
    // refreshed) by the CLI installer contributes fresh PATH and
    // LD_LIBRARY_PATH entries — the packaged mount or bundle home may not
    // have existed at startup.
    const binding = profileBinding()
    const baseEccEnv =
      designTool === 'frontend' && binding
        ? eccRuntimeOptions.env
        : createEccRuntimeEnv(eccRuntimeOptions)
    const merged = await resourceManagerService.createRuntimeEnv(baseEccEnv, {
      platform: process.platform,
      designTool,
    })
    if (app.isPackaged) delete merged.ECOS_FE_DEV_ROOT
    return applyEcosupBindingEnv(merged, binding, designTool)
  }
  const eccEnvironment = async () => {
    const executable = resolveDurableEccExecutable(eccRuntimeOptions)
    if (executable) await cliInstallerService.assertRuntimeCompatible(executable)
    return runtimeEnvProvider('backend')
  }
  const estimateRuntime = {
    executable: () => resolveDurableEccExecutable(eccRuntimeOptions),
    environment: eccEnvironment,
  }
  const assess = createPpaPreflight(estimateRuntime)
  const areaEstimate = new AreaEstimateService(estimateRuntime)
  const timingEstimate = new TimingEstimateService(estimateRuntime)
  const eccCliProcess = new EccCliProcess({
    onDiagnostic: tiers.report,
    resolveLaunch,
    envProvider: eccEnvironment,
  })
  const environmentDoctorService = new EnvironmentDoctorService({
    runner: async (args) => {
      try {
        return await eccCliProcess.run(args, environmentDoctorLimits())
      } catch (error) {
        if (error instanceof EccCliCommandError) {
          return {
            exitCode: error.exitCode,
            stdout: error.stdout,
            stderr: error.stderr,
          }
        }
        throw error
      }
    },
  })
  const eccRuntimeService = new EccCliRuntimeService({
    onDiagnostic: tiers.report,
    envProvider: eccEnvironment,
    resolveLaunch,
  })
  // P1-N16: Bind ecc-backend ProcessSupervisor to real EccCliRuntimeService lifecycle events.
  eccRuntimeService.onEvent((event) => {
    const sup = sidecarSupervisors['ecc-backend']
    if (event.type === 'runtime.stderr' && typeof event.text === 'string') {
      sup.recordLog(event.text)
    } else if (event.type === 'runtime.exited') {
      if (event.reason === 'shutdown') {
        sup.markStopped()
      } else {
        const decision = sup.handleUnexpectedExit(
          event.code ?? null,
          event.signal ?? null,
          event.message,
        )
        if (!decision.shouldRestart) {
          electronLogger.error(
            '[sidecar:ecc-backend] Circuit breaker OPEN (%s): %s',
            sup.snapshot().state,
            event.message ?? 'unknown',
          )
        } else {
          electronLogger.warn(
            '[sidecar:ecc-backend] Restart scheduled after %dms backoff',
            decision.backoffMs ?? 0,
          )
        }
      }
    } else if (event.type === 'operation.started') {
      sup.markReady()
    } else if (event.type === 'operation.failed') {
      if (typeof event.message === 'string') sup.recordLog(event.message)
      const decision = sup.handleUnexpectedExit(1, null, event.message)
      if (!decision.shouldRestart) {
        electronLogger.error(
          '[sidecar:ecc-backend] Circuit breaker OPEN (%s): %s',
          sup.snapshot().state,
          event.message ?? 'unknown',
        )
      }
    }
  })
  const projectEccConfigService = new ProjectEccConfigService(
    (projectRoot, sets, unsets) =>
      eccRuntimeService.applyProjectSettings(projectRoot, sets, unsets),
  )
  projectScopeService = new ProjectScopeService({
    loadProjectManifest: (projectRoot) =>
      eccRuntimeService.readProjectManifest(projectRoot),
    readGrantProvider: projectReadGrantStore,
  })
  const workspaceResourceService = new WorkspaceResourceService({
    reviewCapabilities: createReviewCapabilities(frontendLaunchOptions, () =>
      runtimeEnvProvider('frontend'),
    ),
    reviewDoctor: createReviewDoctor(frontendLaunchOptions, () =>
      runtimeEnvProvider('frontend'),
    ),
    readReviewScope: createReviewScopeReader(frontendLaunchOptions, () =>
      runtimeEnvProvider('frontend'),
    ),
    projectScopeProvider: projectScopeService,
  })
  const frontendRpcCore = new EccRpcRuntimeService({
    createSidecar: (directory, onEvent) => {
      const feSupervisor = sidecarSupervisors['ecc-frontend']
      feSupervisor.markStarting()
      const wrappedOnEvent: typeof onEvent = (event) => {
        if (event.type === 'runtime.stderr' && typeof event.text === 'string') {
          feSupervisor.recordLog(event.text)
        } else if (event.type === 'runtime.exited') {
          if (event.reason === 'shutdown') {
            feSupervisor.markStopped()
          } else {
            const decision = feSupervisor.handleUnexpectedExit(
              event.code ?? null,
              event.signal ?? null,
              event.message,
            )
            if (!decision.shouldRestart) {
              electronLogger.error(
                '[sidecar:ecc-frontend] Circuit breaker OPEN (%s): %s',
                feSupervisor.snapshot().state,
                event.message ?? 'unknown',
              )
            } else {
              electronLogger.warn(
                '[sidecar:ecc-frontend] Restart scheduled after %dms backoff',
                decision.backoffMs ?? 0,
              )
            }
          }
        } else {
          feSupervisor.markReady()
        }
        onEvent(event)
      }
      return new EccRpcSidecarProcess({
        env: runtimeEnv,
        envProvider: () => runtimeEnvProvider('frontend'),
        logDirectoryProvider: () => resolveEccSidecarLogDirectory(logSessionDirectory),
        onEvent: wrappedOnEvent,
        onNotification: (notification) => {
          feSupervisor.markReady()
          const event = frontendRuntimeEventFromNotification(
            notification.method,
            notification.params,
          )
          if (event) wrappedOnEvent(event)
        },
        resolveLaunch: createFrontendRpcLaunchResolver(frontendLaunchOptions),
      })
    },
  })
  const frontendRpcRuntimeService = new FrontendRpcRuntimeService({
    runtime: frontendRpcCore,
  })
  const workspaceService = new WorkspaceService({
    projectScopeProvider: projectScopeService,
    replacementJournalDirectory: join(app.getPath('userData'), 'workspace-replacements'),
    runtimeMutationGuard: {
      writeLegacyEccDb: (directory, content) =>
        eccRuntimeService.writeLegacyEccDb(directory, content),
      isWorkspaceRuntimeActive: async (directory) =>
        eccRuntimeService.isWorkspaceRuntimeActive(directory) ||
        frontendRpcRuntimeService.isWorkspaceRuntimeActive(directory),
    },
  })
  const frontendProjectManifestService = new FrontendProjectManifestService(
    projectScopeService,
    workspaceService,
  )
  const projectManifestService: ProjectManifestService = new ProjectManifestService(
    projectScopeService,
    workspaceService,
    eccRuntimeService,
    frontendProjectManifestService,
  )
  const projectDoctorService = new ProjectDoctorService(
    projectScopeService,
    eccRuntimeService,
    frontendProjectManifestService,
  )
  const creationProjectScope = projectScopeService
  const workspaceCreationJournal = new WorkspaceCreationJournal({
    canonicalizePaths: (projectRoot, targetDirectory) =>
      creationProjectScope.canonicalizeProjectTarget(projectRoot, targetDirectory),
    commitDeferredPdkBinding: (binding, directory) =>
      commitDeferredWorkspacePdkBinding(
        { eccRuntimeService, pdkInventoryService },
        binding,
        directory,
      ),
    directory: join(app.getPath('userData'), 'workspace-creations'),
    inspectWorkspaceIdentity: (path) => eccRuntimeService.inspectWorkspaceIdentity(path),
    isWorkspace: (path) => workspaceService.isProjectDirectory(path),
    projectManifestService,
    settingsStore,
  })
  const projectManagementReadService = new ProjectManagementReadService(
    projectManifestService,
    (directory) =>
      eccRuntimeService.readWorkspaceConfiguration(
        directory,
      ) as Promise<ProjectWorkspaceConfiguration>,
    (path) => projectScopeService!.requestProjectPathAccess(path),
  )
  const backendProjectComparisonService = new BackendProjectComparisonService(
    projectManagementReadService,
    undefined,
    () => eccRuntimeService.operationProjection().operations,
  )
  const projectWorkspaceFlowService = new ProjectWorkspaceFlowService(
    (root) => projectScopeService!.authorizeProjectManagementReadRoot(root),
    (root, id, runId) => eccRuntimeService.isProjectProcessAlive(root, id, runId),
  )
  const backendWorkspaceService = new BackendWorkspaceService({
    onOverviewPublished: (workspaceRoot, overview) =>
      chipViewerService.prewarmLatestMaterializableStep(workspaceRoot, overview),
    projectManagementReadService,
    qualityService: new WorkspaceQualityService(
      eccCliProcess,
      projectScopeService,
      backendProjectComparisonService,
    ),
    snapshotWatcherFactory: (callbacks) =>
      new ProjectComparisonFileWatcher(callbacks, undefined, undefined, [
        'engineering-snapshot.json',
        'flow.json',
      ]),
    workspaceRootProvider: projectScopeService,
  })
  const projectWorkspaceImportService = new ProjectWorkspaceImportService(
    projectManifestService,
  )
  const shellService = new ShellPtyService({
    env: runtimeEnv,
    envProvider: runtimeEnvProvider,
    onLifecycleEvent: (event) => {
      const ptySupervisor = sidecarSupervisors['shell-pty']
      if (event.type === 'started') {
        ptySupervisor.markReady()
      } else if (event.exitCode === 0) {
        ptySupervisor.markStopped()
      } else {
        ptySupervisor.handleUnexpectedExit(
          event.exitCode ?? null,
          event.signal !== undefined ? String(event.signal) : null,
          `Shell PTY session ${event.sessionId} exited with code ${event.exitCode ?? 'unknown'}`,
        )
      }
    },
  })
  const surferProtocolService = new SurferProtocolService({
    appPath: app.getAppPath(),
    env: runtimeEnv,
    projectScopeProvider: projectScopeService,
    surferAssetsPathProvider: async () => {
      const env = await runtimeEnvProvider()
      return env.ECOS_SURFER_ASSETS_PATH
    },
  })
  surferProtocolService.register(protocol)
  const chipViewerService = new ChipViewerService({
    appPath: app.getAppPath(),
    cwd: process.cwd(),
    env: runtimeEnv,
    envProvider: runtimeEnvProvider,
    isPackaged: app.isPackaged,
    platform: process.platform,
    resolveEccExecutable: () => resolveDurableEccExecutable(eccRuntimeOptions),
    resourcesPath: process.resourcesPath,
    viewerLogDirectory: join(logSessionDirectory, 'chip-viewer'),
    layoutEditRuntime: eccRuntimeService,
    workspaceResourceService,
  })

  const agentProjectRoot = async () => {
    const workspace = await workspaceService.getProjectRoot().catch(() => undefined)
    if (!workspace) return undefined
    const project = await discoverProject(workspace).catch(() => null)
    return project?.projectRoot ?? workspace
  }
  const agentEnvironment = async () => {
    // Resource Manager exports the managed FE CLI, Slang and OSS CAD directory
    // in both profiles. Do not merge the frontend sidecar's Python environment.
    if (tiers.client) await tiers.discover().catch(() => undefined)
    const env = await bindAgentEnv(await eccEnvironment())
    env.ECOS_ECC_BIN ??= resolveEccExecutable(eccRuntimeOptions) ?? undefined
    return env
  }
  const eccMcpDiscoveryService = new EcosAgentDiscoveryService({
    devRoot: app.isPackaged
      ? undefined
      : join(app.getAppPath(), '../../../../ecos-agent'),
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    userDataPath: app.getPath('userData'),
    get profileExecutable() {
      return profileEnv()?.ECOS_AGENT_BIN
    },
    managedExecutable: async () =>
      profileEnv()?.ECOS_AGENT_BIN ?? resourceManagerService.resolveAgentExecutable(),
    getEnv: agentEnvironment,
    getProjectRoot: agentProjectRoot,
  })
  const copilotService = new CopilotService({
    timingEstimate,
    launchTuning: async (id, root, proposal) => {
      if (!services) throw Error('AI runner unavailable')
      return services.aiRunner.launchConfirmedTuning(id, root, proposal)
    },
    discoverLocalModels,
    pickLocalConfigFile: async () => {
      const result = await dialog.showOpenDialog({
        title: '选择本地 AI 模型配置文件（.env / .json / .toml）',
        properties: ['openFile', 'showHiddenFiles'],
        filters: [
          { name: 'AI 配置文件', extensions: ['env', 'json', 'toml'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      })
      return result.canceled || !result.filePaths[0]
        ? { canceled: true }
        : { canceled: false, filePath: result.filePaths[0] }
    },
    viewer: chipViewerService,
    priors: new DesktopAgentPriorsLoader({
      runtime: () => appInfoService.priorsFingerprint(),
    }),
    settings: settingsStore,
    secrets: new CopilotSecretStore(app.getPath('userData')),
    history: new CopilotHistoryStore(app.getPath('userData')),
    local: new LocalCliCopilotAdapter(undefined, chipViewerService),
    byok: new ByokMcpCopilotAdapter(
      chipViewerService,
      undefined,
      undefined,
      (path, step) => chipViewerService.readMacroGeometry(path, step),
    ),
    applyRtlPatch: workspaceService.applyRtlPatch,
    importMacro: async (path, p) => {
      const session = await eccRuntimeService.openWorkspace({ directory: path })
      const updated = await executeChipViewerProtectedRun(
        chipViewerService,
        { workspacePath: path, workspaceHandle: session.workspaceHandle, step: p.step },
        () =>
          eccRuntimeService.importMacroPlacements({
            workspaceHandle: session.workspaceHandle,
            commandId: p.id,
            expectedWorkspaceRevision: p.expectedRevision,
            tcl: p.tclContent,
          }),
      )
      chipViewerService.onWorkspaceRevisionChanged?.({
        projectPath: path,
        workspaceHandle: session.workspaceHandle,
        workspaceRevision: updated.workspaceRevision,
        source: 'copilot.macro.apply',
      })
    },
    getEccStatus: async () => {
      const agentSupervisor = sidecarSupervisors['ecos-agent']
      agentSupervisor.markStarting()
      try {
        const status = await eccMcpDiscoveryService.getStatus()
        if (status.availability === 'ready' || status.localAvailable === true) {
          agentSupervisor.markReady()
        } else {
          agentSupervisor.handleUnexpectedExit(
            1,
            null,
            status.detail ?? `ecos-agent sidecar unavailable (${status.availability})`,
          )
        }
        return status
      } catch (error) {
        agentSupervisor.handleUnexpectedExit(
          1,
          null,
          error instanceof Error ? error.message : String(error),
        )
        throw error
      }
    },
    getAuthorizedWorkspacePath: () => workspaceService.getProjectRoot(),
    discoverProject: (path) => eccRuntimeService.discoverProject(path),
    findWorkspaceId: async (root, path) => {
      const manifest = await readProjectManifest(root)
      return (
        (await declaredWorkspaceForDirectory(manifest, path))?.entry.workspace_id ?? null
      )
    },
    getEnv: async () => {
      const env = await agentEnvironment()
      env.PATH = await trustedAgentPath(env.PATH ?? '', await agentProjectRoot())
      return env
    },
    readWorkspaceRevision: async (path, id) =>
      (await readPersistedEngineeringSnapshot(path, id)).workspaceRevision,
  })

  const shutdownCoordinator = createShutdownCoordinator(
    eccRuntimeService,
    workspaceCreationJournal,
    () => {
      sidecarSupervisors['chip-viewer'].markStopping()
      chipViewerHealth.reset()
      return chipViewerService.dispose()
    },
    () => {
      sidecarSupervisors['ecos-agent'].markStopping()
      return copilotService.dispose()
    },
  )

  services = {
    areaEstimate,
    timingEstimate,
    aiRunner: new AiRunnerService({
      recentPaths: async () => {
        const lists = await Promise.all(
          ['recent_projects', 'project_history'].map((key) => settingsStore.get(key)),
        )
        return lists.flatMap((list) =>
          Array.isArray(list)
            ? list.flatMap((item) =>
                item &&
                typeof item === 'object' &&
                'path' in item &&
                typeof item.path === 'string'
                  ? [item.path]
                  : [],
              )
            : [],
        )
      },
      openLayout: async (projectPath) => {
        await chipViewerService.openCandidateLayout(
          projectPath,
          await workspaceResourceService.latestLayoutStepForWorkspace(projectPath),
        )
      },
      authorize: (root) => workspaceService.authorizeProjectManagementReadRoot(root),
      profiles: { turn: (skip) => copilotService.runnerProfile(skip) },
      entry: join(import.meta.dirname, 'runnerEntry.js'),
      env: async () => ({
        ...(await eccEnvironment()),
        ECOS_RUNNER_ECC: resolveDurableEccExecutable(eccRuntimeOptions) ?? undefined,
      }),
    }),
    aiWorkspace: {
      cli: eccCliProcess,
      assess,
      studio: new DesktopRtlStudioService(copilotService.rtlProvider(), assess),
      policy: () => copilotService.workspacePolicy(),
      authorize: (root) => workspaceService.authorizeProjectManagementReadRoot(root),
      managedWorkspaceRoots: () => workspaceService.managedWorkspaceRoots(),
      windowGeneration: () => workspaceService.windowGeneration(),
      recordManagedWorkspaceRoots: (owner, roots) =>
        workspaceService.recordManagedWorkspaceRoots(owner, roots),
      managedWorkspace: () => workspaceService.managedWorkspaceScope(),
      register: (root) => workspaceService.registerProjectManagementReadRoot(root),
      defaultPdk: async () =>
        selectDefaultIcs55Pdk(await pdkInventoryService.listInstallations())?.root,
      closure: new AutoClosureService({
        defaultPdk: async () =>
          selectDefaultIcs55Pdk(await pdkInventoryService.listInstallations())?.root,
        create: (root, id, settings) =>
          createIntakeWorkspace(eccCliProcess, root, id, settings),
        fork: (step) => new EccCliAdapter(eccCliProcess).prepare(step),
        tuningParameters: (root, id) =>
          new EccCliAdapter(eccCliProcess).tuningParameters(root, id),
        start: async (directory) => {
          const { workspaceHandle, workspaceRevision } =
            await eccRuntimeService.openWorkspace({ directory })
          try {
            if (workspaceRevision === undefined) throw Error('Missing workspace revision')
            await eccRuntimeService.startFlowOperation({
              workspaceHandle,
              expectedWorkspaceRevision: workspaceRevision,
              idempotencyKey: randomUUID(),
            })
          } finally {
            await eccRuntimeService
              .releaseWorkspace({ workspaceHandle })
              .catch(() => undefined)
          }
        },
        baseline: async (root, workspaceId) => {
          await eccRuntimeService.mutateProjectManifest(root, {
            type: 'select-qor-baseline',
            workspaceId,
            reason: 'ICS55 9T auto-closure',
          })
        },
        open: async (projectPath) =>
          chipViewerService.openCandidateLayout(
            projectPath,
            await workspaceResourceService.latestLayoutStepForWorkspace(projectPath),
          ),
      }),
    },
    appInfoService,
    environmentDoctorService,
    backendWorkspaceService,
    backendProjectComparisonService,
    projectWorkspaceFlowService,
    tiers,
    cliInstallerService,
    eccMcpDiscoveryService,
    copilotService,
    frontendRpcRuntimeService,
    chipViewerService,
    eccRuntimeService,
    projectManagementReadService,
    projectWorkspaceImportService,
    projectManifestService,
    workspaceDiagnostics: new WorkspaceDiagnosticsService(
      eccCliProcess,
      (path) => workspaceService.authorizeProjectManagementReadRoot(path),
      (defaultPath) =>
        dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: 'JSON', extensions: ['json'] }],
        }),
    ),
    projectDoctorService,
    pdkInventoryService,
    projectEccConfigService,
    resourceManagerService,
    resourceUpdateScheduler,
    settingsStore,
    shellService,
    surferProtocolService,
    workspaceResourceService,
    workspaceService,
    workspaceCreationJournal,
    shutdownCoordinator,
    sidecarSupervisors,
    chipViewerHealth,
  }

  return services
}

async function ensureDesktopBridgeReady(): Promise<void> {
  const desktopServices = getDesktopServices()
  if (!workspaceReplacementRecoveryComplete) {
    workspaceReplacementRecovery ??= desktopServices.workspaceCreationJournal
      .initialize()
      .then(() => desktopServices.workspaceService.recoverProjectDirectoryReplacements())
      .then(() => undefined)
      .catch((error) => {
        electronLogger.error('[desktop] Failed to recover workspace state', error)
        workspaceReplacementRecovery = null
        throw error
      })
    await workspaceReplacementRecovery
    workspaceReplacementRecoveryComplete = true
  }

  if (!ipcRegistered) {
    registerIpc(undefined, {
      getAuthorizedWorkspaceRoot: (windowId) =>
        projectScopeService?.getRegisteredProjectRoot(windowId),
      appInfoService: desktopServices.appInfoService,
      environmentDoctorService: desktopServices.environmentDoctorService,
      backendWorkspaceService: desktopServices.backendWorkspaceService,
      backendProjectComparisonService: desktopServices.backendProjectComparisonService,
      projectWorkspaceFlowService: desktopServices.projectWorkspaceFlowService,
      cliInstallerService: desktopServices.cliInstallerService,
      eccMcpDiscoveryService: desktopServices.eccMcpDiscoveryService,
      areaEstimate: desktopServices.areaEstimate,
      timingEstimate: desktopServices.timingEstimate,
      aiRunner: desktopServices.aiRunner,
      aiWorkspace: desktopServices.aiWorkspace,
      copilotService: desktopServices.copilotService,
      tiers: desktopServices.tiers,
      createWindow: async (options) => {
        await launchWindow({
          initialRoute:
            typeof options?.initialRoute === 'string' ? options.initialRoute : '/',
        })
      },
      eccRuntimeService: desktopServices.eccRuntimeService,
      frontendRpcRuntimeService: desktopServices.frontendRpcRuntimeService,
      projectManagementReadService: desktopServices.projectManagementReadService,
      projectWorkspaceImportService: desktopServices.projectWorkspaceImportService,
      projectManifestService: desktopServices.projectManifestService,
      workspaceDiagnostics: desktopServices.workspaceDiagnostics,
      projectDoctorService: desktopServices.projectDoctorService,
      resourceManagerService: desktopServices.resourceManagerService,
      pdkInventoryService: desktopServices.pdkInventoryService,
      projectEccConfigService: desktopServices.projectEccConfigService,
      chipViewerService: desktopServices.chipViewerService,
      settingsStore: desktopServices.settingsStore,
      shellService: desktopServices.shellService,
      surferProtocolService: desktopServices.surferProtocolService,
      workspaceResourceService: desktopServices.workspaceResourceService,
      workspaceService: desktopServices.workspaceService,
      workspaceCreationJournal: desktopServices.workspaceCreationJournal,
      shutdownCoordinator: desktopServices.shutdownCoordinator,
      sidecarSupervisors: desktopServices.sidecarSupervisors,
      chipViewerHealth: desktopServices.chipViewerHealth,
    })
    ipcRegistered = true
  }
}

async function launchWindow(
  options: { initialRoute?: string; openWorkspacePath?: string } = {},
): Promise<BrowserWindow> {
  await ensureDesktopBridgeReady()
  const mainWindow = await createMainWindow({
    initialRoute: options.initialRoute ?? '/',
    openWorkspacePath: options.openWorkspacePath,
  })
  const windowId = mainWindow.webContents.id
  bindWindowEvents(mainWindow, {
    onCloseRequest: () => {
      const coordinator = services?.shutdownCoordinator
      if (!coordinator) return
      const openWindowCount = BrowserWindow.getAllWindows().filter(
        (window) => !window.isDestroyed(),
      ).length
      void (
        openWindowCount <= 1
          ? coordinator.requestApplicationQuit()
          : coordinator.requestWindowClose(windowId)
      ).catch(logShutdownFailure)
    },
  })
  mainWindow.on('closed', () => {
    services?.shutdownCoordinator.windowClosed(windowId)
    workspaceWindowRegistry.unregisterByWindow(mainWindow as WorkspaceWindowLike)
    services?.areaEstimate.clearWindow(windowId)
    services?.timingEstimate.clearWindow(windowId)
    services?.aiRunner.clearWindow(windowId)
    services?.copilotService.clearWindow(windowId)
    services?.backendWorkspaceService.clearWindow(windowId)
    services?.backendProjectComparisonService.disposeWindow(windowId)
    services?.projectWorkspaceFlowService.clearWindow(windowId)
    projectScopeService?.clearWindow(windowId)
    clearWindowMenuState(windowId)
  })
  mainWindow.on('focus', () => {
    applyWindowMenuState(windowId)
    void services?.backendWorkspaceService
      .checkForUpdates(windowId)
      .catch((error) =>
        electronLogger.warn('[backend-workspace] focus check failed', error),
      )
    void services?.backendProjectComparisonService
      .checkForUpdates(windowId)
      .catch((error) =>
        electronLogger.warn('[project-comparison] focus check failed', error),
      )
    void services?.resourceUpdateScheduler
      .runCycle('focus')
      .catch((error) =>
        electronLogger.warn('[resources] focus update check failed', error),
      )
  })
  return mainWindow
}

function handleLaunchError(error: unknown): void {
  electronLogger.error('[desktop] Failed to launch main window', error)
  app.quit()
}

/**
 * The external ECC override shared by the installer service and every
 * runtime resolution (ECOS_ECC_BIN_DIR today; the settings page will feed
 * the same seam). Resolved once so an invalid value warns exactly once.
 */
let externalEccOverride: string | null | undefined

function resolveExternalEccOverride(): string | null {
  if (externalEccOverride !== undefined) return externalEccOverride
  const raw = process.env.ECOS_ECC_BIN_DIR
  externalEccOverride = resolveExternalEccBinDir(raw, process.platform)
  if (raw?.trim() && !externalEccOverride) {
    electronLogger.warn('[cli-installer] Ignoring invalid ECOS_ECC_BIN_DIR %s', raw)
  }
  return externalEccOverride
}

function cliEccRuntimeOptions(): EccRuntimeEnvOptions {
  return {
    appPath: app.getAppPath(),
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...(app.isPackaged ? { ECOS_ELECTRON_RESOURCES_PATH: process.resourcesPath } : {}),
    },
    isPackaged: app.isPackaged,
    platform: process.platform,
    userDataPath: app.getPath('userData'),
    externalEccBinDir: resolveExternalEccOverride(),
  }
}

/**
 * Startup maintenance for the host CLI: refresh the bundle on drift in the
 * background, and acquire the bundle on first use when the package does not
 * embed it (slim packages).
 */
function startCliInstallerStartupTasks(): void {
  if (process.platform !== 'linux') return
  const cliInstaller = getDesktopServices().cliInstallerService
  if (!cliInstaller) return
  // Broadcast installer progress to every window: startup acquisition runs
  // outside any IPC request, so the renderer cards rely on this channel.
  cliInstaller.onProgress((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(desktopApiEventChannels.cliInstallerProgress, event)
      }
    }
  })
  const tiers = getDesktopServices().tiers
  if (
    !resolveExternalEccOverride() &&
    (app.isPackaged || process.env.ECOSUP_BIN || tiers.client)
  ) {
    void tiers
      .discover()
      .then(async () => {
        if (!tiers.client && (await cliInstaller.status()).source !== 'external')
          startLegacyInstall()
      })
      .catch((error) =>
        electronLogger.warn('[ecosup] Discovery failed: %s', String(error)),
      )
    return
  }
  startLegacyInstall()
  function startLegacyInstall() {
    void cliInstaller
      .checkSyncOnStartup()
      .catch((error) =>
        electronLogger.warn('[cli-installer] Startup sync check failed', error),
      )
    if (!resolveEccExecutable(cliEccRuntimeOptions())) {
      electronLogger.info(
        '[cli-installer] No ECC bundle resolved; acquiring on first use',
      )
      // installShim so the host command is usable immediately after the
      // first-use download instead of waiting for an explicit reinstall.
      void cliInstaller
        .ensureBundle({ installShim: true })
        .then((versionDir) => {
          electronLogger.info(
            '[cli-installer] First-use acquisition installed %s',
            versionDir,
          )
        })
        .catch((error: unknown) => {
          electronLogger.warn(
            '[cli-installer] First-use acquisition failed: %s',
            error instanceof Error ? error.message : String(error),
          )
        })
    }
  }
}

if (cliInvocation) {
  void app
    .whenReady()
    .then(async () => {
      const runtime =
        cliInvocation.command === 'ecc' && process.platform === 'linux'
          ? await resolveCliPassthrough(
              cliEccRuntimeOptions(),
              new ResourceManagerService(),
              (message) => electronLogger.warn('[cli] %s', message),
            )
          : undefined
      const exitCode = await runCliCommand(cliInvocation, {
        env: process.env,
        platform: process.platform,
        resolveExecutable: () => runtime?.executable ?? null,
        buildRuntimeEnv: async () => runtime?.env ?? process.env,
      })
      app.exit(exitCode)
    })
    .catch((error: unknown) => {
      electronLogger.error(
        '[cli] %s failed: %s',
        cliInvocation.command,
        error instanceof Error ? error.message : String(error),
      )
      app.exit(1)
    })
}

if (!cliInvocation && gotSingleInstanceLock) {
  app.on('second-instance', (_event, argv) => {
    void runAfterAppReady(
      () => app.whenReady(),
      () =>
        handleSecondInstance(argv, {
          isWorkspacePath: async (path) => {
            try {
              return await getDesktopServices().workspaceService.isProjectDirectory(path)
            } catch {
              return false
            }
          },
          launchWindow: async (options) => {
            await launchWindow({
              initialRoute: '/',
              openWorkspacePath: options?.openWorkspacePath,
            })
          },
          openOrFocusPath: async (path) =>
            workspaceWindowRegistry.focusIfBound(path) ? 'focused' : 'proceed',
        }),
    ).catch(handleLaunchError)
  })

  void app
    .whenReady()
    .then(() => {
      registerApplicationMenu({
        onNewWindow: () => {
          void launchWindow().catch(handleLaunchError)
        },
      })

      startCliInstallerStartupTasks()

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          void launchWindow().catch(handleLaunchError)
          return
        }
        const windows = BrowserWindow.getAllWindows()
        const target = windows[windows.length - 1]
        if (target) {
          workspaceWindowRegistry.focusWindow(target as WorkspaceWindowLike)
        }
      })

      return launchWindow().then(() =>
        getDesktopServices().resourceUpdateScheduler.start(),
      )
    })
    .catch(handleLaunchError)

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
