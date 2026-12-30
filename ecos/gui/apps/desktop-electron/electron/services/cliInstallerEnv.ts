import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rename, rm, writeFile } from 'node:fs/promises'
import {
  buildEnvFileContent as composeEnvFileContent,
  pathSeparator,
} from './cliInstallerArtifacts'
import { createEccRuntimeEnv, type EccRuntimeEnvOptions } from './eccCli/runtimeEnv'

/** The subset of ResourceManagerService the env writer consumes. */
export interface CliEnvWriterResourceManager {
  createRuntimeEnv(
    baseEnv: NodeJS.ProcessEnv,
    options: { platform: NodeJS.Platform },
  ): Promise<NodeJS.ProcessEnv>
}

export interface CliEnvWriterOptions {
  resourceManager: CliEnvWriterResourceManager
  platform: NodeJS.Platform
  eccRuntimeOptions: () => EccRuntimeEnvOptions
  profileEnv?: () => NodeJS.ProcessEnv
}

/**
 * Builds the merged ECC runtime env and the generated env file. Kept apart
 * from the installer orchestration because both drift-sync regeneration and
 * the install pipeline need the exact same derivation.
 */
export class CliInstallerEnvWriter {
  private readonly resourceManager: CliEnvWriterResourceManager
  private readonly platform: NodeJS.Platform
  private readonly eccRuntimeOptions: () => EccRuntimeEnvOptions

  constructor(private readonly options: CliEnvWriterOptions) {
    this.resourceManager = options.resourceManager
    this.platform = options.platform
    this.eccRuntimeOptions = options.eccRuntimeOptions
  }

  async buildRuntimeEnv(binariesDirOverride?: string): Promise<NodeJS.ProcessEnv> {
    const baseEccEnv = createEccRuntimeEnv(this.eccRuntimeOptions())
    const base = await this.resourceManager.createRuntimeEnv(baseEccEnv, {
      platform: this.platform,
    })
    const profile = this.options.profileEnv?.()
    const runtimeEnv = { ...base, ...profile }
    // Mirror ecosupRuntimeEnv: a verified PlaceOpt root clears any inherited
    // binary override unless the managed profile also binds ECC_PLACEOPT_BINARY.
    if (profile?.CHIPCOMPILER_ECC_PLACEOPT_ROOT && !profile.ECC_PLACEOPT_BINARY) {
      delete runtimeEnv.ECC_PLACEOPT_BINARY
    }
    if (
      base.ECOS_FE_DEV_ROOT &&
      base.ECOS_FE_COMPILER_ROOT === base.ECOS_FE_DEV_ROOT.trim() &&
      base.ECOS_FE_CLI
    ) {
      runtimeEnv.ECOS_FE_CLI = base.ECOS_FE_CLI
      runtimeEnv.ECOS_FE_COMPILER_ROOT = runtimeEnv.CHIPCOMPILER_ECC_FE_ROOT =
        base.ECOS_FE_COMPILER_ROOT
      delete runtimeEnv.ECOS_FE_RUNTIME_SHA256
    }
    if (profile?.PATH)
      runtimeEnv.PATH = [profile.PATH, base.PATH]
        .filter(Boolean)
        .join(pathSeparator(this.platform))
    if (!binariesDirOverride) return runtimeEnv
    const separator = pathSeparator(this.platform)
    return {
      ...runtimeEnv,
      PATH: `${binariesDirOverride}${separator}${runtimeEnv.PATH ?? ''}`,
    }
  }

  /**
   * Write the generated env file into `targetDir`. A concurrent ecos-ecc
   * invocation sources the file at exec time; write to a sibling temp file
   * and rename so readers never see a truncated or half-written file.
   */
  async writeEnvFile(targetDir: string, eccBinDir: string | null): Promise<void> {
    const content = await this.buildEnvFileContent(eccBinDir)
    const envPath = join(targetDir, 'env')
    const tempPath = join(targetDir, `.env.tmp-${randomUUID().slice(0, 8)}`)
    try {
      await writeFile(tempPath, content)
      await rename(tempPath, envPath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private async buildEnvFileContent(eccBinDir: string | null): Promise<string> {
    const runtimeEnv = await this.buildRuntimeEnv()
    const toolOnlyEnv = await this.resourceManager.createRuntimeEnv(
      {},
      { platform: this.platform },
    )
    return composeEnvFileContent({
      runtimeEnv,
      toolPathValue: [this.options.profileEnv?.().PATH, toolOnlyEnv.PATH]
        .filter(Boolean)
        .join(pathSeparator(this.platform)),
      platform: this.platform,
      eccBinDir,
    })
  }
}
