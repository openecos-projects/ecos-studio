import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceStepInfoResult } from '@ecos-studio/shared'
import { ChipViewerService } from './chipViewerService'
import { readCoreBounds } from './macroCoreBounds'

const core = { lx: -1.5, ly: 2, hx: 90, hy: 80 }
const shapes = Buffer.alloc(1025 * 56)
const owners = Buffer.alloc(103 * 40)
owners[0] = 1
owners[102 * 40] = 2
// Skip a non-core owner, a nonzero layer and an inactive shape before the next chunk.
shapes[15] = 1
shapes.writeUInt16LE(1, 56 + 12)
shapes[56 + 15] = 1
shapes.writeUInt32LE(102, 56 + 20)
shapes.writeUInt32LE(102, 2 * 56 + 20)
const last = 1024 * 56
shapes[last + 15] = 1
shapes.writeUInt32LE(102, last + 20)
shapes.writeInt32LE(-1500, last + 40)
shapes.writeInt32LE(2000, last + 44)
shapes.writeInt32LE(90000, last + 48)
shapes.writeInt32LE(80000, last + 52)

function sidecar(kind: 2 | 4, version: number, flags: number) {
  const payload = kind === 2 ? shapes : owners
  const size = kind === 2 ? 56 : 40
  const header = Buffer.alloc(56)
  header.writeBigUInt64LE(0x454347454f4d3031n)
  header.writeUInt32LE(version, 8)
  header.writeUInt32LE(header.length, 12)
  header.writeUInt16LE(kind, 16)
  header.writeUInt16LE(flags, 18)
  header.writeUInt32LE(size, 20)
  header.writeBigUInt64LE(BigInt(payload.length / size), 24)
  header.writeBigUInt64LE(BigInt(payload.length), 32)
  return Buffer.concat([header, flags === 1 ? deflateSync(payload) : payload])
}

describe('macro core bounds', () => {
  let root: string
  let geometry: string
  let shapesPath: string
  let ownersPath: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'macro-core-'))
    geometry = join(root, 'output', 'geometry')
    await mkdir(geometry, { recursive: true })
    shapesPath = join(geometry, 'shapes.bin')
    ownersPath = join(geometry, 'owners.bin')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function writeTables(shapeTable: Buffer, ownerTable = sidecar(4, 2, 0)) {
    await writeFile(shapesPath, shapeTable)
    await writeFile(ownersPath, ownerTable)
  }

  it.each([
    [1, 0, 0],
    [2, 0, 0],
    [2, 1, 1],
    [2, 1, 0],
    [2, 0, 1],
  ])('reads v%i with shapes flags=%i and owners flags=%i', async (version, s, o) => {
    await writeTables(sidecar(2, version, s), sidecar(4, version, o))
    await expect(readCoreBounds(shapesPath, ownersPath, 1000)).resolves.toEqual(core)
  })

  it.each([
    ['unsupported version', sidecar(2, 3, 0), sidecar(4, 3, 0)],
    ['unknown flags', sidecar(2, 2, 2), sidecar(4, 2, 0)],
    ['mixed versions', sidecar(2, 1, 0), sidecar(4, 2, 0)],
  ] as const)('rejects %s', async (_, shapeTable, ownerTable) => {
    await writeTables(shapeTable, ownerTable)
    await expect(readCoreBounds(shapesPath, ownersPath, 1000)).rejects.toThrow(
      'Unsupported geometry sidecar',
    )
  })

  it('rejects a payload size inconsistent with the record count', async () => {
    const table = sidecar(2, 2, 0)
    table.writeBigUInt64LE(0n, 32)
    await writeTables(table)
    await expect(readCoreBounds(shapesPath, ownersPath, 1000)).rejects.toThrow(
      'Incomplete geometry sidecar',
    )
  })

  it('rejects a truncated zlib stream', async () => {
    await writeTables(sidecar(2, 2, 1).subarray(0, -1))
    await expect(readCoreBounds(shapesPath, ownersPath, 1000)).rejects.toThrow(
      'Invalid zlib geometry sidecar',
    )
  })

  it.each([102, 104])('rejects 103 inflated owners declared as %i', async (count) => {
    const table = sidecar(4, 2, 1)
    table.writeBigUInt64LE(BigInt(count), 24)
    table.writeBigUInt64LE(BigInt(count * 40), 32)
    await writeTables(sidecar(2, 2, 0), table)
    await expect(readCoreBounds(shapesPath, ownersPath, 1000)).rejects.toThrow(
      'Invalid zlib geometry sidecar',
    )
  })

  it('reads a v2 zlib snapshot through ChipViewerService.readMacroGeometry', async () => {
    await writeTables(sidecar(2, 2, 1), sidecar(4, 2, 1))
    const def = join(root, 'output', 'chip.def')
    await writeFile(
      def,
      'UNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( -5000 0 ) ( 100000 90000 ) ;\n' +
        'COMPONENTS 1 ;\n- ram SRAM ;\nEND COMPONENTS\n',
    )
    await writeFile(
      join(geometry, 'masters.txt'),
      'name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\n' +
        'SRAM\tBLOCK\tsite9\tX,Y\t0\t0\t40000\t30000\n',
    )
    await writeFile(join(geometry, 'unused.bin'), '')
    await writeFile(
      join(geometry, 'geometry.manifest'),
      [
        'schema_version=2',
        'shape_count=1025',
        'owner_count=103',
        'payload_size=0',
        'instance_count=0',
        'via_instance_count=0',
        'master_geom_count=0',
        'via_geom_count=0',
        'wire_count=0',
        'shapes=shapes.bin',
        'owners=owners.bin',
        'masters=masters.txt',
        ...[
          'meta',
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
        ].map((key) => `${key}=unused.bin`),
      ].join('\n'),
    )
    const resolveStepInfo = async (): Promise<WorkspaceStepInfoResult> => ({
      id: 'layout',
      step: 'macroPlacement',
      response: 'available',
      info: { def },
      missing: [],
      message: [],
    })
    const service = new ChipViewerService({
      appPath: root,
      cwd: root,
      isPackaged: false,
      workspaceResourceService: {
        resolveStepInfo,
        resolveStepInfoForWorkspace: resolveStepInfo,
      },
    })
    await expect(
      service.readMacroGeometry(root, 'macroPlacement'),
    ).resolves.toMatchObject({
      coreArea: core,
      dbuPerMicron: 1000,
      inventory: [{ instance: 'ram', width: 40, height: 30 }],
    })
  })
})
