// Binary v3 fixture using BinaryV3Schema.h POD sizes and tag values.
import { deflateSync, zstdCompressSync } from 'node:zlib'

// The main process should never decode these payloads. Only their TOC is real.
const MINORS = new Map([
  [0x0005, 1],
  [0x0006, 1],
  [0x0007, 3],
  [0x0008, 1],
  [0x0009, 2],
  [0x000b, 2],
  [0x1001, 1],
])

export function eccdbSnapshot(
  options: {
    codec?: number
    codecFor?: number
    drc?: boolean
    omit?: number
  } = {},
): Buffer {
  const chunks = new Map([
    [0x0001, Buffer.alloc(8)],
    [0x0002, Buffer.alloc(8)],
    [0x0003, Buffer.alloc(8)],
    [0x0004, Buffer.alloc(0)], // A library with no LEF SITE entries has an empty chunk.
    [0x0005, Buffer.alloc(8)],
    [0x0006, Buffer.alloc(8)],
    [0x0007, Buffer.alloc(8)],
    [0x0008, Buffer.alloc(8)],
    [0x0009, Buffer.alloc(8)],
    [0x000a, Buffer.alloc(8)],
    [0x000b, Buffer.alloc(8)],
    [0x000c, Buffer.alloc(8)],
    [0x1001, Buffer.alloc(8)],
    [0x1002, Buffer.alloc(8)],
    [0x1003, Buffer.alloc(8)],
  ])
  if (options.drc) chunks.set(0x000e, Buffer.alloc(8))
  if (options.omit) chunks.delete(options.omit)

  const header = Buffer.alloc(64)
  const entries = Buffer.alloc(40 * chunks.size)
  const payloads: Buffer[] = [header]
  let offset = header.length
  for (const [index, [kind, raw]] of [...chunks].entries()) {
    const codec =
      options.codecFor === undefined || options.codecFor === kind
        ? (options.codec ?? 0)
        : 0
    const stored =
      codec === 1 ? zstdCompressSync(raw) : codec === 2 ? deflateSync(raw) : raw
    const row = 40 * index
    entries.writeUInt32LE(kind, row)
    entries.writeUInt16LE(1, row + 4)
    entries.writeUInt16LE(MINORS.get(kind) ?? 0, row + 6)
    entries.writeUInt8(codec, row + 8)
    entries.writeBigUInt64LE(BigInt(offset), row + 16)
    entries.writeBigUInt64LE(BigInt(stored.length), row + 24)
    entries.writeBigUInt64LE(BigInt(raw.length), row + 32)
    const padding = (8 - (stored.length % 8)) % 8
    payloads.push(stored, Buffer.alloc(padding))
    offset += stored.length + padding
  }

  header.write('ECCDB\x03\x00\x00', 0, 'latin1')
  header.writeUInt16LE(3, 8)
  header.writeUInt16LE(4, 12)
  header.writeBigUInt64LE(BigInt(offset), 48)
  header.writeUInt32LE(chunks.size, 56)
  return Buffer.concat([...payloads, entries])
}
