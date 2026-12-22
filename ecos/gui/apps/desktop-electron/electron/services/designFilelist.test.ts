import { describe, expect, it } from 'vitest'
import { formatFilelistEntry, parseFilelistContent } from './designFilelist'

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

describe('formatFilelistEntry', () => {
  it('leaves a path without whitespace or comment markers unquoted', () => {
    expect(formatFilelistEntry('src/file.v')).toBe('src/file.v')
  })

  it('quotes a whitespace path with double quotes', () => {
    expect(formatFilelistEntry('src/my file.v')).toBe('"src/my file.v"')
  })

  it('quotes a whitespace path containing " with single quotes', () => {
    expect(formatFilelistEntry('src/a "b.v')).toBe("'src/a \"b.v'")
  })

  it('quotes a # path without whitespace so it round-trips', () => {
    const entry = formatFilelistEntry('src/my#file.v')
    expect(entry).toBe('"src/my#file.v"')
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: 'src/my#file.v',
    })
  })

  it('quotes a // path without whitespace so it round-trips', () => {
    const entry = formatFilelistEntry('src/a//b.v')
    expect(entry).toBe('"src/a//b.v"')
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: 'src/a//b.v',
    })
  })

  it('round-trips a path combining whitespace, #, and a single quote', () => {
    const entry = formatFilelistEntry("src/my # 'file.v")
    expect(entry).toBe('"src/my # \'file.v"')
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: "src/my # 'file.v",
    })
  })

  it('round-trips a # path containing a double quote', () => {
    const entry = formatFilelistEntry('src/a"#file.v')
    expect(entry).toBe("'src/a\"#file.v'")
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: 'src/a"#file.v',
    })
  })

  it('round-trips a quoted path containing # and whitespace', () => {
    const entry = formatFilelistEntry('src/my #file.v')
    expect(entry).toBe('"src/my #file.v"')
    const lines = parseFilelistContent(entry)
    expect(lines[0]).toEqual({ kind: 'file', raw: entry, path: 'src/my #file.v' })
  })

  it('rejects a path that needs quoting and contains both quote types', () => {
    expect(() => formatFilelistEntry(`src/a "b' c.v`)).toThrow(
      'needs quoting but contains both quote types',
    )
  })
})
