import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildMacroStagingManifest, parseDefComponents } from './chipViewerMacroStaging'
import { eccdbSnapshot } from './eccdbSnapshotFixture'
import { readEccdbMacroSource } from './eccdbSnapshotReader'

vi.mock('node:zlib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:zlib')>()),
  zstdDecompressSync: () => {
    throw new Error('Snapshots must use async Zstd decompression')
  },
}))

async function writeSnapshot(bytes: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'eccdb-macros-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'design.edb')
  await writeFile(file, bytes)
  return file
}

it.each([
  [0, ''],
  [1, 'X'],
  [2, 'Y'],
  [4, 'R90'],
  [7, 'X Y R90'],
])('reads master symmetry flags %i', async (symmetry, expected) => {
  const file = await writeSnapshot(eccdbSnapshot({ symmetry }))
  const source = await readEccdbMacroSource(file)
  expect(source.blockMasters.get('SRAM_64x32')).toEqual({
    widthDbu: 40_000,
    heightDbu: 30_000,
    symmetry: expected,
  })
})

it.each([
  { codec: 0, label: 'uncompressed' },
  { codec: 1, label: 'Zstd' },
  { codec: 2, label: 'Zlib' },
])(
  'stages only macros and unplaced standard-cell area from $label chunks',
  async ({ codec }) => {
    const file = await writeSnapshot(
      eccdbSnapshot({
        codec,
        instances: [
          { name: 'u_core_placed', masterIdx: 1, status: 1 },
          { name: 'u_sram_固定', masterIdx: 0, x: 1500, y: 2700, orient: 6, status: 2 },
          { name: 'u_core_0', masterIdx: 1 },
          { name: 'u_sram_staged', masterIdx: 0 },
          { name: 'u_core_1', masterIdx: 1 },
        ],
      }),
    )
    const source = await readEccdbMacroSource(file)
    const dieArea = { lx: 0, ly: 0, hx: 52_000, hy: 53_000 }
    expect(source.defComponents).toEqual({
      dbuPerMicron: 1000,
      dieArea,
      components: [
        {
          name: 'u_sram_固定',
          master: 'SRAM_64x32',
          x: 1500,
          y: 2700,
          orient: 'FE',
          placed: true,
        },
        {
          name: 'u_sram_staged',
          master: 'SRAM_64x32',
          x: 0,
          y: 0,
          orient: 'N',
          placed: false,
        },
      ],
    })
    expect(source.stdcellStaging).toEqual({ count: 2, areaDbu: 240_000 })
    expect(
      buildMacroStagingManifest({
        ...source,
        savedPlacements: [
          { instance: 'u_sram_staged', orientation: 'R90', x: 10.5, y: 20.25 },
        ],
      }),
    ).toEqual({
      schema: 1,
      dbuPerMicron: 1000,
      dieArea,
      macros: [
        {
          name: 'u_sram_固定',
          master: 'SRAM_64x32',
          widthDbu: 40_000,
          heightDbu: 30_000,
          orient: 'MY90',
          placed: true,
          xDbu: 1500,
          yDbu: 2700,
        },
        {
          name: 'u_sram_staged',
          master: 'SRAM_64x32',
          widthDbu: 40_000,
          heightDbu: 30_000,
          orient: 'R90',
          placed: false,
          xDbu: 0,
          yDbu: 0,
          savedPlacement: { xDbu: 10_500, yDbu: 20_250 },
        },
      ],
      stdcellStaging: { count: 2, areaDbu: 240_000 },
    })
  },
)

it('omits the standard-cell aggregate when all cells are placed', async () => {
  const file = await writeSnapshot(
    eccdbSnapshot({ instances: [{ name: 'u_core_placed', masterIdx: 1, status: 1 }] }),
  )
  const source = await readEccdbMacroSource(file)
  expect(source.defComponents.components).toEqual([])
  expect(source.stdcellStaging).toBeUndefined()
  expect(buildMacroStagingManifest(source).stdcellStaging).toBeUndefined()
})

it.each([
  ['master index', { masterIdx: 2 }, 'instance record is invalid'],
  ['orientation', { orient: 8 }, 'instance record is invalid'],
  ['status', { status: 4 }, 'instance record is invalid'],
  ['zero symbol index', { nameSymId: 0 }, 'symbol index is invalid'],
  ['out-of-range symbol index', { nameSymId: 4 }, 'symbol index is invalid'],
  ['symbol arena range', { nameByteLength: 100 }, 'section is out of bounds'],
] as const)(
  'rejects a standard-cell record with an invalid %s',
  async (_label, fields, message) => {
    const file = await writeSnapshot(
      eccdbSnapshot({ instances: [{ name: 'u_core_cell', masterIdx: 1, ...fields }] }),
    )
    const readDef = vi.fn()
    await expect(readEccdbMacroSource(file, readDef)).rejects.toThrow(message)
    expect(readDef).not.toHaveBeenCalled()
  },
)

it.each([
  { label: 'missing', options: { omit: 0x0008 } },
  { label: 'encoded with an unsupported codec', options: { codecFor: 0x0008, codec: 3 } },
])('uses DEF components when the instance table is $label', async ({ options }) => {
  const file = await writeSnapshot(eccdbSnapshot(options))
  const parsed = parseDefComponents(
    [
      'UNITS DISTANCE MICRONS 1000 ;',
      'DIEAREA ( 0 0 ) ( 52000 53000 ) ;',
      'COMPONENTS 3 ;',
      '- u_sram01 SRAM_64x32 + FIXED ( 100 200 ) W ;',
      '- u_def_unplaced BUFX1 ;',
      '- u_def_placed BUFX1 + PLACED ( 400 500 ) N ;',
      'END COMPONENTS',
    ].join('\n'),
  )
  const readDef = vi.fn().mockResolvedValue(parsed)
  const source = await readEccdbMacroSource(file, readDef)
  expect(readDef).toHaveBeenCalledOnce()
  expect(source.defComponents).toBe(parsed)
  expect(source.stdcellStaging).toBeUndefined()
  expect(buildMacroStagingManifest(source)).toMatchObject({
    macros: [{ name: 'u_sram01', xDbu: 100, yDbu: 200, orient: 'R90', placed: true }],
    stdcellStaging: { count: 1, areaDbu: 120_000 },
  })
})
