import { runtimeTreeDigest } from '../ecosup/treeDigest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createEccRuntimeEnv,
  resolveDataHome,
  resolveDurableEccExecutable,
  resolveEccRuntimeBinDir,
  resolveEccExecutable,
} from './runtimeEnv'

function createRepoFixture(): {
  appPath: string
  repoRoot: string
  userDataPath: string
} {
  const repoRoot = mkdtempSync(join(tmpdir(), 'ecos-studio-'))
  const appPath = join(repoRoot, 'ecos', 'gui', 'apps', 'desktop-electron')
  const userDataPath = join(repoRoot, 'user-data')

  mkdirSync(join(repoRoot, 'ecc'), { recursive: true })
  mkdirSync(appPath, { recursive: true })
  mkdirSync(userDataPath, { recursive: true })

  return { appPath, repoRoot, userDataPath }
}

describe('createEccRuntimeEnv', () => {
  it('prepends a repo ecc development shim when the submodule exists', () => {
    const fixture = createRepoFixture()
    mkdirSync(join(fixture.repoRoot, 'ecc'), { recursive: true })
    const pyprojectPath = join(fixture.repoRoot, 'ecc', 'pyproject.toml')
    writeFileSync(pyprojectPath, '[project]\nname = "ecc"\n')
    const wrapperPath = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperPath, { recursive: true })
    writeFileSync(join(wrapperPath, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        HOME: '/home/ecos',
        PATH: '/home/ecos/.local/ecos/ecc:/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    const runtimeBin = join(fixture.userDataPath, 'runtime-bin')
    const shimPath = join(runtimeBin, 'ecc')

    expect(env.PATH).toBe(`${runtimeBin}:/home/ecos/.local/ecos/ecc:/usr/bin`)
    expect(existsSync(shimPath)).toBe(true)
    const refresh = () =>
      createEccRuntimeEnv({
        ...fixture,
        cwd: fixture.appPath,
        env: {},
        isPackaged: false,
        platform: 'linux',
      })
    utimesSync(shimPath, 1, 1)
    refresh()
    expect(statSync(shimPath).mtimeMs).toBe(1000)
    chmodSync(shimPath, 0o644)
    const old = statSync(shimPath)
    refresh()
    expect(statSync(shimPath).mode & 0o777).toBe(0o755)
    expect(statSync(shimPath).ino).not.toBe(old.ino)
  })

  it('uses the repo ecc wrapper even when a venv exists', () => {
    const fixture = createRepoFixture()
    writeFileSync(
      join(fixture.repoRoot, 'ecc', 'pyproject.toml'),
      '[project]\nname = "ecc"\n',
    )
    const venvBin = join(fixture.repoRoot, 'ecc', '.venv', 'bin')
    mkdirSync(venvBin, { recursive: true })
    writeFileSync(join(venvBin, 'ecc'), '#!/usr/bin/env bash\n')
    const wrapperDir = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperDir, { recursive: true })
    writeFileSync(join(wrapperDir, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        PATH: '/home/ecos/.local/ecos/ecc:/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.PATH).toBe(
      `${join(fixture.userDataPath, 'runtime-bin')}:/home/ecos/.local/ecos/ecc:/usr/bin`,
    )
  })

  it('uses the staged Sizer runtime in development', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')
    const wrapperDir = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperDir, { recursive: true })
    writeFileSync(join(wrapperDir, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')
    const sizerRoot = join(fixture.appPath, 'resources', 'binaries', 'sizer')
    mkdirSync(join(sizerRoot, 'bin'), { recursive: true })
    mkdirSync(join(sizerRoot, 'src'), { recursive: true })
    writeFileSync(join(sizerRoot, 'bin', 'Sizer'), '#!/usr/bin/env bash\n')
    writeFileSync(join(sizerRoot, 'src', 'sizer_os.tcl'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: { PATH: '/usr/bin' },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBe(sizerRoot)
  })

  it('replaces an invalid inherited Sizer root with the installed runtime', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')
    const wrapperDir = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperDir, { recursive: true })
    writeFileSync(join(wrapperDir, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')
    const dataHome = join(fixture.repoRoot, 'data-home')
    const sizerRoot = join(dataHome, 'ecc', 'tools', 'ecc-sizer', '0.1.0-alpha')
    mkdirSync(join(sizerRoot, 'bin'), { recursive: true })
    mkdirSync(join(sizerRoot, 'src'), { recursive: true })
    writeFileSync(join(sizerRoot, 'bin', 'Sizer'), '#!/usr/bin/env bash\n')
    writeFileSync(join(sizerRoot, 'src', 'sizer_os.tcl'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_ECC_SIZER_ROOT: '/stale/checkout/ecc-sizer',
        PATH: '/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome,
    })

    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBe(sizerRoot)
  })

  it('drops an invalid inherited Sizer root when no runtime is installed', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')
    const wrapperDir = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperDir, { recursive: true })
    writeFileSync(join(wrapperDir, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_ECC_SIZER_ROOT: '/stale/checkout/ecc-sizer',
        PATH: '/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBeUndefined()
  })

  it('leaves Windows development env unchanged', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        PATH: 'C:\\Windows\\System32',
      },
      isPackaged: false,
      platform: 'win32',
      userDataPath: fixture.userDataPath,
    })

    const wrapperPath = join(fixture.userDataPath, 'runtime-bin', 'ecc.cmd')

    expect(env).toEqual({
      PATH: 'C:\\Windows\\System32',
    })
    expect(existsSync(wrapperPath)).toBe(false)
  })

  it('preserves the original Windows Path variable casing in development mode', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        Path: 'C:\\Windows\\System32',
      },
      isPackaged: false,
      platform: 'win32',
      userDataPath: fixture.userDataPath,
    })

    expect(env.Path).toBe('C:\\Windows\\System32')
    expect(env.PATH).toBeUndefined()
  })

  it('leaves env unchanged when no ecc submodule is found', () => {
    const root = mkdtempSync(join(tmpdir(), 'ecos-studio-missing-ecc-'))
    const appPath = join(root, 'ecos', 'gui', 'apps', 'desktop-electron')
    const userDataPath = join(root, 'user-data')
    mkdirSync(appPath, { recursive: true })
    mkdirSync(userDataPath, { recursive: true })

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

    expect(env).toEqual({ PATH: '/usr/bin' })
  })

  it('prepends packaged runtime binaries when packaged resources include ecc', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const packagedEcc = join(resourcesPath, 'binaries', 'ecc')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    writeFileSync(packagedEcc, '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      dataHome: join(fixture.repoRoot, 'data-home'),
      userDataPath: fixture.userDataPath,
    })

    expect(env.PATH).toBe(`${join(resourcesPath, 'binaries')}:/usr/bin`)
  })

  it('exposes the built development viewer without overriding an explicit viewer', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')
    const scripts = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(scripts, { recursive: true })
    const wrapper = join(scripts, 'chip-viewer-native-wrapper.sh')
    writeFileSync(wrapper, '')
    writeFileSync(join(scripts, 'ecc-wrapper.sh'), '')
    const target = join(fixture.repoRoot, 'custom target')
    const options = {
      ...fixture,
      cwd: fixture.appPath,
      isPackaged: false,
      platform: 'linux' as const,
      env: { CARGO_TARGET_DIR: target },
    }
    expect(createEccRuntimeEnv(options).ECOS_CHIP_VIEWER_BIN).toBeUndefined()
    mkdirSync(join(target, 'release'), { recursive: true })
    writeFileSync(join(target, 'release', 'chip-viewer-native'), '')
    expect(createEccRuntimeEnv(options).ECOS_CHIP_VIEWER_BIN).toBe(wrapper)
    expect(
      createEccRuntimeEnv({
        ...options,
        env: { ...options.env, ECOS_CHIP_VIEWER_BIN: '/external/viewer' },
      }).ECOS_CHIP_VIEWER_BIN,
    ).toBe('/external/viewer')
  })

  it('exposes the packaged chip viewer to the built-in terminal', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const binariesPath = join(resourcesPath, 'binaries')
    mkdirSync(binariesPath, { recursive: true })
    writeFileSync(join(binariesPath, 'chip-viewer-native'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.ECOS_CHIP_VIEWER_BIN).toBe(join(binariesPath, 'chip-viewer-native'))
  })

  it('adds packaged ECC libraries for geometry snapshot subprocesses on Linux', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const binariesPath = join(resourcesPath, 'binaries')
    mkdirSync(join(binariesPath, '_internal', 'ecc_tools_bin', 'lib'), {
      recursive: true,
    })
    writeFileSync(join(binariesPath, 'ecc'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        LD_LIBRARY_PATH: '/usr/local/lib',
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      dataHome: join(fixture.repoRoot, 'data-home'),
      userDataPath: fixture.userDataPath,
    })

    expect(env.LD_LIBRARY_PATH).toBe(
      `${join(binariesPath, '_internal', 'ecc_tools_bin', 'lib')}:/usr/local/lib`,
    )
  })

  it('uses the packaged Sizer runtime instead of an inherited host runtime', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const binariesPath = join(resourcesPath, 'binaries')
    const sizerRoot = join(binariesPath, 'sizer')
    mkdirSync(join(sizerRoot, 'bin'), { recursive: true })
    mkdirSync(join(sizerRoot, 'src'), { recursive: true })
    writeFileSync(join(binariesPath, 'ecc'), '#!/usr/bin/env bash\n')
    writeFileSync(join(sizerRoot, 'bin', 'Sizer'), '#!/usr/bin/env bash\n')
    writeFileSync(join(sizerRoot, 'src', 'sizer_os.tcl'), '')

    chmodSync(join(sizerRoot, 'bin/Sizer'), 0o755)
    const tree_sha256 = runtimeTreeDigest(sizerRoot)
    writeFileSync(
      sizerRoot + '.json',
      JSON.stringify({
        platform: 'linux-x86_64',
        tree_sha256,
        archive_sha256: 'a'.repeat(64),
      }),
    )
    const env = createEccRuntimeEnv({
      dataHome: fixture.repoRoot,
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_ECC_SIZER_ROOT: '/host/ecc-sizer',
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBe(
      join(fixture.repoRoot, 'ecos/trees', tree_sha256),
    )
  })

  it('adds packaged ECC libraries even when only chip viewer subprocesses are bundled', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const binariesPath = join(resourcesPath, 'binaries')
    mkdirSync(join(binariesPath, '_internal', 'ecc_tools_bin', 'lib'), {
      recursive: true,
    })

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      // Hermetic: the host must not contribute a real bundle home.
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(env.PATH).toBe('/usr/bin')
    expect(env.LD_LIBRARY_PATH).toBe(
      join(binariesPath, '_internal', 'ecc_tools_bin', 'lib'),
    )
  })

  it('does not inject bundled OSS CAD env when packaged resources include yosys', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const ossCadRoot = join(resourcesPath, 'resources', 'oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(join(ossCadRoot, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/usr/bin/env bash\n')
    writeFileSync(join(ossCadRoot, 'bin', 'yosys'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      dataHome: join(fixture.repoRoot, 'data-home'),
      userDataPath: fixture.userDataPath,
    })

    expect(env.PATH).toBe(`${join(resourcesPath, 'binaries')}:/usr/bin`)
    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBeUndefined()
  })

  it('removes inherited host OSS CAD vars in packaged mode', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const ossCadRoot = join(resourcesPath, 'resources', 'oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(join(ossCadRoot, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/usr/bin/env bash\n')
    writeFileSync(join(ossCadRoot, 'bin', 'yosys'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_ECC_SIZER_ROOT: '/host/ecc-sizer',
        CHIPCOMPILER_OSS_CAD_DIR: '/host/oss-cad-suite',
        ECOS_ELECTRON_OSS_CAD_DIR: '/host/electron-oss-cad-suite',
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
    expect(env.CHIPCOMPILER_ECC_SIZER_ROOT).toBeUndefined()
  })

  it('does not inject OSS CAD env when packaged yosys is missing', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const ossCadRoot = join(resourcesPath, 'resources', 'oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(ossCadRoot, { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/usr/bin/env bash\n')
    writeFileSync(join(ossCadRoot, 'placeholder.txt'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
  })

  it('leaves development env unchanged even when a source-tree OSS CAD fixture exists', () => {
    const fixture = createRepoFixture()
    const sourceOssCadRoot = join(
      fixture.appPath,
      'resources',
      'resources',
      'oss-cad-suite',
    )
    mkdirSync(join(sourceOssCadRoot, 'bin'), { recursive: true })
    writeFileSync(join(sourceOssCadRoot, 'bin', 'yosys'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        PATH: '/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env).toEqual({ PATH: '/usr/bin' })
  })

  it('ignores ECOS_ELECTRON_OSS_CAD_DIR as a packaged fallback', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const customOssCadRoot = join(fixture.repoRoot, 'custom-oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(join(customOssCadRoot, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/usr/bin/env bash\n')
    writeFileSync(join(customOssCadRoot, 'bin', 'yosys'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_OSS_CAD_DIR: customOssCadRoot,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
  })

  it('does not preserve ECOS_ELECTRON_OSS_CAD_DIR when it points at an unusable root', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const customOssCadRoot = join(fixture.repoRoot, 'custom-oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(customOssCadRoot, { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/usr/bin/env bash\n')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_OSS_CAD_DIR: customOssCadRoot,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
  })

  it('prepends Windows packaged runtime without injecting packaged OSS CAD', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const ossCadRoot = join(resourcesPath, 'resources', 'oss-cad-suite')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    mkdirSync(join(ossCadRoot, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc.cmd'), '@echo off\r\n')
    writeFileSync(join(ossCadRoot, 'bin', 'yosys.exe'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        Path: 'C:\\Windows\\System32',
      },
      isPackaged: true,
      platform: 'win32',
      userDataPath: fixture.userDataPath,
    })

    expect(env.Path).toBe(`${join(resourcesPath, 'binaries')};C:\\Windows\\System32`)
    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBeUndefined()
  })

  it('resolves the packaged ECC executable by absolute path', () => {
    const fixture = createRepoFixture()
    const resourcesPath = join(fixture.repoRoot, 'packaged-resources')
    const packagedEcc = join(resourcesPath, 'binaries', 'ecc')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    writeFileSync(packagedEcc, '#!/usr/bin/env bash\n')

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/home/ecos/.local/bin:/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(executable).toBe(packagedEcc)
  })

  it('does not create or resolve a development ECC executable on Windows', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')
    mkdirSync(join(fixture.repoRoot, 'ecos', 'scripts'), { recursive: true })
    writeFileSync(
      join(fixture.repoRoot, 'ecos', 'scripts', 'ecc-wrapper.sh'),
      '#!/usr/bin/env bash\n',
    )

    expect(
      resolveEccExecutable({
        appPath: fixture.appPath,
        cwd: fixture.appPath,
        env: { PATH: 'C:\\Windows\\System32' },
        isPackaged: false,
        platform: 'win32',
        userDataPath: fixture.userDataPath,
      }),
    ).toBeNull()
    expect(existsSync(join(fixture.userDataPath, 'runtime-bin', 'ecc.cmd'))).toBe(false)
  })

  it('resolves the development ECC shim by absolute path', () => {
    const fixture = createRepoFixture()
    writeFileSync(
      join(fixture.repoRoot, 'ecc', 'pyproject.toml'),
      '[project]\nname = "ecc"\n',
    )
    mkdirSync(join(fixture.repoRoot, 'ecos', 'scripts'), { recursive: true })
    writeFileSync(
      join(fixture.repoRoot, 'ecos', 'scripts', 'ecc-wrapper.sh'),
      '#!/usr/bin/env bash\n',
    )

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        PATH: '/home/ecos/.local/bin:/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(executable).toBe(join(fixture.userDataPath, 'runtime-bin', 'ecc'))
  })

  it('strips inherited OSS CAD vars in packaged mode without bundled ecc', () => {
    const fixture = createRepoFixture()
    writeFileSync(join(fixture.repoRoot, 'ecc', 'pyproject.toml'), '')

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_OSS_CAD_DIR: '/host/oss-cad-suite',
        ECOS_ELECTRON_OSS_CAD_DIR: '/host/electron-oss-cad-suite',
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      // Hermetic: the host must not contribute a real bundle home.
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(env).toEqual({ PATH: '/usr/bin' })
  })
})

describe('bundle home resolution', () => {
  function createBundleHome(userDataParent: string): {
    dataHome: string
    binariesDir: string
  } {
    const dataHome = join(userDataParent, 'data-home')
    const binariesDir = join(
      dataHome,
      'ecos-studio',
      'ecc-runtime',
      'current',
      'binaries',
    )
    mkdirSync(join(binariesDir, '_internal', 'ecc_tools_bin', 'lib'), {
      recursive: true,
    })
    writeFileSync(join(binariesDir, 'ecc'), '#!/usr/bin/env bash\n')
    return { dataHome, binariesDir }
  }

  it('falls back to the bundle home when packaged binaries are absent', () => {
    const fixture = createRepoFixture()
    const { dataHome, binariesDir } = createBundleHome(fixture.repoRoot)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: { PATH: '/usr/bin' },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome,
    })

    expect(executable).toBe(join(binariesDir, 'ecc'))
  })

  it.each(['packaged-resources', '.mount_ECOS'])(
    'keeps every runtime path together with resources in %s',
    (mount) => {
      const fixture = createRepoFixture()
      const { dataHome, binariesDir } = createBundleHome(fixture.repoRoot)
      const resourcesPath = join(fixture.repoRoot, mount)
      const packagedEcc = join(resourcesPath, 'binaries', 'ecc')
      const bin = join(resourcesPath, 'binaries')
      const lib = join(bin, '_internal', 'ecc_tools_bin', 'lib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(packagedEcc, '#!/usr/bin/env bash\n')

      const options = {
        appPath: fixture.appPath,
        cwd: fixture.appPath,
        env: { ECOS_ELECTRON_RESOURCES_PATH: resourcesPath, PATH: '/usr/bin' },
        isPackaged: true,
        platform: 'linux' as const,
        userDataPath: fixture.userDataPath,
        dataHome,
      }
      const selected = mount.startsWith('.mount_') ? binariesDir : bin
      expect(resolveEccRuntimeBinDir(options)).toBe(selected)
      expect(resolveDurableEccExecutable(options)).toBe(join(selected, 'ecc'))
      expect(createEccRuntimeEnv(options)).toMatchObject({
        PATH: selected + ':/usr/bin',
        LD_LIBRARY_PATH: join(selected, '_internal', 'ecc_tools_bin', 'lib'),
      })
      expect(resolveEccExecutable(options)).toBe(join(selected, 'ecc'))
    },
  )

  it('returns null when neither packaged nor bundle-home binaries exist', () => {
    const fixture = createRepoFixture()

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: { PATH: '/usr/bin' },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(executable).toBeNull()
  })

  it('prepends the bundle home to PATH and LD_LIBRARY_PATH', () => {
    const fixture = createRepoFixture()
    const { dataHome, binariesDir } = createBundleHome(fixture.repoRoot)

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        CHIPCOMPILER_OSS_CAD_DIR: '/host/oss-cad-suite',
        LD_LIBRARY_PATH: '/existing/libs',
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome,
    })

    expect(env.PATH).toBe(`${binariesDir}:/usr/bin`)
    expect(env.LD_LIBRARY_PATH).toBe(
      `${join(binariesDir, '_internal', 'ecc_tools_bin', 'lib')}:/existing/libs`,
    )
    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBeUndefined()
  })
})

