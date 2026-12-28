import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { CliInstallerService } from '../cliInstallerService'
import type { EccRuntimeEnvOptions } from '../eccCli/runtimeEnv'
import { ResourceManagerService } from '../resourceManagerService'
import { PdkTierService } from './pdkTierService'
import { createStudioRuntime } from './studioRuntime'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./pdkTierService', () => ({ PdkTierService: vi.fn(class {}) }))

it('exposes the candidate ECC during first verification and rolls back either activation failure', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-runtime-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const pdk = join(root, 'pdk')
  await mkdir(pdk)
  await writeFile(join(pdk, 'VERSION'), 'ics55-v2')
  const options: EccRuntimeEnvOptions = {
    appPath: root,
    cwd: root,
    userDataPath: root,
    env: { HOME: root },
    platform: 'linux',
    isPackaged: true,
  }
  const probe = vi.fn()
  const resources = new ResourceManagerService({
    resourcesDir: join(root, 'resources'),
    pdksDir: join(root, 'pdks'),
    verifyIcs55Root: async () => {
      probe(options.externalEccBinDir, runtime.profileBinding())
      return { techLef: 'tech.lef', cellLefs: [], liberty: [] }
    },
  })
  const installer = new CliInstallerService({
    resourceManager: resources,
    env: options.env,
  })
  onTestFinished(() => installer.dispose())
  const bind = vi.spyOn(installer, 'bindSharedRuntime').mockResolvedValue(undefined)
  const runtime = createStudioRuntime(
    options,
    undefined,
    resources,
    installer,
    () => false,
  )
  const { activate } = vi.mocked(PdkTierService).mock.lastCall![0]
  const first = { bin: '/first', env: { ECC_PDK_ROOT: pdk } }
  const next = { ...first, bin: '/next' }

  vi.spyOn(
    resources.getPdkInventoryService(),
    'importInstallation',
  ).mockRejectedValueOnce(new Error('import failed'))
  await expect(activate(first)).rejects.toThrow('import failed')
  expect(options.externalEccBinDir).toBeUndefined()
  expect(runtime.profileBinding()).toBeUndefined()
  expect(bind).not.toHaveBeenCalled()

  await writeFile(join(pdk, 'VERSION'), 'unknown')
  await expect(activate(first)).rejects.toThrow('Expected ics55-v2')
  expect(options.externalEccBinDir).toBeUndefined()
  expect(runtime.profileBinding()).toBeUndefined()
  expect(bind).not.toHaveBeenCalled()

  await writeFile(join(pdk, 'VERSION'), 'ics55-v2')
  await activate(first)
  expect(probe).toHaveBeenCalledExactlyOnceWith(first.bin, first)
  expect(runtime.profileBinding()).toBe(first)
  bind.mockRejectedValueOnce(new Error('shim failed'))
  await expect(activate(next)).rejects.toThrow('shim failed')
  expect(probe).toHaveBeenLastCalledWith(next.bin, next)
  expect(options.externalEccBinDir).toBe(first.bin)
  expect(runtime.profileBinding()).toBe(first)
})

it('falls back to a ready 9T PDK from inventory when the inherited root is invalid', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-runtime-pdk-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const invalidRoot = join(root, 'invalid-pdk')
  const managedRoot = join(root, 'managed-pdk')
  await mkdir(invalidRoot)
  await writeFile(join(invalidRoot, 'VERSION'), 'ics55-v2')
  await mkdir(join(managedRoot, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_SVT'), {
    recursive: true,
  })
  const options: EccRuntimeEnvOptions = {
    appPath: root,
    cwd: root,
    userDataPath: root,
    env: { HOME: root, CHIPCOMPILER_ICS55_PDK_ROOT: invalidRoot },
    platform: 'linux',
    isPackaged: false,
  }
  const resources = new ResourceManagerService({
    resourcesDir: join(root, 'resources'),
    pdksDir: join(root, 'pdks'),
    verifyIcs55Root: async (candidate) => {
      if (candidate === invalidRoot) throw new Error('Missing 9T cell LEFs')
      return { techLef: 'tech.lef', cellLefs: [], liberty: [] }
    },
  })
  await resources.getPdkInventoryService().importInstallation({
    root: managedRoot,
    displayName: 'ICS55 9T 2.0.0',
    familyId: 'ics55',
    version: '2.0.0',
  })
  const installer = new CliInstallerService({
    resourceManager: resources,
    env: options.env,
  })
  onTestFinished(() => installer.dispose())
  const runtime = createStudioRuntime(
    options,
    undefined,
    resources,
    installer,
    () => false,
  )
  const resolved = await runtime.agentEnvironment({
    PATH: '/usr/bin',
    CHIPCOMPILER_ECC_PLACEOPT_ROOT: '/runtime',
    ECC_PLACEOPT_BINARY: '/override/ecc-placeopt',
    CHIPCOMPILER_ICS55_PDK_ROOT: invalidRoot,
  })
  expect(resolved.PATH).toBe('/override:/runtime/bin:/usr/bin')
  expect(resolved.ECC_PDK_ROOT).toBe(managedRoot)
  expect(resolved.CHIPCOMPILER_ICS55_PDK_ROOT).toBe(managedRoot)

  const explicitRoot = join(root, 'explicit-pdk')
  await mkdir(explicitRoot)
  await writeFile(join(explicitRoot, 'VERSION'), 'ics55-v2')
  const preferred = await runtime.agentEnvironment({
    ECC_PDK_ROOT: explicitRoot,
    CHIPCOMPILER_ICS55_PDK_ROOT: invalidRoot,
  })
  expect(preferred.ECC_PDK_ROOT).toBe(explicitRoot)
  expect(preferred.CHIPCOMPILER_ICS55_PDK_ROOT).toBe(explicitRoot)

  await rm(managedRoot, { recursive: true })
  const unavailable = await runtime.agentEnvironment({
    ECC_PDK_ROOT: invalidRoot,
    CHIPCOMPILER_ICS55_PDK_ROOT: invalidRoot,
  })
  expect(unavailable.ECC_PDK_ROOT).toBeUndefined()
  expect(unavailable.CHIPCOMPILER_ICS55_PDK_ROOT).toBeUndefined()
})
