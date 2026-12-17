export interface DesignabilityFinding {
  severity: 'warning'
  source: 'designability'
  autoFixable: false
  file: string
  line: number
  message: string
}

const messages = {
  division:
    '检测到除法或取模运算（/ 或 %），在 55nm 工艺下可能综合出超大组合电路并拉低主频；若非必须，建议改用移位或时序迭代实现。',
  simulation:
    '检测到仿真延时（#delay）、real 类型或其他不可综合语句，综合工具会忽略或报错，流片源码请改用时钟计数器或定点整型。',
  latch:
    '组合逻辑块中存在缺少 else 的条件分支，可能综合出非预期锁存器（Latch）导致时序难以收敛，建议在块首赋默认值或补齐 else。',
  reset:
    '部分时序逻辑未检测到复位分支，上电初始态不确定，建议为控制寄存器添加同步或异步复位。',
}

// Consume comments and strings in lexical order. Keep offsets and newlines intact, even in unfinished files.
function blank(value: string) {
  return value.replace(/[^\r\n]+/g, (part) => ' '.repeat(part.length))
}

function maskTrivia(source: string) {
  const masked = source.replace(
    /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"?/g,
    blank,
  )
  // Ignore package/test program declarations outside modules. Still allow isolated RTL snippets.
  if (!/\bmodule\b/.test(masked)) return masked
  return masked.replace(/(?:^|\bendmodule\b)[\s\S]*?(?=\bmodule\b|$)/g, blank)
}

// Scan only to the end of this procedure so an adjacent block cannot supply its else or reset.
function procedureEnd(code: string, start: number) {
  const tokens = /\b(?:begin|end|always(?:_ff|_comb)?|endmodule)\b|;/g
  tokens.lastIndex = start
  let depth = 0
  for (let token; (token = tokens.exec(code)); ) {
    if (token[0] === 'begin') depth++
    else if (token[0] === 'end') depth--
    else if (token[0] !== ';') return token.index
    if (depth <= 0 && !/^\s*else\b/.test(code.slice(tokens.lastIndex)))
      return tokens.lastIndex
  }
  return code.length
}

export function analyzeRtlDesignability(
  files: ReadonlyArray<{ path: string; content: string }>,
): DesignabilityFinding[] {
  const findings: DesignabilityFinding[] = []
  for (const { path, content } of files) {
    const code = maskTrivia(content)
    const warnings = new Map<keyof typeof messages, number>()
    const constants = new Set<string>()
    for (const declaration of code.matchAll(/\b(?:localparam|parameter)\b[^;)]*/g)) {
      for (const [, name] of declaration[0].matchAll(/\b([\w$]+)\s*=(?!=)/g))
        constants.add(name)
    }
    for (const operator of code.matchAll(
      /[/%]\s*(?:\(\s*)*(?:[+-]\s*)?([a-z_$][\w$]*|\{)/gi,
    )) {
      if (!constants.has(operator[1])) {
        warnings.set('division', operator.index)
        break
      }
    }
    const simulation =
      /#\s*\d+|\b(?:real|realtime|shortreal)\s+[a-zA-Z_$]|\b(?:fork|wait|force|release)\b|\$(?:stop|finish|random|urandom)\b/.exec(
        code,
      )
    if (simulation) warnings.set('simulation', simulation.index)

    const procedures =
      /\balways_comb\b|\balways(?:_ff)?\s*@\s*(?:\(\s*\*\s*\)|\*|\(\s*(posedge|negedge)\b[^)]*\))/g
    for (let match; (match = procedures.exec(code)); ) {
      const start = procedures.lastIndex
      procedures.lastIndex = procedureEnd(code, start)
      const body = code.slice(start, procedures.lastIndex)
      if (match[1]) {
        if (
          !warnings.has('reset') &&
          /(?:^|[;:)]|\bbegin\b|\belse\b)\s*(?:[\w$.]+(?:\s*\[[^\];]+\])*|\{[^};]+\})\s*<=/.test(
            body,
          ) &&
          !/rst|reset/i.test(match[0] + body)
        ) {
          warnings.set('reset', match.index)
        }
      } else {
        const branch = body.search(/\bif\s*\(/)
        if (
          !warnings.has('latch') &&
          branch >= 0 &&
          !/\belse\b/.test(body) &&
          !/(?:<=|(?<![!<>=])=(?!=))/.test(body.slice(0, branch))
        ) {
          warnings.set('latch', start + branch)
        }
      }
    }
    let line = 1,
      offset = 0
    for (const [kind, index] of [...warnings].sort((a, b) => a[1] - b[1])) {
      while (offset < index) {
        if (code[offset] === '\n' || (code[offset] === '\r' && code[offset + 1] !== '\n'))
          line++
        offset++
      }
      findings.push({
        severity: 'warning',
        source: 'designability',
        autoFixable: false,
        file: path,
        line,
        message: messages[kind],
      })
      if (findings.length === 6) return findings
    }
  }
  return findings
}
