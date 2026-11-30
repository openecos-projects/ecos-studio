import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { eccdbSnapshot } from './eccdbSnapshotFixture'
import { readEccdbMacroSource } from './eccdbSnapshotReader'

it.each([
  [0, ''],
  [1, 'X'],
  [2, 'Y'],
  [4, 'R90'],
  [7, 'X Y R90'],
])('reads Zstd chunks and master symmetry flags %i', async (symmetry, expected) => {
  const dir = await mkdtemp(join(tmpdir(), 'eccdb-macros-'))
  try {
    const file = join(dir, 'design.edb')
    await writeFile(file, eccdbSnapshot({ codec: 1, symmetry }))
    const source = await readEccdbMacroSource(file)
    expect(source.blockMasters.get('SRAM_64x32')).toEqual({
      widthDbu: 40_000,
      heightDbu: 30_000,
      symmetry: expected,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
