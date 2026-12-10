import { expect, it } from 'vitest'
import {
  findCongestionBox,
  findCongestionDisplayBox,
  findDrcBox,
  findDrcDisplayRecord,
} from './layoutCrossProbe'

it('locates the requested DRC rule and layer in the legacy distribution', () => {
  const box = { llx: 80, lly: 50, urx: 20, ury: 70 }
  const raw = {
    drc: {
      distribution: { Spacing: { layers: { M1: { list: [] }, M2: { list: [box] } } } },
    },
  }
  expect(findDrcBox(raw, 'spacing', 'm2')).toEqual([20, 50, 80, 70])
  expect(findDrcBox(raw, 'width', 'm2')).toBeUndefined()
})

it('uses the saved coordinate mapping for the maximum finite congestion tile', () => {
  const values = '1,,3\n4,7,2\n'
  const layout =
    'pixel_row,pixel_col,grid_x,grid_y,lx,ly,ux,uy\n0,2,1,1,30,30,40,40\n1,1,0,0,10,10,20,20'
  expect(findCongestionBox(values, layout)).toEqual([10, 10, 20, 20])
  expect(findCongestionBox(values, 'x,y')).toBeUndefined()
})

it('locates the peak finite congestion tile directly from a binary ECOSDSP1 cell display', () => {
  const encoder = new TextEncoder()
  const metadata = encoder.encode(JSON.stringify({ kind: 'map', key: 'egr:union' }))
  const start = 40 + metadata.length
  const cells = [
    { row: 0, col: 0, lx: 10, ly: 20, ux: 30, uy: 40, value: 1.5 },
    { row: 0, col: 1, lx: 30, ly: 20, ux: 50, uy: 40, value: Number.NaN },
    { row: 1, col: 0, lx: 100, ly: 200, ux: 120, uy: 220, value: 9.25 },
  ]
  const bytes = new Uint8Array(start + cells.length * 32)
  bytes.set(encoder.encode('ECOSDSP1'))
  bytes.set(metadata, 40)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 1, true)
  view.setUint32(12, 1, true)
  view.setUint32(16, metadata.length, true)
  view.setUint32(20, 32, true)
  view.setBigUint64(24, BigInt(cells.length), true)
  cells.forEach((cell, idx) => {
    const offset = start + idx * 32
    view.setUint32(offset, cell.row, true)
    view.setUint32(offset + 4, cell.col, true)
    view.setInt32(offset + 8, cell.lx, true)
    view.setInt32(offset + 12, cell.ly, true)
    view.setInt32(offset + 16, cell.ux, true)
    view.setInt32(offset + 20, cell.uy, true)
    view.setFloat64(offset + 24, cell.value, true)
  })
  expect(findCongestionDisplayBox(bytes)).toEqual([100, 200, 120, 220])
  expect(findCongestionDisplayBox(bytes.subarray(0, bytes.length - 4))).toBeUndefined()
})

it('locates a packed DRC record by exact rule and layer', () => {
  const encoder = new TextEncoder()
  const packed = (word: string) => [0xa0 + word.length, ...encoder.encode(word)]
  const record = (layer: string) => [
    0x83,
    ...packed('type'),
    ...packed('Spacing'),
    ...packed('nets'),
    0x91,
    ...packed('wire'),
    ...packed('layer'),
    ...packed(layer),
  ]
  const metadata = encoder.encode(
    JSON.stringify({ key: 'drc', kind: 'drc', label: 'DRC' }),
  )
  const first = record('M1')
  const second = record('M2')
  const start = 40 + metadata.length
  const index = start + first.length + second.length
  const bytes = new Uint8Array(index + 24)
  bytes.set(encoder.encode('ECOSDSP1'))
  bytes.set(metadata, 40)
  bytes.set(first, start)
  bytes.set(second, start + first.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 1, true)
  view.setUint32(12, 2, true)
  view.setUint32(16, metadata.length, true)
  view.setBigUint64(24, 2n, true)
  view.setBigUint64(32, BigInt(index), true)
  view.setBigUint64(index + 8, BigInt(first.length), true)
  view.setBigUint64(index + 16, BigInt(first.length + second.length), true)
  expect(findDrcDisplayRecord(bytes, 'Spacing', 'M2')).toBe(1)
  expect(findDrcDisplayRecord(bytes, 'Spacing', 'M3')).toBeUndefined()
  expect(
    findDrcDisplayRecord(bytes.subarray(0, bytes.length - 1), 'Spacing', 'M2'),
  ).toBeUndefined()
})
