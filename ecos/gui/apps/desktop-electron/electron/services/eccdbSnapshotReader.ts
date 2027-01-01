import { constants as bufferConstants } from 'node:buffer'
import { open, readdir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isPathWithinRoot } from './pathScope'

// Studio reads only the header and table of contents. The native session
// owns placement, master geometry, symmetry and standard-cell staging.
const HEADER_SIZE = 64
const ENTRY_SIZE = 40
const BUNDLE_DOMAIN = 4
const MAGIC = Buffer.from('ECCDB\x03\x00\x00', 'latin1')
const DOMAIN_MAGIC = Buffer.from('IEDAEDB\x00', 'latin1')
const DOMAIN_SCHEMAS = [0, 13, 7, 23] as const
const SYMBOLS = 0x0001
const MASTERS = 0x0005
const GLOBAL = 0x0006
const INSTANCES = 0x0008
const DRC = 0x000e

interface Chunk {
  schema: number
  minor: number
  codec: number
}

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

function missingSnapshot(error: NodeJS.ErrnoException): undefined {
  if (error.code === 'ENOENT') return undefined
  throw error
}

export async function findEccdbSnapshot(
  outputDirectory: string,
  projectPath: string,
  declaredPath?: string,
): Promise<string | undefined> {
  if (declaredPath)
    return resolveSnapshotFile(declaredPath, projectPath).catch(missingSnapshot)
  const resolvedDirectory = await realpath(outputDirectory).catch(missingSnapshot)
  if (!resolvedDirectory) return undefined
  if (!isPathWithinRoot(resolvedDirectory, await realpath(projectPath))) {
    throw new Error(`Snapshot directory is outside the project path: ${outputDirectory}`)
  }
  const entries = await readdir(resolvedDirectory, { withFileTypes: true })
  const canonical = entries.find((entry) => entry.name === 'design.edb')
  const alternatives = entries.filter(
    (entry) =>
      (entry.isFile() || entry.isSymbolicLink()) &&
      entry.name.toLowerCase().endsWith('.edb') &&
      !/^route-before-\d+\.edb$/i.test(entry.name) &&
      entry.name !== 'tech.edb' &&
      entry.name !== 'library.edb',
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

export async function findEccdbDomains(
  designPath: string,
  projectPath: string,
): Promise<[string, string, string] | undefined> {
  const isDesign = await readDomainHeader(designPath, 3, true)
  if (!isDesign) return undefined
  const directory = dirname(designPath)
  const technology = await resolveSnapshotFile(join(directory, 'tech.edb'), projectPath)
  const library = await resolveSnapshotFile(join(directory, 'library.edb'), projectPath)
  await Promise.all([readDomainHeader(technology, 1), readDomainHeader(library, 2)])
  return [technology, library, designPath]
}

async function readDomainHeader(
  path: string,
  kind: number,
  allowOtherFormat = false,
): Promise<boolean> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(32)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (allowOtherFormat && !header.subarray(0, 8).equals(DOMAIN_MAGIC)) return false
    const { size } = await file.stat({ bigint: true })
    if (
      bytesRead !== header.length ||
      !header.subarray(0, 8).equals(DOMAIN_MAGIC) ||
      header.readUInt32LE(8) !== 2 ||
      header.readUInt32LE(12) !== header.length ||
      header.readUInt32LE(16) !== kind ||
      header.readUInt32LE(20) !== DOMAIN_SCHEMAS[kind] ||
      header.readBigUInt64LE(24) !== size - BigInt(header.length)
    ) {
      throw new Error(`Invalid ECCDB native domain file: ${path}`)
    }
    return true
  } finally {
    await file.close()
  }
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
  if (header.readUInt16LE(12) !== BUNDLE_DOMAIN) {
    throw new Error('ChipViewer requires an ECCDB bundle')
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
      schema: entry.readUInt16LE(4),
      minor: entry.readUInt16LE(6),
      codec,
    })
  }
  return chunks
}

function hasChunk(chunks: Map<number, Chunk>, kind: number, minor?: number): boolean {
  const entry = chunks.get(kind)
  return (
    entry !== undefined &&
    entry.schema === 1 &&
    entry.codec <= 2 &&
    (minor === undefined || entry.minor === minor)
  )
}

export async function validateEccdbSnapshot(path: string): Promise<{ hasDrc: boolean }> {
  const file = await open(path, 'r')
  try {
    const chunks = await readToc(file)
    for (const [kind, label, minor] of [
      [SYMBOLS, 'SymbolTable'],
      [0x0002, 'TechLayersPod'],
      [0x0003, 'TechViasPod'],
      [0x0004, 'LibSitesPod'],
      [MASTERS, 'LibMastersPod', 1],
      [GLOBAL, 'DesignGlobalPod'],
      [0x0007, 'DesignFloorplanPod', 3],
      [INSTANCES, 'DesignInstancesPod', 1],
      [0x0009, 'DesignNetlistCsrPod', 2],
      [0x000a, 'DesignCompactRouting'],
      [0x000b, 'DesignGeometryPod', 2],
      [0x1001, 'TechRulesOpaque', 1],
      [0x1002, 'DesignPinAccessOpaque'],
      [0x1003, 'DesignHierOpaque'],
    ] as const) {
      if (!hasChunk(chunks, kind, minor))
        throw new Error(`EccDB snapshot lacks a usable ${label} chunk`)
    }
    return { hasDrc: hasChunk(chunks, DRC) }
  } finally {
    await file.close()
  }
}
