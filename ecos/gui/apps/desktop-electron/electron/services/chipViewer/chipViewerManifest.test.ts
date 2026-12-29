import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertContainedPath, findInvalidSnapshotManifest } from './chipViewerManifest'

const common = {
  shape_count: '10',
  owner_count: '2',
  payload_size: '128',
  meta: 'geometry.meta.bin',
  shapes: 'geometry.shapes.bin',
  owners: 'geometry.owners.bin',
  payload: 'geometry.payload.bin',
  names: 'geometry.names.bin',
  name_index: 'geometry.name_index.bin',
  sidmap: 'geometry.sidmap.bin',
}
const v1 = { schema_version: '1', ...common, view: 'geometry.view.bin' }
const v2 = {
  schema_version: '2',
  ...common,
  instance_count: '1',
  via_instance_count: '0',
  master_geom_count: '1',
  via_geom_count: '0',
  wire_count: '0',
  masters_geom: 'geometry.masters_geom.bin',
  masters_rects: 'geometry.masters_rects.bin',
  vias_geom: 'geometry.vias_geom.bin',
  vias_rects: 'geometry.vias_rects.bin',
  instances: 'geometry.instances.bin',
  via_instances: 'geometry.vias.bin',
  grids: 'geometry.grids.txt',
  wires: 'geometry.wires.bin',
}

describe('geometry snapshot manifest', () => {
  let root: string
  let geometry: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'chip-viewer-manifest-'))
    geometry = join(root, 'geometry')
    await mkdir(geometry)
    for (const value of Object.values({ ...v1, ...v2 })) {
      if (value.startsWith('geometry.')) await writeFile(join(geometry, value), '')
    }
    const outside = join(root, 'outside.bin')
    await writeFile(outside, '')
    await symlink(outside, join(geometry, 'linked.bin'))
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('rechecks the canonical path when ECC publishes the manifest after ENOENT', async () => {
    const path = join(geometry, 'geometry.manifest')
    const temporary = `${path}.tmp`
    await writeFile(temporary, '')
    let probes = 0
    const publish = async (candidate: string) => {
      if (candidate !== path) return realpath(candidate)
      probes++
      try {
        return await realpath(candidate)
      } catch (error) {
        await rename(temporary, path)
        throw error
      }
    }
    await expect(
      assertContainedPath(geometry, path, publish, 'Manifest'),
    ).resolves.toBeUndefined()
    expect(probes).toBe(2)
  })

  it('rejects a dangling link and an escape on the canonical retry', async () => {
    const dangling = join(geometry, 'dangling')
    await symlink(join(geometry, 'missing'), dangling)
    await expect(
      assertContainedPath(geometry, dangling, realpath, 'Manifest'),
    ).rejects.toThrow('outside')

    const path = join(geometry, 'retry.bin')
    const replace = async (candidate: string) => {
      if (candidate !== path) return realpath(candidate)
      if (!existsSync(path)) {
        await writeFile(path, '')
        throw Object.assign(new Error('not published'), { code: 'ENOENT' })
      }
      return join(root, 'outside.bin')
    }
    await expect(
      assertContainedPath(geometry, path, replace, 'Manifest'),
    ).rejects.toThrow('outside')
  })

  function validate(entries: Record<string, string>) {
    const text = Object.entries(entries)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')
    return findInvalidSnapshotManifest(join(geometry, 'geometry.manifest'), {
      readTextFile: async () => text,
      realPath: realpath,
      fileExists: existsSync,
    })
  }

  it('keeps view required and grids optional but validated for v1', async () => {
    expect(await validate(v1)).toBeNull()
    expect(await validate({ ...v1, view: '' })).toBe('manifest is missing view')
    expect(await validate({ ...v1, grids: 'missing.txt' })).toContain(
      'manifest grids file does not exist',
    )
  })

  it('accepts a complete v2 manifest without view, including zero counts', async () => {
    expect(await validate(v2)).toBeNull()
  })

  it('ignores empty keys before checking for duplicates', async () => {
    expect(await validate({ '': 'foo', '  ': 'bar' })).toContain(
      'manifest has no key/value entries',
    )
  })

  it.each([v1, v2])(
    'rejects duplicate keys after trimming in v$schema_version',
    async (schema) => {
      expect(await validate({ ...schema, ' meta ': schema.meta })).toContain(
        'duplicate geometry manifest key: meta',
      )
      expect(await validate({ ...schema, extra: 'one', 'extra ': 'two' })).toContain(
        'duplicate geometry manifest key: extra',
      )
    },
  )

  it.each([v1, v2])(
    'validates optional active_epoch in v$schema_version',
    async (schema) => {
      expect(await validate({ ...schema, active_epoch: '0' })).toBeNull()
      expect(await validate({ ...schema, active_epoch: '42' })).toBeNull()
      expect(await validate({ ...schema, active_epoch: '' })).toBe(
        'manifest is missing active_epoch',
      )
      for (const active_epoch of ['-1', '1.5', 'NaN']) {
        expect(await validate({ ...schema, active_epoch })).toBe(
          `manifest active_epoch is not a non-negative integer: ${active_epoch}`,
        )
      }
    },
  )

  it('rejects unknown versions even with all instanced sidecars', async () => {
    expect(await validate({ ...v2, schema_version: '99' })).toBe(
      'manifest schema_version 99 is unsupported; expected 1 or 2',
    )
  })

  it.each(Object.keys(v2))('rejects a missing v2 key: %s', async (key) => {
    const entries: Record<string, string> = { ...v2 }
    delete entries[key]
    expect(await validate(entries)).toBe(`manifest is missing ${key}`)
  })

  it.each([
    'instance_count',
    'via_instance_count',
    'master_geom_count',
    'via_geom_count',
    'wire_count',
  ])('validates v2 %s as a non-negative integer', async (key) => {
    expect(await validate({ ...v2, [key]: '-1' })).toBe(
      `manifest ${key} is not a non-negative integer: -1`,
    )
  })

  it.each(['', v1.view])('rejects v2 view=%s even when empty', async (view) => {
    expect(await validate({ ...v2, view })).toBe(
      'manifest schema_version 2 must not contain view',
    )
  })

  it.each(['masters_rects', 'via_instances', 'wires', 'grids', 'layers'])(
    'rejects a missing v2 sidecar for %s',
    async (key) => {
      expect(await validate({ ...v2, [key]: 'missing.bin' })).toBe(
        `manifest ${key} file does not exist: ${join(geometry, 'missing.bin')}`,
      )
    },
  )

  it.each([
    ['instances', '../outside.bin'],
    ['vias_geom', 'linked.bin'],
    ['wires', 'linked.bin'],
    ['layers', '../outside.bin'],
  ])('rejects v2 sidecar escapes through %s', async (key, path) => {
    expect(await validate({ ...v2, [key]: path })).toContain(
      'manifest sidecar is outside',
    )
  })
})
