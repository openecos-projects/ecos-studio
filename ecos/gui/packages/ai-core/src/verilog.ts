// Consume comments and strings in lexical order. Keep offsets and newlines intact, even in unfinished files.
export function blank(value: string) {
  return value.replace(/[^\r\n]+/g, (part) => ' '.repeat(part.length))
}

export function maskVerilogTrivia(source: string) {
  return source.replace(
    /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"?/g,
    blank,
  )
}
export interface MpcValidationIssue {
  severity: 'error' | 'warning'
  code: string
  message: string
  file?: string
  hint?: string
}

export interface MpcPortSpec {
  readonly name: string
  readonly direction: 'input' | 'output' | 'inout'
  readonly width: number
  readonly msb?: number
  readonly lsb?: number
  readonly description?: string
}

export const MPC66_V1_DEFAULT_TOP = 'MacroTop' as const
export const MPC66_V1_PORTS: readonly MpcPortSpec[] = [
  {
    name: 'clock',
    direction: 'input',
    width: 1,
    description: '设计工作时钟，可被外部停止',
  },
  {
    name: 'reset',
    direction: 'input',
    width: 1,
    description: '高有效复位',
  },
  {
    name: 'io_in',
    direction: 'input',
    width: 66,
    msb: 65,
    lsb: 0,
    description: '外部引脚输入向量 [65:0]',
  },
  {
    name: 'io_out',
    direction: 'output',
    width: 66,
    msb: 65,
    lsb: 0,
    description: '输出数据向量 [65:0]',
  },
  {
    name: 'io_oe',
    direction: 'output',
    width: 66,
    msb: 65,
    lsb: 0,
    description: '逐位输出使能向量 [65:0]，1 为驱动',
  },
] as const

export interface ParsedRtlPort {
  name: string
  direction: 'input' | 'output' | 'inout' | 'unknown'
  width: number | null
  msb: number | null
  lsb: number | null
}

export interface ExtractedModule {
  name: string
  file: string
  hasParamHeader: boolean
  portListRaw: string
  bodyRaw: string
  start: number
  end: number
  complete: boolean
}

function extractBalanced(
  source: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): {
  content: string
  endIndex: number
} | null {
  if (source[openIndex] !== openChar) return null
  let depth = 0
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]
    if (ch === openChar) depth++
    else if (ch === closeChar) {
      depth--
      if (depth === 0) {
        return { content: source.slice(openIndex + 1, i), endIndex: i }
      }
    }
  }
  return null
}

export function extractModulesFromSource(
  file: string,
  rawSource: string,
): ExtractedModule[] {
  const clean = maskVerilogTrivia(rawSource)
  const modules: ExtractedModule[] = []
  const moduleRe = /\bmodule\s+(?:(?:automatic|static)\s+)?([A-Za-z_][A-Za-z0-9_$]*)/g
  let match: RegExpExecArray | null

  while ((match = moduleRe.exec(clean)) !== null) {
    const name = match[1]
    let cursor = match.index + match[0].length
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++

    let hasParamHeader = false
    if (clean[cursor] === '#') {
      hasParamHeader = true
      cursor++
      while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
      if (clean[cursor] === '(') {
        const balanced = extractBalanced(clean, cursor, '(', ')')
        if (!balanced) continue
        cursor = balanced.endIndex + 1
        while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
      }
    }

    let portListRaw = ''
    if (clean[cursor] === '(') {
      const balanced = extractBalanced(clean, cursor, '(', ')')
      if (!balanced) continue
      portListRaw = balanced.content
      cursor = balanced.endIndex + 1
    }

    const semiIdx = clean.indexOf(';', cursor)
    if (semiIdx === -1) continue
    const bodyStart = semiIdx + 1
    const endMatch = /\bendmodule\b/g
    endMatch.lastIndex = bodyStart
    const endExec = endMatch.exec(clean)
    const bodyEnd = endExec ? endExec.index : clean.length
    const bodyRaw = clean.slice(bodyStart, bodyEnd)

    modules.push({
      name,
      file,
      hasParamHeader,
      portListRaw,
      bodyRaw,
      start: match.index,
      end: endExec ? endMatch.lastIndex : clean.length,
      complete: !!endExec,
    })

    if (endExec) {
      moduleRe.lastIndex = endExec.index + endExec[0].length
    }
  }

  return modules
}

function parsePackedRange(
  segment: string,
): { width: number; msb: number; lsb: number } | null {
  const rangeMatch = /\[\s*(\d+)\s*:\s*(\d+)\s*\]/.exec(segment)
  if (!rangeMatch) return null
  const msb = Number(rangeMatch[1])
  const lsb = Number(rangeMatch[2])
  if (!Number.isInteger(msb) || !Number.isInteger(lsb)) return null
  return { width: Math.abs(msb - lsb) + 1, msb, lsb }
}

