import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ecos-binaries-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const script = join(root, '.github/scripts/build-binaries.sh')
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(
    new URL('../../../../.github/scripts/build-binaries.sh', import.meta.url),
    script,
  )
  const engine = join(root, 'engine')
  writeFileSync(engine, '#!/bin/sh\ntest "$*" = "--version"\n', { mode: 0o755 })
  const run = (flag: string) =>
    spawnSync('bash', [script, flag], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ECOSUP_BIN: engine, TMPDIR: root },
    })
  return {
    run,
    binaries: join(root, 'ecos/gui/apps/desktop-electron/resources/binaries'),
  }
}

it('rejects the retired --placeopt-only flag', () => {
  const { run } = fixture()
  expect(run('--placeopt-only').status).toBe(2)
})

it('stages only ecosup without a PlaceOpt payload or sidecar', () => {
  const { run, binaries } = fixture()
  const result = run('--ecosup-only')
  expect(result.status).toBe(0)
  expect(readdirSync(binaries)).toEqual(['ecosup'])
})
