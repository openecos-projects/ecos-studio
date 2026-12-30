import { redactSecrets } from '../copilot/copilotRedaction'
import { redactCredentials } from '../errorEnvelope'

// A single slash followed by an operand is often division. Require a
// directory separator after the first POSIX component unless a flag owns it.
const drive = String.raw`[a-zA-Z]:[\\/]`
const sharePart = String.raw`[^\\/\s"'<>;,，；()]+`
const share = String.raw`${sharePart}[\\/]${sharePart}`
const flag = String.raw`(?:-isystem|-I|-L|--include=)`
const boundary = String.raw`(?<![\w.)\]$\x60/\\])`
const extension = String.raw`\.(?:[sS]?[vV][hH]?|[fF][iI][lL][eE][lL][iI][sS][tT]|[fF][lL]?|[sS][dD][cC]|[vV][cC][dD]|[tT][oO][mM][lL]|[jJ][sS][oO][nN]|[lL][oO][gG]|[tT][cC][lL])(?=[\s"'<>;,，；:)\]]|$)`
// Both directories and extension-terminated filenames may contain punctuation
// and spaces. Don't cross a completed path, a new argument or an RTL statement.
const statement = [
  String.raw`assign[ \t]+[\w$.[\]:]+[ \t]*=`,
  String.raw`(?:wire|reg|logic|localparam|parameter|input|output|inout)\b[^./\\\r\n]*[=;,)]`,
  String.raw`(?:if|for|while|case)[ \t]*\(`,
  String.raw`(?:always|initial|module|endmodule|return)\b[^./\\\r\n]*[;(@]`,
  String.raw`[a-zA-Z_][\w$.[\]:]*[ \t]*(?:<=?|=(?!=))[ \t]`,
].join('|')
const nextRoot = String.raw`(?:${drive}|\\\\|\/\/|\/(?![/*\s]))`
const terminator = String.raw`;(?=[ \t]*(?:[\r\n]|$|${statement}|${nextRoot}|${flag}))`
const stop = String.raw`(?!${extension}|${drive}|[ \t](?:${flag}|[\\/]|(?:[+*%=!<>&|^?]|==|!=|<=|>=|&&|\|\|)[ \t])|${terminator})`
const component = String.raw`${stop}[^\r\n"<>|?*:\\/]`
const directory = String.raw`(?:${component})+[\\/]`
const posix = String.raw`\/(?![/*\s])(?:${stop}[^\s\r\n"<>|?*:\\/])+\/`
// Only allow spaces in the first component when quotes or an extension identify a path.
const spacedPosix = String.raw`\/(?![/*\s])(?:${component})+\/`
const quotedRoot = String.raw`(?:${drive}|(?:\\\\|\/\/)${share}|${spacedPosix})`
const doubleQuoted = new RegExp(String.raw`"${quotedRoot}[^"\r\n]*"`, 'g')
const singleQuoted = new RegExp(String.raw`'${quotedRoot}[^'\r\n]*'`, 'g')

// Require a path beyond //host/share so compact line comments stay intact.
const network = String.raw`(?:\\\\${share}[\\/]?|\/\/${share}[\\/])`
const filename = String.raw`(?:${component})*${extension}`
const root = String.raw`(?:${drive}|${network}|${posix}|${spacedPosix}(?=(?:${directory})*${filename}))`
const start = String.raw`${boundary}(?:(${flag})(?:${root}|\/(?![/*\s]))|${root})`
const token = String.raw`(?:[^\s"<>;,，；:)\[\]|?*\\/]|\[[^\]\r\n"<>|?*\\/]+\])+`
const hostPath = new RegExp(
  String.raw`${start}(?:${directory})*(?:${filename}|${token})?`,
  'g',
)