export function parseModulePorts(mod: ExtractedModule): ParsedRtlPort[] {
  const entries = mod.portListRaw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

  const ansiDetected = entries.some((entry) => /\b(input|output|inout)\b/.test(entry))
  const ports: ParsedRtlPort[] = []

  if (ansiDetected) {
    let currentDir: ParsedRtlPort['direction'] = 'unknown'
    let currentRange: { width: number; msb: number; lsb: number } | null = null

    for (const entry of entries) {
      const dirMatch = /\b(input|output|inout)\b/.exec(entry)
      if (dirMatch) {
        currentDir = dirMatch[1] as 'input' | 'output' | 'inout'
        currentRange = parsePackedRange(entry)
      } else {
        const localRange = parsePackedRange(entry)
        if (localRange) currentRange = localRange
      }

      // Extract trailing identifier (ignore default assignments)
      const withoutDefault = entry.split('=')[0].trim()
      const nameMatch = /([A-Za-z_][A-Za-z0-9_$]*)\s*$/.exec(withoutDefault)
      if (!nameMatch) continue
      const name = nameMatch[1]
      ports.push({
        name,
        direction: currentDir,
        width: currentRange ? currentRange.width : 1,
        msb: currentRange ? currentRange.msb : null,
        lsb: currentRange ? currentRange.lsb : null,
      })
    }
    return ports
  }

  // Non-ANSI Verilog-1995 style: parse port names from header and directions/widths from body
  const declaredNames = entries
    .map((entry) => {
      const m = /^([A-Za-z_][A-Za-z0-9_$]*)$/.exec(entry)
      return m ? m[1] : null
    })
    .filter((name): name is string => name !== null)

  const bodyDecls = new Map<string, ParsedRtlPort>()
  const declRe = /\b(input|output|inout)\b([^;]*);/g
  let declMatch: RegExpExecArray | null
  while ((declMatch = declRe.exec(mod.bodyRaw)) !== null) {
    const dir = declMatch[1] as 'input' | 'output' | 'inout'
    const rest = declMatch[2]
    const range = parsePackedRange(rest)
    const stripped = rest
      .replace(/\[\s*\d+\s*:\s*\d+\s*\]/g, ' ')
      .replace(/\b(wire|reg|logic|signed|unsigned)\b/g, ' ')
    for (const token of stripped.split(',')) {
      const m = /([A-Za-z_][A-Za-z0-9_$]*)\s*$/.exec(token.trim())
      if (!m) continue
      bodyDecls.set(m[1], {
        name: m[1],
        direction: dir,
        width: range ? range.width : 1,
        msb: range ? range.msb : null,
        lsb: range ? range.lsb : null,
      })
    }
  }

  for (const name of declaredNames) {
    ports.push(
      bodyDecls.get(name) ?? {
        name,
        direction: 'unknown',
        width: null,
        msb: null,
        lsb: null,
      },
    )
  }

  return ports
}

export function validateMpc66RtlStatic(
  rtlSources: Readonly<Record<string, string>>,
  expectedTop?: string | null,
): { topModule: string | null; ports: ParsedRtlPort[]; issues: MpcValidationIssue[] } {
  const issues: MpcValidationIssue[] = []
  const allModules: ExtractedModule[] = []

  for (const [file, content] of Object.entries(rtlSources)) {
    allModules.push(...extractModulesFromSource(file, content))
  }

  if (allModules.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MPC66_NO_MODULE_FOUND',
      message: '未在 RTL 源码中检测到任何 module 声明。',
      hint: '请至少提供一个遵循 mpc66-v1 五端口规范的顶层模块。',
    })
    return { topModule: null, ports: [], issues }
  }

  const targetName = expectedTop?.trim()
  let topMod: ExtractedModule | undefined
  if (targetName) {
    topMod = allModules.find((mod) => mod.name === targetName)
    if (!topMod) {
      const available = allModules.map((mod) => mod.name).join(', ')
      issues.push({
        severity: 'error',
        code: 'MPC66_TOP_MODULE_NOT_FOUND',
        message: `未找到声明的顶层模块 "${targetName}"。`,
        hint: `当前源码中的模块：${available}。请检查 macro.json.top 与 RTL 模块名是否一致。`,
      })
      return { topModule: null, ports: [], issues }
    }
  } else {
    topMod = allModules.find((mod) => mod.name === MPC66_V1_DEFAULT_TOP) ?? allModules[0]
  }

  return validateMpc66Module(topMod)
}

function matchesWidth(actual: ParsedRtlPort, spec: MpcPortSpec) {
  return (
    actual.width === spec.width &&
    (spec.width === 1 || (actual.msb === spec.msb && actual.lsb === spec.lsb))
  )
}

