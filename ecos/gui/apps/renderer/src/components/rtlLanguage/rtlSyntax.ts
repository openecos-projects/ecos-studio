import type { RtlCompletion, RtlDocument, RtlLocation } from './rtlTypes'
import { identifier, RtlTokens } from './rtlTokens'

type Kind = RtlCompletion['kind']
export interface Declaration {
  name: string
  kind: Kind
  detail: string
  location: RtlLocation
  body?: Scope
  instanceOf?: string
  isPackage?: boolean
  localParam?: boolean
  defaultValue?: string
}

export class Scope {
  readonly symbols = new Map<string, Declaration[]>()
  readonly imports: { pkg: string; name: string }[] = []
  constructor(readonly parent?: Scope) {}
}

interface Connection {
  module: string
  kind: 'port' | 'parameter'
  used: Set<string>
}

const directions = new Set(['input', 'output', 'inout', 'ref'])
const dataTypes = new Set(
  'logic bit reg wire wand wor tri tri0 tri1 int integer byte shortint longint time real shortreal string event genvar'.split(
    ' ',
  ),
)
const parameters = new Set(['parameter', 'localparam'])
const reserved = new Set([
  ...directions,
  ...dataTypes,
  ...parameters,
  ...'module macromodule interface package automatic static signed unsigned type var virtual function task begin end if else for while forever case default assign always always_comb always_ff always_latch initial return generate typedef import'.split(
    ' ',
  ),
])
const endings = new Set([
  'endmodule',
  'endpackage',
  'endinterface',
  'endfunction',
  'endtask',
])

export class RtlSyntax extends RtlTokens {
  readonly global = new Scope()
  readonly declarations = new Map<number, Declaration>()
  // A dot only denotes a formal port at the outer level of an instance list.
  readonly connections = new Map<number, Connection>()
  private readonly scopes: Scope[] = []

  constructor(document: RtlDocument, defines: readonly string[]) {
    super(document, defines)
    this.parse()
  }

  text(i: number) {
    return this.tokens[i]?.text ?? ''
  }
  scope(index: number) {
    return this.scopes[index] ?? this.global
  }

  private declare(scope: Scope, index: number, kind: Kind, detail: string) {
    const name = this.text(index)
    const symbol: Declaration = { name, kind, detail, location: this.location(index) }
    const list = scope.symbols.get(name) ?? []
    // Old-style ports are listed in the module header and typed in the body.
    if (kind === 'port' && list.length === 1 && list[0].detail === 'port ' + name) {
      Object.assign(list[0], symbol)
      this.declarations.set(index, list[0])
      return list[0]
    }
    list.push(symbol)
    scope.symbols.set(name, list)
    this.declarations.set(index, symbol)
    return symbol
  }

  private describe(from: number, to: number) {
    const start = this.tokens[from].start
    return this.document.text
      .slice(start, Math.min(this.tokens[to].end, start + 180))
      .replace(/\s+/g, ' ')
  }

  // Skip nested dimensions, calls and concatenations when looking for delimiters.
  private until(start: number, stops: readonly string[], limit = this.tokens.length) {
    let i = start
    while (i < limit && !stops.includes(this.text(i)) && !endings.has(this.text(i))) {
      i = (this.tokens[i].close ?? i) + 1
    }
    return i
  }

  private closing(open: number) {
    return this.tokens[open].close ?? this.until(open + 1, [';'])
  }

  private lastName(from: number, to: number) {
    let name = -1
    for (let i = from; i < to; i = (this.tokens[i].close ?? i) + 1) {
      const value = this.text(i)
      if (identifier(value) && !reserved.has(value)) name = i
    }
    return name
  }

  private declareList(scope: Scope, from: number, end: number, kind: Kind) {
    let qualifier = ''
    let local = false
    for (let i = from; i < end; ) {
      const next = this.until(i, [','], end)
      const beforeValue = this.until(i, ['='], next)
      const name = this.lastName(i, beforeValue)
      if (parameters.has(this.text(i))) local = this.text(i) === 'localparam'
      if (name >= 0) {
        if (name > i) qualifier = this.describe(i, name - 1)
        const detail =
          (qualifier || kind) + ' ' + this.describe(name, Math.max(name, next - 1))
        const decl = this.declare(scope, name, kind, detail)
        if (kind === 'parameter') {
          decl.localParam = local
          if (beforeValue < next) {
            const start = this.tokens[beforeValue].end
            const end = this.tokens[next]?.start ?? this.document.text.length
            if (end - start <= 180) {
              const value = this.document.text.slice(start, end).trim()
              if (value && !/\/\/|\/\*|[\r\n]/.test(value)) decl.defaultValue = value
            }
          }
        }
      }
      i = next + 1
    }
  }

