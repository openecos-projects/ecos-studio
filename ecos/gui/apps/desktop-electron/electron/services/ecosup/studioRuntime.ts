import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { BrowserWindow } from 'electron'
import { desktopApiEventChannels } from '@ecos-studio/shared'
import type { CliInstallerService } from '../cliInstallerService'
import type { ResourceManagerService } from '../resourceManagerService'
import {
  resolveDurableEccExecutable,
  type EccRuntimeEnvOptions,
} from '../eccCli/runtimeEnv'
import { applyEcosupBindingEnv } from './ecosupRuntimeEnv'
import { PdkTierService } from './pdkTierService'
import type { Binding } from './ecosupDiscovery'

/** Main owns the selected binding. Only the verified installer can replace it. */
export function createStudioRuntime(
  options: EccRuntimeEnvOptions,
  seed: string | undefined,
  resources: ResourceManagerService,
  installer: CliInstallerService,
  busy: () => boolean | Promise<boolean>,
) {
  const external = options.externalEccBinDir
  let binding: Binding | undefined
  const tiers = new PdkTierService({
    external: !!external,
    platform: options.platform,
    env: options.env,
    resources: options.env.ECOS_ELECTRON_RESOURCES_PATH,
    seed: options.isPackaged ? seed : undefined,
    mirror: () => resources.getMirrorPreference(),
    busy,
    emit: (event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed())
          window.webContents.send(desktopApiEventChannels.ecosupProgress, event)
      }
    },
    activate: async (next) => {
      if (external) throw new Error('ECOS_ECC_BIN_DIR takes precedence')
      const previousBin = options.externalEccBinDir
      const previousBinding = binding
      // Inventory verification resolves ECC and its environment from these values.
      options.externalEccBinDir = next.bin
      binding = next
      try {
        let importedPdkRoot = next.env.ECC_PDK_ROOT
        if (next.env.ECC_PDK_ROOT) {
          const imported = await resources.getPdkInventoryService().importInstallation({
            root: next.env.ECC_PDK_ROOT,
            displayName: 'ICS55 9T ' + (next.tier ?? ''),
            familyId: 'ics55',
            version: '2',
            origin: next.viewDigest
              ? {
                  provider: 'ecosup',
                  viewDigest: next.viewDigest,
                  snapshotDigest: next.env.ECOS_SNAPSHOT_DIGEST,
                  tier: next.tier,
                  ccs: next.ccsList,
                }
              : undefined,
          })
          if (imported.readiness !== 'ready')
            throw new Error(imported.reason ?? 'ICS55 9T verification failed')
          importedPdkRoot = imported.root
        }
        await installer.bindSharedRuntime(
          next.bin,
          applyEcosupBindingEnv({}, next, 'backend'),
        )
        resources.setEcosupRuntime({
          tools: next.tools ?? {},
          pdkRoot: next.env.ECOS_SNAPSHOT_DIGEST ? importedPdkRoot : undefined,
        })
      } catch (error) {
        options.externalEccBinDir = previousBin
        binding = previousBinding
        throw error
      }
    },
  })
  resources.setEcosupEnabled(!!tiers.client, options.env)
  const resolveLaunch = () => {
    const executable = resolveDurableEccExecutable(options)
    if (!executable)
      throw new Error(
        'The ECC runtime is not installed yet. Open Resource Manager to install it.',
      )
    return tiers.launch(executable)
  }
  async function agentEnvironment(base: NodeJS.ProcessEnv) {
    const env = applyEcosupBindingEnv(base, binding, 'backend')
    const inventory = resources.getPdkInventoryService()
    let resolvedPdk: string | undefined
    const candidates = new Set([env.ECC_PDK_ROOT, env.CHIPCOMPILER_ICS55_PDK_ROOT])
    for (const candidate of candidates) {
      if (!candidate || !isAbsolute(candidate)) continue
      if ((await inventory.inspectIcs55Root(candidate)).readiness === 'ready') {
        resolvedPdk = candidate
        break
      }
    }
    if (!resolvedPdk) {
      resolvedPdk = (await inventory.listInstallations()).find(
        (item) =>
          item.origin?.provider !== 'ecosup' &&
          item.familyId === 'ics55' &&
          item.readiness === 'ready',
      )?.root
    }
    if (resolvedPdk) {
      env.ECC_PDK_ROOT = env.CHIPCOMPILER_ICS55_PDK_ROOT = resolvedPdk
    } else {
      delete env.ECC_PDK_ROOT
      delete env.CHIPCOMPILER_ICS55_PDK_ROOT
    }
    // Agent v1 discovers Verilator on PATH and filters the PlaceOpt and Kepler
    // root variables before spawning ECC. Keep their binaries reachable.
    const dirs = [env.ECOS_VERILATOR, env.ECOS_SLANG, env.ECOS_FE_CLI].flatMap((file) =>
      file ? [dirname(file)] : [],
    )
    const kepler = env.CHIPCOMPILER_KEPLER_FORMAL_ROOT
    if (kepler) dirs.push(kepler, join(kepler, 'bin'))
    if (env.ECC_PLACEOPT_BINARY) dirs.push(dirname(env.ECC_PLACEOPT_BINARY))
    if (env.CHIPCOMPILER_ECC_PLACEOPT_ROOT)
      dirs.push(join(env.CHIPCOMPILER_ECC_PLACEOPT_ROOT, 'bin'))
    env.PATH = [...new Set([...dirs, ...(env.PATH?.split(delimiter) ?? [])])]
      .filter(Boolean)
      .join(delimiter)
    return env
  }
  return {
    tiers,
    resolveLaunch,
    agentEnvironment,
    profileEnv: () => binding?.env,
    profileBinding: () => binding,
  }
}
