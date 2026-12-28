import {
  constants,
  accessSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { runtimeTreeDigest } from './treeDigest'
import { temporaryMount } from './paths'

const verified = new Set<string>()
const marker = '.ecos-complete.json'

function checkLayout(root: string) {
  accessSync(join(root, 'bin/ecc-placeopt'), constants.X_OK)
  for (const file of ['bin/ecc-placeopt', 'share/ecc-placeopt/build-manifest.json']) {
    if (!statSync(join(root, file)).isFile()) throw new Error('Invalid PlaceOpt payload')
  }
}

/** The trusted package carries the expected identity outside the payload. */
export function materializePlaceOpt(source: string, data: string): string {
  const meta = JSON.parse(readFileSync(source + '.json', 'utf8'))
  const digest = meta.tree_sha256
  if (
    !isAbsolute(data) ||
    temporaryMount(data) ||
    meta.platform !== 'linux-x86_64' ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !/^[a-f0-9]{64}$/.test(meta.archive_sha256)
  )
    throw new Error('Invalid PlaceOpt seed identity or storage path')
  const trees = join(data, 'trees')
  const destination = join(trees, digest)
  if (verified.has(destination) && existsSync(join(destination, marker)))
    return destination
  function reuse() {
    const record = JSON.parse(readFileSync(join(destination, marker), 'utf8'))
    if (
      !lstatSync(destination).isDirectory() ||
      record.schema_version !== 1 ||
      record.component_id !== 'ecc-placeopt' ||
      record.tree_sha256 !== digest ||
      runtimeTreeDigest(destination) !== digest
    )
      throw new Error('Invalid managed PlaceOpt tree')
    checkLayout(destination)
    verified.add(destination)
    return destination
  }
  const staging = join(data, '.staging')
  for (const dir of [trees, staging]) {
    mkdirSync(dir, { recursive: true })
    if (!lstatSync(dir).isDirectory() || temporaryMount(realpathSync(dir)))
      throw new Error('Unsafe ECOS storage directory')
  }
  if (existsSync(destination)) return reuse()
  checkLayout(source)
  if (runtimeTreeDigest(source) !== digest)
    throw new Error('PlaceOpt seed digest mismatch')
  const scratch = mkdtempSync(join(staging, process.pid + '-'))
  try {
    cpSync(source, scratch, { recursive: true, verbatimSymlinks: true })
    if (runtimeTreeDigest(scratch, true) !== digest)
      throw new Error('Staged PlaceOpt digest mismatch')
    checkLayout(scratch)
    writeFileSync(
      join(scratch, marker),
      JSON.stringify({
        schema_version: 1,
        component_id: 'ecc-placeopt',
        archive_sha256: meta.archive_sha256,
        tree_sha256: digest,
        ownership: 'managed',
        read_only_data: false,
        verified_at: new Date().toISOString(),
        source_url: 'studio://binaries/ecc-placeopt',
      }),
      { flag: 'wx' },
    )
    try {
      renameSync(scratch, destination)
    } catch (error) {
      // A concurrent Studio/CLI publisher may have won. Verify its result.
      if (!existsSync(destination)) throw error
      return reuse()
    }
    verified.add(destination)
    return destination
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
