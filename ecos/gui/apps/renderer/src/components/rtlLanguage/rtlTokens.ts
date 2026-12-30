import type { RtlDocument, RtlLocation } from './rtlTypes'

interface Token {
  start: number
  end: number
  text: string
  close?: number
}

// Find the last entry whose start is at or before the caret.
function preceding<T>(list: T[], offset: number, start: (item: T) => number) {
  let low = 0
  let high = list.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (start(list[mid]) <= offset) low = mid + 1
    else high = mid
  }
  return low - 1
}

export function identifier(text: string | undefined): text is string {
  return !!text && /^[A-Za-z_$][\w$]*$/.test(text)
}

const closing = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
])
const directive =
  /^`(ifdef|ifndef|elsif|else|endif|define|undef|include|timescale|default_nettype|resetall|pragma)\b/

export class RtlTokens {
  readonly tokens: Token[] = []
  private readonly lines = [0]
  private readonly hidden: { start: number; end: number }[] = []

  constructor(
    readonly document: RtlDocument,
    defines: readonly string[],
  ) {
    const { text } = document
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') this.lines.push(i + 1)
    }
    const macros = new Set(defines.map((name) => name.split('=', 1)[0]))
    const conditions: { parent: boolean; taken: boolean }[] = []
    let active = true
    const stack: number[] = []
    const word = /[A-Za-z_$][\w$]*|(?:[0-9][\w']*|'[01xXzZ])|::/y
    let i = 0
    while (i < text.length) {
      const start = i
      const char = text[i]
      const command = char === '`' && text.slice(i, i + 32).match(directive)
      if (command || text.startsWith('//', i)) {
        const newline = text.indexOf('\n', i)
        i = newline < 0 ? text.length : newline
        if (command) {
          const name =
            text
              .slice(start + command[0].length, i)
              .trimStart()
              .match(/^[\w$]+/)?.[0] ?? ''
          const prior = conditions.at(-1)
          switch (command[1]) {
            case 'ifdef':
            case 'ifndef': {
              const taken = macros.has(name) === (command[1] === 'ifdef')
              conditions.push({ parent: active, taken })
              active &&= taken
              break
            }
            case 'elsif':
            case 'else':
              if (prior) {
                const take = !prior.taken && (command[1] === 'else' || macros.has(name))
                prior.taken ||= take
                active = prior.parent && take
              }
              break
            case 'endif':
              active = conditions.pop()?.parent ?? true
              break
            case 'define':
              if (active) macros.add(name)
              break
            case 'undef':
              if (active) macros.delete(name)
              break
          }
        }
        this.hidden.push({ start, end: i + 1 })
      } else if (text.startsWith('/*', i)) {
        const close = text.indexOf('*/', i + 2)
        i = close < 0 ? text.length + 1 : close + 2
        this.hidden.push({ start, end: i })
      } else if (char === '"') {
        i++
        while (i < text.length && text[i] !== '"' && text[i] !== '\n') {
          i += text[i] === '\\' ? 2 : 1
        }
        const closed = text[i] === '"'
        if (closed) i++
        this.hidden.push({ start, end: closed ? i : i + 1 })
      } else if (!active) {
        // Keep looking for indented conditionals, including nested inactive ones.
        i++
        while (i < text.length && !['`', '/', '"'].includes(text[i])) i++
        this.hidden.push({ start, end: i === text.length ? i + 1 : i })
      } else if (char === '\\') {
        while (i < text.length && !/\s/.test(text[i])) i++
        this.hidden.push({ start, end: i })
      } else if (/\s/.test(char)) {
        i++
      } else {
        word.lastIndex = i
        const value = word.exec(text)?.[0] ?? char
        i += value.length
        const top = stack.at(-1)
        if (top !== undefined && closing.get(value) === this.tokens[top].text) {
          this.tokens[top].close = this.tokens.length
          stack.pop()
        }
        if ('([{'.includes(value)) stack.push(this.tokens.length)
        this.tokens.push({ start, end: i, text: value })
      }
    }
  }

  offset(line: number, column: number) {
    if (!Number.isInteger(column) || column < 1 || this.lines[line - 1] === undefined)
      return -1
    const offset = this.lines[line - 1] + column - 1
    if (offset >= (this.lines[line] ?? this.document.text.length + 1)) return -1
    const region = this.hidden[preceding(this.hidden, offset, (item) => item.start)]
    return region && offset < region.end ? -1 : offset
  }

  before(offset: number) {
    return preceding(this.tokens, offset, (t) => t.start)
  }

  location(index: number): RtlLocation {
    const { start, end } = this.tokens[index]
    const row = preceding(this.lines, start, (offset) => offset)
    const column = start - this.lines[row] + 1
    return {
      path: this.document.path,
      line: row + 1,
      column,
      endColumn: column + end - start,
    }
  }
}
