import {
  isAbsoluteLocalPath,
  isHdlFilePath,
  joinLocalPath,
  normalizeLocalPath,
} from '@ecos-studio/shared'

export type FilelistLine =
  | { kind: 'file'; raw: string; path: string }
  | { kind: 'other'; raw: string }

export { isHdlFilePath }

export function parseFilelistContent(content: string): FilelistLine[] {
  const lines: FilelistLine[] = []

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }

    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('`')) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }

    if (trimmed.startsWith('+incdir+')) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }

    if (trimmed.startsWith('+') || trimmed.startsWith('-')) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }

    const path = extractPathValue(trimmed)
    if (!path) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }

    lines.push({ kind: 'file', raw: rawLine, path })
  }

  return lines
}

export function serializeFilelistLines(lines: FilelistLine[]): string {
  const serialized = lines.map((line) => line.raw)
  const trailingNewline =
    serialized.length > 0 && serialized[serialized.length - 1] !== '' ? '\n' : ''
  return `${serialized.join('\n')}${trailingNewline}`
}

export function resolveFilelistPath(entryPath: string, filelistDir: string): string {
  const trimmed = entryPath.trim()
  if (isAbsoluteLocalPath(trimmed)) {
    return normalizeLocalPath(trimmed)
  }
  return joinLocalPath(filelistDir, trimmed)
}

export function formatFilelistEntry(path: string): string {
  // A leading directive character would hide this source from the reader.
  const relativePath = /^[+`#-]/.test(path) ? './' + path : path
  // Matches ECC's format_filelist_path(): a path the grammar cannot encode
  // unambiguously is rejected rather than written back in a form that parses
  // as something else.
  if (
    Array.from(relativePath).some((char) =>
      '\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029'.includes(char),
    )
  ) {
    throw new Error(`Cannot add to filelist: path contains a line break: ${relativePath}`)
  }
  // Quoting keeps parseFilelistContent() from reading the entry as a comment
  // (#, //) or splitting it at whitespace, and a stray quote character in an
  // unquoted path would be read back as the opening delimiter.
  const needsQuotes =
    /\s/.test(relativePath) ||
    relativePath.includes('#') ||
    relativePath.includes('//') ||
    relativePath.includes("'") ||
    relativePath.includes('"')
  if (!needsQuotes) return relativePath
  if (!relativePath.includes('"')) return `"${relativePath}"`
  if (!relativePath.includes("'")) return `'${relativePath}'`
  throw new Error(
    `Cannot add to filelist: path needs quoting but contains both quote types: ${relativePath}`,
  )
}

export function appendFilelistEntry(
  lines: FilelistLine[],
  relativePath: string,
): FilelistLine[] {
  const entry = formatFilelistEntry(relativePath)
  const next = [...lines]
  if (next.length > 0 && next[next.length - 1]?.raw !== '') {
    next.push({ kind: 'other', raw: '' })
  }
  next.push({ kind: 'file', raw: entry, path: relativePath })
  return next
}

export function removeFilelistEntry(
  lines: FilelistLine[],
  filelistEntry: string,
): FilelistLine[] {
  return lines.filter((line) => !(line.kind === 'file' && line.raw === filelistEntry))
}

function extractPathValue(line: string): string {
  const withoutComment = stripInlineComment(line).trim()
  if (!withoutComment) return ''

  const quote = withoutComment[0]
  if (quote === '"' || quote === "'") {
    const closingIndex = withoutComment.indexOf(quote, 1)
    if (closingIndex > 1) {
      return withoutComment.slice(1, closingIndex)
    }
    return withoutComment.slice(1)
  }

  return withoutComment.split(/\s+/)[0] ?? ''
}

function stripInlineComment(line: string): string {
  // Mirrors ECC's split_inline_comment(): a quote only opens at the start of a
  // path token, so an apostrophe inside an unquoted name (o'hare.v # rtl) does
  // not swallow the trailing comment.
  let quote: '"' | "'" | null = null
  let atTokenStart = true
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote !== null) {
      if (char === quote) quote = null
      continue
    }
    if (char === '#') return line.slice(0, index)
    if (char === '/' && line[index + 1] === '/') return line.slice(0, index)
    if (atTokenStart && (char === '"' || char === "'")) {
      quote = char
      atTokenStart = false
    } else if (/\s/.test(char)) {
      atTokenStart = true
    } else {
      atTokenStart = false
    }
  }
  return line
}
