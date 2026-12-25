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

  it('strips a comment after an apostrophe inside an unquoted path', () => {
    // ECC's grammar only opens a quote at the start of a path token, so the
    // apostrophe in o'hare must not swallow the trailing comment.
    const lines = parseFilelistContent("src/o'hare.v#comment\n")
    expect(lines[0]).toEqual({
      kind: 'file',
      raw: "src/o'hare.v#comment",
      path: "src/o'hare.v",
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

  it('quotes a path that only contains a quote character', () => {
    // Without this the entry is written bare and read back as a truncated
    // token: "a"b.v parses as just a.
    const entry = formatFilelistEntry('src/a"b.v')
    expect(entry).toBe("'src/a\"b.v'")
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: 'src/a"b.v',
    })
  })

  it('quotes a path that starts with a quote character', () => {
    const entry = formatFilelistEntry("'foo.v")
    expect(entry).toBe('"\'foo.v"')
    expect(parseFilelistContent(entry)[0]).toEqual({
      kind: 'file',
      raw: entry,
      path: "'foo.v",
    })
  })

  it('rejects a path containing a line break', () => {
    expect(() => formatFilelistEntry('src/my\nfile.v')).toThrow('line break')
  })
})

it.each(['+incdir+top.v', '-top.v', '`top.v', '#top.v'])(
  'escapes a reserved leading character in %s',
  (path) => {
    const entry = formatFilelistEntry(path)
    expect(parseFilelistContent(entry)[0]).toMatchObject({
      kind: 'file',
      path: './' + path,
    })
  },
)

it.each(['\v', '\f', '\x1c', '\x1d', '\x1e', '\x85', '\u2028', '\u2029'])(
  'rejects ECC line separator %j',
  (separator) => {
    expect(() => formatFilelistEntry('a' + separator + 'b.v')).toThrow('line break')
  },
)
