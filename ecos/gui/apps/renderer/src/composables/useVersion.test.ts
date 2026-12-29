import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopApi } from '@ecos-studio/shared'

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

function setWindow(value: unknown) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
    writable: true,
  })
}

function restoreWindow() {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow)
    return
  }

  delete (globalThis as { window?: unknown }).window
}

function createDesktopBridge(getVersions: DesktopApi['app']['getVersions']) {
  return {
    app: {
      getVersions,
      getEnvironmentDoctor: async () => ({
        summary: {
          status: 'unknown' as const,
          checked: 0,
          failed: 0,
          attention: 0,
          detail: null,
          installedAt: null,
        },
        components: [],
        projectPath: null,
      }),
    },
    productCommands: {
      execute: async () => ({ accepted: false, operationId: '', state: '' }),
    },
    diagnostics: {
      previewWorkspaceRepair: vi.fn(),
      applyWorkspaceRepair: vi.fn(),
      copyText: vi.fn(),
      exportDiagnosticBundle: vi.fn(),
      checkWorkspaceReadiness: vi.fn(),
      inspectProjectDoctor: vi.fn(),
      repairProjectDoctor: vi.fn(),
    },
    workspaceCreationModel: {
      get: async () => ({
        context: {},
        controls: {
          flowBoundaries: true,
          manualPdkFiles: true,
          mpc: true,
          pdkVersion: true,
        },
        discovery: {},
        parameters: [],
        pdkInstallations: [],
      }),
      validate: async () => ({ availability: 'unavailable', issues: [] }),
    },
    window: {
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: async () => undefined,
      create: async () => undefined,
      setTitle: async () => undefined,
      setZoomFactor: async () => undefined,
      isMaximized: async () => false,
      onResized: () => () => undefined,
      onMaximizedChanged: () => () => undefined,
    },
    menu: {
      onAction: () => () => undefined,
      setActionEnabled: async () => undefined,
    },
    system: {
      openExternal: async () => undefined,
    },
    settings: {
      get: async () => null,
      set: async () => undefined,
      delete: async () => undefined,
    },
    projectManifest: {
      mutate: async () => ({ manifest: {} as never }),
    },
    backendWorkspace: {} as DesktopApi['backendWorkspace'],
    backendProjectComparison: {} as DesktopApi['backendProjectComparison'],
    dialog: {
      openFrontend: async () => null,
      pickDirectory: async () => null,
      pickFiles: async () => null,
      pickRtlSources: async () => null,
      saveFile: async () => null,
    },
    workspace: {
      openFrontendDirectory: vi.fn(),
      listFrontendDirectory: async () => [],
      pickFrontendSources: async () => [],
      saveFrontendSources: vi.fn(),
      frontendRtlProject: async () => null,
      frontendRevisionFiles: async () => [],
      readFrontendRevision: async () => '',
      exportFrontendRevision: async () => null,
      restoreFrontendRevision: async () => false,
      frontendRtlHistory: async () => [],
      commitFrontendRtl: vi.fn(),
      listFrontendArtifacts: async () => [],
      readFrontendArtifact: async () => '',
      openFrontendArtifacts: vi.fn(),
      frontendInputs: async () => null,
      closeFrontendPreview: async () => undefined,
      previewFrontendInput: async () => '',
      previewSlim: vi.fn(),
      slimIntermediates: vi.fn(),
      experimentReadiness: vi.fn(),
      exportReceipt: vi.fn(),
      readLayoutEditSummary: async () => null,
      resetLayoutEdits: async () => ({
        workspace_revision: 1,
        geometry_manifest_path: '',
      }),
      openOrFocus: async () => ({ action: 'proceed' as const }),
      bindWindow: async (path: string) => path,
      unbindWindow: async () => undefined,
      applyRtlPatch: vi.fn(),
      runFastcheck: vi.fn(),
      getBoundPath: async () => null,
      isProjectDirectory: async () => false,
      registerProjectRoot: async (path: string) => path,
      registerProjectReadRoot: async (path: string) => path,
      clearProjectRoot: async () => undefined,
      requestProjectPathAccess: async (path: string) => path,
      authorizeWaveform: async (path: string) => path,
      openWaveformExternal: async () => undefined,
      readProjectTextFile: async () => '',
      readOptionalProjectTextFile: async () => null,
      readProjectTextFileTail: async () => null,
      readProjectBinaryFile: async () => new Uint8Array(),
      updateFrontendReview: async () => undefined,
      writeProjectTextFile: async () => undefined,
      importMacroLocationFile: async () => undefined,
      listProjectDirectory: async () => [],
      pathExists: async () => false,
      discardFailedWorkspaceCreate: async () => false,
      deleteEngineeringSnapshot: async () => false,
      prepareProjectDirectoryReplacement: async () => null,
      restoreProjectDirectoryReplacement: async () => undefined,
      finalizeProjectDirectoryReplacement: async () => undefined,
      retainProjectDirectoryReplacement: async () => undefined,
      scanPdkDirectory: async () => ({
        canonicalPath: '',
        name: '',
        description: '',
        techNode: '',
        pdkId: '',
        detectedFiles: {
          directories: [],
          files: [],
        },
      }),
      scanRtlDirectory: async () => ({
        rootPath: '',
        files: [],
      }),
      discoverHdlModules: async () => ({
        candidates: [],
        status: 'complete',
        suggested: '',
      }),
      listDesignFiles: async () => [],
      addDesignFiles: async () => ({ added: [], skipped: [] }),
      removeDesignFile: async () => null,
    },
    workspaceResources: {
      getIndex: async () => ({
        design: '',
        flow: { steps: [] },
        home: {
          checklistJson: { exists: false, kind: 'checklist', path: '' },
          flowJson: { exists: false, kind: 'flow', path: '' },
          parametersJson: { exists: false, kind: 'parameters', path: '' },
        },
        messages: [],
        parameters: null,
        pdk: '',
        root: '',
        status: 'missing',
        topModule: '',
      }),
      readFlow: async () => null,
      readParameters: async () => null,
      resolveStepInfo: async (request) => ({
        step: request.step,
        id: request.id,
        response: 'missing',
        info: {},
        missing: [],
        message: [],
      }),
    },
    resources: {
      getMirrorPreference: async () => 'auto',
      setMirrorPreference: async (mode) => mode,
      list: async () => ({ diagnostics: [], resources: [] }),
      get: async () => {
        throw new Error('not found')
      },
      readMpcSpec: async () => {
        throw new Error('not found')
      },
      install: async (request) => ({
        status: 'started',
        resource_id: request.resourceId,
        version: request.version,
      }),
      update: async (resourceId) => ({ status: 'started', resource_id: resourceId }),
      cancel: async (resourceId) => ({ status: 'cancelled', resource_id: resourceId }),
      uninstall: async (resourceId) => ({
        status: 'uninstalled',
        resource_id: resourceId,
      }),
      validatePdk: async (resourceId) => ({
        resource_id: resourceId,
        health: { status: 'ok' },
      }),
      removePdkReference: async (resourceId) => ({
        status: 'removed',
        resource_id: resourceId,
      }),
      importPdkPath: async () => {
        throw new Error('not implemented')
      },
      importLocalPath: async () => {
        throw new Error('not implemented')
      },
      refreshRegistry: async () => ({ status: 'refreshed', tools_count: 0 }),
      checkUpdates: async () => ({
        status: 'checked',
        checked_count: 0,
        update_count: 0,
        diagnostics: [],
        resources: [],
      }),
      onProgress: () => () => undefined,
      onChanged: () => () => undefined,
      onUpdatesDetected: () => () => undefined,
    },
    pdkInventory: {} as DesktopApi['pdkInventory'],
    projectEccConfig: {} as DesktopApi['projectEccConfig'],
    runtime: {} as DesktopApi['runtime'],
    ecc: {},
    shell: {
      createSession: async () => ({
        pid: 0,
        sessionId: 'test-shell',
        shell: '/bin/bash',
      }),
      write: async () => undefined,
      resize: async () => undefined,
      kill: async () => undefined,
      onData: () => () => undefined,
      onExit: () => () => undefined,
    },
    chipViewer: {
      focusTarget: async () => undefined,
      setTheme: async () => undefined,
      notifySnapshotUpdating: async () => undefined,
      reloadSnapshot: async () => undefined,
      onStateChanged: () => () => undefined,
      onSelectionChanged: () => () => undefined,
      setOverlay: async () => {
        throw new Error('Unexpected visual IPC request')
      },
      visualFocusTarget: async () => {
        throw new Error('Unexpected visual IPC request')
      },
      captureViewport: async () => {
        throw new Error('Unexpected visual IPC request')
      },
      replaySettings: async () => ({ enabled: false }),
      isOpen: async () => ({ open: false }),
      open: async () => ({
        geometryManifestPath: '/tmp/geometry/geometry.manifest',
        spawned: true,
        workspaceStepDirectory: '/tmp/Floorplan_ecc',
      }),
    },
    ecosup: {
      run: async () => ({ available: false, dataRoot: '' }),
      onProgress: () => () => {},
    },
    cliInstaller: {
      getStatus: async () => ({
        status: 'not-installed',
        expectedVersion: '',
        installedVersion: null,
        source: null,
        versionDir: null,
        shimPath: null,
        selfCheck: null,
        warning: null,
        error: null,
      }),
      install: async () => {
        throw new Error('not implemented')
      },
      uninstall: async () => {
        throw new Error('not implemented')
      },
      onProgress: () => () => {},
    },
  } satisfies DesktopApi
}

