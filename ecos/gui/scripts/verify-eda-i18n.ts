import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'

const directory = new URL('../apps/renderer/src/i18n/shared/', import.meta.url)
const manifest = '.eda-i18n-sync.json'
const files = ['en.json', 'glossary.json', 'index.ts', 'zh.json']

function sha256(data: Buffer | string) {
  return createHash('sha256').update(data).digest('hex')
}

export function verifyEdaI18n() {
  const sync = JSON.parse(readFileSync(new URL(manifest, directory), 'utf8'))
  assert.equal(sync.schemaVersion, 1)
  assert.equal(sync.sourceRepo, 'ecc_web')
  assert.match(sync.sourceCommit, /^[a-f0-9]{40}$/)
  assert.deepEqual(readdirSync(directory).sort(), [manifest, ...files])
  const actual = files.map((path) => ({
    path,
    sha256: sha256(readFileSync(new URL(path, directory))),
  }))
  assert.deepEqual(sync.files, actual)
  const hashes = actual.map((file) => file.sha256).sort()
  assert.equal(sync.bundleSha256, sha256(hashes.join('')))
  return actual.length
}
