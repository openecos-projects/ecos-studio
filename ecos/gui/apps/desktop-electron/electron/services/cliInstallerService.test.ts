import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { resolveDurableEccExecutable, resolveEccExecutable } from './eccCli/runtimeEnv'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CliInstallerProgressEvent } from '@ecos-studio/shared'
import {
  CliInstallerService,
  type CliInstallerResourceManager,
  type CliSpawnLike,
} from './cliInstallerService'

const tempDirectories: string[] = []
const STUB_VERSION = '1.0.0'

function createTempDir(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

function createFakeEccBundle(root: string): {
  resourcesPath: string
  eccPath: string
  sha256: string
} {
  const resourcesPath = join(root, 'packaged-resources')
  const binariesDir = join(resourcesPath, 'binaries')
  mkdirSync(join(binariesDir, '_internal', 'ecc_tools_bin', 'lib'), {
    recursive: true,
  })
  const eccPath = join(binariesDir, 'ecc')
  writeFileSync(eccPath, '#!/bin/sh\necho ecc-fake\n')
  chmodSync(eccPath, 0o755)
  writeFileSync(join(binariesDir, '_internal', 'ecc_tools_bin', 'lib', 'lib.txt'), 'lib')
  return {
    resourcesPath,
    eccPath,
    sha256: createHash('sha256').update(readFileSync(eccPath)).digest('hex'),
  }
}

function compatibleRuntime(version = STUB_VERSION) {
  return {
    code: 0,
    output: JSON.stringify({
      schema_version: 2,
      runtime: 'ECC CLI',
      cli_contract: 1,
      ecc: version,
    }),
  }
}

type FakeSpawnResult = { code: number | null; output?: string }

function createSpawnDouble(
  result: FakeSpawnResult | (() => FakeSpawnResult),
): ReturnType<typeof vi.fn> & { mock: { calls: Array<[string, string[], unknown]> } } {
  const spawn = vi.fn((_command: unknown, _args: unknown, _options: unknown) => {
    const child = new EventEmitter()
    const stdout = new EventEmitter()
    const stderr = new EventEmitter()
    Object.assign(child, { stdout, stderr })
    queueMicrotask(() => {
      const resolved = typeof result === 'function' ? result() : result
      if (resolved.output) stdout.emit('data', Buffer.from(resolved.output))
      child.emit('close', resolved.code)
    })
    return child
  })
  return spawn as unknown as ReturnType<typeof vi.fn> & {
    mock: { calls: Array<[string, string[], unknown]> }
  }
}

const spawnLike = (double: ReturnType<typeof createSpawnDouble>): CliSpawnLike =>
  double as unknown as CliSpawnLike

function createResourceManagerDouble(
  overrides: Partial<CliInstallerResourceManager> = {},
): CliInstallerResourceManager {
  return {
    downloadRegistryAssetToDirectory: vi.fn(
      async ({ destinationDir }: { destinationDir: string }) => {
        mkdirSync(join(destinationDir, '_internal'), { recursive: true })
        writeFileSync(join(destinationDir, 'ecc'), '#!/bin/sh\necho ecc-downloaded\n')
        chmodSync(join(destinationDir, 'ecc'), 0o755)
        return { version: STUB_VERSION, sha256: 'd'.repeat(64), size: 1024 }
      },
    ),
    resolveRegistryToolAsset: vi.fn(async () => ({
      version: STUB_VERSION,
      sha256: 'd'.repeat(64),
      size: 1024,
    })),
    createRuntimeEnv: vi.fn(async (baseEnv: NodeJS.ProcessEnv) => ({
      ...baseEnv,
      ECOS_SLANG: '/tools/slang/bin/slang',
      RISCV_TOOLCHAIN: '/tools/riscv',
    })),
    onManifestChanged: vi.fn(() => () => {}),
    ...overrides,
  }
}

interface ServiceFixture {
  root: string
  dataDir: string
  binDir: string
  service: CliInstallerService
  resourceManager: CliInstallerResourceManager
  spawn: ReturnType<typeof createSpawnDouble>
}

function createService(
  options: {
    resourcesPath?: string
    env?: NodeJS.ProcessEnv
    spawnResult?: FakeSpawnResult | (() => FakeSpawnResult)
    resourceManager?: CliInstallerResourceManager
    expectedVersion?: string
    externalBinDir?: string | null
    runtimeInUse?: () => boolean | Promise<boolean>
  } = {},
): ServiceFixture {
  const root = createTempDir('ecos-cli-installer-')
  const dataDir = join(root, 'ecc-runtime')
  const binDir = join(root, 'bin')
  const resourceManager = options.resourceManager ?? createResourceManagerDouble()
  const spawn = createSpawnDouble(options.spawnResult ?? compatibleRuntime('1.0'))
  const service = new CliInstallerService({
    resourceManager,
    env: options.env ?? { PATH: '/usr/bin' },
    platform: 'linux',
    isPackaged: true,
    appPath: join(root, 'app'),
    resourcesPath: options.resourcesPath ?? createFakeEccBundle(root).resourcesPath,
    userDataPath: join(root, 'user-data'),
    dataDir,
    binDir,
    spawn: spawnLike(spawn),
    expectedVersion: options.expectedVersion ?? STUB_VERSION,
    externalBinDir: options.externalBinDir ?? null,
    runtimeInUse: options.runtimeInUse,
  })
  return { root, dataDir, binDir, service, resourceManager, spawn }
}

/** A minimal external ECC layout: executable `ecc` beside `_internal`. */
function createExternalEccBinDir(root: string): string {
  const binDir = join(root, 'external-ecc')
  mkdirSync(join(binDir, '_internal'), { recursive: true })
  const eccPath = join(binDir, 'ecc')
  writeFileSync(eccPath, '#!/bin/sh\necho ecc-external\n')
  chmodSync(eccPath, 0o755)
  return binDir
}

// A missing legacy target is repaired through the existing bundle installer.
function markLegacyInstall(dataDir: string) {
  mkdirSync(dataDir, { recursive: true })
  symlinkSync('previous-version', join(dataDir, 'current'))
}

function currentVersionDirName(dataDir: string): string {
  return basename(realpathSync(join(dataDir, 'current')))
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
})

