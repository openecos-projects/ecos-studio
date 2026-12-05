import { hasCreateClock } from '../workbench-v2/clockInspector'

interface Source {
  relativePath: string
  content: string
  category: string
}

interface HdlModule {
  name: string
  file: string
  line: number
}

export interface HdlDiagnostic {
  severity: 'error' | 'warning'
  code:
    | 'duplicate-module'
    | 'top-module-missing'
    | 'no-module'
    | 'missing-create-clock'
    | 'unbalanced-endmodule'
  file: string
  line: number
  messageEn: string
  messageZh: string
}

export function isHdlCheckSource({ relativePath, category }: Omit<Source, 'content'>) {
  return (
    category === 'rtl' || /(?:\.sdc|(?:^|[/\\])timing[^/\\]*\.tcl)$/i.test(relativePath)
  )
}

function scanModules(file: string, content: string) {
  const code = content.replace(
    /\\\S+|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|"(?:\\[\s\S]|[^"\\])*"|^[ \t]*\x60define\b(?:\\\r?\n|[^\r\n])*/gm,
    (ignored) => (ignored.startsWith('\\') ? ignored : ignored.replace(/[^\r\n]/g, ' ')),
  )
  const modules: HdlModule[] = []
  const open: HdlModule[] = []
  let unmatchedEnd: number | undefined
  let ends = 0
  let line = 1
  let newline = code.indexOf('\n')
  const tokens =
    /\\\S+|(?<![\w$])(?:endmodule(?![\w$])|module\s+(?:(?:automatic|static)\s+)?(\\\S+|[A-Za-z_][\w$]*))/g
  for (const match of code.matchAll(tokens)) {
    const [token, name] = match
    if (!name && token !== 'endmodule') continue
    while (newline >= 0 && newline < match.index) {
      line++
      newline = code.indexOf('\n', newline + 1)
    }
    if (name) {
      const module = { name: name.replace(/^\\/, ''), file, line }
      modules.push(module)
      open.push(module)
    } else {
      ends++
      if (!open.pop()) unmatchedEnd ??= line
    }
  }
  return { modules, ends, mismatch: unmatchedEnd ?? open[0]?.line }
}

export function analyzeProjectSources(files: Source[], options?: { topModule?: string }) {
  const modules: HdlModule[] = []
  const diagnostics: HdlDiagnostic[] = []
  const declarations = new Map<string, HdlModule>()
  for (const { relativePath: file, content, category } of files) {
    if (category === 'rtl') {
      const result = scanModules(file, content)
      modules.push(...result.modules)
      if (!result.modules.length)
        diagnostics.push({
          severity: 'warning',
          code: 'no-module',
          file,
          line: 1,
          messageEn: 'No module declaration found.',
          messageZh: '未找到模块声明。',
        })
      if (result.mismatch !== undefined)
        diagnostics.push({
          severity: 'error',
          code: 'unbalanced-endmodule',
          file,
          line: result.mismatch,
          messageEn:
            'Unbalanced module declarations (' +
            result.modules.length +
            ' module, ' +
            result.ends +
            ' endmodule).',
          messageZh:
            '模块声明不匹配（' +
            result.modules.length +
            ' 个 module，' +
            result.ends +
            ' 个 endmodule）。',
        })
      for (const module of result.modules) {
        const first = declarations.get(module.name)
        if (!first) declarations.set(module.name, module)
        else if (first.file !== file)
          diagnostics.push({
            severity: 'error',
            code: 'duplicate-module',
            file,
            line: module.line,
            messageEn:
              'Module ' +
              module.name +
              ' is already declared in ' +
              first.file +
              ':' +
              first.line +
              '.',
            messageZh:
              '模块 ' +
              module.name +
              ' 已在 ' +
              first.file +
              ':' +
              first.line +
              ' 中声明。',
          })
      }
    } else if (
      isHdlCheckSource({ relativePath: file, category }) &&
      !hasCreateClock(content)
    ) {
      diagnostics.push({
        severity: 'warning',
        code: 'missing-create-clock',
        file,
        line: 1,
        messageEn: 'No create_clock command found.',
        messageZh: '未找到 create_clock 命令。',
      })
    }
  }

  const top = options?.topModule?.trim().replace(/^\\/, '')
  if (top && !declarations.has(top))
    diagnostics.push({
      severity: 'error',
      code: 'top-module-missing',
      file: 'project.json',
      line: 1,
      messageEn: 'Configured top module ' + top + ' was not found.',
      messageZh: '未找到配置的顶层模块 ' + top + '。',
    })
  return { modules, diagnostics }
}
