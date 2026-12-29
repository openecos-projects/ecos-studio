import type {
  RtlAnswer,
  RtlCompletion,
  RtlDocument,
  RtlLocation,
  RtlQuery,
} from './rtlTypes'
import { RtlSyntax, type Declaration, type Scope } from './rtlSyntax'
import { identifier } from './rtlTokens'
import { diagnoseRtl } from './rtlDiagnostics'

const keywords =
  'always always_comb always_ff always_latch assign begin case default else end endcase endfunction endgenerate endmodule endpackage for function generate if import initial input integer localparam logic module negedge output package parameter posedge reg return signed typedef wire'.split(
    ' ',
  )

function escapeSnippet(text: string) {
  return text.replace(/[\\$}]/g, '\\$&')
}

function connectionSnippet(symbol: Declaration, index: number) {
  const value = escapeSnippet(symbol.defaultValue ?? symbol.name)
  return escapeSnippet(symbol.name) + '(${' + index + ':' + value + '})'
}

function moduleSnippet(decl: Declaration) {
  const name = escapeSnippet(decl.name)
  let tab = 2
  function members(kind: 'port' | 'parameter') {
    const entries: string[] = []
    for (const list of decl.body!.symbols.values()) {
      const member = list.find((item) => namedMember(item, kind))
      if (member) entries.push('  .' + connectionSnippet(member, tab++))
    }
    return entries.length ? '\n' + entries.join(',\n') + '\n' : ''
  }
  const parameters = members('parameter')
  return (
    name +
    (parameters ? ' #(' + parameters + ')' : '') +
    ' ${1:u_' +
    name +
    '} (' +
    members('port') +
    ');$0'
  )
}

function portDetail(decl: Declaration) {
  return decl.body && decl.kind === 'module' && !decl.isPackage
    ? [...decl.body.symbols.values()]
        .flat()
        .filter((s) => s.kind === 'port')
        .map((p) => p.detail)
    : []
}

function namedMember(decl: Declaration, kind: 'port' | 'parameter') {
  return decl.kind === kind && !decl.localParam
}

export class RtlIndex {
  private readonly files = new Map<string, RtlSyntax>()
  private readonly globals = new Map<string, Set<Declaration>>()

  constructor(
    documents: readonly RtlDocument[],
    private readonly defines: readonly string[] = [],
  ) {
    for (const doc of documents) this.update(doc)
  }

  update(document: RtlDocument): void {
    const old = this.files.get(document.path)
    if (old?.document.text === document.text) return
    const file = new RtlSyntax(document, this.defines)
    for (const [name, symbols] of old?.global.symbols ?? []) {
      const entries = this.globals.get(name)!
      for (const symbol of symbols) entries.delete(symbol)
      if (!entries.size) this.globals.delete(name)
    }
    this.files.set(document.path, file)
    for (const [name, symbols] of file.global.symbols) {
      const entries = this.globals.get(name) ?? new Set<Declaration>()
      for (const symbol of symbols) entries.add(symbol)
      this.globals.set(name, entries)
    }
  }

  private units(name: string, packages = false) {
    return [...(this.globals.get(name) ?? [])].filter(
      (decl) => decl.kind === 'module' && !!decl.isPackage === packages,
    )
  }

  private resolve(scope: Scope | undefined, name: string): Declaration[] {
    while (scope) {
      // Top-level units can have more than one candidate across files.
      const local = scope.symbols.get(name)
      if (local && scope.parent) return local
      const imported = scope.imports.flatMap((item) =>
        item.name === '*' || item.name === name
          ? this.units(item.pkg, true).flatMap((pkg) => pkg.body?.symbols.get(name) ?? [])
          : [],
      )
      if (imported.length) return imported
      scope = scope.parent
    }
    return [...(this.globals.get(name) ?? [])]
  }

  private receivers(file: RtlSyntax, dot: number): Declaration[] {
    const connection = file.connections.get(dot)
    if (connection) return this.units(connection.module)
    const owner = file.text(dot - 1)
    if (file.text(dot) === '::') return this.units(owner, true)
    if (!identifier(owner)) return []
    return this.resolve(file.scope(dot), owner).flatMap((decl) =>
      decl.instanceOf ? this.units(decl.instanceOf) : [],
    )
  }

  private targets(file: RtlSyntax, i: number): Declaration[] {
    const direct = file.declarations.get(i)
    if (direct) return [direct]
    const name = file.text(i)
    if (file.text(i - 1) === '.' || file.text(i - 1) === '::') {
      const kind = file.connections.get(i - 1)?.kind
      return this.receivers(file, i - 1).flatMap((decl) =>
        (decl.body?.symbols.get(name) ?? []).filter(
          (item) => !kind || namedMember(item, kind),
        ),
      )
    }
    if (file.text(i + 1) === '::') return this.units(name, true)
    if (file.text(i + 1) === '#' || file.declarations.get(i + 1)?.instanceOf === name)
      return this.units(name)
    return this.resolve(file.scope(i), name)
  }

