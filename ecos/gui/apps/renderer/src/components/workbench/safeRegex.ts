const MAX_PATTERN_LENGTH = 512
const MAX_NFA_STATES = 2048

const errors = {
  syntax: 'Invalid regular expression.',
  unsupported: 'Unsupported regular expression construct.',
  length: 'Regular expression is too long.',
  complexity: 'Regular expression exceeds the complexity limit.',
} as const

export type SafeRegexError = keyof typeof errors
type CharTest = (code: number) => boolean
type Range = readonly [first: number, last: number]
type Expression =
  | { type: 'char'; test: CharTest }
  | { type: 'start' | 'end' }
  | { type: 'sequence' | 'choice'; items: Expression[] }
  | { type: 'repeat'; item: Expression; min: number; max: number }
type State =
  | { type: 'match' }
  | { type: 'split'; next: number; alternate: number }
  | { type: 'start' | 'end' | 'jump'; next: number }
  | { type: 'char'; test: CharTest; next: number }

class RegexError extends Error {
  constructor(readonly reason: SafeRegexError) {
    super(errors[reason])
  }
}

const digits: Range[] = [[48, 57]]
const words: Range[] = [...digits, [65, 90], [95, 95], [97, 122]]
const spaces: Range[] = [
  [9, 13],
  [32, 32],
  [160, 160],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
]
const categories: Record<string, Range[]> = { d: digits, w: words, s: spaces }
const controls: Record<string, number> = { n: 10, r: 13, t: 9, f: 12, v: 11 }
const codeUnitCount = 0x10000

// Match JavaScript's case-insensitive UTF-16 behavior without the Unicode flag.
let canonicalTable: Uint16Array | undefined

function canonical(code: number): number {
  return canonicalTable?.[code] ?? canonicalize(code)
}

function canonicalize(code: number): number {
  if (code < 128) return code >= 97 && code <= 122 ? code - 32 : code
  const upper = String.fromCharCode(code).toUpperCase()
  return upper.length === 1 && upper.charCodeAt(0) >= 128 ? upper.charCodeAt(0) : code
}

type ClassItem = { code: number } | { ranges: Range[]; negate: boolean }

class Parser {
  private offset = 0

  constructor(
    private readonly pattern: string,
    private readonly fold: (code: number) => number,
  ) {}

  parse(): Expression {
    const expression = this.choice()
    if (this.peek() !== undefined) throw new RegexError('syntax')
    return expression
  }

  private peek(): string | undefined {
    return this.pattern[this.offset]
  }

  private take(): string {
    const character = this.peek()
    if (character === undefined) throw new RegexError('syntax')
    this.offset++
    return character
  }

  private eat(character: string): boolean {
    if (this.peek() !== character) return false
    this.offset++
    return true
  }

  private choice(): Expression {
    const items = [this.sequence()]
    while (this.eat('|')) items.push(this.sequence())
    return items.length === 1 ? items[0] : { type: 'choice', items }
  }

  private sequence(): Expression {
    const items: Expression[] = []
    while (this.peek() !== undefined && this.peek() !== ')' && this.peek() !== '|') {
      items.push(this.repetition(this.atom()))
    }
    return items.length === 1 ? items[0] : { type: 'sequence', items }
  }

  private repetition(item: Expression): Expression {
    let min = 0
    let max = Infinity
    if (this.eat('+')) min = 1
    else if (this.eat('?')) max = 1
    else if (this.eat('{')) {
      min = this.number()
      max = this.eat(',') ? (this.peek() === '}' ? Infinity : this.number()) : min
      if (!this.eat('}') || min > max) throw new RegexError('syntax')
    } else if (!this.eat('*')) {
      return item
    }
    if (item.type === 'start' || item.type === 'end') throw new RegexError('syntax')
    // Greedy and lazy repetition accept the same strings in a boolean search.
    this.eat('?')
    return { type: 'repeat', item, min, max }
  }

  private number(): number {
    const start = this.offset
    while (/^[0-9]$/.test(this.peek() ?? '')) this.offset++
    if (start === this.offset) throw new RegexError('syntax')
    const count = Number(this.pattern.slice(start, this.offset))
    if (count > MAX_NFA_STATES) throw new RegexError('complexity')
    return count
  }

