import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { buildEnvFileContent, buildShimScript } from '../cliInstallerArtifacts'
import { createEccRuntimeEnv } from '../eccCli/runtimeEnv'
import { runtimeTreeDigest } from './treeDigest'
import { materializePlaceOpt } from './placeoptSeed'

it.each(['downloaded', 'external'])(
  'persists an offline PlaceOpt after AppImage unmount with empty PATH (%s ECC)',
  async (kind) => {
    const dir = mkdtempSync(join(tmpdir(), 'ecos 中文 '))
    try {
      const mount = join(dir, '.mount_Studio')
      const seed = join(mount, 'binaries/ecc-placeopt')
      const data = join(dir, 'ecos-studio/ecc-runtime')
      const bin = join(data, 'version/binaries')
      for (const path of [
        join(seed, 'bin'),
        join(seed, 'share/ecc-placeopt'),
        bin,
        join(bin, '_internal/ecc_tools_bin/lib'),
      ])
        mkdirSync(path, { recursive: true })
      symlinkSync('version', join(data, 'current'))
      writeFileSync(join(seed, 'share/ecc-placeopt/build-manifest.json'), 'test')
      writeFileSync(join(seed, 'bin/ecc-placeopt'), '#!/bin/sh\necho ready\n', {
        mode: 0o755,
      })
      writeFileSync(
        join(bin, 'ecc'),
        '#!/bin/sh\nexec "$CHIPCOMPILER_ECC_PLACEOPT_ROOT/bin/ecc-placeopt"\n',
        { mode: 0o755 },
      )
      const tree_sha256 = runtimeTreeDigest(seed)
      const meta = {
        platform: 'linux-x86_64',
        tree_sha256,
        archive_sha256: 'e'.repeat(64),
      }
      writeFileSync(seed + '.json', JSON.stringify(meta))
      const env = createEccRuntimeEnv({
        appPath: mount,
        userDataPath: dir,
        isPackaged: true,
        cwd: dir,
        platform: 'linux',
        dataHome: dir,
        env: {
          ECOS_ELECTRON_RESOURCES_PATH: mount,
          ECOS_ECC_BIN_DIR: kind === 'external' ? bin : undefined,
        },
      })
      const root = join(dir, 'ecos/trees', tree_sha256)
      expect(env.LD_LIBRARY_PATH).toBe(join(bin, '_internal/ecc_tools_bin/lib'))
      expect(env.CHIPCOMPILER_ECC_PLACEOPT_ROOT).toBe(root)
      expect(
        JSON.parse(readFileSync(join(root, '.ecos-complete.json'), 'utf8')),
      ).toMatchObject({
        tree_sha256,
        component_id: 'ecc-placeopt',
        source_url: 'studio://binaries/ecc-placeopt',
        ownership: 'managed',
      })
      const vars = {
        ECC_PDK_ROOT: '/pdk',
        CHIPCOMPILER_ICS55_PDK_ROOT: '/pdk',
        ECOS_PROFILE: 'studio-test',
        ECOS_SNAPSHOT_DIGEST: 'f'.repeat(64),
      }
      const content = buildEnvFileContent({
        platform: 'linux',
        eccBinDir: bin,
        runtimeEnv: { ...env, ...vars, ECOS_SLANG: mount + '/slang' },
        toolPathValue: mount + ':/tools',
      })
      for (const key of Object.keys(vars)) expect(content).toContain(key + '=')
      const external = kind === 'external'
      writeFileSync(join(external ? data : join(data, 'version'), 'env'), content)
      const wrapper = buildShimScript({
        isPackaged: true,
        dataDir: data,
        devWrapper: '',
        externalBinDir: external ? bin : null,
      })
      expect(wrapper + content).not.toContain('.mount_')
      const shim = join(dir, 'ecos-ecc')
      writeFileSync(shim, wrapper, { mode: 0o755 })
      writeFileSync(join(seed, 'share/ecc-placeopt/build-manifest.json'), 'changed')
      expect(() => materializePlaceOpt(seed, join(dir, 'other'))).toThrow('mismatch')
      rmSync(mount, { recursive: true })
      expect(
        (await promisify(execFile)(shim, [], { env: { PATH: '' }, encoding: 'utf8' }))
          .stdout,
      ).toBe('ready\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
