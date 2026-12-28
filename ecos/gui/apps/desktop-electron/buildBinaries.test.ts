import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const roots: string[] = []
afterEach(() =>
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })),
)

function fixture(wrapper: string) {
  const root = mkdtempSync(join(tmpdir(), 'ecos-placeopt-stage-'))
  roots.push(root)
  const script = join(root, '.github/scripts/build-binaries.sh')
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(
    new URL('../../../../.github/scripts/build-binaries.sh', import.meta.url),
    script,
  )
  const digestModule = 'electron/services/ecosup/treeDigest.ts'
  const digestTarget = join(root, 'ecos/gui/apps/desktop-electron', digestModule)
  mkdirSync(dirname(digestTarget), { recursive: true })
  copyFileSync(new URL('./' + digestModule, import.meta.url), digestTarget)
  const source = join(root, 'source')
  for (const name of ['bin/ecc-placeopt', 'share/ecc-placeopt/build-manifest.json']) {
    const path = join(source, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, name === 'bin/ecc-placeopt' ? wrapper : 'fixture', {
      mode: 0o755,
    })
  }
  const target = join(
    root,
    'ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt',
  )
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, 'previous-runtime'), 'preserve on failure')
  writeFileSync(join(target, '../ecc'), 'unrelated binary')
  const run = () =>
    spawnSync('bash', [script, '--placeopt-only'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CHIPCOMPILER_ECC_PLACEOPT_ROOT: source,
        LD_LIBRARY_PATH: '/unrelated',
        LD_PRELOAD: '',
      },
    })
  return { run, source, target }
}

it('stages only PlaceOpt after a clean-environment startup probe', () => {
  const { run, source, target } = fixture(`#!/usr/bin/env bash
set -euo pipefail
[[ ! -v LD_LIBRARY_PATH && ! -v LD_PRELOAD ]]
[[ "$*" == '--version' ]]
`)
  const result = run()
  expect({ status: result.status, stderr: result.stderr }).toEqual({
    status: 0,
    stderr: '',
  })
  expect(readFileSync(join(target, 'bin/ecc-placeopt'), 'utf8')).toBe(
    readFileSync(join(source, 'bin/ecc-placeopt'), 'utf8'),
  )
  expect(
    readFileSync(join(target, 'share/ecc-placeopt/build-manifest.json'), 'utf8'),
  ).toBe('fixture')
  expect(JSON.parse(readFileSync(target + '.json', 'utf8'))).toEqual({
    archive_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    tree_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    platform: 'linux-x86_64',
  })
  expect(readFileSync(join(target, '../ecc'), 'utf8')).toBe('unrelated binary')
})

it('rejects an ODR-broken runtime before replacing the installed one', () => {
  const { run, target } = fixture(`#!/usr/bin/env bash
echo "Inconsistency between flag object and registration for flag 'stderrthreshold'" >&2
exit 1
`)
  const result = run()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('stderrthreshold')
  expect(readFileSync(join(target, 'previous-runtime'), 'utf8')).toBe(
    'preserve on failure',
  )
})
