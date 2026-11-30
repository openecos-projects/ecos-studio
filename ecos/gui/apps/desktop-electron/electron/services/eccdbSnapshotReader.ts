import { constants as bufferConstants } from 'node:buffer'
import { open, readdir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'
import type { BlockMaster, DefComponents } from './chipViewerMacroStaging'
import { isPathWithinRoot } from './pathScope'

// Layouts are defined in BinaryV3Schema.h. All offsets inside a chunk are relative
// to its start. Table strides allow readers to skip fields added in later minors.
const HEADER_SIZE = 64
const ENTRY_SIZE = 40
const MAGIC = Buffer.from('ECCDB\x03\x00\x00', 'latin1')
const SYMBOLS = 0x0001
const MASTERS = 0x0005
const GLOBAL = 0x0006
const INSTANCES = 0x0008
const RENDER = 0x000c
const DRC = 0x000e
const DEF_ORIENTATIONS = ['N', 'S', 'E', 'W', 'FN', 'FS', 'FE', 'FW']
const inflateChunk = promisify(zlib.inflate)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

interface Chunk {
  offset: number
  storedSize: number
  rawSize: bigint
  schema: number
  codec: number
  checksum: number
}

export class EccdbMacroSourceUnavailable extends Error {}

export async function resolveSnapshotFile(
  path: string,
  projectPath: string,
): Promise<string> {
  const [resolved, root] = await Promise.all([realpath(path), realpath(projectPath)])
  if (!isPathWithinRoot(resolved, root)) {
    throw new Error(`Snapshot file is outside the project path: ${path}`)
  }
  if (!(await stat(resolved)).isFile())
    throw new Error(`Snapshot path is not a regular file: ${path}`)
  return resolved
}

export async function findEccdbSnapshot(
  outputDirectory: string,
  projectPath: string,
): Promise<string | undefined> {
  const resolvedDirectory = await realpath(outputDirectory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    },
  )
  if (!resolvedDirectory) return undefined
  if (!isPathWithinRoot(resolvedDirectory, await realpath(projectPath))) {
    throw new Error(`Snapshot directory is outside the project path: ${outputDirectory}`)
  }
  const entries = await readdir(resolvedDirectory, { withFileTypes: true })
  const canonical = entries.find((entry) => entry.name === 'design.edb')
  const alternatives = entries.filter(
    (entry) =>
      (entry.isFile() || entry.isSymbolicLink()) &&
      entry.name.toLowerCase().endsWith('.edb'),
  )
  if (!canonical && alternatives.length > 1) {
    throw new Error(
      `Multiple EccDB snapshots found in ${outputDirectory}; expected design.edb`,
    )
  }
  const entry = canonical ?? alternatives[0]
  return entry
    ? resolveSnapshotFile(join(resolvedDirectory, entry.name), projectPath)
    : undefined
}

async function readExactly(
  file: FileHandle,
  size: number,
  offset: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(size)
  let read = 0
  while (read < size) {
    const { bytesRead } = await file.read(buffer, read, size - read, offset + read)
    if (bytesRead === 0) throw new Error('EccDB Binary v3 snapshot is truncated')
    read += bytesRead
  }
  return buffer
}

async function readToc(file: FileHandle): Promise<Map<number, Chunk>> {
  const stat = await file.stat({ bigint: true })
  if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('EccDB snapshot must be a regular file of supported size')
  }
  const header = await readExactly(file, HEADER_SIZE, 0)
  if (!header.subarray(0, 8).equals(MAGIC) || header.readUInt16LE(8) !== 3) {
    throw new Error('EccDB Binary v3 header magic or version is invalid')
  }
  if (zlib.crc32(header.subarray(0, 60)) !== header.readUInt32LE(60)) {
    throw new Error('EccDB Binary v3 header CRC32 mismatch')
  }
  const toc = header.readBigUInt64LE(48)
  const count = header.readUInt32LE(56)
  const tocSize = BigInt(count) * BigInt(ENTRY_SIZE)
  if (
    toc % 8n ||
    toc < BigInt(HEADER_SIZE) ||
    toc + tocSize !== stat.size ||
    tocSize > BigInt(bufferConstants.MAX_LENGTH)
  ) {
    throw new Error('EccDB Binary v3 TOC bounds or alignment are invalid')
  }
  const tocBytes =
    count > 0 ? await readExactly(file, Number(tocSize), Number(toc)) : Buffer.alloc(0)
  const chunks = new Map<number, Chunk>()
  let previousEnd = BigInt(HEADER_SIZE)
  for (let index = 0; index < count; index += 1) {
    const entry = tocBytes.subarray(index * ENTRY_SIZE, (index + 1) * ENTRY_SIZE)
    const kind = entry.readUInt32LE(0)
    const offset = entry.readBigUInt64LE(16)
    const storedSize = entry.readBigUInt64LE(24)
    const rawSize = entry.readBigUInt64LE(32)
    const codec = entry.readUInt8(8)
    if (offset % 8n || offset < previousEnd || offset + storedSize > toc) {
      throw new Error('EccDB Binary v3 chunk bounds or alignment are invalid')
    }
    if (chunks.has(kind)) throw new Error('EccDB Binary v3 contains duplicate chunks')
    if (codec === 0 && storedSize !== rawSize) {
      throw new Error('EccDB Binary v3 uncompressed chunk lengths disagree')
    }
    previousEnd = offset + storedSize
    chunks.set(kind, {
      offset: Number(offset),
      storedSize: Number(storedSize),
      rawSize,
      schema: entry.readUInt16LE(4),
      codec,
      checksum: entry.readUInt32LE(12),
    })
  }
  return chunks
}

