import type { Declaration, RtlSyntax, Scope } from './rtlSyntax'
import { identifier } from './rtlTokens'
import type { RtlIssue, RtlLocation } from './rtlTypes'

// Trial thresholds for source structure only. Neither measures mapped fanout or delay.
const WIDE_EXPRESSION = 8
const MANY_LOADS = 16
// Bound both recursive descent and the number of markers sent to the editor.
const MAX_NESTING = 32
const MAX_ISSUES = 200

function marker(code: RtlIssue['code'], location: RtlLocation, count?: number): RtlIssue {
  const { line, column, endColumn } = location
  return count === undefined
    ? { code, line, column, endColumn }
    : { code, line, column, endColumn, count }
}

// Intentionally accept a small expression grammar. Skip calls, members, macro
// expansions, partial operands and unmatched groups rather than guessing names.
function expression(file: RtlSyntax, from: number, end: number, names?: Set<string>) {
  const groups: string[] = []
  let needsOperand = true
  for (let i = from; i < end; i++) {
    const word = file.text(i)
    const isName = identifier(word)
    if (isName || /^(?:'[01xz]|[0-9][0-9_]*(?:'s?[bodh][0-9a-fxz_]+)?)$/i.test(word)) {
      if (!needsOperand) return false
      if (isName) names?.add(word)
      needsOperand = false
    } else if (word === '(' || word === '{' || word === '[') {
      const close = file.tokens[i].close
      if (close === undefined || close >= end) return false
      // Only a select can follow an operand directly.
      if (needsOperand === (word === '[')) return false
      groups.push(word)
      needsOperand = true
    } else if (word === ')' || word === '}' || word === ']') {
      if (needsOperand || !groups.pop()) return false
    } else if (word === ',' || word === ':') {
      if (needsOperand || groups.at(-1) !== (word === ',' ? '{' : '[')) return false
      needsOperand = true
    } else if (needsOperand ? '!~+-&|^'.includes(word) : '+-*/%&|^'.includes(word)) {
      needsOperand = true
    } else {
      return false
    }
  }
  return !needsOperand && !groups.length
}

function semicolon(file: RtlSyntax, from: number) {
  for (let i = from; i < file.tokens.length; i++) {
    const word = file.text(i)
    if (word === ';') return i
    if (
      ['endmodule', 'end', 'begin', 'assign', 'always_ff', 'always_comb'].includes(word)
    )
      break
  }
  return -1
}

class ModuleChecks {
  readonly signals = new Map<string, Declaration>()
  readonly statements: number[] = []
  private readonly loads = new Map<Declaration, Set<Declaration>>()

  constructor(
    private readonly file: RtlSyntax,
    readonly scope: Scope,
    private readonly issues: RtlIssue[],
  ) {}

  run() {
    for (const index of this.statements) {
      if (this.issues.length >= MAX_ISSUES) return
      if (this.file.text(index) === 'assign') this.continuous(index + 1)
      else this.procedure(index)
    }
    for (const [signal, targets] of this.loads) {
      if (this.issues.length >= MAX_ISSUES) return
      if (targets.size >= MANY_LOADS)
        this.issues.push(marker('many-loads', signal.location, targets.size))
    }
  }

  private continuous(lhs: number) {
    const file = this.file
    const target = this.signals.get(file.text(lhs))
    if (!target || file.text(lhs + 1) !== '=') return
    const rhs = lhs + 2
    const end = semicolon(file, rhs)
    const names = new Set<string>()
    if (!expression(file, rhs, end, names)) return
    if (end === rhs + 1 && file.text(rhs) === target.name) {
      this.issues.push(marker('self-assign', file.location(lhs)))
      return
    }
    let count = 0
    for (const name of names) {
      const signal = this.signals.get(name)
      if (!signal) continue
      count++
      if (signal === target) continue
      const targets = this.loads.get(signal) ?? new Set<Declaration>()
      targets.add(target)
      this.loads.set(signal, targets)
    }
    if (count >= WIDE_EXPRESSION)
      this.issues.push(marker('wide-expression', file.location(lhs), count))
  }

  private procedure(index: number) {
    const file = this.file
    const clocked = file.text(index) === 'always_ff'
    let cursor = index + 1
    if (clocked) {
      if (file.text(cursor) !== '@' || file.text(cursor + 1) !== '(') return
      const close = file.tokens[cursor + 1].close
      if (close === undefined || close <= cursor + 2) return
      cursor = close + 1
    }
    const pending: number[] = []
    // Only a statement's first token can be an assignment target. In particular
    // the <= in a condition or in another assignment's RHS is a comparison.
    const statement = (depth: number): boolean => {
      if (depth > MAX_NESTING) return false
      const first = file.text(cursor)
      if (first === 'begin') {
        cursor++
        while (file.text(cursor) !== 'end') {
          if (!statement(depth + 1)) return false
        }
        cursor++
        return true
      }
      if (first === 'if') {
        if (file.text(cursor + 1) !== '(') return false
        const close = file.tokens[cursor + 1].close
        if (close === undefined || close <= cursor + 2) return false
        cursor = close + 1
        if (!statement(depth + 1)) return false
        if (file.text(cursor) !== 'else') return true
        cursor++
        return statement(depth + 1)
      }
      if (
        ['case', 'casez', 'casex', 'for', 'while', 'fork', 'repeat', 'else'].includes(
          first,
        )
      )
        return false
      const lhs = cursor
      const end = semicolon(file, cursor)
      if (end < 0) return false
      cursor = end + 1
      if (!this.signals.has(first)) return true
      const operator = file.text(lhs + 1)
      const wrong = clocked
        ? operator === '='
        : operator === '<' &&
          file.text(lhs + 2) === '=' &&
          file.tokens[lhs + 1].end === file.tokens[lhs + 2].start
      if (
        wrong &&
        pending.length < MAX_ISSUES &&
        expression(file, lhs + (clocked ? 2 : 3), end)
      )
        pending.push(lhs)
      return true
    }
    if (!statement(0)) return
    for (const lhs of pending) {
      if (this.issues.length >= MAX_ISSUES) return
      this.issues.push(
        marker(clocked ? 'blocking-clocked' : 'nonblocking-comb', file.location(lhs)),
      )
    }
  }
}

export function diagnoseRtl(file: RtlSyntax): RtlIssue[] {
  const issues: RtlIssue[] = []
  let module: ModuleChecks | undefined
  let depth = 0
  for (let i = 0; i < file.tokens.length && issues.length < MAX_ISSUES; i++) {
    const word = file.text(i)
    if (word === 'module' || word === 'macromodule') {
      module = new ModuleChecks(file, file.scope(i), issues)
      depth = 0
    } else if (word === 'endmodule') {
      if (depth === 0) module?.run()
      module = undefined
    } else if (module && file.scope(i) === module.scope) {
      if (word === 'begin' || word === 'generate' || word === '(') depth++
      else if (word === 'end' || word === 'endgenerate' || word === ')') depth--
      // RtlSyntax has module and function scopes, but not begin/end scopes.
      // Reject block-local declarations and any shadowed module name.
      const decl = file.declarations.get(i)
      if (
        decl &&
        !decl.instanceOf &&
        module.scope.symbols.get(word)?.length === 1 &&
        (decl.kind === 'port' || (decl.kind === 'signal' && depth === 0))
      ) {
        module.signals.set(word, decl)
      }
      if (
        depth === 0 &&
        ['assign', 'always_ff', 'always_comb'].includes(word) &&
        [';', 'end', 'endgenerate', 'endfunction', 'endtask'].includes(file.text(i - 1))
      )
        module.statements.push(i)
    }
  }
  return issues
}
