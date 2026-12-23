import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  EXPECTED_ECC_BUNDLE_VERSION as version,
  EXPECTED_ECC_COMMIT as commit,
} from '@ecos-studio/shared'
import { resolveCliPassthrough } from './cliPassthrough'

const roots: string[] = []
afterEach(() =>
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })),
)

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'studio-cli-'))
  roots.push(root)
  const resources = join(root, 'resources')
  const engine = join(resources, 'binaries/ecosup')
  const options = {
    env: {
      ECOS_HOME: root,
      HOME: root,
      ECOS_ELECTRON_RESOURCES_PATH: resources,
      PATH: '/usr/bin',
    },
    platform: 'linux' as const,
    appPath: root,
    cwd: root,
    isPackaged: true,
    userDataPath: root,
  }
  const manager = { createRuntimeEnv: vi.fn().mockResolvedValue({ LEGACY: 'yes' }) }
  const warn = vi.fn()
  const pointer = join(root, 'state/active/studio.json')
  mkdirSync(join(root, 'state/active'), { recursive: true })
  mkdirSync(join(resources, 'binaries'), { recursive: true })
  return { options, manager, warn, root, pointer, engine }
}

it('uses offline Studio status and verified tools for CLI invocations', async () => {
  const { options, manager, warn, root, pointer, engine } = fixture()
  const digest = 'a'.repeat(64)
  const trees = { ecc: 'b'.repeat(64), 'riscv-toolchain': 'c'.repeat(64) }
  const profile = { profile: 'studio-' + version, snapshot_digest: digest }
  writeFileSync(pointer, JSON.stringify({ ...profile, trees }))
  const complete = { protocol_version: 1, event: 'complete', ok: true }
  const status = {
    ...complete,
    ...profile,
    env: { RISCV_PREFIX: 'unsafe-', RISCV: '/unsafe' },
  }
  writeFileSync(
    engine,
    `#!/bin/sh
case "$*" in
  "--json --offline pdk status --profile studio") echo '${JSON.stringify(status)}';;
  "--json --offline verify-manifest "*) echo '${JSON.stringify({ ...complete, digest })}';;
  *) exit 1;;
esac`,
    { mode: 0o755 },
  )
  mkdirSync(join(root, 'data/snapshots'), { recursive: true })
  const components = Object.fromEntries(
    Object.entries(trees).map(([id, tree_sha256]) => {
      const dir = join(root, 'data/trees', tree_sha256)
      mkdirSync(join(dir, 'bin'), { recursive: true })
      writeFileSync(
        join(dir, '.ecos-complete.json'),
        JSON.stringify({ schema_version: 1, ownership: 'managed', tree_sha256 }),
      )
      writeFileSync(
        join(dir, 'bin', id === 'ecc' ? 'ecc' : 'riscv64-elf-gcc'),
        id === 'ecc' ? customEcc.replace('custom-9t', commit) : '#!/bin/sh\n',
        { mode: 0o755 },
      )
      return [id, { tree_sha256, commit }]
    }),
  )
  const compatibility = {
    ecc_version: version,
    ecc_commit: commit,
    cli_protocol_version: 2,
    workspace_schema_version: 3,
    pdk_schema: 'ics55-v2',
    pdk_supported_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
  }
  writeFileSync(
    join(root, 'data/snapshots', digest + '.json'),
    JSON.stringify({ kind: 'snapshot', payload: { components, compatibility } }),
  )
  const runtime = await resolveCliPassthrough(options, manager, warn)
  const executable = join(root, 'data/trees', trees.ecc, 'bin/ecc')
  expect(runtime).toMatchObject({
    executable,
    env: {
      ECOS_ECC_BIN: executable,
      ECOS_PROFILE: profile.profile,
      RISCV_PREFIX: 'riscv64-elf-',
      RISCV: join(root, 'data/trees', trees['riscv-toolchain']),
    },
  })
  expect(warn).not.toHaveBeenCalled()
  expect(manager.createRuntimeEnv).not.toHaveBeenCalled()
  writeFileSync(executable, '#!/bin/sh\necho "{}"\n')
  const changed = await resolveCliPassthrough(options, manager, warn)
  expect(changed.executable).toBeNull()
  expect(warn).toHaveBeenCalledOnce()
})

const customEcc = `#!/bin/sh
[ "$*" = "version --json" ] || exit 1
echo '${JSON.stringify({
  schema_version: 2,
  version,
  commit: 'custom-9t',
  cli_protocol_version: 2,
  workspace_schema_version: 3,
  pdk_schema: 'ics55-v2',
  supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
})}'
`

it('rejects incompatible external and managed CLI fallbacks without ecosup', async () => {
  const { options, manager, warn, root } = fixture()
  const legacy = `#!/bin/sh\necho '{"version":"${version}"}'\n`
  writeFileSync(join(root, 'ecc'), legacy, { mode: 0o755 })
  await expect(
    resolveCliPassthrough({ ...options, externalEccBinDir: root }, manager, warn),
  ).rejects.toThrow(/ICS55 9T/)
  const packaged = join(root, 'resources/binaries/ecc')
  writeFileSync(packaged, legacy, { mode: 0o755 })
  await expect(resolveCliPassthrough(options, manager, warn)).rejects.toThrow(/ICS55 9T/)
  writeFileSync(packaged, customEcc)
  await expect(resolveCliPassthrough(options, manager, warn)).rejects.toThrow(/commit/)
  writeFileSync(packaged, customEcc.replace('custom-9t', commit))
  await expect(resolveCliPassthrough(options, manager, warn)).resolves.toMatchObject({
    executable: packaged,
  })
})

it('keeps resolution without a profile, for broken engines and for compatible explicit overrides', async () => {
  const { options, manager, warn, root, pointer, engine } = fixture()
  writeFileSync(engine, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  expect((await resolveCliPassthrough(options, manager, warn)).env).toEqual({
    LEGACY: 'yes',
  })
  expect(warn).not.toHaveBeenCalled()
  writeFileSync(pointer, '{}')
  expect((await resolveCliPassthrough(options, manager, warn)).env).toEqual({
    LEGACY: 'yes',
  })
  expect(warn).toHaveBeenCalledOnce()
  writeFileSync(join(root, 'ecc'), customEcc, { mode: 0o755 })
  expect(
    await resolveCliPassthrough({ ...options, externalEccBinDir: root }, manager, warn),
  ).toEqual({ executable: join(root, 'ecc'), env: { LEGACY: 'yes' } })
  expect(warn).toHaveBeenCalledOnce()
})
