import type { ChipViewerBoundingBox } from '@ecos-studio/shared'

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

export function findDrcBox(
  raw: unknown,
  rule: string,
  layer: string,
): ChipViewerBoundingBox | undefined {
  const distribution = object(object(object(raw)?.drc)?.distribution)
  const type = Object.keys(distribution ?? {}).find(
    (key) => key.toLowerCase() === rule.toLowerCase(),
  )
  const layers = type ? object(object(distribution?.[type])?.layers) : undefined
  const key = Object.keys(layers ?? {}).find(
    (key) => key.toLowerCase() === layer.toLowerCase(),
  )
  const rows = key ? object(layers?.[key])?.list : undefined
  if (!Array.isArray(rows)) return
  for (const value of rows) {
    const row = object(value)
    const [x1, y1, x2, y2] = [row?.llx, row?.lly, row?.urx, row?.ury].map(Number)
    if ([x1, y1, x2, y2].every(Number.isFinite))
      return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
  }
}

// ECC geometry manifests can point to indexed MessagePack display records.
// Decode only the two string fields used to locate a DRC record.
export function findDrcDisplayRecord(
  bytes: Uint8Array,
  rule: string,
  layer: string,
): number | undefined {
  const decoder = new TextDecoder()
  if (bytes.length < 40 || decoder.decode(bytes.subarray(0, 8)) !== 'ECOSDSP1') return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    view.getUint32(8, true) !== 1 ||
    view.getUint32(12, true) !== 2 ||
    view.getUint32(20, true) !== 0
  )
    return
  const start = 40 + view.getUint32(16, true)
  const count = Number(view.getBigUint64(24, true))
  const index = Number(view.getBigUint64(32, true))
  if (
    !Number.isSafeInteger(count) ||
    !Number.isSafeInteger(index) ||
    index < start ||
    index + (count + 1) * 8 !== bytes.length
  )
    return
  try {
    const metadata = object(JSON.parse(decoder.decode(bytes.subarray(40, start))))
    if (metadata?.kind !== 'drc') return
  } catch {
    return
  }
  for (let i = 0; i < count; i++) {
    const first = start + Number(view.getBigUint64(index + i * 8, true))
    const last = start + Number(view.getBigUint64(index + (i + 1) * 8, true))
    if (first < start || last > index || first >= last) return
    const fields = decodeDrcFields(bytes.subarray(first, last), decoder)
    if (
      fields?.type?.toLowerCase() === rule.toLowerCase() &&
      fields?.layer?.toLowerCase() === layer.toLowerCase()
    )
      return i
  }
}

function decodeDrcFields(bytes: Uint8Array, decoder: TextDecoder) {
  let cursor = 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  function count(size: number) {
    const value =
      size === 1
        ? view.getUint8(cursor)
        : size === 2
          ? view.getUint16(cursor)
          : view.getUint32(cursor)
    cursor += size
    return value
  }
  function read(depth: number, strings = false): string | undefined {
    if (depth > 32 || cursor >= bytes.length) throw new Error('Invalid display record.')
    const tag = count(1)
    if ((tag & 0xe0) === 0xa0 || tag === 0xd9 || tag === 0xda || tag === 0xdb) {
      const length = tag < 0xd9 ? tag & 31 : count(1 << (tag - 0xd9))
      const end = cursor + length
      if (end > bytes.length) throw new Error('Truncated string in display record.')
      const value = strings ? decoder.decode(bytes.subarray(cursor, end)) : undefined
      cursor = end
      return value
    }
    if (tag <= 0x7f || tag >= 0xe0 || tag === 0xc0 || tag === 0xc2 || tag === 0xc3) return
    if ((tag & 0xf0) === 0x90 || (tag & 0xf0) === 0x80 || (tag >= 0xdc && tag <= 0xdf)) {
      const length = tag < 0xdc ? tag & 15 : count(tag % 2 ? 4 : 2)
      const items = (tag & 0xf0) === 0x80 || tag >= 0xde ? length * 2 : length
      for (let i = 0; i < items; i++) read(depth + 1)
      return
    }
    if (tag >= 0xcc && tag <= 0xd3) {
      cursor += 1 << ((tag - 0xcc) % 4)
      return
    }
    if (tag === 0xca || tag === 0xcb) {
      cursor += tag === 0xca ? 4 : 8
      return
    }
    if (tag >= 0xc4 && tag <= 0xc6) {
      const length = count(1 << (tag - 0xc4))
      cursor += length
      return
    }
    throw new Error('Unsupported display record value.')
  }
  try {
    const tag = count(1)
    const length =
      tag === 0xde
        ? count(2)
        : tag === 0xdf
          ? count(4)
          : (tag & 0xf0) === 0x80
            ? tag & 15
            : 0
    const fields: { type?: string; layer?: string } = {}
    for (let i = 0; i < length; i++) {
      const key = read(0, true)
      if (key === 'type' || key === 'layer') fields[key] = read(0, true)
      else read(0)
      if (fields.type && fields.layer) return fields
    }
  } catch {
    return undefined
  }
}

export function findCongestionDisplayBox(
  bytes: Uint8Array,
): ChipViewerBoundingBox | undefined {
  const decoder = new TextDecoder()
  if (bytes.length < 40 || decoder.decode(bytes.subarray(0, 8)) !== 'ECOSDSP1') return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    view.getUint32(8, true) !== 1 ||
    view.getUint32(12, true) !== 1 ||
    view.getUint32(20, true) !== 32
  )
    return
  const start = 40 + view.getUint32(16, true)
  const count = Number(view.getBigUint64(24, true))
  if (!Number.isSafeInteger(count) || start + count * 32 > bytes.length) return
  let maximum = -Infinity
  let result: ChipViewerBoundingBox | undefined
  for (let i = 0; i < count; i++) {
    const offset = start + i * 32
    const lx = view.getInt32(offset + 8, true)
    const ly = view.getInt32(offset + 12, true)
    const ux = view.getInt32(offset + 16, true)
    const uy = view.getInt32(offset + 20, true)
    const value = view.getFloat64(offset + 24, true)
    if (Number.isFinite(value) && value > maximum && lx <= ux && ly <= uy) {
      maximum = value
      result = [lx, ly, ux, uy]
    }
  }
  return result
}

export function findCongestionBox(
  values: string,
  layout: string,
): ChipViewerBoundingBox | undefined {
  const rows = values
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(','))
  const [header, ...positions] = layout.trim().split(/\r?\n/)
  const names = header.split(',').map((name) => name.trim())
  const indices = ['pixel_row', 'pixel_col', 'lx', 'ly', 'ux', 'uy'].map((name) =>
    names.indexOf(name),
  )
  if (indices.some((index) => index < 0)) return
  let maximum = -Infinity
  let result: ChipViewerBoundingBox | undefined
  for (const position of positions) {
    const fields = position.split(',')
    const [row, col, lx, ly, ux, uy] = indices.map((index) =>
      fields[index]?.trim() ? Number(fields[index]) : NaN,
    )
    const cell = rows[row]?.[col]?.trim()
    if (!cell) continue
    const value = Number(cell)
    if (
      [lx, ly, ux, uy, value].every(Number.isFinite) &&
      value > maximum &&
      lx <= ux &&
      ly <= uy
    ) {
      maximum = value
      result = [lx, ly, ux, uy]
    }
  }
  return result
}
