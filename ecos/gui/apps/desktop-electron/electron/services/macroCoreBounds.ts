import { open, type FileHandle } from 'node:fs/promises'
import type { MacroRect } from '@ecos-studio/shared'

// chipgeom-format v1 little-endian GeometryFileHeader, ShapeRecord and OwnerRef.
async function records(file: FileHandle, kind: number, size: number) {
  const header = Buffer.alloc(56)
  await file.read(header, 0, 56, 0)
  if (
    header.readBigUInt64LE() !== 0x454347454f4d3031n ||
    header.readUInt32LE(8) !== 1 ||
    header.readUInt16LE(16) !== kind ||
    header.readUInt32LE(20) !== size
  )
    throw Error('Unsupported geometry sidecar')
  const start = header.readUInt32LE(12),
    count = Number(header.readBigUInt64LE(24))
  if (
    start < 56 ||
    !Number.isSafeInteger(count) ||
    start + count * size > (await file.stat()).size
  )
    throw Error('Incomplete geometry sidecar')
  return { start, count }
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
  const chunk = Buffer.alloc(56 * 1024),
    type = Buffer.alloc(1)
  for (let i = 0; i < shape.count; i += 1024) {
    const length = Math.min(1024, shape.count - i) * 56
    if ((await shapes.read(chunk, 0, length, shape.start + i * 56)).bytesRead !== length)
      throw Error('Incomplete shapes')
    for (let j = 0; j < length; j += 56) {
      if (chunk.readUInt16LE(j + 12) !== 0 || chunk[j + 15] !== 1) continue
      const index = chunk.readUInt32LE(j + 20)
      if (index >= owner.count) throw Error('Invalid shape owner')
      if ((await owners.read(type, 0, 1, owner.start + index * 40)).bytesRead !== 1)
        throw Error('Incomplete owners')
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
