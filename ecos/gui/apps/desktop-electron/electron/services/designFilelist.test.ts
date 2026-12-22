import { describe, expect, it } from 'vitest'
import { parseFilelistContent } from './designFilelist'

describe('parseFilelistContent', () => {
  it('keeps # inside a double-quoted path', () => {
    const lines = parseFilelistContent('"src/my#file.v"')
    expect(lines).toEqual([
      { kind: 'file', raw: '"src/my#file.v"', path: 'src/my#file.v' },
    ])
  })

  it('keeps # inside a single-quoted path', () => {
    const lines = parseFilelistContent("'src/my#file.v'")
    expect(lines).toEqual([
      { kind: 'file', raw: "'src/my#file.v'", path: 'src/my#file.v' },
    ])
  })

  it('keeps // inside a quoted path', () => {
    const lines = parseFilelistContent('"src/a//b.v"')
    expect(lines).toEqual([{ kind: 'file', raw: '"src/a//b.v"', path: 'src/a//b.v' }])
  })

  it('strips a # comment after an unquoted path', () => {
    const lines = parseFilelistContent('src/file.v # comment\n')
    expect(lines[0]).toEqual({
      kind: 'file',
      raw: 'src/file.v # comment',
      path: 'src/file.v',
    })
  })

  it('strips a // comment after an unquoted path', () => {
    const lines = parseFilelistContent('src/file.v // comment\n')
    expect(lines[0]).toEqual({
      kind: 'file',
      raw: 'src/file.v // comment',
      path: 'src/file.v',
    })
  })

  it('strips a comment after a closing quote', () => {
    const lines = parseFilelistContent('"src/file.v" # comment\n')
    expect(lines[0]).toEqual({
      kind: 'file',
      raw: '"src/file.v" # comment',
      path: 'src/file.v',
    })
  })
})
