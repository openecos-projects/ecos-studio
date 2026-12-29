import { describe, expect, it } from 'vitest'
import { RtlHistory } from './rtlHistory'

const origin = { path: '/rtl/top.sv', line: 12, column: 7, endColumn: 10 }
const child = { ...origin, path: '/rtl/core.sv' }
const leaf = { ...origin, path: '/rtl/alu.sv' }

describe('RTL navigation history', () => {
  it('restores exact positions in both directions, including same-file jumps', () => {
    const history = new RtlHistory()
    const second = { ...origin, column: 13, endColumn: 15 }
    expect(history.canBack).toBe(false)
    history.record(origin)
    history.record(second)
    expect(history.canForward).toBe(false)
    expect(history.move(-1, child)).toEqual(second)
    expect(history.canBack).toBe(true)
    expect(history.canForward).toBe(true)
    expect(history.move(-1, second)).toEqual(origin)
    expect(history.move(-1, origin)).toBeUndefined()
    expect(history.move(1, origin)).toEqual(second)
    expect(history.move(1, second)).toEqual(child)
    expect(history.canForward).toBe(false)
    history.clear()
    expect(history.move(-1, child)).toBeUndefined()
    expect(history.canBack).toBe(false)
  })

  it('drops forward history when a new jump branches from a restored location', () => {
    const history = new RtlHistory()
    history.record(origin)
    history.record(child)
    expect(history.move(-1, leaf)).toEqual(child)
    history.record(child)
    expect(history.canForward).toBe(false)
    expect(history.move(1, origin)).toBeUndefined()
    expect(history.move(-1, origin)).toEqual(child)
  })

  it('deduplicates the same cursor, skips a current entry and stores snapshots', () => {
    const history = new RtlHistory()
    const cursor = { ...origin }
    history.record({ ...origin, endColumn: origin.column })
    history.record(cursor)
    cursor.line++
    history.record(child)
    expect(history.move(-1, child)).toEqual(origin)
    expect(history.canBack).toBe(false)
    history.clear()
    expect(history.canForward).toBe(false)
  })
})
