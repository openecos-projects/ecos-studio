import { randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { resolveContainedSymlinkDir } from '../cliInstallerArtifacts'

import { materializePlaceOpt } from '../ecosup/placeoptSeed'
import { ecosRoots, temporaryMount } from '../ecosup/paths'

type RuntimePlatform = NodeJS.Platform | 'linux' | 'darwin' | 'win32'

export interface EccRuntimeEnvOptions {
  appPath: string
  cwd: string
  env: NodeJS.ProcessEnv
  isPackaged: boolean
  platform: RuntimePlatform
  userDataPath: string
  /** Host data home; defaults to XDG_DATA_HOME (or ~/.local/share). */
  dataHome?: string
  /**
   * Explicit external ECC bin directory (settings-ready injection point).
   * Takes precedence over the ECOS_ECC_BIN_DIR environment variable.
   */
  externalEccBinDir?: string | null
}

function getPathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function prependPath(
  env: NodeJS.ProcessEnv,
  directory: string,
  platform: RuntimePlatform,
): {
  key: string
  value: string
} {
  const separator = platform === 'win32' ? ';' : ':'
  const key = getPathKey(env)
  const currentPath = env[key] ?? ''

  return {
    key,
    value: currentPath ? `${directory}${separator}${currentPath}` : directory,
  }
}

function packagedEccExecutableName(platform: RuntimePlatform): string {
  return platform === 'win32' ? 'ecc.cmd' : 'ecc'
}

function resolvePackagedRuntimeBin(options: EccRuntimeEnvOptions): string | null {
  const binariesPath = resolvePackagedBinariesPath(options)
  return existsSync(join(binariesPath, packagedEccExecutableName(options.platform)))
    ? binariesPath
    : null
}

function resolvePackagedBinariesPath(options: EccRuntimeEnvOptions): string {
  const resourcesPath = resolvePackagedResourcesPath(options)
  return options.env.ECOS_ELECTRON_BINARIES_DIR ?? join(resourcesPath, 'binaries')
}

function findRepoRootFromAppPath(appPath: string): string | null {
  let current = appPath
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(current, 'ecc', 'pyproject.toml'))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function resolvePackagedResourcesPath(options: EccRuntimeEnvOptions): string {
  return options.env.ECOS_ELECTRON_RESOURCES_PATH ?? join(options.appPath, 'resources')
}

/** Host data home shared with the Resource Manager and the CLI installer. */
export function resolveDataHome(options: EccRuntimeEnvOptions): string {
  return (
    options.dataHome || options.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  )
}

function resolveBundleHomeRuntimeBin(options: EccRuntimeEnvOptions): string | null {
  // Physical containment check: a tampered 'current' link (possibly via
  // intermediate symlinks) must not redirect the executed ECC binary.
  const homeRoot = join(resolveDataHome(options), 'ecos-studio', 'ecc-runtime')
  const currentPhysical = resolveContainedSymlinkDir(join(homeRoot, 'current'), homeRoot)
  if (!currentPhysical) return null
  const binariesPath = join(currentPhysical, 'binaries')
  return existsSync(join(binariesPath, packagedEccExecutableName(options.platform)))
    ? binariesPath
    : null
}

/**
 * Validate an external ECC bin directory override (the ECOS_ECC_BIN_DIR
 * environment variable or the explicit option): it must be an absolute path
 * containing an executable `ecc`. Invalid values resolve to null, which
 * ignores the override.
 */
export function resolveExternalEccBinDir(
  value: string | null | undefined,
  platform: RuntimePlatform,
): string | null {
  const trimmed = value?.trim()
  return trimmed && isExecutableFile(join(trimmed, packagedEccExecutableName(platform)))
    ? trimmed
    : null
}

/**
 * The external ECC bin directory when an override is configured, else null.
 * The explicit option wins over the environment variable; an explicit value
 * that fails validation disables the override entirely (no env fallback).
 */
function resolveExternalRuntimeBin(options: EccRuntimeEnvOptions): string | null {
  const explicit = options.externalEccBinDir?.trim()
  if (explicit) {
    return resolveExternalEccBinDir(explicit, options.platform)
  }
  return resolveExternalEccBinDir(options.env.ECOS_ECC_BIN_DIR, options.platform)
}

function packagedEccLibraryEnv(
  env: NodeJS.ProcessEnv,
  binariesPath: string,
  platform: RuntimePlatform,
): NodeJS.ProcessEnv {
  if (platform !== 'linux') return {}

  const libraryPath = join(binariesPath, '_internal', 'ecc_tools_bin', 'lib')
  if (!existsSync(libraryPath)) return {}

  const currentPath = env.LD_LIBRARY_PATH ?? ''
  return {
    LD_LIBRARY_PATH: currentPath ? `${libraryPath}:${currentPath}` : libraryPath,
  }
}

function packagedPlaceOptEnv(
  binariesPath: string,
  platform: RuntimePlatform,
): NodeJS.ProcessEnv {
  if (platform !== 'linux') return {}

  const root = join(binariesPath, 'ecc-placeopt')
  return isValidPlaceOptRoot(root) ? { CHIPCOMPILER_ECC_PLACEOPT_ROOT: root } : {}
}

function isExecutableFile(file: string): boolean {
  if (!isAbsolute(file)) return false
  try {
    accessSync(file, fsConstants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function isValidPlaceOptRoot(root: string): boolean {
  // Development builds need no portable package manifest.
  return isExecutableFile(join(root, 'bin', 'ecc-placeopt'))
}

/**
 * Resolve the PlaceOpt runtime installed by the ECC installer. Development and
 * external-runtime launches do not carry the generated host CLI wrapper, so
 * they must not rely on inherited tool roots pointing at an old checkout.
 */
function installedPlaceOptEnv(options: EccRuntimeEnvOptions): NodeJS.ProcessEnv {
  if (options.platform !== 'linux') return {}
  const versionsRoot = join(resolveDataHome(options), 'ecc', 'tools', 'ecc-placeopt')
  let versions: string[]
  try {
    versions = readdirSync(versionsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(versionsRoot, entry.name))
      .filter(isValidPlaceOptRoot)
      .sort((left, right) =>
        left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }),
      )
  } catch {
    return {}
  }
  const root = versions.at(-1)
  return root ? { CHIPCOMPILER_ECC_PLACEOPT_ROOT: root } : {}
}

function packagedChipViewerEnv(resourcesPath: string): NodeJS.ProcessEnv {
  const viewerPath = join(resourcesPath, 'binaries', 'chip-viewer-native')
  return existsSync(viewerPath) ? { ECOS_CHIP_VIEWER_BIN: viewerPath } : {}
}

/** POSIX single-quote a value so it stays literal in the generated shim. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function ensureRepoEccDevShim(
  userDataPath: string,
  wrapperScript: string,
  platform: RuntimePlatform,
): string {
  const runtimeBin = join(userDataPath, 'runtime-bin')
  const shimPath = join(runtimeBin, platform === 'win32' ? 'ecc.cmd' : 'ecc')
  const content =
    platform === 'win32'
      ? `@echo off\r\n"${wrapperScript}" %*\r\n`
      : `#!/usr/bin/env bash\nexec ${shQuote(wrapperScript)} "$@"\n`
  try {
    if (statSync(shimPath).mode & 0o100 && readFileSync(shimPath, 'utf8') === content)
      return runtimeBin
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  mkdirSync(runtimeBin, { recursive: true })
  const temporary = `${shimPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    chmodSync(temporary, 0o755)
    renameSync(temporary, shimPath)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  return runtimeBin
}

function resolveDevelopmentEccBinDir(options: EccRuntimeEnvOptions): string | null {
  const repoRoot = findRepoRootFromAppPath(options.appPath)
  if (!repoRoot) {
    return null
  }

  const wrapperScript = join(repoRoot, 'ecos', 'scripts', 'ecc-wrapper.sh')
  if (options.platform !== 'win32' && existsSync(wrapperScript)) {
    return ensureRepoEccDevShim(options.userDataPath, wrapperScript, options.platform)
  }

  return null
}

export function resolveEccExecutable(options: EccRuntimeEnvOptions): string | null {
  const bin = resolveEccRuntimeBinDir(options)
  return bin ? join(bin, packagedEccExecutableName(options.platform)) : null
}

/** Resolve an ECC binary whose installation survives the Electron process. */
export function resolveDurableEccExecutable(
  options: EccRuntimeEnvOptions,
): string | null {
  const path = resolveEccExecutable(options)
  return path && !temporaryMount(path) ? path : null
}

/**
 * Directory that wins the ECC runtime resolution (external override,
 * packaged binaries, bundle home, or the development runtime-bin shim), or
 * null when none is usable. This is the directory createEccRuntimeEnv
 * prepends to PATH.
 */
export function resolveEccRuntimeBinDir(options: EccRuntimeEnvOptions): string | null {
  const externalBin = resolveExternalRuntimeBin(options)
  if (externalBin) return externalBin
  if (options.isPackaged) {
    const packaged = resolvePackagedRuntimeBin(options)
    // AppImage mounts disappear on exit. Prefer the durable bundle for every
    // caller when the packaged binary would live in a temporary mount.
    if (packaged && !temporaryMount(packaged)) return packaged
    return resolveBundleHomeRuntimeBin(options) ?? packaged
  }
  return resolveDevelopmentEccBinDir(options)
}

export function createEccRuntimeEnv(options: EccRuntimeEnvOptions): NodeJS.ProcessEnv {
  if (options.isPackaged) {
    const runtimeBin = resolveEccRuntimeBinDir(options)
    const libraryBinariesPath = runtimeBin ?? resolvePackagedBinariesPath(options)
    const resourcesPath = resolvePackagedResourcesPath(options)
    const {
      CHIPCOMPILER_ECC_PLACEOPT_ROOT: _inheritedPlaceOptRoot,
      ECC_PLACEOPT_BINARY: _inheritedPlaceOptBinary,
      CHIPCOMPILER_ECC_SIZER_ROOT: _retiredSizerRoot,
      CHIPCOMPILER_OSS_CAD_DIR: _inheritedOssCadDir,
      ECOS_ELECTRON_OSS_CAD_DIR: _inheritedElectronOssCadDir,
      ...baseEnv
    } = options.env
    const libraryEnv = packagedEccLibraryEnv(
      baseEnv,
      libraryBinariesPath,
      options.platform,
    )
    const source = join(resolvePackagedBinariesPath(options), 'ecc-placeopt')
    const placeoptEnv =
      options.platform === 'linux' && existsSync(source)
        ? {
            CHIPCOMPILER_ECC_PLACEOPT_ROOT: materializePlaceOpt(
              source,
              ecosRoots(options.env, options.dataHome).data,
            ),
          }
        : packagedPlaceOptEnv(libraryBinariesPath, options.platform)
    const chipViewerEnv = packagedChipViewerEnv(resourcesPath)

    if (runtimeBin) {
      const nextPath = prependPath(baseEnv, runtimeBin, options.platform)

      return {
        ...baseEnv,
        ...libraryEnv,
        ...placeoptEnv,
        ...chipViewerEnv,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        [nextPath.key]: nextPath.value,
      }
    }

    if (Object.keys(libraryEnv).length > 0) {
      return {
        ...baseEnv,
        ...libraryEnv,
        ...placeoptEnv,
        ...chipViewerEnv,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
      }
    }

    return { ...baseEnv, ...placeoptEnv, ...chipViewerEnv }
  }

  const externalRuntimeBin = resolveExternalRuntimeBin(options)
  const developmentBinDir = externalRuntimeBin ?? resolveDevelopmentEccBinDir(options)
  const {
    CHIPCOMPILER_ECC_PLACEOPT_ROOT: root,
    ECC_PLACEOPT_BINARY: binary,
    ...baseEnv
  } = options.env
  const inheritedRoot = root?.trim()
  const override = binary?.trim()
  if (override && isExecutableFile(override)) baseEnv.ECC_PLACEOPT_BINARY = override
  if (inheritedRoot && isValidPlaceOptRoot(inheritedRoot))
    baseEnv.CHIPCOMPILER_ECC_PLACEOPT_ROOT = inheritedRoot
  else if (!baseEnv.ECC_PLACEOPT_BINARY)
    Object.assign(
      baseEnv,
      installedPlaceOptEnv(options),
      packagedPlaceOptEnv(resolvePackagedBinariesPath(options), options.platform),
    )
  if (!developmentBinDir) return baseEnv

  const nextPath = prependPath(baseEnv, developmentBinDir, options.platform)
  // An external bundle ships the same _internal layout as a packaged one;
  // its native tools need the library path in development mode too.
  const libraryEnv = externalRuntimeBin
    ? packagedEccLibraryEnv(options.env, externalRuntimeBin, options.platform)
    : {}

  return {
    ...baseEnv,
    ...libraryEnv,
    [nextPath.key]: nextPath.value,
  }
}
