import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DesktopApi,
  DesktopSettingsValue,
  ResourceInfo,
  PdkInstallationSnapshot,
  ScannedPdkDirectory,
} from '@ecos-studio/shared'

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

const showToast = vi.fn()
const settingsGet = vi.fn<(key: string) => Promise<DesktopSettingsValue | null>>(
  async (): Promise<DesktopSettingsValue | null> => null,
)
const settingsSet = vi.fn(async (_key: string, value: DesktopSettingsValue) => {
  structuredClone(value)
})
const settingsDelete = vi.fn(async () => undefined)
const pickDirectory = vi.fn(async () => '/tmp/pdk')
const pdkResource: ResourceInfo = {
  id: 'pdk:ics55:local:test',
  type: 'pdk' as const,
  name: 'ics55',
  display_name: 'ics55',
  description: '',
  category: 'pdk',
  status: 'installed' as const,
  installed_version: null,
  available_versions: [],
  active_version: null,
  active: false,
  path: '/tmp/pdk',
  managed_root: null,
  platform: null,
  size: null,
  source: 'local',
  homepage: '',
  actions: ['validate', 'remove_reference'],
  health: {
    detected_file_groups: { directories: ['IP', 'prtech'], files: [] },
    known_layout: true,
  },
  error: null,
}
const importPdkPath = vi.fn(async () => pdkResource)
const importLocalPath = vi.fn(async () => pdkResource)
const listResources = vi.fn(async () => ({ diagnostics: [], resources: [pdkResource] }))
const pdkInstallation: PdkInstallationSnapshot = {
  id: 'pdk-installation:ics55',
  familyId: 'ics55',
  displayName: 'ICS55',
  version: null,
  root: '/tmp/pdk',
  ownership: 'imported',
  registrySha256: null,
  readiness: 'ready',
  reason: null,
  supportsEccDefaults: true,
}
const listPdkInstallations = vi.fn(async () => [pdkInstallation])
const importPdkInstallation = vi.fn(async () => pdkInstallation)
const removePdkInstallation = vi.fn(async () => ({ unboundProjectIds: [] }))
const removePdkReference = vi.fn(async (resourceId: string) => ({
  status: 'removed',
  resource_id: resourceId,
}))

const scannedPdk: ScannedPdkDirectory = {
  canonicalPath: '/tmp/pdk',
  name: 'ics55',
  description: 'ICSPROUT 55nm process library (auto-detected)',
  techNode: '55nm',
  pdkId: 'ics55',
  detectedFiles: {
    directories: ['IP', 'prtech'],
    files: [],
  },
}

const scanPdkDirectory = vi.fn(async () => scannedPdk)
const scanRtlDirectory = vi.fn(async () => ({
  rootPath: '/tmp/rtl',
  files: [],
}))
const localStorageState = new Map<string, string>()
const localStorageMock = {
  getItem: vi.fn((key: string) => localStorageState.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => {
    localStorageState.set(key, value)
  }),
  removeItem: vi.fn((key: string) => {
    localStorageState.delete(key)
  }),
  clear: vi.fn(() => {
    localStorageState.clear()
  }),
}

const desktopBridge = {
  app: {
    getVersions: async () => ({
      gui: '0.1.0-alpha.4',
      runtime: 'ECC RPC',
      ecc: 'unknown',
      dreamplace: 'unknown',
    }),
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
    get: async <T extends DesktopSettingsValue = DesktopSettingsValue>(key: string) => {
      return (await settingsGet(key)) as T | null
    },
    set: settingsSet,
    delete: settingsDelete,
  },
  projectManifest: {
    mutate: async () => ({ manifest: {} as never }),
  },
  backendWorkspace: {} as DesktopApi['backendWorkspace'],
  backendProjectComparison: {} as DesktopApi['backendProjectComparison'],
  dialog: {
    openFrontend: async () => null,
    pickDirectory,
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
    resetLayoutEdits: async () => ({ workspace_revision: 1, geometry_manifest_path: '' }),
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
    scanPdkDirectory,
    scanRtlDirectory,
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
    list: listResources,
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
    uninstall: async (resourceId) => ({ status: 'uninstalled', resource_id: resourceId }),
    validatePdk: async (resourceId) => ({
      resource_id: resourceId,
      health: { status: 'ok' },
    }),
    removePdkReference,
    importPdkPath,
    importLocalPath,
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
  pdkInventory: {
    list: listPdkInstallations,
    import: importPdkInstallation,
    locate: async () => pdkInstallation,
    remove: removePdkInstallation,
    resolveBinding: async () => null,
  },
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

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => desktopBridge,
}))

vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({
    showToast,
  }),
}))

import { usePdkManager } from './usePdkManager'

describe('usePdkManager', () => {
  beforeEach(() => {
    showToast.mockReset()
    settingsGet.mockReset()
    settingsSet.mockReset()
    settingsDelete.mockReset()
    pickDirectory.mockReset()
    importPdkPath.mockReset()
    importLocalPath.mockReset()
    listResources.mockReset()
    listPdkInstallations.mockReset()
    importPdkInstallation.mockReset()
    removePdkInstallation.mockReset()
    removePdkReference.mockReset()
    scanPdkDirectory.mockReset()
    localStorageState.clear()
    localStorageMock.getItem.mockClear()
    localStorageMock.setItem.mockClear()
    localStorageMock.removeItem.mockClear()
    localStorageMock.clear.mockClear()

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: localStorageMock,
      writable: true,
    })

    settingsGet.mockResolvedValue(null)
    settingsSet.mockImplementation(async (_key: string, value: DesktopSettingsValue) => {
      structuredClone(value)
    })
    pickDirectory.mockResolvedValue('/tmp/pdk')
    importPdkPath.mockResolvedValue(pdkResource)
    importLocalPath.mockResolvedValue(pdkResource)
    listResources.mockResolvedValue({ diagnostics: [], resources: [pdkResource] })
    listPdkInstallations.mockResolvedValue([pdkInstallation])
    importPdkInstallation.mockResolvedValue(pdkInstallation)
    removePdkInstallation.mockResolvedValue({ unboundProjectIds: [] })
    removePdkReference.mockImplementation(async (resourceId: string) => ({
      status: 'removed',
      resource_id: resourceId,
    }))
    scanPdkDirectory.mockResolvedValue(scannedPdk)

    const { importedPdks } = usePdkManager()
    importedPdks.value = []
  })

  afterEach(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow)
    } else {
      delete (globalThis as { window?: unknown }).window
    }
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
      return
    }

    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('loads PDK Installations after importing a local directory', async () => {
    const { importPdk, importedPdks } = usePdkManager()

    const imported = await importPdk()

    expect(imported).toMatchObject({
      path: '/tmp/pdk',
      pdkId: 'ics55',
    })
    expect(importPdkInstallation).toHaveBeenCalledWith({
      displayName: 'ics55',
      familyId: 'ics55',
      root: '/tmp/pdk',
    })
    expect(importedPdks.value).toEqual([
      expect.objectContaining({
        id: 'pdk-installation:ics55',
        source: 'imported',
        readiness: 'ready',
      }),
    ])
    expect(listPdkInstallations).toHaveBeenCalled()
    expect(settingsSet).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith({
      severity: 'success',
      summary: 'PDK Linked',
      detail: 'ICS55 is ready at /tmp/pdk. Files remain in the source directory.',
    })
  })

  it('reports the ICS55 validation failure while keeping the linked record removable', async () => {
    const invalid: PdkInstallationSnapshot = {
      ...pdkInstallation,
      readiness: 'invalid',
      supportsEccDefaults: false,
      reason: 'Expected ics55-v2, found PDK VERSION (missing)',
    }
    importPdkInstallation.mockResolvedValue(invalid)
    listPdkInstallations.mockResolvedValue([invalid])
    const { importPdk, importedPdks } = usePdkManager()

    await expect(importPdk()).resolves.toMatchObject({ readiness: 'invalid' })
    expect(importedPdks.value).toMatchObject([{ id: invalid.id, readiness: 'invalid' }])
    expect(showToast).toHaveBeenCalledExactlyOnceWith({
      severity: 'error',
      summary: 'PDK Check Failed',
      detail: invalid.reason,
    })
  })

  it('does not use unsupported browser prompt for an unregistered PDK', async () => {
    scanPdkDirectory.mockResolvedValue({
      ...scannedPdk,
      name: 'Vendor A Folder',
      pdkId: 'vendor_a_folder',
    })
    const vendor: PdkInstallationSnapshot = {
      ...pdkInstallation,
      id: 'pdk-installation:vendor_demo',
      displayName: 'Vendor Demo',
      familyId: 'vendor_demo',
      readiness: 'unverified',
      supportsEccDefaults: false,
      version: null,
    }
    importPdkInstallation.mockResolvedValue(vendor)
    listPdkInstallations.mockResolvedValue([vendor])
    const prompt = vi.fn(() => {
      throw new Error('prompt() is not supported')
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { prompt },
    })
    const manager = usePdkManager()

    const pendingImport = manager.importPdk()
    await vi.waitFor(() => {
      expect(manager.pdkNameDialogVisible.value).toBe(true)
    })
    expect(manager.pdkNameDraft.value).toBe('Vendor A Folder')
    manager.pdkNameDraft.value = 'Vendor Demo'
    manager.confirmPdkName()
    const imported = await pendingImport

    expect(prompt).not.toHaveBeenCalled()
    expect(imported).toMatchObject({ pdkId: 'vendor_demo', readiness: 'unverified' })
    expect(showToast).toHaveBeenCalledExactlyOnceWith({
      severity: 'success',
      summary: 'PDK Linked',
      detail: 'Manual PDK configuration is required.',
    })
    expect(importPdkInstallation).toHaveBeenCalledWith({
      displayName: 'Vendor Demo',
      familyId: 'vendor_demo',
      root: '/tmp/pdk',
    })
  })

  it('cancels Family ID confirmation without reporting an import failure', async () => {
    scanPdkDirectory.mockResolvedValue({
      ...scannedPdk,
      name: 'vendor-a',
      pdkId: 'vendor-a',
    })
    const manager = usePdkManager()

    const pendingImport = manager.importPdk()
    await vi.waitFor(() => {
      expect(manager.pdkNameDialogVisible.value).toBe(true)
    })
    manager.cancelPdkName()

    await expect(pendingImport).resolves.toBeNull()
    expect(importPdkInstallation).not.toHaveBeenCalled()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('projects typed Inventory snapshots without interpreting ResourceInfo health', async () => {
    listResources.mockResolvedValue({ diagnostics: [], resources: [] })
    const { loadPdks, importedPdks } = usePdkManager()

    await loadPdks(true)

    expect(listPdkInstallations).toHaveBeenCalledOnce()
    expect(importedPdks.value).toEqual([
      expect.objectContaining({
        id: 'pdk-installation:ics55',
        path: '/tmp/pdk',
        pdkId: 'ics55',
        readiness: 'ready',
        supportsEccDefaults: true,
      }),
    ])
  })

  it('leaves legacy migration to the backend Inventory', async () => {
    settingsGet.mockResolvedValueOnce(null).mockResolvedValueOnce([
      {
        id: 'local-ics55',
        name: 'ICSPROUT 55nm PDK',
        path: '/tmp/pdks/ics55',
        description: 'Integrated Circuit Systems 55nm PDK',
        techNode: '55nm',
        pdkId: 'ics55',
        importedAt: '2026-05-14T00:00:00Z',
        readiness: 'ready',
        supportsEccDefaults: true,
        detectedFiles: {
          directories: ['IP', 'prtech'],
          files: [],
        },
      },
    ])
    const { loadPdks, importedPdks } = usePdkManager()
    await loadPdks(true)

    expect(importPdkInstallation).not.toHaveBeenCalled()
    expect(importedPdks.value).toHaveLength(1)
    expect(settingsGet).not.toHaveBeenCalled()
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('removes an Installation through the typed Inventory API', async () => {
    const { importedPdks, removePdk } = usePdkManager()
    importedPdks.value = [
      {
        id: 'local-ics55',
        name: 'ICSPROUT 55nm PDK',
        path: '/tmp/pdks/ics55',
        description: 'Integrated Circuit Systems 55nm PDK',
        techNode: '55nm',
        pdkId: 'ics55',
        importedAt: '2026-05-14T00:00:00Z',
        readiness: 'ready',
        supportsEccDefaults: true,
      },
    ]

    await removePdk('local-ics55')

    expect(removePdkInstallation).toHaveBeenCalledWith('local-ics55')
    expect(listPdkInstallations).toHaveBeenCalled()
  })
})