function hasChunk(chunks: Map<number, Chunk>, kind: number): boolean {
  const entry = chunks.get(kind)
  return (
    entry !== undefined && entry.schema === 1 && entry.codec <= 2 && entry.storedSize > 0
  )
}

export async function validateEccdbSnapshot(path: string): Promise<{ hasDrc: boolean }> {
  const file = await open(path, 'r')
  try {
    const chunks = await readToc(file)
    for (const [kind, label] of [
      [GLOBAL, 'DesignGlobalPod'],
      [SYMBOLS, 'SymbolTable'],
      [RENDER, 'RenderLayerShapesPod'],
    ] as const) {
      if (!hasChunk(chunks, kind))
        throw new Error(`EccDB snapshot lacks a usable ${label} chunk`)
    }
    return { hasDrc: hasChunk(chunks, DRC) }
  } finally {
    await file.close()
  }
}

async function readChunk(
  file: FileHandle,
  chunks: Map<number, Chunk>,
  kind: number,
): Promise<Buffer> {
  const entry = chunks.get(kind)
  if (!entry || entry.schema !== 1) {
    throw new EccdbMacroSourceUnavailable(
      `EccDB macro staging chunk 0x${kind.toString(16)} is unavailable`,
    )
  }
  if (entry.codec === 1 && typeof zlib.zstdDecompressSync !== 'function') {
    throw new EccdbMacroSourceUnavailable(
      'EccDB Zstd chunks require a Node.js runtime with Zstd support',
    )
  }
  if (entry.codec > 2) {
    throw new EccdbMacroSourceUnavailable(
      `EccDB macro staging does not decode codec ${entry.codec} chunks`,
    )
  }
  if (
    entry.rawSize === 0n ||
    entry.rawSize > BigInt(bufferConstants.MAX_LENGTH) ||
    entry.storedSize > bufferConstants.MAX_LENGTH
  ) {
    throw new Error('EccDB macro staging chunk size is invalid')
  }
  const stored = await readExactly(file, entry.storedSize, entry.offset)
  if (zlib.crc32(stored) !== entry.checksum) throw new Error('EccDB chunk CRC32 mismatch')
  if (entry.codec === 0) return stored
  const options = { maxOutputLength: Number(entry.rawSize) }
  const raw =
    entry.codec === 1
      ? zlib.zstdDecompressSync(stored, options)
      : await inflateChunk(stored, options)
  if (BigInt(raw.length) !== entry.rawSize)
    throw new Error('EccDB chunk raw size does not match')
  return raw
}

function checkedOffset(bytes: Buffer, offset: bigint, size: bigint): number {
  if (offset + size > BigInt(bytes.length))
    throw new Error('EccDB section is out of bounds')
  return Number(offset)
}

function table(bytes: Buffer, headerSize: number, recordSize: number) {
  if (bytes.length < headerSize) throw new Error('EccDB table header is truncated')
  const offset = bytes.readBigUInt64LE(0)
  const count = bytes.readUInt32LE(8)
  const stride = bytes.readUInt32LE(12)
  const start = checkedOffset(bytes, offset, BigInt(count) * BigInt(stride))
  if (stride < recordSize || offset % 8n || (count !== 0 && start < headerSize)) {
    throw new Error('EccDB table offset or stride is invalid')
  }
  return { count, offsetOf: (index: number) => start + index * stride }
}

