import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { eccdbSnapshot } from './eccdbSnapshotFixture'
import { findEccdbDomains, validateEccdbSnapshot } from './eccdbSnapshotReader'

it('rejects a stale netlist before launching the viewer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eccdb-version-'))
  try {
    const file = join(dir, 'design.edb')
    const bytes = eccdbSnapshot({ codec: 1, drc: true })
    await writeFile(file, bytes)
    await expect(validateEccdbSnapshot(file)).resolves.toEqual({ hasDrc: true })
    const toc = Number(bytes.readBigUInt64LE(48))
    for (let row = toc; row < bytes.length; row += 40) {
      if (bytes.readUInt32LE(row) === 9) bytes.writeUInt16LE(1, row + 6)
    }
    await writeFile(file, bytes)
    await expect(validateEccdbSnapshot(file)).rejects.toThrow('DesignNetlistCsrPod')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('rejects a native design that omits instance terminal flags', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eccdb-version-'))
  try {
    const file = join(dir, 'design.edb')
    const header = Buffer.alloc(32)
    header.write('IEDAEDB\0', 0, 'latin1')
    header.writeUInt32LE(2, 8)
    header.writeUInt32LE(32, 12)
    header.writeUInt32LE(3, 16)
    header.writeUInt32LE(22, 20)
    await writeFile(file, header)
    await expect(findEccdbDomains(file, dir)).rejects.toThrow(
      'Invalid ECCDB native domain',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