describe('useVersion', () => {
  afterEach(() => {
    restoreWindow()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('loads runtime versions through the Electron desktop bridge', async () => {
    const expectedVersions = {
      gui: '0.1.0-alpha.4',
      runtime: 'ECC RPC',
      ecc: '0.1.0a4',
      dreamplace: '0.1.0a2',
    }
    const getVersions = vi.fn().mockResolvedValue(expectedVersions)
    setWindow({ ecosDesktop: createDesktopBridge(getVersions) })
    const { useVersion } = await import('./useVersion')

    const { loadVersions, versions, loading } = useVersion()
    const promise = loadVersions()

    expect(loading.value).toBe(true)
    await promise

    expect(getVersions).toHaveBeenCalledTimes(1)
    expect(versions.value).toEqual(expectedVersions)
    expect(loading.value).toBe(false)
  })

  it('does not refetch versions after they have been loaded', async () => {
    const getVersions = vi.fn().mockResolvedValue({
      gui: '0.1.0-alpha.4',
      runtime: 'ECC RPC',
      ecc: '0.1.0a4',
      dreamplace: '0.1.0a2',
    })
    setWindow({ ecosDesktop: createDesktopBridge(getVersions) })
    const { useVersion } = await import('./useVersion')

    const { loadVersions } = useVersion()
    await loadVersions()
    await loadVersions()

    expect(getVersions).toHaveBeenCalledTimes(1)
  })

  it('refreshes versions when requested', async () => {
    const getVersions = vi
      .fn()
      .mockResolvedValueOnce({
        gui: '0.1.0-alpha.4',
        runtime: 'ECC CLI',
        ecc: '0.1.0a4',
        dreamplace: '0.1.0a2',
      })
      .mockResolvedValueOnce({
        gui: '0.1.0-alpha.4',
        runtime: 'ECC CLI',
        ecc: '0.1.0a5',
        dreamplace: '0.1.0a3',
      })
    setWindow({ ecosDesktop: createDesktopBridge(getVersions) })
    const { useVersion } = await import('./useVersion')

    const { refreshVersions, versions } = useVersion()
    await refreshVersions()
    expect(versions.value?.ecc).toBe('0.1.0a4')

    await refreshVersions()
    expect(versions.value?.ecc).toBe('0.1.0a5')
    expect(getVersions).toHaveBeenCalledTimes(2)
  })
})
