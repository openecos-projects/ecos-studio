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

  await activate(first)
  expect(probe).toHaveBeenCalledExactlyOnceWith(first.bin, first)
  expect(runtime.profileBinding()).toBe(first)
  bind.mockRejectedValueOnce(new Error('shim failed'))
  await expect(activate(next)).rejects.toThrow('shim failed')
  expect(probe).toHaveBeenLastCalledWith(next.bin, next)
  expect(options.externalEccBinDir).toBe(first.bin)
  expect(runtime.profileBinding()).toBe(first)
})

it('falls back to a ready 9T PDK from inventory when inherited PDK env points to legacy v1', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-runtime-pdk-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const legacyV1 = join(root, 'pdk-v1')
  const managedV2 = join(root, 'pdk-v2')
  await mkdir(legacyV1)
  await mkdir(managedV2)
  await writeFile(join(managedV2, 'VERSION'), 'ics55-v2\n')
  const options: EccRuntimeEnvOptions = {
    appPath: root,
    cwd: root,
    userDataPath: root,
    env: { HOME: root, CHIPCOMPILER_ICS55_PDK_ROOT: legacyV1 },
    platform: 'linux',
    isPackaged: false,
  }
  const resources = new ResourceManagerService({
    resourcesDir: join(root, 'resources'),
    pdksDir: join(root, 'pdks'),
    verifyIcs55Root: async () => ({ techLef: 'tech.lef', cellLefs: [], liberty: [] }),
  })
  await resources.getPdkInventoryService().importInstallation({
    root: managedV2,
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
    CHIPCOMPILER_ICS55_PDK_ROOT: legacyV1,
  })
  expect(resolved.ECC_PDK_ROOT).toBe(managedV2)
  expect(resolved.CHIPCOMPILER_ICS55_PDK_ROOT).toBe(managedV2)
})
