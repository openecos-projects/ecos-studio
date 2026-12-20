import { existsSync } from 'node:fs'
import { join } from 'node:path'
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
  if (
    platform === 'linux' &&
    !options.externalEccBinDir &&
    !resolveExternalEccBinDir(env.ECOS_ECC_BIN_DIR, platform)
  ) {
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
        return {
          executable: join(binding.bin, 'ecc'),
          env: applyEcosupBindingEnv(baseEnv, binding, 'backend'),
        }
      } catch {
        warn('Could not verify the active Studio profile. Using the legacy ECC resolver.')
      }
    }
  }
  return {
    executable: resolveEccExecutable(options),
    env: await resources.createRuntimeEnv(createEccRuntimeEnv(options), { platform }),
  }
}