  private readImport(scope: Scope, start: number) {
    const end = this.until(start + 1, [';'])
    for (let i = start + 1; i + 2 < end; i++) {
      if (this.text(i + 1) === '::')
        scope.imports.push({ pkg: this.text(i), name: this.text(i + 2) })
    }
    return this.text(end) === ';' ? end + 1 : end
  }

  private header(scope: Scope, start: number, kind: 'port' | 'signal') {
    let i = start
    while (this.text(i) === 'import') i = this.readImport(scope, i)
    if (this.text(i) === '#' && this.text(i + 1) === '(') {
      const end = this.closing(i + 1)
      this.declareList(scope, i + 2, end, 'parameter')
      i = end + 1
    }
    if (this.text(i) === '(') {
      const end = this.closing(i)
      this.declareList(scope, i + 1, end, kind)
      i = end + 1
    }
    return i
  }

  private connect(module: string, open: number, kind: Connection['kind']) {
    const end = this.closing(open)
    const connection: Connection = { module, kind, used: new Set() }
    for (let i = open + 1; i < end; i = (this.tokens[i].close ?? i) + 1) {
      if (this.text(i) !== '.' || !['(', ','].includes(this.text(i - 1))) continue
      this.connections.set(i, connection)
      if (identifier(this.text(i + 1))) connection.used.add(this.text(i + 1))
    }
    return end + 1
  }

  private afterDimensions(i: number) {
    while (this.text(i) === '[' && this.tokens[i].close !== undefined)
      i = this.tokens[i].close! + 1
    return i
  }

  private customSignal(scope: Scope, start: number) {
    if (
      !scope.parent ||
      ![';', 'begin', 'end', 'endfunction', 'endtask'].includes(this.text(start - 1))
    )
      return
    let i = start + 1
    if (this.text(i) === '::' && identifier(this.text(i + 1))) i += 2
    const name = this.afterDimensions(i)
    if (!identifier(this.text(name)) || reserved.has(this.text(name))) return
    // A module instance can have the same prefix, including unpacked dimensions.
    const next = this.afterDimensions(name + 1)
    if (![';', ',', '='].includes(this.text(next))) return
    const end = this.until(next, [';'])
    if (this.text(end) !== ';') return
    this.declareList(scope, start, end, 'signal')
    return end
  }

  private instance(scope: Scope, i: number) {
    const module = this.text(i)
    let j = i + 1
    if (this.text(j) === '#' && this.text(j + 1) === '(') {
      j = this.connect(module, j + 1, 'parameter')
    }
    while (identifier(this.text(j)) && !reserved.has(this.text(j))) {
      const name = j++
      j = this.afterDimensions(j)
      if (this.text(j) !== '(') return name
      const decl = this.declare(scope, name, 'signal', module + ' ' + this.text(name))
      decl.instanceOf = module
      j = this.connect(module, j, 'port')
      if (this.text(j) !== ',') break
      j++
    }
    return j
  }

  private parse() {
    let scope = this.global
    for (let i = 0; i < this.tokens.length; ) {
      const start = i
      const value = this.text(i++)
      if (endings.has(value)) {
        scope = scope.parent ?? this.global
      } else if (
        ['module', 'macromodule', 'interface', 'package', 'function', 'task'].includes(
          value,
        )
      ) {
        const callable = value === 'function' || value === 'task'
        if (['automatic', 'static'].includes(this.text(i))) i++
        const name = callable ? this.lastName(i, this.until(i, ['(', ';'])) : i
        if (name >= 0 && identifier(this.text(name)) && !reserved.has(this.text(name))) {
          const kind = callable ? 'function' : 'module'
          const decl = this.declare(scope, name, kind, this.describe(start, name))
          scope = new Scope(scope)
          decl.body = scope
          if (value === 'package') decl.isPackage = true
          i = this.header(scope, name + 1, callable ? 'signal' : 'port')
        }
      } else if (value === 'import') {
        i = this.readImport(scope, start)
      } else if (directions.has(value) || parameters.has(value) || dataTypes.has(value)) {
        const kind = directions.has(value)
          ? 'port'
          : parameters.has(value)
            ? 'parameter'
            : 'signal'
        i = this.until(i, [';'])
        this.declareList(scope, start, i, kind)
      } else if (
        identifier(value) &&
        !reserved.has(value) &&
        this.text(start - 1) !== '.'
      ) {
        i = this.customSignal(scope, start) ?? this.instance(scope, start)
      }
      for (let k = start; k < i; k++) this.scopes[k] = scope
    }
  }
}