export function matchesMpc66Signature(ports: ParsedRtlPort[]) {
  return (
    ports.length === MPC66_V1_PORTS.length &&
    MPC66_V1_PORTS.every((spec) =>
      ports.some(
        (port) =>
          port.name === spec.name &&
          port.direction === spec.direction &&
          matchesWidth(port, spec),
      ),
    )
  )
}

function validateMpc66Module(topMod: ExtractedModule) {
  const issues: MpcValidationIssue[] = []
  // Per mpc66-v1 contract: no overridable parameters on top module (localparam is fine)
  const hasBodyParameter = /\bparameter\b/.test(topMod.bodyRaw)
  if (topMod.hasParamHeader || hasBodyParameter) {
    issues.push({
      severity: 'error',
      code: 'MPC66_TOP_HAS_PARAMETERS',
      file: topMod.file,
      message: `顶层模块 "${topMod.name}" 不能包含可覆盖的 parameter 声明。`,
      hint: '请将顶层参数固化为 localparam 或在子模块中例化固定参数。',
    })
  }

  const ports = parseModulePorts(topMod)
  const portByName = new Map<string, ParsedRtlPort>()
  for (const port of ports) {
    if (portByName.has(port.name))
      issues.push({
        severity: 'error',
        code: 'MPC66_DUPLICATE_PORT',
        file: topMod.file,
        message: `端口 "${port.name}" 重复声明。`,
      })
    portByName.set(port.name, port)
    if (port.direction === 'inout') {
      issues.push({
        severity: 'error',
        code: 'MPC66_INOUT_FORBIDDEN',
        file: topMod.file,
        message: `端口 "${port.name}" 使用了禁止的 inout 方向。`,
        hint: 'mpc66-v1 使用 io_in/io_out/io_oe 三向量表达双向 IO，禁止顶层 inout。',
      })
    }
  }

  const expectedByName = new Map(MPC66_V1_PORTS.map((spec) => [spec.name, spec]))

  for (const spec of MPC66_V1_PORTS) {
    const actual = portByName.get(spec.name)
    if (!actual) {
      issues.push({
        severity: 'error',
        code: 'MPC66_MISSING_PORT',
        file: topMod.file,
        message: `顶层模块 "${topMod.name}" 缺少必需端口 "${spec.name}"（${spec.direction}${spec.width > 1 ? ` [${spec.msb}:${spec.lsb}]` : ''}）。`,
        hint: 'mpc66-v1 顶层必须严格声明 clock、reset、io_in[65:0]、io_out[65:0]、io_oe[65:0] 五个端口。',
      })
      continue
    }

    if (actual.direction !== spec.direction) {
      issues.push({
        severity: 'error',
        code: 'MPC66_PORT_DIRECTION_MISMATCH',
        file: topMod.file,
        message: `端口 "${spec.name}" 方向应为 ${spec.direction}，当前为 ${actual.direction}。`,
      })
    }

    if (!matchesWidth(actual, spec)) {
      const expectedRange =
        spec.width === 1 ? '1-bit' : `[${spec.msb}:${spec.lsb}] (${spec.width}-bit)`
      const actualRange =
        actual.width === null
          ? '未知位宽'
          : actual.msb !== null && actual.lsb !== null
            ? `[${actual.msb}:${actual.lsb}] (${actual.width}-bit)`
            : `${actual.width}-bit`
      issues.push({
        severity: 'error',
        code: 'MPC66_PORT_WIDTH_MISMATCH',
        file: topMod.file,
        message: `端口 "${spec.name}" 位宽应为 ${expectedRange}，当前为 ${actualRange}。`,
      })
    }
  }

  for (const actual of ports) {
    if (!expectedByName.has(actual.name)) {
      issues.push({
        severity: 'error',
        code: 'MPC66_UNEXPECTED_PORT',
        file: topMod.file,
        message: `顶层模块 "${topMod.name}" 包含超出 mpc66-v1 规范的额外端口 "${actual.name}"。`,
        hint: '请将自定义外部信号映射到 io_in / io_out / io_oe 的指定位上。',
      })
    }
  }

  // Advisory check: ensure io_oe appears driven in module body
  if (
    portByName.has('io_oe') &&
    !/\bio_oe\b\s*(?:\[[^\]]*\]\s*)?(?:<=|=)/.test(topMod.bodyRaw)
  ) {
    issues.push({
      severity: 'warning',
      code: 'MPC66_IO_OE_UNASSIGNED',
      file: topMod.file,
      message: '未检测到对 io_oe 的显式赋值，可能导致未定义输出使能或总线争用。',
      hint: "建议复位期间驱动 io_oe = 66'b0，并仅对实际输出位拉高。",
    })
  }

  return { topModule: topMod.name, ports, issues }
}