describe('CliInstallerService', () => {
  it('installs from a bundled package with layout, env file, shim, and current link', async () => {
    const root = createTempDir('ecos-cli-installer-src-')
    const bundle = createFakeEccBundle(root)
    const { dataDir, binDir, service, spawn } = createService({
      resourcesPath: bundle.resourcesPath,
    })
    const events: CliInstallerProgressEvent[] = []

    const versionDir = await service.ensureBundle({
      installShim: true,
      onProgress: (event: CliInstallerProgressEvent) => events.push(event),
    })

    expect(versionDir).toBe(join(dataDir, `1.0.0-${bundle.sha256.slice(0, 8)}`))
    expect(existsSync(join(versionDir, 'binaries', 'ecc'))).toBe(true)
    expect(existsSync(join(versionDir, 'binaries', '_internal'))).toBe(true)
    expect(currentVersionDirName(dataDir)).toBe(basename(versionDir))

    const record = JSON.parse(readFileSync(join(versionDir, 'install.json'), 'utf8'))
    expect(record).toMatchObject({
      version: STUB_VERSION,
      sha256: bundle.sha256,
      source: 'bundled',
    })
    expect(record.selfCheck.ok).toBe(true)

    const envFile = readFileSync(join(versionDir, 'env'), 'utf8')
    // Directories are single-quoted; the caller's own value stays expanded
    // outside the quotes.
    expect(envFile).toMatch(/^PATH='[^']+':\$PATH$/m)
    expect(envFile).toMatch(
      new RegExp(
        `^LD_LIBRARY_PATH='${join(versionDir, 'binaries', '_internal', 'ecc_tools_bin', 'lib')}':\\$LD_LIBRARY_PATH$`,
        'm',
      ),
    )
    expect(envFile).toContain('ECOS_SLANG=')
    expect(envFile).toContain('RISCV_TOOLCHAIN=')
    expect(envFile).not.toContain('HOME=')

    const shimPath = join(binDir, 'ecos-ecc')
    const shim = readFileSync(shimPath, 'utf8')
    const expectedEnv = join(dataDir, 'current', 'env')
    const expectedEcc = join(dataDir, 'current', 'binaries', 'ecc')
    expect(shim).toContain(`. '${expectedEnv}'; set +a`)
    expect(shim).toContain(`exec '${expectedEcc}' "$@"`)

    const status = await service.status()
    expect(status.status).toBe('ready')
    expect(status.installedVersion).toBe(STUB_VERSION)
    expect(status.source).toBe('bundled')
    expect(status.shimPath).toBe(shimPath)

    expect(spawn).toHaveBeenCalledWith(
      expect.stringMatching(/\.tmp-\d+[/\\]binaries[/\\]ecc$/),
      ['version', '--json'],
      expect.objectContaining({ timeout: expect.any(Number) }),
    )
    expect(events.at(-1)).toMatchObject({ phase: 'done', progress: 1 })
  })

  it('directs new slim installations to the standalone CLI without downloading', async () => {
    const { service, resourceManager } = createService({ resourcesPath: '' })
    await service.checkSyncOnStartup()
    expect(await service.status()).toMatchObject({
      status: 'not-installed',
      source: 'external',
    })
    await expect(service.ensureBundle()).rejects.toThrow(/standalone ECC/)
    expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()
  })

  it('discovers a newly installed standalone wrapper from the receipt and preserves it on uninstall', async () => {
    const home = createTempDir('ecos-standalone-')
    const prefix = join(home, 'custom bin')
    mkdirSync(prefix)
    const command = join(prefix, 'ecc')
    writeFileSync(command, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const env = { HOME: home, PATH: prefix, XDG_CONFIG_HOME: join(home, 'config') }
    const { service, spawn, resourceManager } = createService({ resourcesPath: '', env })
    const options = {
      env,
      appPath: home,
      cwd: home,
      isPackaged: true,
      platform: 'linux' as const,
      userDataPath: home,
    }
    const config = join(env.XDG_CONFIG_HOME, 'ecc')
    mkdirSync(config, { recursive: true })
    writeFileSync(
      join(config, 'ecc-receipt.json'),
      JSON.stringify({
        provider: { format: 1, name: 'ecos-release' },
        install_prefix: prefix,
        binaries: ['ecc'],
      }),
    )
    expect(resolveEccExecutable(options)).toBeNull()
    expect((await service.status()).status).toBe('not-installed')
    writeFileSync(command, '#!/bin/sh\n# ecos-release-wrapper-v1\nexit 0\n')
    expect(resolveEccExecutable(options)).toBe(command)
    expect(resolveDurableEccExecutable(options)).toBe(command)
    expect(await service.status()).toMatchObject({
      status: 'ready',
      source: 'external',
      versionDir: prefix,
    })
    expect(spawn).toHaveBeenCalledWith(command, ['version', '--json'], expect.anything())
    await service.ensureBundle({ installShim: true })
    await service.uninstall()
    expect(existsSync(command)).toBe(true)
    expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()
  })

  it('leaves a legacy current link untouched when repair download fails', async () => {
    const { dataDir, service } = createService({
      resourcesPath: '',
      resourceManager: createResourceManagerDouble({
        downloadRegistryAssetToDirectory: vi.fn(async () => {
          throw new Error('SHA256 verification failed for ecc')
        }),
      }),
    })
    markLegacyInstall(dataDir)
    const events: CliInstallerProgressEvent[] = []

    await expect(
      service.ensureBundle({
        onProgress: (event: CliInstallerProgressEvent) => events.push(event),
      }),
    ).rejects.toThrow(/SHA256 verification failed/)

    expect(lstatSync(join(dataDir, 'current')).isSymbolicLink()).toBe(true)
    const status = await service.status()
    expect(status.status).toBe('failed')
    expect(events.at(-1)?.error).toContain('SHA256 verification failed')
    expect(events.at(-1)).toMatchObject({ phase: 'error' })
  })

  it('keeps a failed first install inactive and can retry', async () => {
    let healthy = false
    const { dataDir, binDir, service } = createService({
      spawnResult: () =>
        healthy
          ? compatibleRuntime()
          : { code: 1, output: 'error while loading shared libraries' },
    })
    await expect(service.ensureBundle({ installShim: true })).rejects.toThrow(
      /shared libraries/,
    )
    expect(existsSync(join(dataDir, 'current'))).toBe(false)
    expect(existsSync(join(binDir, 'ecos-ecc'))).toBe(false)
    healthy = true
    await service.ensureBundle({ installShim: true })
    expect((await service.status()).status).toBe('ready')
  })

  it('rejects the older CLI API even when the version command succeeds', async () => {
    const { service, dataDir } = createService({
      spawnResult: {
        code: 0,
        output: JSON.stringify({
          schema_version: 1,
          runtime: 'ECC CLI',
          ecc: '0.1.0a12',
        }),
      },
    })
    await expect(service.ensureBundle()).rejects.toThrow(/CLI contract 1/)
    expect(existsSync(join(dataDir, 'current'))).toBe(false)
  })

  it('rechecks a successful legacy receipt that only verified --version', async () => {
    let output = compatibleRuntime()
    const { service, spawn } = createService({ spawnResult: () => output })
    const dir = await service.ensureBundle({ installShim: true })
    const path = join(dir, 'install.json')
    const receipt = JSON.parse(readFileSync(path, 'utf8'))
    delete receipt.cliContract
    writeFileSync(path, JSON.stringify(receipt))
    output = { code: 0, output: '{"schema_version":1}' }
    expect((await service.status()).status).toBe('self-check-failed')
    expect((await service.status()).status).toBe('self-check-failed')
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('keeps the active runtime and shim when an upgrade fails its self-check', async () => {
    const root = createTempDir('ecos-upgrade-')
    const bundle = createFakeEccBundle(root)
    let healthy = true
    const { service, dataDir, binDir } = createService({
      resourcesPath: bundle.resourcesPath,
      spawnResult: () =>
        healthy ? compatibleRuntime() : { code: 1, output: 'broken candidate' },
    })
    const original = await service.ensureBundle({ installShim: true })
    const shim = readFileSync(join(binDir, 'ecos-ecc'), 'utf8')
    writeFileSync(bundle.eccPath, '#!/bin/sh\nexit 1\n')
    healthy = false
    await expect(service.ensureBundle({ installShim: true })).rejects.toThrow(
      /broken candidate/,
    )
    expect(realpathSync(join(dataDir, 'current'))).toBe(realpathSync(original))
    expect(readFileSync(join(binDir, 'ecos-ecc'), 'utf8')).toBe(shim)
    expect(await service.status()).toMatchObject({
      status: 'ready',
      warning: expect.stringContaining('broken candidate'),
    })
  })

  it('reinstalls on version drift and keeps the previous version directory', async () => {
    const root = createTempDir('ecos-cli-installer-drift-')
    const bundle = createFakeEccBundle(root)
    const first = createService({
      resourcesPath: bundle.resourcesPath,
      expectedVersion: '1.0.0',
    })
    const oldVersionDir = await first.service.ensureBundle()

    const next = new CliInstallerService({
      resourceManager: first.resourceManager,
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(root, 'user-data'),
      dataDir: first.dataDir,
      binDir: first.binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime('2.0'))),
      expectedVersion: '2.0.0',
    })
    await next.checkSyncOnStartup()

    const activeDir = join(first.dataDir, currentVersionDirName(first.dataDir))
    expect(basename(activeDir)).toBe(`2.0.0-${bundle.sha256.slice(0, 8)}`)
    expect(activeDir).not.toBe(oldVersionDir)
    expect(existsSync(oldVersionDir)).toBe(true)
    const record = JSON.parse(readFileSync(join(activeDir, 'install.json'), 'utf8'))
    expect(record.version).toBe('2.0.0')
  })

  it('cleans stale staging directories on startup', async () => {
    const root = createTempDir('ecos-cli-installer-cleanup-')
    const bundle = createFakeEccBundle(root)
    const { dataDir, service } = createService({
      resourcesPath: bundle.resourcesPath,
    })
    mkdirSync(join(dataDir, '.tmp-999'), { recursive: true })
    writeFileSync(join(dataDir, '.tmp-999', 'junk'), 'x')

    await service.checkSyncOnStartup()

    expect(existsSync(join(dataDir, '.tmp-999'))).toBe(false)
    expect(existsSync(join(dataDir, 'current'))).toBe(false)
  })

  it('reports the manual shim content when the shim path is not writable', async () => {
    const root = createTempDir('ecos-cli-installer-ro-')
    const bundle = createFakeEccBundle(root)
    const blocker = join(root, 'not-a-dir')
    writeFileSync(blocker, 'file occupying the bin path')
    const dataDir = join(root, 'ecc-runtime')
    const binDir = join(blocker, 'bin')
    const service = new CliInstallerService({
      resourceManager: createResourceManagerDouble(),
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(root, 'user-data'),
      dataDir,
      binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime())),
    })

    await expect(service.installShim()).rejects.toThrow(
      /Unable to write [\s\S]*manually with:/,
    )
    // The bundle itself still installs and current points at a complete install,
    // but a missing shim means the host command is NOT ready.
    await service.ensureBundle()
    const versionDir = join(dataDir, currentVersionDirName(dataDir))
    expect(existsSync(join(versionDir, 'install.json'))).toBe(true)
    const status = await service.status()
    expect(status.status).toBe('failed')
    expect(status.error).toContain('shim is missing or stale')
    expect(status.shimPath).toBeNull()
  })

  it('installs a repository-wrapper shim in development mode and disables installs', async () => {
    const root = createTempDir('ecos-cli-installer-dev-')
    const appPath = join(root, 'ecos', 'gui', 'apps', 'desktop-electron')
    mkdirSync(join(root, 'ecc'), { recursive: true })
    mkdirSync(appPath, { recursive: true })
    mkdirSync(join(root, 'ecos', 'scripts'), { recursive: true })
    const userDataPath = join(root, 'user-data')
    mkdirSync(userDataPath, { recursive: true })
    writeFileSync(join(root, 'ecc', 'pyproject.toml'), '[project]\n')
    writeFileSync(
      join(root, 'ecos', 'scripts', 'ecc-wrapper.sh'),
      '#!/usr/bin/env bash\n',
    )

    const dataDir = join(root, 'ecc-runtime')
    const binDir = join(root, 'bin')
    const resourceManager = createResourceManagerDouble()
    const service = new CliInstallerService({
      resourceManager,
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: false,
      appPath,
      userDataPath,
      dataDir,
      binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime())),
    })

    await service.installShim()

    const shim = readFileSync(join(binDir, 'ecos-ecc'), 'utf8')
    expect(shim).toContain(`. '${join(dataDir, 'env')}'; set +a`)
    expect(shim).toContain(`exec '${join(userDataPath, 'runtime-bin', 'ecc')}' "$@"`)
    expect(existsSync(join(dataDir, 'env'))).toBe(true)

    await expect(service.ensureBundle()).rejects.toThrow(/Development mode/)
    await expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()
    await service.checkSyncOnStartup()
    await expect(resourceManager.resolveRegistryToolAsset).not.toHaveBeenCalled()

    const status = await service.status()
    expect(status.status).toBe('dev-wrapper')
    expect(status.shimPath).toBe(join(binDir, 'ecos-ecc'))
  })

  it('re-acquires from the embedded bundle when a fat package replaces a slim install', async () => {
    const root = createTempDir('ecos-cli-installer-transition-')
    const bundle = createFakeEccBundle(root)
    // First: a slim package installs from the registry.
    const slim = createService({ resourcesPath: '' })
    markLegacyInstall(slim.dataDir)
    await slim.service.ensureBundle()
    expect(currentVersionDirName(slim.dataDir)).toBe(`1.0.0-${'d'.repeat(8)}`)

    // Then: the running package embeds a different bundle.
    const fat = new CliInstallerService({
      resourceManager: slim.resourceManager,
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(root, 'user-data'),
      dataDir: slim.dataDir,
      binDir: slim.binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime())),
      expectedVersion: STUB_VERSION,
    })
    await fat.checkSyncOnStartup()

    expect(currentVersionDirName(slim.dataDir)).toBe(`1.0.0-${bundle.sha256.slice(0, 8)}`)
    const record = JSON.parse(
      readFileSync(
        join(slim.dataDir, currentVersionDirName(slim.dataDir), 'install.json'),
        'utf8',
      ),
    )
    expect(record.source).toBe('bundled')
  })

  it('replaces a same-identity install whose recorded self-check failed', async () => {
    const root = createTempDir('ecos-cli-installer-repair-')
    const bundle = createFakeEccBundle(root)
    const first = createService({
      resourcesPath: bundle.resourcesPath,
    })
    const brokenDir = await first.service.ensureBundle()
    // Older Studio releases activated bundles even when their self-check failed.
    const receipt = join(brokenDir, 'install.json')
    const legacy = JSON.parse(readFileSync(receipt, 'utf8'))
    legacy.selfCheck = { ok: false, detail: 'cannot open shared object file' }
    writeFileSync(receipt, JSON.stringify(legacy))
    expect(currentVersionDirName(first.dataDir)).toBe(basename(brokenDir))

    // A fresh reinstall with a passing self-check must repair the directory
    // (startup drift sync does not retry environmental self-check failures).
    const second = new CliInstallerService({
      resourceManager: first.resourceManager,
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(root, 'user-data'),
      dataDir: first.dataDir,
      binDir: first.binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime())),
      expectedVersion: STUB_VERSION,
    })
    await second.ensureBundle({ installShim: true })

    // The active directory is a fresh repaired copy (unique sibling name),
    // and the broken one was removed only after 'current' moved off it.
    const activeDir = join(first.dataDir, currentVersionDirName(first.dataDir))
    expect(basename(activeDir)).toMatch(
      new RegExp(`^1\\.0\\.0-${bundle.sha256.slice(0, 8)}-[0-9a-f]{8}$`),
    )
    expect(existsSync(brokenDir)).toBe(false)
    const record = JSON.parse(readFileSync(join(activeDir, 'install.json'), 'utf8'))
    expect(record.selfCheck.ok).toBe(true)
    const status = await second.status()
    expect(status.status).toBe('ready')
  })

  it('refuses to replace a foreign dangling symlink at the shim path', async () => {
    const root = createTempDir('ecos-cli-installer-foreign-')
    const bundle = createFakeEccBundle(root)
    const { binDir, service } = createService({
      resourcesPath: bundle.resourcesPath,
    })
    // A dangling symlink is an existing entry even though existsSync is false.
    const foreign = join(binDir, 'ecos-ecc')
    mkdirSync(binDir, { recursive: true })
    symlinkSync(join(binDir, 'does-not-exist'), foreign)

    await expect(service.installShim()).rejects.toThrow(
      /Refusing to overwrite .*was not generated by ECOS Studio/,
    )
  })

  it('still honors a requested shim install when deduplicating concurrent installs', async () => {
    createTempDir('ecos-cli-installer-concurrent-')
    let releaseDownload: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      releaseDownload = resolve
    })
    const resourceManagerWithGate = createResourceManagerDouble({
      downloadRegistryAssetToDirectory: vi.fn(
        async (request: { destinationDir: string }) => {
          await gate
          mkdirSync(join(request.destinationDir, '_internal'), { recursive: true })
          writeFileSync(join(request.destinationDir, 'ecc'), '#!/bin/sh\n')
          chmodSync(join(request.destinationDir, 'ecc'), 0o755)
          return { version: STUB_VERSION, sha256: 'd'.repeat(64), size: 1 }
        },
      ),
    })
    const fixture = createService({
      resourcesPath: '',
      resourceManager: resourceManagerWithGate,
      spawnResult: compatibleRuntime('1.0'),
    })
    const dataDir = fixture.dataDir

    // A plain (drift-style) install is in flight while a second caller asks
    // for the shim to be installed as part of its deduplicated request.
    markLegacyInstall(fixture.dataDir)
    const firstInstall = fixture.service.ensureBundle()
    const secondInstall = fixture.service.ensureBundle({ installShim: true })
    releaseDownload!()
    await Promise.all([firstInstall, secondInstall])

    expect(existsSync(join(fixture.binDir, 'ecos-ecc'))).toBe(true)
    expect(existsSync(join(dataDir, 'current', 'binaries', 'ecc'))).toBe(true)
  })

  it('blocks uninstall while a deduplicated shim install is in flight', async () => {
    createTempDir('ecos-cli-installer-uninstall-race-')
    let releaseDownload: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      releaseDownload = resolve
    })
    const resourceManagerWithGate = createResourceManagerDouble({
      downloadRegistryAssetToDirectory: vi.fn(
        async (request: { destinationDir: string }) => {
          await gate
          mkdirSync(join(request.destinationDir, '_internal'), { recursive: true })
          writeFileSync(join(request.destinationDir, 'ecc'), '#!/bin/sh\n')
          chmodSync(join(request.destinationDir, 'ecc'), 0o755)
          return { version: STUB_VERSION, sha256: 'd'.repeat(64), size: 1 }
        },
      ),
    })
    const fixture = createService({
      resourcesPath: '',
      resourceManager: resourceManagerWithGate,
      spawnResult: compatibleRuntime('1.0'),
    })
    markLegacyInstall(fixture.dataDir)
    const firstInstall = fixture.service.ensureBundle()
    const secondInstall = fixture.service.ensureBundle({ installShim: true })
    const uninstallAttempt = fixture.service.uninstall().catch((error: Error) => error)
    releaseDownload!()
    await Promise.all([firstInstall, secondInstall])
    const uninstallError = (await uninstallAttempt) as Error
    expect(uninstallError.message).toContain('An install is in progress')

    // The tracked install completes and leaves a usable CLI.
    expect(existsSync(join(fixture.binDir, 'ecos-ecc'))).toBe(true)
    const status = await fixture.service.status()
    expect(status.status).toBe('ready')
  })

  it('blocks bundle update and uninstall while an ECC run uses the runtime', async () => {
    const fixture = createService({ runtimeInUse: () => true })

    await expect(fixture.service.ensureBundle()).rejects.toThrow('runtime is in use')
    await expect(fixture.service.uninstall()).rejects.toThrow('runtime is in use')
  })

  it('records the shim failure remediation when the shim cannot be written', async () => {
    const root = createTempDir('ecos-cli-installer-foreign2-')
    const bundle = createFakeEccBundle(root)
    const blocker = join(root, 'not-a-dir')
    writeFileSync(blocker, 'file occupying the bin path')
    const dataDir = join(root, 'ecc-runtime')
    const binDir = join(blocker, 'bin')
    const service = new CliInstallerService({
      resourceManager: createResourceManagerDouble(),
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(root, 'user-data'),
      dataDir,
      binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime())),
      expectedVersion: STUB_VERSION,
    })

    await expect(service.ensureBundle({ installShim: true })).rejects.toThrow(
      /Unable to write/,
    )
    const status = await service.status()
    expect(status.status).toBe('failed')
    expect(status.error).toContain('Unable to write')
  })

  it('ignores a current symlink that escapes the bundle home', async () => {
    const root = createTempDir('ecos-cli-installer-escape-')
    const bundle = createFakeEccBundle(root)
    const {
      root: serviceRoot,
      dataDir,
      service,
    } = createService({
      resourcesPath: bundle.resourcesPath,
    })
    await service.ensureBundle()

    // Point current at a directory outside the bundle home via a two-hop
    // symlink chain (the bypass the physical containment check guards).
    const outside = join(serviceRoot, 'outside')
    mkdirSync(outside, { recursive: true })
    const insideLink = join(dataDir, 'inside-link')
    symlinkSync(outside, insideLink)
    // recursive: Node 23 (CI) refuses to rm a directory symlink without it,
    // and rm on a symlink still unlinks rather than touching the target.
    rmSync(join(dataDir, 'current'), { recursive: true, force: true })
    symlinkSync(insideLink, join(dataDir, 'current'))

    await service.regenerateEnvFile()
    expect(existsSync(join(outside, 'env'))).toBe(false)

    const status = await service.status()
    expect(status.status).toBe('failed')
    expect(status.error).toContain('incomplete')
  })

  it('reports an incomplete active install as failed instead of ready', async () => {
    const root = createTempDir('ecos-cli-installer-incomplete-')
    const bundle = createFakeEccBundle(root)
    const { service } = createService({
      resourcesPath: bundle.resourcesPath,
    })
    const versionDir = await service.ensureBundle()
    rmSync(join(versionDir, 'binaries', '_internal'), { recursive: true })

    const status = await service.status()
    expect(status.status).toBe('failed')
    expect(status.error).toContain('incomplete')
  })

  it('reports an external runtime as ready without contacting the registry', async () => {
    const root = createTempDir('ecos-cli-installer-external-')
    const externalBin = createExternalEccBinDir(root)
    const { service, resourceManager } = createService({
      externalBinDir: externalBin,
      spawnResult: compatibleRuntime('1.0.0'),
    })

    const status = await service.status()
    expect(status.status).toBe('ready')
    expect(status.source).toBe('external')
    expect(status.versionDir).toBe(externalBin)
    expect(status.installedVersion).toBe('1.0.0')
    expect(status.warning).toBeNull()
    expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()
    expect(resourceManager.resolveRegistryToolAsset).not.toHaveBeenCalled()
  })

  it('warns when the external runtime version drifts from the pinned version', async () => {
    const root = createTempDir('ecos-cli-installer-external-drift-')
    const externalBin = createExternalEccBinDir(root)
    const { service } = createService({
      externalBinDir: externalBin,
      expectedVersion: '1.0.0',
      spawnResult: compatibleRuntime('2.0.0'),
    })

    const status = await service.status()
    expect(status.status).toBe('ready')
    expect(status.installedVersion).toBe('2.0.0')
    expect(status.warning).toContain('2.0.0')
    expect(status.warning).toContain('1.0.0')
    expect(status.error).toBeNull()
  })

  it('does not flag equivalent PEP 440 and semver spellings as drift', async () => {
    const root = createTempDir('ecos-cli-installer-external-pep440-')
    const externalBin = createExternalEccBinDir(root)
    const { service } = createService({
      externalBinDir: externalBin,
      expectedVersion: '0.1.0-alpha.12',
      spawnResult: compatibleRuntime('0.1.0a12'),
    })

    const status = await service.status()
    expect(status.installedVersion).toBe('0.1.0a12')
    expect(status.warning).toBeNull()
  })

  it('reports an external runtime self-check failure', async () => {
    const root = createTempDir('ecos-cli-installer-external-broken-')
    const externalBin = createExternalEccBinDir(root)
    const { service } = createService({
      externalBinDir: externalBin,
      spawnResult: { code: 1, output: 'loader error' },
    })

    const status = await service.status()
    expect(status.status).toBe('self-check-failed')
    expect(status.source).toBe('external')
    expect(status.error).toContain('loader error')
  })

  it('configures an external runtime without acquisition and points the shim at it', async () => {
    const root = createTempDir('ecos-cli-installer-external-ensure-')
    const externalBin = createExternalEccBinDir(root)
    const { service, dataDir, binDir, resourceManager } = createService({
      externalBinDir: externalBin,
      spawnResult: compatibleRuntime('1.0.0'),
    })

    const versionDir = await service.ensureBundle({ installShim: true })
    expect(versionDir).toBe(externalBin)
    expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()

    const envContent = readFileSync(join(dataDir, 'env'), 'utf8')
    expect(envContent).toContain(externalBin)
    const shimContent = readFileSync(join(binDir, 'ecos-ecc'), 'utf8')
    expect(shimContent).toContain('# Generated by ECOS Studio')
    expect(shimContent).toContain(`exec '${join(externalBin, 'ecc')}' "$@"`)
    expect(shimContent).not.toContain('current')
    // Nothing was written into the external tree.
    expect(existsSync(join(externalBin, 'env'))).toBe(false)
  })

  it('uninstalls only the shim when an external runtime is active', async () => {
    const root = createTempDir('ecos-cli-installer-external-uninstall-')
    const bundle = createFakeEccBundle(root)
    // A managed install exists from before the override was configured.
    const managed = createService({ resourcesPath: bundle.resourcesPath })
    await managed.service.ensureBundle({ installShim: true })
    expect(existsSync(join(managed.dataDir, 'current'))).toBe(true)

    const externalBin = createExternalEccBinDir(managed.root)
    const externalService = new CliInstallerService({
      resourceManager: createResourceManagerDouble(),
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(managed.root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(managed.root, 'user-data'),
      dataDir: managed.dataDir,
      binDir: managed.binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime('1.0.0'))),
      expectedVersion: STUB_VERSION,
      externalBinDir: externalBin,
    })

    await externalService.uninstall()
    expect(existsSync(join(managed.binDir, 'ecos-ecc'))).toBe(false)
    // The managed bundle and the external tree both survive.
    expect(existsSync(join(managed.dataDir, 'current'))).toBe(true)
    expect(existsSync(join(externalBin, 'ecc'))).toBe(true)
  })

  it('skips startup drift maintenance when an external runtime is active', async () => {
    const root = createTempDir('ecos-cli-installer-external-startup-')
    const externalBin = createExternalEccBinDir(root)
    const { service, dataDir, resourceManager } = createService({
      externalBinDir: externalBin,
    })
    // A dangling managed link would normally trigger a repair reinstall.
    mkdirSync(dataDir, { recursive: true })
    symlinkSync('missing-target', join(dataDir, 'current'))

    await service.checkSyncOnStartup()
    expect(resourceManager.downloadRegistryAssetToDirectory).not.toHaveBeenCalled()
    expect(resourceManager.resolveRegistryToolAsset).not.toHaveBeenCalled()
    // lstat: the dangling link itself is still there, deliberately unrepaired.
    expect(lstatSync(join(dataDir, 'current')).isSymbolicLink()).toBe(true)
  })

  it('treats a managed shim as stale once an external override is active', async () => {
    const root = createTempDir('ecos-cli-installer-stale-shim-')
    const bundle = createFakeEccBundle(root)
    const managed = createService({ resourcesPath: bundle.resourcesPath })
    await managed.service.ensureBundle({ installShim: true })
    expect(existsSync(join(managed.binDir, 'ecos-ecc'))).toBe(true)

    const externalBin = createExternalEccBinDir(managed.root)
    const externalService = new CliInstallerService({
      resourceManager: createResourceManagerDouble(),
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: true,
      appPath: join(managed.root, 'app'),
      resourcesPath: bundle.resourcesPath,
      userDataPath: join(managed.root, 'user-data'),
      dataDir: managed.dataDir,
      binDir: managed.binDir,
      spawn: spawnLike(createSpawnDouble(compatibleRuntime('1.0.0'))),
      expectedVersion: STUB_VERSION,
      externalBinDir: externalBin,
    })

    // The shim on disk still execs the managed bundle; it must not count as
    // an installed external shim even though we generated it.
    const status = await externalService.status()
    expect(status.status).toBe('ready')
    expect(status.source).toBe('external')
    expect(status.shimPath).toBeNull()

    // And back in managed mode the reverse transition is stale too.
    const externalShim = await externalService.ensureBundle({ installShim: true })
    expect(externalShim).toBe(externalBin)
    const managedAgain = await managed.service.status()
    expect(managedAgain.status).toBe('failed')
    expect(managedAgain.error).toContain('shim is missing or stale')
  })

  it('surfaces the shim failure while the external runtime stays ready', async () => {
    const root = createTempDir('ecos-cli-installer-external-foreign-')
    const externalBin = createExternalEccBinDir(root)
    const { service, binDir } = createService({
      externalBinDir: externalBin,
      spawnResult: compatibleRuntime('1.0.0'),
    })
    mkdirSync(binDir, { recursive: true })
    writeFileSync(join(binDir, 'ecos-ecc'), '#!/bin/sh\n# foreign command\n')

    await expect(service.ensureBundle({ installShim: true })).rejects.toThrow(
      /Refusing to overwrite/,
    )
    const status = await service.status()
    expect(status.status).toBe('ready')
    expect(status.source).toBe('external')
    expect(status.shimPath).toBeNull()
    expect(status.error).toContain('Refusing to overwrite')
  })

  it('reports the external runtime instead of the dev wrapper in development mode', async () => {
    const root = createTempDir('ecos-cli-installer-external-dev-')
    const externalBin = createExternalEccBinDir(root)
    const service = new CliInstallerService({
      resourceManager: createResourceManagerDouble(),
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      isPackaged: false,
      appPath: join(root, 'app'),
      userDataPath: join(root, 'user-data'),
      dataDir: join(root, 'ecc-runtime'),
      binDir: join(root, 'bin'),
      spawn: spawnLike(createSpawnDouble(compatibleRuntime('1.0.0'))),
      expectedVersion: STUB_VERSION,
      externalBinDir: externalBin,
    })

    const status = await service.status()
    expect(status.status).toBe('ready')
    expect(status.source).toBe('external')
  })
})
