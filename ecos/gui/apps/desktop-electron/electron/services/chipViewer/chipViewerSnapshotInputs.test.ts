import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChipViewerSnapshotResolver } from './chipViewerSnapshotInputs'

const marker = {
  mode: 'headless',
  schema_version: 2,
  step: 'drc',
  ready: true,
  attempt_id: 'id',
  def: 'chip.def.gz',
  sidecars_dir: 'geometry_sidecars/id',
}

describe('headless snapshot resolution', () => {
  let root: string
  let geometry: string
  let manifest: string
  let resolver: ChipViewerSnapshotResolver
  const materialize = vi.fn(async () => {
    await writeFile(join(geometry, 'records'), '')
    await writeFile(
      manifest,
      'schema_version=2\n' +
        [
          'shape_count',
          'owner_count',
          'payload_size',
          'instance_count',
          'via_instance_count',
          'master_geom_count',
          'via_geom_count',
          'wire_count',
        ]
          .map((key) => `${key}=0\n`)
          .join('') +
        [
          'meta',
          'shapes',
          'owners',
          'payload',
          'names',
          'name_index',
          'sidmap',
          'masters_geom',
          'masters_rects',
          'vias_geom',
          'vias_rects',
          'instances',
          'via_instances',
          'grids',
          'wires',
          'drc',
        ]
          .map((key) => `${key}=records\n`)
          .join(''),
    )
  })
  beforeEach(async () => {
    materialize.mockClear()
    root = await mkdtemp(join(tmpdir(), 'viewer-headless-'))
    const output = join(root, 'drc_ecc', 'output')
    geometry = join(output, 'geometry')
    manifest = join(geometry, 'geometry.manifest')
    await mkdir(geometry, { recursive: true })
    await writeFile(join(output, marker.def), '')
    await writeFile(join(geometry, 'headless.json'), JSON.stringify(marker))
    resolver = new ChipViewerSnapshotResolver({
      resolveStepInfo: async () => ({
        id: 'layout',
        step: 'drc',
        response: 'missing',
        info: { geometryManifest: manifest },
        missing: [manifest],
        message: [],
      }),
      fileExists: existsSync,
      realPath: realpath,
      readTextFile: (path) => readFile(path, 'utf8'),
      materialize,
    })
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('asks ECC to revalidate a published headless manifest on every open', async () => {
    for (const fixed of [false, true]) {
      const inputs = await resolver.resolveSaved(root, 'drc', 'view', fixed)
      expect(inputs.drcDataPath).toBe(join(geometry, 'records'))
    }
    expect(materialize).toHaveBeenCalledTimes(2)
    expect(materialize).toHaveBeenCalledWith(root, 'drc')
  })

  it('opens an eager manifest without invoking materialization', async () => {
    await materialize()
    materialize.mockClear()
    await rm(join(geometry, 'headless.json'))
    await resolver.resolveSaved(root, 'drc', 'view')
    expect(materialize).not.toHaveBeenCalled()
  })

  it('does not use a stale manifest if ECC rejects its sidecars', async () => {
    await materialize()
    materialize.mockRejectedValueOnce(new Error('invalid sidecars'))
    await expect(resolver.resolveSaved(root, 'drc', 'view')).rejects.toThrow(
      'invalid sidecars',
    )
  })

  it.each([
    { schema_version: 1 },
    { schema_version: 99 },
    { ready: false },
    { step: 'route' },
    { def: '../outside.def' },
    { def: 'chip.pre_edit.def.gz' },
    { sidecars_dir: 'other' },
    { def: 'missing.def' },
  ])('rejects an invalid attempt: %o', async (change) => {
    await writeFile(
      join(geometry, 'headless.json'),
      JSON.stringify({ ...marker, ...change }),
    )
    await expect(resolver.resolveSaved(root, 'drc', 'view')).rejects.toThrow(/marker|DEF/)
    expect(materialize).not.toHaveBeenCalled()
  })

  it('propagates a failed materialization and rejects success without publication', async () => {
    materialize
      .mockRejectedValueOnce(new Error('workspace busy'))
      .mockResolvedValueOnce(undefined)
    await expect(resolver.resolveSaved(root, 'drc', 'view')).rejects.toThrow(
      'workspace busy',
    )
    await expect(resolver.resolveSaved(root, 'drc', 'view')).rejects.toThrow(
      'did not publish',
    )
  })
})