  private atom(): Expression {
    const character = this.take()
    switch (character) {
      case '^':
        return { type: 'start' }
      case '$':
        return { type: 'end' }
      case '.':
        return {
          type: 'char',
          test: (code) =>
            code !== 10 && code !== 13 && code !== 0x2028 && code !== 0x2029,
        }
      case '(': {
        if (this.eat('?') && !this.eat(':')) throw new RegexError('unsupported')
        const group = this.choice()
        if (!this.eat(')')) throw new RegexError('syntax')
        return group.type === 'start' || group.type === 'end'
          ? { type: 'sequence', items: [group] }
          : group
      }
      case '[':
        return { type: 'char', test: this.characterClass() }
      case '\\': {
        const item = this.escape(false)
        if ('ranges' in item) {
          return {
            type: 'char',
            test: (code) =>
              item.negate !==
              item.ranges.some(([first, last]) => first <= code && code <= last),
          }
        }
        return this.literal(item.code)
      }
      default:
        if ('*+?{}]'.includes(character)) throw new RegexError('syntax')
        return this.literal(character.charCodeAt(0))
    }
  }

  private literal(code: number): Expression {
    const folded = this.fold(code)
    return { type: 'char', test: (candidate) => this.fold(candidate) === folded }
  }

  private escape(inClass: boolean): ClassItem {
    const character = this.take()
    const ranges = categories[character.toLowerCase()]
    if (ranges) return { ranges, negate: character === character.toUpperCase() }
    if (character in controls) return { code: controls[character] }
    if (inClass && character === 'b') return { code: 8 }
    if (character === '0' && !/^[0-9]$/.test(this.peek() ?? '')) return { code: 0 }
    if (character === 'x' || character === 'u') {
      const size = character === 'x' ? 2 : 4
      const hex = this.pattern.slice(this.offset, this.offset + size)
      if (hex.length !== size || /[^0-9a-f]/i.test(hex)) throw new RegexError('syntax')
      this.offset += size
      return { code: Number.parseInt(hex, 16) }
    }
    if (/^[a-z0-9]$/i.test(character)) throw new RegexError('unsupported')
    return { code: character.charCodeAt(0) }
  }

  private classItem(): ClassItem {
    const character = this.take()
    return character === '\\' ? this.escape(true) : { code: character.charCodeAt(0) }
  }

  private characterClass(): CharTest {
    const negate = this.eat('^')
    // Compile membership into a table so each NFA transition takes constant time.
    const members = new Uint8Array(codeUnitCount)
    let limit = 0
    const addRange = (first: number, last: number) => {
      members.fill(1, first, last + 1)
      limit = Math.max(limit, last + 1)
    }
    while (!this.eat(']')) {
      const left = this.classItem()
      if (this.peek() === '-' && this.pattern[this.offset + 1] !== ']') {
        this.take()
        const right = this.classItem()
        if (!('code' in left) || !('code' in right) || left.code > right.code) {
          throw new RegexError('syntax')
        }
        addRange(left.code, right.code)
      } else if ('code' in left) {
        addRange(left.code, left.code)
      } else {
        let start = 0
        for (const [first, last] of left.ranges) {
          if (!left.negate) addRange(first, last)
          else if (start < first) addRange(start, first - 1)
          start = last + 1
        }
        if (left.negate && start < codeUnitCount) addRange(start, codeUnitCount - 1)
      }
    }
    if (this.fold === canonical && limit > 256 && !canonicalTable) {
      canonicalTable = Uint16Array.from(members, (_, code) => canonicalize(code))
    }
    const folded = new Uint8Array(codeUnitCount)
    for (let code = 0; code < limit; code++) {
      if (members[code]) folded[this.fold(code)] = 1
    }
    return (code) => negate !== Boolean(folded[this.fold(code)])
  }
}

function compile(expression: Expression): { states: State[]; start: number } {
  const states: State[] = [{ type: 'match' }]
  function emit(state: State): number {
    if (states.length >= MAX_NFA_STATES) throw new RegexError('complexity')
    return states.push(state) - 1
  }

  // Compile backwards from the continuation. Repetitions share the same loop
  // states for every iteration and only bounded copies consume extra states.
  function build(node: Expression, next: number): number {
    switch (node.type) {
      case 'char':
        return emit({ type: 'char', test: node.test, next })
      case 'start':
      case 'end':
        return emit({ type: node.type, next })
      case 'sequence':
        return node.items.length
          ? node.items.reduceRight((tail, item) => build(item, tail), next)
          : emit({ type: 'jump', next })
      case 'choice': {
        let start = build(node.items[0], next)
        for (const branch of node.items.slice(1)) {
          start = emit({ type: 'split', next: start, alternate: build(branch, next) })
        }
        return start
      }
      case 'repeat': {
        if (node.max === 0) return emit({ type: 'jump', next })
        let start = next
        if (node.max === Infinity) {
          const loopState: Extract<State, { type: 'split' }> = {
            type: 'split',
            next,
            alternate: next,
          }
          start = emit(loopState)
          loopState.next = build(node.item, start)
        } else {
          for (let count = node.min; count < node.max; count++) {
            start = emit({
              type: 'split',
              next: build(node.item, start),
              alternate: next,
            })
          }
        }
        for (let count = 0; count < node.min; count++) start = build(node.item, start)
        return start
      }
    }
  }
  return { states, start: build(expression, 0) }
}

