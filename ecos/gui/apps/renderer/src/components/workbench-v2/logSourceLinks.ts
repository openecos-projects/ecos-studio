export interface LogSourceLocation {
  file: string
  line: number
}

export function projectSourcePath(
  file: string,
  projectRoot: string,
  workspacePath?: string,
) {
  const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  let path = normalize(file)
  if (/^(?:\/|[a-z]:)/i.test(path)) {
    const owner = [workspacePath, projectRoot]
      .filter((root): root is string => Boolean(root))
      .map(normalize)
      .find((root) => path.startsWith(root + '/'))
    if (!owner) return undefined
    path = path.slice(owner.length + 1)
  }
  const parts = path.split('/').filter((part) => part && part !== '.')
  return parts.length && !parts.includes('..') && !path.includes(':')
    ? parts.join('/')
    : undefined
}

const extension = '\\.(?:svh?|vh?|vhdl?|sdc|tcl|f|vlog)'
const path = '(?:[A-Za-z]:)?[\\w./\\\\~+@%-]+' + extension
const filename =
  '(?:"([^"\\r\\n]+' + extension + ")\"|'([^'\\r\\n]+" + extension + ")'|(" + path + '))'
const end = '(?=[:\\s),\\]\'"]|\\.(?:\\s|$)|$)'
const references = new RegExp(
  '(?:^|[\\s([=:])(?:' +
    filename +
    ':(\\d+)' +
    end +
    '|line\\s+(\\d+)\\s+of\\s+' +
    filename +
    end +
    ')',
  'gi',
)

export function extractLogSourceLinks(text: string): LogSourceLocation[] {
  const links = new Map<string, LogSourceLocation>()
  for (const match of text.matchAll(references)) {
    const [
      ,
      quoted,
      singleQuoted,
      unquoted,
      suffixLine,
      prefixLine,
      double,
      single,
      bare,
    ] = match
    const file = (quoted ?? singleQuoted ?? unquoted ?? double ?? single ?? bare).replace(
      /\\/g,
      '/',
    )
    const line = Number(suffixLine ?? prefixLine)
    if (Number.isSafeInteger(line) && line > 0) {
      links.set(file + ':' + line, { file, line })
    }
  }
  return [...links.values()]
}
