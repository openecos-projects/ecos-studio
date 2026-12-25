import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findInvalidSnapshotManifest } from './chipViewerManifest'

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
  masters_geom: 'geometry.masters_geom.bin',
  masters_rects: 'geometry.masters_rects.bin',
  vias_geom: 'geometry.vias_geom.bin',
  vias_rects: 'geometry.vias_rects.bin',
  instances: 'geometry.instances.bin',
  via_instances: 'geometry.vias.bin',
  grids: 'geometry.grids.txt',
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

  it.each(['masters_rects', 'via_instances', 'grids', 'layers'])(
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
    ['layers', '../outside.bin'],
  ])('rejects v2 sidecar escapes through %s', async (key, path) => {
    expect(await validate({ ...v2, [key]: path })).toContain(
      'manifest sidecar is outside',
    )
  })
})