export interface RtlSource {
  path: string
  content: string
}

const benchName = /(?:^|[_.\\/])(?:tb|testbench|test_bench|sim)(?:[_.\\/]|$)/i

function isBench(mod: ExtractedModule) {
  return (
    benchName.test(mod.name) ||
    (!mod.portListRaw.trim() &&
      (benchName.test(mod.file) ||
        /\$(?:finish|fatal|dumpvars|stop)\b/.test(mod.bodyRaw)))
  )
}

// Ignore parameter overrides when identifying child instances, including nested expressions.
function instantiatedNames(body: string, known: Set<string>) {
  const children = new Set<string>()
  const tokens = /[a-zA-Z_][\w$]*/g
  const instance = /\s*[a-zA-Z_][\w$]*\s*(?:\[[^\]]*\]\s*)?\(/y
  for (let match; (match = tokens.exec(body)); ) {
    if (!known.has(match[0])) continue
    const override = /\s*#\s*\(/y
    override.lastIndex = tokens.lastIndex
    if (override.test(body)) {
      const params = extractBalanced(body, override.lastIndex - 1, '(', ')')
      if (!params) continue
      tokens.lastIndex = params.endIndex + 1
    }
    instance.lastIndex = tokens.lastIndex
    if (instance.test(body)) children.add(match[0])
  }
  return children
}

export function scanRtl(files: readonly RtlSource[], topModule?: string | null) {
  const modules: ExtractedModule[] = []
  const designs: ExtractedModule[] = []
  const designFiles: RtlSource[] = []
  const testbenchFiles: string[] = []
  for (const file of files) {
    const found = extractModulesFromSource(file.path, file.content)
    modules.push(...found)
    const benches = found.filter(isBench)
    if (benches.length || benchName.test(file.path)) testbenchFiles.push(file.path)
    const mixed = benches.length > 0 && found.length > benches.length
    if (!mixed && (benches.length || benchName.test(file.path))) continue
    designs.push(...found.filter((mod) => !isBench(mod)))
    // Keep original line numbers in files containing both a design and a harness.
    let content = file.content
    for (const bench of benches) {
      content =
        content.slice(0, bench.start) +
        blank(content.slice(bench.start, bench.end)) +
        content.slice(bench.end)
    }
    designFiles.push({ path: file.path, content })
  }
  const known = new Set(designs.map((mod) => mod.name))
  const children = new Set<string>()
  for (const mod of designs) {
    for (const child of instantiatedNames(mod.bodyRaw, known)) children.add(child)
  }
  function score(mod: ExtractedModule) {
    return (
      (children.has(mod.name) ? 0 : 8) +
      (/(?:^|_)top(?:_|$)|^macrotop$/i.test(mod.name) ? 4 : 0) +
      (mod.portListRaw.trim() ? 2 : 0) +
      Number(mod.file.split(/[\\/]/).pop()?.split('.')[0] === mod.name)
    )
  }
  designs.sort((a, b) => score(b) - score(a))
  const requested = topModule?.trim()
  const top = requested ? designs.find((mod) => mod.name === requested) : designs[0]
  const validTop =
    !!top?.complete && designs.filter((mod) => mod.name === top.name).length === 1
  return { modules, designs, designFiles, testbenchFiles, top, validTop }
}

export function clockEdges(mod: ExtractedModule) {
  const edges = new Set<string>()
  for (const block of mod.bodyRaw.matchAll(/\balways(?:_ff)?\s*@\s*\(([^)]*)\)/g)) {
    for (const edge of block[1].matchAll(/\b(?:pos|neg)edge\s+([a-zA-Z_][\w$]*)\b/g))
      edges.add(edge[1])
  }
  return [...edges]
}

export function checkMpc66Top({ top, validTop }: ReturnType<typeof scanRtl>) {
  const issues: MpcValidationIssue[] = []
  if (!top || !validTop) {
    issues.push({
      severity: 'error',
      code: 'MPC66_TOP_MODULE_NOT_FOUND',
      message: '未找到唯一且完整的设计顶层模块。',
    })
  } else {
    issues.push(...validateMpc66Module(top).issues)
    if (!clockEdges(top).includes('clock'))
      issues.push({
        severity: 'error',
        code: 'MPC66_MISSING_CLOCK_BLOCK',
        file: top.file,
        message: '顶层缺少由 clock 边沿触发的时序逻辑。',
      })
  }
  const error = issues.find((issue) => issue.severity === 'error')
  return {
    checked: true,
    passed: !error,
    issues,
    summary: error ? 'MPC66 检查未通过，' + error.message : 'MPC66 五端口与时钟检查通过',
  }
}
