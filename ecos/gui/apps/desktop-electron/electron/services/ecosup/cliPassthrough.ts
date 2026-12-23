import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_ICS55_DATA_VERSION,
  EXPECTED_ECC_BUNDLE_VERSION,
} from '@ecos-studio/shared'
import { assertEccCapabilities } from '../cliSelfCheck'
import { ics55DataVersion } from '../ics55Pdk'
import {
  createEccRuntimeEnv,
  resolveEccExecutable,
  resolveExternalEccBinDir,
  type EccRuntimeEnvOptions,
} from '../eccCli/runtimeEnv'
import type { ResourceManagerService } from '../resourceManagerService'
import { EcosupClient } from './ecosupClient'
import { activeProfile, findEngine, managedBinding } from './ecosupDiscovery'
import { applyEcosupBindingEnv } from './ecosupRuntimeEnv'
import { ecosRoots } from './paths'

export async function resolveCliPassthrough(
  options: EccRuntimeEnvOptions,
  resources: Pick<ResourceManagerService, 'createRuntimeEnv'>,
  warn: (message: string) => void,
) {
  const { env, platform } = options
  const external = resolveExternalEccBinDir(
    options.externalEccBinDir ?? env.ECOS_ECC_BIN_DIR,
    platform,
  )
  if (platform === 'linux' && !external) {
    const engine = findEngine(env, env.ECOS_ELECTRON_RESOURCES_PATH)
    const { state, data } = ecosRoots(env, options.dataHome)
    if (engine && existsSync(join(state, 'active/studio.json'))) {
      try {
        const client = new EcosupClient(engine, env)
        const status = await client.run(
          ['--offline', 'pdk', 'status', '--profile', 'studio'],
          () => {},
        )
        const profile = await activeProfile(state, 'studio', status)
        const binding = await managedBinding(client, data, profile)
        const baseEnv = createEccRuntimeEnv({
          ...options,
          externalEccBinDir: binding.bin,
        })
        const executable = join(binding.bin, 'ecc')
        const runtimeEnv = applyEcosupBindingEnv(baseEnv, binding, 'backend')
        const pdk = binding.env.ECC_PDK_ROOT
        if (pdk && (await ics55DataVersion(pdk)) !== DEFAULT_ICS55_DATA_VERSION) {
          throw new Error('The Studio PDK requires the ICS55 9T layout')
        }
        await assertEccCapabilities(executable, runtimeEnv, {
          expectedVersion: EXPECTED_ECC_BUNDLE_VERSION,
        })
        return { executable, env: runtimeEnv }
      } catch {
        warn('Could not verify the active Studio profile. Using the legacy ECC resolver.')
      }
    }
  }
  const executable = resolveEccExecutable(options)
  const runtimeEnv = await resources.createRuntimeEnv(createEccRuntimeEnv(options), {
    platform,
  })
  if (executable) {
    await assertEccCapabilities(executable, runtimeEnv, {
      expectedVersion:
        options.isPackaged && !external ? EXPECTED_ECC_BUNDLE_VERSION : undefined,
    })
  }
  return { executable, env: runtimeEnv }
}