describe('bundle home symlink containment', () => {
  it('ignores a current symlink that resolves outside the bundle home', () => {
    const fixture = createRepoFixture()
    const dataHome = join(fixture.repoRoot, 'data-home')
    const homeRoot = join(dataHome, 'ecos-studio', 'ecc-runtime')
    const current = join(homeRoot, 'current')
    mkdirSync(current, { recursive: true })
    // current -> inside-link -> outside
    const insideLink = join(homeRoot, 'inside-link')
    const outside = join(fixture.repoRoot, 'outside')
    mkdirSync(join(outside, 'binaries'), { recursive: true })
    writeFileSync(join(outside, 'binaries', 'ecc'), '#!/bin/sh\n')
    symlinkSync(outside, insideLink)
    rmSync(current, { recursive: true })
    symlinkSync(insideLink, current)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: { PATH: '/usr/bin' },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome,
    })

    expect(executable).toBeNull()
  })
})

describe('external ECC override', () => {
  function createExternalEccDir(parent: string): string {
    const binDir = join(parent, 'external-ecc')
    mkdirSync(join(binDir, '_internal', 'ecc_tools_bin', 'lib'), { recursive: true })
    const executablePath = join(binDir, 'ecc')
    writeFileSync(executablePath, '#!/bin/sh\necho external-ecc\n')
    chmodSync(executablePath, 0o755)
    return binDir
  }

  function createPackagedEcc(repoRoot: string): string {
    const resourcesPath = join(repoRoot, 'packaged-resources')
    mkdirSync(join(resourcesPath, 'binaries'), { recursive: true })
    writeFileSync(join(resourcesPath, 'binaries', 'ecc'), '#!/bin/sh\n')
    return resourcesPath
  }

  it('prefers the ECOS_ECC_BIN_DIR override over packaged binaries', () => {
    const fixture = createRepoFixture()
    const externalBin = createExternalEccDir(fixture.repoRoot)
    const resourcesPath = createPackagedEcc(fixture.repoRoot)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: externalBin,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(executable).toBe(join(externalBin, 'ecc'))
  })

  it('prefers the explicit option over the environment variable', () => {
    const fixture = createRepoFixture()
    const externalBin = createExternalEccDir(fixture.repoRoot)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: { ECOS_ECC_BIN_DIR: '/nonexistent', PATH: '/usr/bin' },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
      externalEccBinDir: externalBin,
    })

    expect(executable).toBe(join(externalBin, 'ecc'))
  })

  it('disables the override entirely when the explicit option is set but invalid', () => {
    const fixture = createRepoFixture()
    const externalBin = createExternalEccDir(fixture.repoRoot)
    const resourcesPath = createPackagedEcc(fixture.repoRoot)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: externalBin,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
      externalEccBinDir: join(fixture.repoRoot, 'missing-ecc'),
    })

    // No env fallback: an invalid explicit value means no override at all.
    expect(executable).toBe(join(resourcesPath, 'binaries', 'ecc'))
  })

  it('ignores a relative override path', () => {
    const fixture = createRepoFixture()
    const resourcesPath = createPackagedEcc(fixture.repoRoot)

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: 'relative/external-ecc',
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(executable).toBe(join(resourcesPath, 'binaries', 'ecc'))
  })

  it('ignores an override without an executable ecc', () => {
    const fixture = createRepoFixture()
    const resourcesPath = createPackagedEcc(fixture.repoRoot)
    const emptyExternal = join(fixture.repoRoot, 'external-without-ecc')
    mkdirSync(emptyExternal, { recursive: true })

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: emptyExternal,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(executable).toBe(join(resourcesPath, 'binaries', 'ecc'))
  })

  it('ignores an override whose ecc entry is a directory', () => {
    const fixture = createRepoFixture()
    const resourcesPath = createPackagedEcc(fixture.repoRoot)
    // A searchable directory passes accessSync(X_OK) on POSIX but cannot be
    // spawned, so it must not count as an executable override.
    const externalBin = join(fixture.repoRoot, 'external-ecc')
    mkdirSync(join(externalBin, 'ecc'), { recursive: true })

    const executable = resolveEccExecutable({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: externalBin,
        ECOS_ELECTRON_RESOURCES_PATH: resourcesPath,
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(executable).toBe(join(resourcesPath, 'binaries', 'ecc'))
  })

  it('applies the override in development mode', () => {
    const fixture = createRepoFixture()
    writeFileSync(
      join(fixture.repoRoot, 'ecc', 'pyproject.toml'),
      '[project]\nname = "ecc"\n',
    )
    const wrapperDir = join(fixture.repoRoot, 'ecos', 'scripts')
    mkdirSync(wrapperDir, { recursive: true })
    writeFileSync(join(wrapperDir, 'ecc-wrapper.sh'), '#!/usr/bin/env bash\n')
    const externalBin = createExternalEccDir(fixture.repoRoot)

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: externalBin,
        LD_LIBRARY_PATH: '/existing/libs',
        PATH: '/usr/bin',
      },
      isPackaged: false,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
    })

    expect(env.PATH).toBe(`${externalBin}:/usr/bin`)
    // The external bundle's native libraries resolve in development mode too.
    expect(env.LD_LIBRARY_PATH).toBe(
      `${join(externalBin, '_internal', 'ecc_tools_bin', 'lib')}:/existing/libs`,
    )
    // The development runtime-bin shim is not materialized.
    expect(existsSync(join(fixture.userDataPath, 'runtime-bin', 'ecc'))).toBe(false)
  })

  it('derives PATH and LD_LIBRARY_PATH from the external bin directory', () => {
    const fixture = createRepoFixture()
    const externalBin = createExternalEccDir(fixture.repoRoot)

    const env = createEccRuntimeEnv({
      appPath: fixture.appPath,
      cwd: fixture.appPath,
      env: {
        ECOS_ECC_BIN_DIR: externalBin,
        LD_LIBRARY_PATH: '/existing/libs',
        PATH: '/usr/bin',
      },
      isPackaged: true,
      platform: 'linux',
      userDataPath: fixture.userDataPath,
      dataHome: join(fixture.repoRoot, 'empty-data-home'),
    })

    expect(env.PATH).toBe(`${externalBin}:/usr/bin`)
    expect(env.LD_LIBRARY_PATH).toBe(
      `${join(externalBin, '_internal', 'ecc_tools_bin', 'lib')}:/existing/libs`,
    )
  })
})

describe('resolveDataHome', () => {
  it('treats an empty XDG_DATA_HOME as unset', () => {
    expect(
      resolveDataHome({
        appPath: '/app',
        cwd: '/app',
        env: { XDG_DATA_HOME: '' },
        isPackaged: true,
        platform: 'linux',
        userDataPath: '/user-data',
      }),
    ).toBe(join(homedir(), '.local', 'share'))
  })

  it('prefers the explicit dataHome option', () => {
    expect(
      resolveDataHome({
        appPath: '/app',
        cwd: '/app',
        env: { XDG_DATA_HOME: '/env-data' },
        isPackaged: true,
        platform: 'linux',
        userDataPath: '/user-data',
        dataHome: '/option-data',
      }),
    ).toBe('/option-data')
  })
})
