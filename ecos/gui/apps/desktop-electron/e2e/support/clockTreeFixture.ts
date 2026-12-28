import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function writeClockTree(geometry: string) {
  // Reuse the native reader's real GCD CTS graph. This standalone layout has
  // different physical owners, so mark the optional owner links unassigned and
  // match the destination geometry manifest's schema_version.
  const source = join(
    import.meta.dirname,
    '../../../../../chip-viewer/crates/chipgeom-reader/testdata/clock_tree_gcd_9t_cts',
  )
  const manifestRaw = await readFile(join(geometry, 'geometry.manifest'), 'utf8')
  const schemaMatch = /^schema_version=(\d+)$/m.exec(manifestRaw)
  const targetSchemaVersion = schemaMatch ? Number(schemaMatch[1]) : 1

  const manifest = ['clock_tree_schema_version=1']
  for (const part of ['meta', 'nodes', 'edges', 'timing', 'strings']) {
    const name = `geometry.clock_tree.${part}.bin`
    const bytes = Buffer.from(await readFile(join(source, name)))
    if (bytes.length >= 12) {
      bytes.writeUInt32LE(targetSchemaVersion, 8)
    }
    if (part === 'nodes') {
      const headerSize = bytes.readUInt32LE(12)
      const recordSize = bytes.readUInt32LE(20)
      if (recordSize !== 56 || (bytes.length - headerSize) % recordSize)
        throw new Error('Unexpected native ClockNodeRecord layout')
      for (let start = headerSize; start < bytes.length; start += recordSize) {
        // Clear CLOCK_NODE_OWNER_VALID (bit 1) alongside owner_index sentinel.
        bytes[start + 9] &= ~0x02
        bytes.writeUInt32LE(0xffffffff, start + 12)
      }
    }
    await writeFile(join(geometry, name), bytes)
    manifest.push(`clock_tree_${part}=${name}`)
  }
  await appendFile(join(geometry, 'geometry.manifest'), manifest.join('\n') + '\n')
}
