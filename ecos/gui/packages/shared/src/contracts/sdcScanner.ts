export interface SdcFinding {
  primitive: string
  line: number
  column: number
}

/** Advisory scan for common Tcl primitives. Sandboxing is still required for SDC execution. */
export function scanSdc(text: string, maxFindings = Infinity): SdcFinding[] {
  const findings: SdcFinding[] = []
  const primitive =
    /(?:^|[;[{}])[ \t]*(?:::)?(file[ \t]+(?:delete|rename|copy|link)|exec|open|socket|source|load)(?=$|[\s;\]{}])/g
  for (
    let start = 0, index = 0;
    start < text.length && findings.length < maxFindings;
    index++
  ) {
    const newline = text.indexOf('\n', start)
    const end =
      newline === -1 ? text.length : newline - Number(text[newline - 1] === '\r')
    const line = text.slice(start, end)
    start = newline === -1 ? text.length : newline + 1
    if (line.trimStart().startsWith('#')) continue
    for (const match of line.matchAll(primitive)) {
      const command = (match[1] ?? '').replace(/[ \t]+/g, ' ')
      findings.push({
        primitive: command,
        line: index + 1,
        column: match.index + match[0].length - (match[1]?.length ?? 0) + 1,
      })
      if (findings.length >= maxFindings) return findings
    }
  }
  return findings
}