  private references(
    symbols: Declaration[],
    files: Iterable<RtlSyntax> = this.files.values(),
  ) {
    const result: RtlLocation[] = []
    if (!symbols.length) return result
    const targets = new Set(symbols)
    for (const file of files) {
      for (let i = 0; i < file.tokens.length; i++) {
        if (
          file.text(i) === symbols[0].name &&
          this.targets(file, i).some((s) => targets.has(s))
        ) {
          result.push(file.location(i))
        }
      }
    }
    return result
  }

  private complete(file: RtlSyntax, offset: number): RtlCompletion[] {
    const prior = file.before(offset - 1)
    const token = file.tokens[prior]
    const prefix =
      token && offset <= token.end && identifier(token.text)
        ? token.text.slice(0, offset - token.start)
        : ''
    const previous = prefix ? prior - 1 : prior
    const word = file.tokens[previous + 1]
    const editing = word?.start <= offset && word?.end >= offset && identifier(word.text)
    const next = file.text(previous + (editing ? 2 : 1))
    const results = new Map<string, RtlCompletion>()
    const add = (symbol: Declaration) => {
      const { name, kind, detail } = symbol
      if (!name.startsWith(prefix) || results.has(name)) return
      const item: RtlCompletion = { label: name, detail, insertText: name, kind }
      const connection = file.connections.get(previous)
      if (connection) {
        if (
          !namedMember(symbol, connection.kind) ||
          (connection.used.has(name) && !(editing && word.text === name))
        )
          return
        if (next !== '(') {
          item.insertText = connectionSnippet(symbol, 1)
          item.snippet = true
        }
      } else if (
        kind === 'module' &&
        !symbol.isPackage &&
        ['', ';', 'end', 'endmodule', 'endgenerate'].includes(next)
      ) {
        item.snippet = true
        item.insertText = moduleSnippet(symbol)
        if (next === ';') item.insertText = item.insertText.replace(');$0', ')$0')
      }
      results.set(name, item)
    }
    if (file.text(previous) === '.' || file.text(previous) === '::') {
      for (const owner of this.receivers(file, previous)) {
        for (const list of owner.body!.symbols.values()) list.forEach(add)
      }
    } else if (file.text(previous) === '`') {
      for (const define of this.defines) {
        const name = define.split('=', 1)[0]
        if (name.startsWith(prefix))
          results.set(name, {
            label: name,
            kind: 'parameter',
            detail: define,
            insertText: name,
          })
      }
    } else {
      let scope: Scope | undefined = file.scope(prior)
      while (scope) {
        for (const list of scope.symbols.values()) list.forEach(add)
        for (const item of scope.imports) {
          for (const pkg of this.units(item.pkg, true)) {
            for (const [name, list] of pkg.body!.symbols)
              if (item.name === '*' || item.name === name) list.forEach(add)
          }
        }
        scope = scope.parent
      }
      for (const [name, symbols] of this.globals) {
        if (name.startsWith(prefix)) symbols.forEach(add)
      }
      for (const word of keywords) {
        if (word.startsWith(prefix) && !results.has(word))
          results.set(word, {
            label: word,
            detail: 'SystemVerilog',
            kind: 'keyword',
            insertText: word,
          })
      }
    }
    return [...results.values()]
  }

  query(request: RtlQuery): RtlAnswer {
    const file = this.files.get(request.path)
    if (!file) return {}
    if (request.kind === 'diagnostics') return { issues: diagnoseRtl(file) }
    const offset = file.offset(request.line, request.column)
    if (offset < 0) return {}
    if (request.kind === 'completion') return { completions: this.complete(file, offset) }
    let index = file.before(offset)
    if (!identifier(file.text(index)) && file.tokens[index - 1]?.end === offset) index--
    const token = file.tokens[index]
    if (!token || offset > token.end || !identifier(token.text)) return {}
    const symbols = this.targets(file, index)
    if (request.kind === 'highlights')
      return { locations: this.references(symbols, [file]) }
    if (request.kind === 'references') return { locations: this.references(symbols) }
    const destinations = symbols.flatMap((s) =>
      s.instanceOf ? this.units(s.instanceOf) : [s],
    )
    if (request.kind === 'definition')
      return { locations: destinations.map((s) => s.location) }
    if (!destinations.length) return {}
    return {
      hover: destinations
        .map((s) => {
          const ports = portDetail(s)
          const signature = ports.length
            ? s.detail + ' (' + ports.join(', ') + ')'
            : s.detail
          return signature + '\n' + s.location.path + ':' + s.location.line
        })
        .join('\n\n'),
    }
  }
}
