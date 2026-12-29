import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findInvalidSnapshotManifest } from './chipViewerManifest'

const ROOT = '/tmp/ecos-manifest-test'
const MANIFEST = join(ROOT, 'geometry.manifest')

function v1Entries(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    schema_version: '1',
    shape_count: '10',
    owner_count: '10',
    payload_size: '160',
    meta: 'geometry.meta.bin',
    shapes: 'geometry.shapes.bin',
    owners: 'geometry.owners.bin',
    payload: 'geometry.payload.bin',
    names: 'geometry.names.bin',
    name_index: 'geometry.name_index.bin',
    sidmap: 'geometry.sidmap.bin',
    view: 'geometry.view.bin',
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k]
    else base[k] = v
  }
  return base
}

function v2Entries(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    schema_version: '2',
    active_epoch: '1774940346431234567',
    shape_count: '79',
    owner_count: '79',
    payload_size: '1264',
    wire_count: '2242',
    instance_count: '326',
    via_instance_count: '1817',
    master_geom_count: '2157',
    via_geom_count: '9',
    meta: 'epochs/1/geometry.meta.bin',
    shapes: 'epochs/1/geometry.shapes.bin',
    owners: 'epochs/1/geometry.owners.bin',
    payload: 'epochs/1/geometry.payload.bin',
    names: 'epochs/1/geometry.names.bin',
    name_index: 'epochs/1/geometry.name_index.bin',
    sidmap: 'epochs/1/geometry.sidmap.bin',
    delta: 'epochs/1/geometry.delta.bin',
    wires: 'epochs/1/geometry.wires.bin',
    masters_geom: 'epochs/1/geometry.masters.geom.bin',
    masters_rects: 'epochs/1/geometry.masters.rects.bin',
    vias_geom: 'epochs/1/geometry.vias.geom.bin',
    vias_rects: 'epochs/1/geometry.vias.rects.bin',
    instances: 'epochs/1/geometry.instances.bin',
    via_instances: 'epochs/1/geometry.vias.bin',
    layers: 'epochs/1/geometry.layers.txt',
    sites: 'epochs/1/geometry.sites.txt',
    masters: 'epochs/1/geometry.masters.txt',
    vias: 'epochs/1/geometry.vias.txt',
    grids: 'epochs/1/geometry.grids.txt',
    connectivity: 'epochs/1/geometry.connectivity.gdisplay',
    nets: 'epochs/1/geometry.nets.gdisplay',
    buses: 'epochs/1/geometry.buses.gdisplay',
    groups: 'epochs/1/geometry.groups.gdisplay',
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k]
    else base[k] = v
  }
  return base
}

function serialize(entries: Record<string, string>): string {
  return Object.entries(entries)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

function makeOptions(
  raw: string,
  existingPaths: Set<string>,
  realPathMap: Record<string, string> = {},
) {
  return {
    fileExists: (path: string) => existingPaths.has(path),
    readTextFile: async () => raw,
    realPath: async (path: string) => realPathMap[path] ?? path,
  }
}

function existingFor(entries: Record<string, string>, omit: string[] = []): Set<string> {
  const skip = new Set([
    'schema_version',
    'active_epoch',
    'shape_count',
    'owner_count',
    'payload_size',
    'wire_count',
    'instance_count',
    'via_instance_count',
    'master_geom_count',
    'via_geom_count',
    'clock_tree_schema_version',
    ...omit,
  ])
  const set = new Set<string>([MANIFEST])
  for (const [k, v] of Object.entries(entries)) {
    if (!skip.has(k) && v) {
      set.add(join(ROOT, v))
    }
  }
  return set
}

describe('findInvalidSnapshotManifest', () => {
  it('accepts valid v1 and complete v2 manifests including large active_epoch', async () => {
    const v1 = v1Entries()
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(v1), existingFor(v1)),
      ),
    ).toBeNull()

    const v2 = v2Entries()
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(v2), existingFor(v2)),
      ),
    ).toBeNull()
  })

  it('rejects v2 manifests with view (even empty) and v1 manifests without view', async () => {
    const v2EmptyView = v2Entries({ view: '' })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(v2EmptyView), existingFor(v2EmptyView)),
      ),
    ).toBe('manifest schema_version 2 must not contain view')

    const v1NoView = v1Entries({ view: undefined })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(v1NoView), existingFor(v1NoView)),
      ),
    ).toBe('manifest is missing view')
  })

  it('rejects v2 manifests missing required instanced files or counts', async () => {
    for (const missingKey of [
      'wires',
      'masters_geom',
      'masters_rects',
      'vias_geom',
      'vias_rects',
      'instances',
      'via_instances',
      'delta',
      'grids',
      'wire_count',
      'instance_count',
      'via_instance_count',
      'master_geom_count',
      'via_geom_count',
    ]) {
      const entries = v2Entries({ [missingKey]: undefined })
      expect(
        await findInvalidSnapshotManifest(
          MANIFEST,
          makeOptions(serialize(entries), existingFor(entries)),
        ),
      ).toBe(`manifest is missing ${missingKey}`)
    }
  })

  it('rejects duplicate keys, unsupported versions, non-decimal active_epoch, and missing DRC', async () => {
    const v2 = v2Entries()
    const dupRaw = `${serialize(v2)}\nwires=epochs/1/geometry.wires.bin\n`
    expect(
      await findInvalidSnapshotManifest(MANIFEST, makeOptions(dupRaw, existingFor(v2))),
    ).toBe('duplicate manifest key: wires')

    const badVer = v2Entries({ schema_version: '3' })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(badVer), existingFor(badVer)),
      ),
    ).toBe('manifest schema_version 3 is unsupported; expected 1 or 2')

    const badEpoch = v2Entries({ active_epoch: '1e18' })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(badEpoch), existingFor(badEpoch)),
      ),
    ).toContain('manifest active_epoch is not a non-negative integer')

    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(v2), existingFor(v2)),
        true,
      ),
    ).toBe('manifest is missing drc')
  })

  it('enforces path containment for v2 binaries, display sidecars, symlinks, and optional clock files', async () => {
    const escaped = v2Entries({ via_instances: '../outside.bin' })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(escaped), existingFor(escaped)),
      ),
    ).toContain('manifest sidecar is outside')

    const symlinked = v2Entries()
    const symlinkTarget = join(ROOT, symlinked.wires)
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(symlinked), existingFor(symlinked), {
          [symlinkTarget]: '/etc/passwd',
        }),
      ),
    ).toContain('manifest sidecar is outside')

    const badDisplay = v2Entries({ 'display.0000': '../leak.gdisplay' })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(badDisplay), existingFor(badDisplay)),
      ),
    ).toContain('manifest sidecar is outside')

    // Optional missing clock-tree files do NOT break physical viewing
    const withMissingClock = v2Entries({
      clock_tree_schema_version: '1',
      clock_tree_meta: 'epochs/1/geometry.clock_tree.meta.bin',
    })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(
          serialize(withMissingClock),
          existingFor(withMissingClock, ['clock_tree_meta']),
        ),
      ),
    ).toBeNull()

    // Escaping clock-tree path is rejected
    const withEscapingClock = v2Entries({
      clock_tree_schema_version: '1',
      clock_tree_meta: '../outside.clock_tree.meta.bin',
    })
    expect(
      await findInvalidSnapshotManifest(
        MANIFEST,
        makeOptions(serialize(withEscapingClock), existingFor(withEscapingClock)),
      ),
    ).toContain('manifest sidecar is outside')
  })
})