const explicitRoot = /^(?:[a-zA-Z]:[\\/]|\\\\|\/\/)/
const divisionChain = /^(?:\/[A-Za-z0-9_$]+(?:\[[A-Za-z0-9_$:+\-* \t]+\])?){2,}$/
const unixRoot = /^\/(?:Users|home|Volumes|cygdrive|wsl)\//i
const expressionWithOperand =
  /(?:\b(?:assign|wire|reg|logic|localparam|parameter|return|if|else|while|for|case)\b|<=|==|!=|>=|=(?!=)|[+\-*%&|^?:])[ \t]*(?:[\w$.')\]]|\[[^\]\r\n]+\])+(?:[ \t]*\/[ \t]*(?:[\w$.')\]]|\[[^\]\r\n]+\])+)*[ \t]+$/

function isRtlDivisionContext(full: string, offset: number, match: string) {
  const lineStart =
    Math.max(full.lastIndexOf('\n', offset), full.lastIndexOf('\r', offset)) + 1
  const linePrefix = full.slice(lineStart, offset)
  const comment = linePrefix.lastIndexOf('//')
  const clause = linePrefix.slice(
    Math.max(comment < 0 ? 0 : comment + 2, linePrefix.lastIndexOf(';') + 1),
  )
  // A chain may itself be the left operand. Only cues in the current
  // statement or comment can distinguish that operand from ordinary prose.
  if (!/[\w$.)\]][ \t]+$/.test(clause)) return false
  // Treat a closed group as one operand. Operators inside a completed
  // diagnostic such as "Error (1+2)" cannot introduce a division outside it.
  const groups: string[] = []
  let outer = ''
  for (const ch of clause) {
    if (ch === '(' || ch === '[') {
      groups.push(outer + ch)
      outer = ''
    } else if (ch === ')' || ch === ']') {
      outer = (groups.pop()?.slice(0, -1) ?? outer) + ch
    } else outer += ch
  }
  if (expressionWithOperand.test(outer)) return true
  if (!groups.length) return false
  const suffix = full.slice(offset + match.length)
  if (/^[ \t]*(?:[+\-*%&|^?]|==|!=|<=|>=|&&|\|\||[<>](?!=))/.test(suffix)) return true
  // Without another HDL cue, preserve only compact calls and indices with
  // single-variable operands (foo(a /b/c), arr[i /d/e]). Diagnostic labels
  // can also touch the opening delimiter, as in warning(from /corp/private).
  const inner = groups[groups.length - 1]
  if (
    /^[ \t]*[a-zA-Z_$][\w$.]*[([]$/.test(inner) &&
    /^[ \t]*[\w$][ \t]+$/.test(outer) &&
    /^(?:\/[\w$]){2,}$/.test(match) &&
    (inner.endsWith('(') ? /^[ \t]*\)/ : /^[ \t]*\]/).test(suffix)
  )
    return true
  return groups.some(
    (group) =>
      /\b(?:if|while|case|for)[ \t]*\($/.test(group) ||
      (!/^[ \t]*\w+:[ \t]*[([]$/.test(group) &&
        expressionWithOperand.test(group.slice(0, -1) + ') ')),
  )
}

export function redactHostPaths(text: string) {
  return text
    .replace(doubleQuoted, '"[PATH]"')
    .replace(singleQuoted, "'[PATH]'")
    .replace(hostPath, (match, flagMatch, offset, full) => {
      if (flagMatch || explicitRoot.test(match)) return (flagMatch ?? '') + '[PATH]'
      if (
        divisionChain.test(match) &&
        !unixRoot.test(match) &&
        isRtlDivisionContext(full, offset, match)
      )
        return match
      return '[PATH]'
    })
}

// Strip complete headers before generic token redaction can separate a scheme
// from its credentials. Digest and AWS signatures may span several parameters.
export function cleanOutbound(text: string, key: string | null) {
  const sanitized = text
    .replace(/\b(?:proxy-)?authorization["']?[ \t]*[:=][^\r\n]*/gi, '[REDACTED]')
    .replace(
      /(?<![\w-])(?:[\w-]+[_-])?(?:password|token|secret|api[_-]?key|private[_-]?key|secret[_-]?access[_-]?key|cookie|accessToken|refreshToken)["']?[ \t]*[:=][ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;}]+)/gi,
      '[REDACTED]',
    )
  return redactHostPaths(redactCredentials(redactSecrets(sanitized, key)))
}