function symbolLookup(bytes: Buffer) {
  const ranges = table(bytes, 40, 16)
  const arenaSize = bytes.readBigUInt64LE(24)
  const arenaStart = checkedOffset(bytes, bytes.readBigUInt64LE(16), arenaSize)
  const arena = bytes.subarray(arenaStart, arenaStart + Number(arenaSize))
  return (id: number): string => {
    if (id === 0 || id >= ranges.count) throw new Error('EccDB symbol index is invalid')
    const row = ranges.offsetOf(id)
    const size = bytes.readUInt32LE(row + 8)
    const start = checkedOffset(arena, bytes.readBigUInt64LE(row), BigInt(size))
    return utf8.decode(arena.subarray(start, start + size))
  }
}

export async function readEccdbMacroSource(
  path: string,
  readDef?: () => Promise<DefComponents>,
) {
  const file = await open(path, 'r')
  try {
    const chunks = await readToc(file)
    const symbol = symbolLookup(await readChunk(file, chunks, SYMBOLS))
    const masterBytes = await readChunk(file, chunks, MASTERS)
    const masters = table(masterBytes, 96, 64)
    const masterNames: string[] = []
    const blockMasters = new Map<string, BlockMaster>()
    const masterSizes = new Map<string, Omit<BlockMaster, 'symmetry'>>()
    for (let index = 0; index < masters.count; index += 1) {
      const row = masters.offsetOf(index)
      const name = symbol(masterBytes.readUInt32LE(row + 8))
      const widthDbu =
        masterBytes.readInt32LE(row + 24) - masterBytes.readInt32LE(row + 16)
      const heightDbu =
        masterBytes.readInt32LE(row + 28) - masterBytes.readInt32LE(row + 20)
      const type = masterBytes.readUInt8(row + 48)
      masterNames.push(name)
      if (type >= 4 && type <= 6) {
        if (widthDbu <= 0 || heightDbu <= 0)
          throw new Error(`EccDB block master ${name} has invalid dimensions`)
        const bits = masterBytes.readUInt32LE(row + 48) >>> 8
        const symmetry = ['X', 'Y', 'R90']
          .filter((_, index) => (bits & (1 << index)) !== 0)
          .join(' ')
        blockMasters.set(name, { widthDbu, heightDbu, symmetry })
      } else if (type >= 14 && type <= 20) {
        if (widthDbu < 0 || heightDbu < 0)
          throw new Error(`EccDB standard cell ${name} has invalid dimensions`)
        masterSizes.set(name, { widthDbu, heightDbu })
      }
    }

    let defComponents: DefComponents
    try {
      const global = await readChunk(file, chunks, GLOBAL)
      const instances = await readChunk(file, chunks, INSTANCES)
      if (global.length < 208) throw new Error('EccDB DesignGlobalPod is truncated')
      const records = table(instances, 32, 48)
      if (BigInt(records.count) !== global.readBigUInt64LE(176)) {
        throw new Error('EccDB instance count does not match DesignGlobalPod')
      }
      const dbuPerMicron = global.readInt32LE(8)
      if (dbuPerMicron <= 0) throw new Error('EccDB DBU scale is invalid')
      defComponents = {
        dbuPerMicron,
        dieArea: {
          lx: global.readInt32LE(16),
          ly: global.readInt32LE(20),
          hx: global.readInt32LE(24),
          hy: global.readInt32LE(28),
        },
        components: Array.from({ length: records.count }, (_, index) => {
          const row = records.offsetOf(index)
          const master = masterNames[instances.readUInt32LE(row + 12)]
          const orient = DEF_ORIENTATIONS[instances.readUInt8(row + 40)]
          const status = instances.readUInt8(row + 41)
          if (!master || !orient || status > 3)
            throw new Error('EccDB instance record is invalid')
          return {
            name: symbol(instances.readUInt32LE(row + 8)),
            master,
            x: instances.readInt32LE(row + 16),
            y: instances.readInt32LE(row + 20),
            orient,
            placed: status !== 0,
          }
        }),
      }
    } catch (error) {
      if (!(error instanceof EccdbMacroSourceUnavailable) || !readDef) throw error
      defComponents = await readDef()
    }
    return { defComponents, blockMasters, masterSizes }
  } finally {
    await file.close()
  }
}
