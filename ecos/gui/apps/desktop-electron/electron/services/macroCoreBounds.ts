import { open, type FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import type { MacroRect } from '@ecos-studio/shared'

const inflatePayload = promisify(inflate)
const GEOMETRY_FILE_FLAG_ZLIB = 1

// chipgeom-format v1/v2 share the little-endian GeometryFileHeader, ShapeRecord and OwnerRef.
async function records(file: FileHandle, kind: number, size: number) {
  const header = Buffer.alloc(56)
  if ((await file.read(header, 0, 56, 0)).bytesRead !== 56)
    throw Error('Incomplete geometry sidecar')
  const version = header.readUInt32LE(8)
  const flags = header.readUInt16LE(18)
  if (
    header.readBigUInt64LE() !== 0x454347454f4d3031n ||
    (version !== 1 && version !== 2) ||
    header.readUInt16LE(16) !== kind ||
    (flags & ~GEOMETRY_FILE_FLAG_ZLIB) !== 0 ||
    header.readUInt32LE(20) !== size
  )
    throw Error('Unsupported geometry sidecar')
  const start = header.readUInt32LE(12)
  const count = Number(header.readBigUInt64LE(24))
  const payloadSize = count * size
  const fileSize = (await file.stat()).size
  if (
    start < 56 ||
    start > fileSize ||
    !Number.isSafeInteger(payloadSize) ||
    header.readBigUInt64LE(32) !== BigInt(payloadSize)
  )
    throw Error('Incomplete geometry sidecar')

  let payload: Buffer | undefined
  if (flags === GEOMETRY_FILE_FLAG_ZLIB) {
    const compressed = Buffer.alloc(fileSize - start)
    const { bytesRead } = await file.read(compressed, 0, compressed.length, start)
    if (bytesRead !== compressed.length) throw Error('Incomplete geometry sidecar')
    try {
      payload = await inflatePayload(compressed, {
        maxOutputLength: Math.max(1, payloadSize),
      })
    } catch (cause) {
      throw Error('Invalid zlib geometry sidecar', { cause })
    }
    if (payload.length !== payloadSize) throw Error('Invalid zlib geometry sidecar')
  } else if (start + payloadSize > fileSize) {
    throw Error('Incomplete geometry sidecar')
  }

  return {
    version,
    count,
    async read(index: number, buffer: Buffer, length = buffer.length) {
      const offset = index * size
      if (payload) return payload.subarray(offset, offset + length)
      if ((await file.read(buffer, 0, length, start + offset)).bytesRead !== length)
        throw Error('Incomplete geometry sidecar')
      return buffer
    },
  }
}

export async function readCoreBounds(
  shapesPath: string,
  ownersPath: string,
  dbu: number,
): Promise<MacroRect | null> {
  await using shapes = await open(shapesPath)
  await using owners = await open(ownersPath)
  const shape = await records(shapes, 2, 56),
    owner = await records(owners, 4, 40)
  if (shape.version !== owner.version) throw Error('Unsupported geometry sidecar')
  const shapeBuffer = Buffer.alloc(56 * 1024)
  const typeBuffer = Buffer.alloc(1)
  for (let i = 0; i < shape.count; i += 1024) {
    const length = Math.min(1024, shape.count - i) * 56
    const chunk = await shape.read(i, shapeBuffer, length)
    for (let j = 0; j < length; j += 56) {
      if (chunk.readUInt16LE(j + 12) !== 0 || chunk[j + 15] !== 1) continue
      const index = chunk.readUInt32LE(j + 20)
      if (index >= owner.count) throw Error('Invalid shape owner')
      const type = await owner.read(index, typeBuffer)
      if (type[0] === 2)
        return {
          lx: chunk.readInt32LE(j + 40) / dbu,
          ly: chunk.readInt32LE(j + 44) / dbu,
          hx: chunk.readInt32LE(j + 48) / dbu,
          hy: chunk.readInt32LE(j + 52) / dbu,
        }
    }
  }
  return null
}
