import { accessSync, closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const wrapperHeader = '#!/bin/sh\n# ecos-release-wrapper-v1\n'

function readPrefix(path: string, limit: number): string | null {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return null
    const buffer = Buffer.alloc(limit)
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, limit, 0))
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function installerBinDir(dir: unknown): string | null {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return null
  const executable = join(dir, 'ecc')
  if (readPrefix(executable, wrapperHeader.length) !== wrapperHeader) return null
  try {
    accessSync(executable, constants.X_OK)
    return dir
  } catch {
    return null
  }
}

/** Resolve the standalone installer's wrapper, which exports its selected toolchain. */
export function findStandaloneEccBinDir(env: NodeJS.ProcessEnv): string | null {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : null
  const config = env.XDG_CONFIG_HOME || (home && join(home, '.config'))
  if (config && isAbsolute(config)) {
    const receipt = readPrefix(join(config, 'ecc', 'ecc-receipt.json'), 16_384)
    if (receipt) {
      try {
        const data = JSON.parse(receipt)
        if (data?.provider?.format === 1 && data.provider.name === 'ecos-release') {
          const prefix = installerBinDir(data.install_prefix)
          if (prefix) return prefix
        }
      } catch {
        // Older and interrupted installs can still have a valid standard wrapper.
      }
    }
  }
  return installerBinDir(env.XDG_BIN_HOME || (home && join(home, '.local', 'bin')))
}