function matches(states: State[], start: number, line: string): boolean {
  const visited = new Uint32Array(states.length)
  let pending: number[] = []
  let following: number[] = []
  for (let offset = 0; offset <= line.length; offset++) {
    // Inject a start at each offset for an unanchored search. All starts merge
    // here, so each state and its outgoing transitions are visited at most
    // once per offset, even with nullable cycles and overlapping alternatives.
    pending.push(start)
    const code = line.charCodeAt(offset)
    while (pending.length) {
      const id = pending.pop()!
      if (visited[id] === offset + 1) continue
      visited[id] = offset + 1
      const state = states[id]
      switch (state.type) {
        case 'match':
          return true
        case 'split':
          pending.push(state.next, state.alternate)
          break
        case 'jump':
          pending.push(state.next)
          break
        case 'start':
          if (offset === 0) pending.push(state.next)
          break
        case 'end':
          if (offset === line.length) pending.push(state.next)
          break
        case 'char':
          if (offset < line.length && state.test(code)) following.push(state.next)
          break
      }
    }
    const consumed = pending
    pending = following
    following = consumed
  }
  return false
}

// Native consumers backtrack, so each branch may vary the width of only one atom.
function isSafeForNativeRegex(expression: Expression): boolean {
  const branches = expression.type === 'choice' ? expression.items : [expression]
  return branches.every((branch) => {
    const atoms = branch.type === 'sequence' ? branch.items : [branch]
    let variableWidth = false
    return atoms.every((atom) => {
      if (atom.type === 'char' || atom.type === 'start' || atom.type === 'end')
        return true
      if (atom.type !== 'repeat' || atom.item.type !== 'char') return false
      if (atom.min === atom.max) return true
      if (variableWidth) return false
      variableWidth = true
      return true
    })
  })
}

function parsePattern(pattern: string, flags: '' | 'i' = ''): Expression {
  if (pattern.length > MAX_PATTERN_LENGTH) throw new RegexError('length')
  return new Parser(pattern, flags === 'i' ? canonical : (code) => code).parse()
}

const MAX_TERMINAL_REPETITION = 32
const MAX_TERMINAL_MATCH_LENGTH = 128

export function validateTerminalFindRegex(
  pattern: string,
): { ok: true } | { ok: false; reason: SafeRegexError | 'terminalBounds' } {
  try {
    const expression = parsePattern(pattern)
    if (!isSafeForNativeRegex(expression)) return { ok: false, reason: 'complexity' }

    const branches = expression.type === 'choice' ? expression.items : [expression]
    for (const branch of branches) {
      const atoms = branch.type === 'sequence' ? branch.items : [branch]
      let maxLength = 0
      for (const atom of atoms) {
        if (atom.type === 'repeat') {
          if (atom.max > MAX_TERMINAL_REPETITION)
            return { ok: false, reason: 'terminalBounds' }
          maxLength += atom.max
        } else if (atom.type === 'char') {
          maxLength++
        }
      }
      // xterm revisits overlapping matches when searching backwards.
      if (maxLength > MAX_TERMINAL_MATCH_LENGTH)
        return { ok: false, reason: 'terminalBounds' }
    }
    return { ok: true }
  } catch (error) {
    if (!(error instanceof RegexError)) throw error
    return { ok: false, reason: error.reason }
  }
}

export function compileSafeRegex(
  pattern: string,
  flags: '' | 'i' = '',
  options: { native?: boolean } = {},
):
  | { ok: true; test: (line: string) => boolean }
  | { ok: false; error: string; reason: SafeRegexError } {
  try {
    const expression = parsePattern(pattern, flags)
    if (options.native && !isSafeForNativeRegex(expression)) {
      throw new RegexError('complexity')
    }
    const { states, start } = compile(expression)
    return { ok: true, test: (line) => matches(states, start, line) }
  } catch (error) {
    if (!(error instanceof RegexError)) throw error
    return { ok: false, error: error.message, reason: error.reason }
  }
}
