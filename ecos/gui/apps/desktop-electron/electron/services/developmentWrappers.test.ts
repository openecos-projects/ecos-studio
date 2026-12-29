import { createMemoryViewerServer } from './chipViewer/chipViewerIpcTestUtils'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createEccRuntimeEnv } from './eccCli/runtimeEnv'
import { ChipViewerService } from './chipViewerService'

describe('development wrappers', () => {
  it('uses the ECC wrapper and launches the prebuilt chip viewer directly in development', async () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'ecos-studio-dev-wrappers-'))
    const appPath = join(repoRoot, 'ecos', 'gui', 'apps', 'desktop-electron')
    const userDataPath = join(repoRoot, 'user-data')
    const scriptsPath = join(repoRoot, 'ecos', 'scripts')
    const chipViewerPath = join(repoRoot, 'ecos', 'chip-viewer')
    const eccWrapperPath = join(scriptsPath, 'ecc-wrapper.sh')
    const chipViewerBinaryPath = join(
      chipViewerPath,
      'target',
      'release',
      'chip-viewer-native',
    )

    mkdirSync(join(repoRoot, 'ecc'), { recursive: true })
    mkdirSync(appPath, { recursive: true })
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(scriptsPath, { recursive: true })
    mkdirSync(join(chipViewerPath, 'target', 'release'), { recursive: true })
    writeFileSync(join(repoRoot, 'ecc', 'pyproject.toml'), '[project]\nname = "ecc"\n')
    writeFileSync(join(chipViewerPath, 'Cargo.toml'), '[workspace]\n')
    writeFileSync(eccWrapperPath, '#!/usr/bin/env bash\n')
    writeFileSync(chipViewerBinaryPath, '#!/usr/bin/env bash\n', { mode: 0o700 })

    const env = createEccRuntimeEnv({
      appPath,
      cwd: appPath,
      env: {
        PATH: '/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath,
    })

    const runtimeBin = join(userDataPath, 'runtime-bin')
    const eccShimPath = join(runtimeBin, 'ecc')
    expect(env.PATH).toBe(`${runtimeBin}:/usr/bin`)
    expect(readFileSync(eccShimPath, 'utf8')).toContain(`exec '${eccWrapperPath}' "$@"`)

    const chipExecFile = vi.fn(async () => ({ stderr: '', stdout: '' }))
    const chipUnref = vi.fn(() => undefined)
    const chipViewerChild = Object.assign(new EventEmitter(), {
      kill: vi.fn(() => true),
      exitCode: null,
      signalCode: null,
      unref: chipUnref,
    })
    const chipSpawnProcess = vi.fn(() => chipViewerChild)
    const projectPath = join(repoRoot, 'project')
    const stepDirectory = join(projectPath, 'Floorplan_ecc')
    const outputDirectory = join(stepDirectory, 'output')
    const chipDefPath = join(outputDirectory, 'gcd_Floorplan.def.gz')
    const chipDbPath = join(outputDirectory, 'gcd_Floorplan_db')
    const chipGdsPath = join(outputDirectory, 'gcd_Floorplan.gds')
    const chipImagePath = join(outputDirectory, 'gcd_Floorplan.png')
    const chipManifestPath = join(outputDirectory, 'geometry', 'geometry.manifest')
    const chipGeometryEpochDir = join(outputDirectory, 'geometry', 'epochs', '1')
    const chipGeometryFiles = [
      `${chipGeometryEpochDir}/geometry.meta.bin`,
      `${chipGeometryEpochDir}/geometry.shapes.bin`,
      `${chipGeometryEpochDir}/geometry.owners.bin`,
      `${chipGeometryEpochDir}/geometry.payload.bin`,
      `${chipGeometryEpochDir}/geometry.names.bin`,
      `${chipGeometryEpochDir}/geometry.name_index.bin`,
      `${chipGeometryEpochDir}/geometry.sidmap.bin`,
      `${chipGeometryEpochDir}/geometry.view.bin`,
    ]
    const chipGeometryManifest = [
      'schema_version=1',
      'active_epoch=1',
      'shape_count=1',
      'owner_count=1',
      'payload_size=1',
      'meta=epochs/1/geometry.meta.bin',
      'shapes=epochs/1/geometry.shapes.bin',
      'owners=epochs/1/geometry.owners.bin',
      'payload=epochs/1/geometry.payload.bin',
      'names=epochs/1/geometry.names.bin',
      'name_index=epochs/1/geometry.name_index.bin',
      'sidmap=epochs/1/geometry.sidmap.bin',
      'view=epochs/1/geometry.view.bin',
      '',
    ].join('\n')
    const chipService = new ChipViewerService({
      appPath,
      closeLogFile: vi.fn(),
      createViewerIpcServer: (callbacks) => createMemoryViewerServer(callbacks).ipc,
      cwd: appPath,
      env: {
        DISPLAY: ':99',
      },
      execFile: chipExecFile,
      fileExists: (path) =>
        [chipDefPath, chipManifestPath, ...chipGeometryFiles].includes(path) ||
        existsSync(path),
      isPackaged: false,
      openLogFile: vi.fn(() => 11),
      platform: 'linux',
      realPath: async (path) => path,
      readTextFile: async (path) => {
        if (path === chipManifestPath) {
          return chipGeometryManifest
        }
        throw new Error(`unexpected read: ${path}`)
      },
      spawnProcess: chipSpawnProcess,
      viewerLogDirectory: join(userDataPath, 'logs', 'chip-viewer'),
      viewerStartupCheckMs: 0,
      workspaceResourceService: {
        resolveStepInfoForWorkspace: vi.fn(),
        resolveStepInfo: async (request) => ({
          id: request.id,
          info: {
            db: chipDbPath,
            def: chipDefPath,
            gds: chipGdsPath,
            image: chipImagePath,
          },
          message: [],
          missing: [],
          response: 'available',
          step: request.step,
        }),
      },
    })

    const result = await chipService.open({
      projectPath,
      step: 'Floorplan',
    })
    const ipcDirectory = join(
      stepDirectory,
      '.chip-viewer',
      'visual-ipc',
      result.ipcSessionId!,
    )

    expect(chipExecFile).not.toHaveBeenCalled()
    expect(chipSpawnProcess).toHaveBeenCalledWith(
      chipViewerBinaryPath,
      [
        '--manifest',
        chipManifestPath,
        '--mode',
        'view',
        '--ipc-command-dir',
        join(ipcDirectory, 'commands'),
        '--ipc-result-dir',
        join(ipcDirectory, 'results'),
        '--capture-dir',
        result.captureDirectory,
        '--ipc-port',
        '12345',
        '--theme',
        'dark',
      ],
      expect.objectContaining({
        detached: true,
        env: expect.objectContaining({
          ECOS_CHIP_VIEWER_IPC_TOKEN: expect.stringMatching(/^[0-9a-f]{48}$/),
        }),
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
      }),
    )
    expect(chipUnref).toHaveBeenCalledTimes(1)
  })
})
