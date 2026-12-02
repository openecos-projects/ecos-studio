// Binary v3 fixture using BinaryV3Schema.h POD sizes and tag values.
import { crc32, deflateSync, zstdCompressSync } from 'node:zlib'

interface FixtureInstance {
  name: string
  masterIdx: number
  x?: number
  y?: number
  orient?: number
  status?: number
  nameSymId?: number
  nameByteLength?: number
}

const DEFAULT_INSTANCES: readonly FixtureInstance[] = [
  { name: 'u_sram01', masterIdx: 0, x: 1500, y: 2700, orient: 6, status: 2 },
  { name: 'u_core_cell', masterIdx: 1 },
]

function table(headerSize: number, count: number, stride: number, extra = 0): Buffer {
  const bytes = Buffer.alloc(headerSize + count * stride + extra)
  bytes.writeBigUInt64LE(BigInt(headerSize), 0)
  bytes.writeUInt32LE(count, 8)
  bytes.writeUInt32LE(stride, 12)
  return bytes
}

export function eccdbSnapshot(
  options: {
    codec?: number
    codecFor?: number
    drc?: boolean
    instances?: readonly FixtureInstance[]
    omit?: number
    symmetry?: number
  } = {},
): Buffer {
  const instanceRows = options.instances ?? DEFAULT_INSTANCES
  const masterNames = ['', 'SRAM_64x32', 'BUFX1']
  const names = [...masterNames, ...instanceRows.map((instance) => instance.name)]
  const arena = Buffer.from(names.join(''))
  const symbols = table(40, names.length, 16, arena.length)
  const arenaOffset = 40 + names.length * 16
  symbols.writeBigUInt64LE(BigInt(arenaOffset), 16)
  symbols.writeBigUInt64LE(BigInt(arena.length), 24)
  symbols.writeUInt32LE(names.length, 32)
  arena.copy(symbols, arenaOffset)
  let nameOffset = 0
  for (const [index, name] of names.entries()) {
    const size = Buffer.byteLength(name)
    symbols.writeBigUInt64LE(BigInt(nameOffset), 40 + index * 16)
    const declaredSize = instanceRows[index - masterNames.length]?.nameByteLength ?? size
    symbols.writeUInt32LE(declaredSize, 48 + index * 16)
    nameOffset += size
  }

  const global = Buffer.alloc(208)
  global.writeInt32LE(1000, 8)
  global.writeInt32LE(52_000, 24)
  global.writeInt32LE(53_000, 28)
  global.writeBigUInt64LE(BigInt(instanceRows.length), 176)

  const masters = table(96, 2, 72) // Extended stride to exercise minor-version reads.
  masters.writeUInt32LE(1, 104)
  masters.writeInt32LE(-40, 112)
  masters.writeInt32LE(39_960, 120)
  masters.writeInt32LE(30_000, 124)
  masters.writeUInt32LE(4 | ((options.symmetry ?? 3) << 8), 144)
  masters.writeUInt32LE(2, 176)
  masters.writeInt32LE(400, 192)
  masters.writeInt32LE(300, 196)
  masters.writeUInt32LE(14, 216)

  const instances = table(32, instanceRows.length, 48)
  for (const [index, instance] of instanceRows.entries()) {
    const row = 32 + index * 48
    instances.writeUInt32LE(instance.nameSymId ?? masterNames.length + index, row + 8)
    instances.writeUInt32LE(instance.masterIdx, row + 12)
    instances.writeInt32LE(instance.x ?? 0, row + 16)
    instances.writeInt32LE(instance.y ?? 0, row + 20)
    instances.writeUInt8(instance.orient ?? 0, row + 40)
    instances.writeUInt8(instance.status ?? 0, row + 41)
  }

  const chunks = new Map([
    [0x0001, symbols],
    [0x0005, masters],
    [0x0006, global],
    [0x0008, instances],
    [0x000c, Buffer.alloc(8)],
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
    entries.writeUInt8(codec, row + 8)
    entries.writeUInt32LE(crc32(stored), row + 12)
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
  header.writeUInt32LE(crc32(header.subarray(0, 60)), 60)
  return Buffer.concat([...payloads, entries])
}
