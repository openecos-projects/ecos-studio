export function reciprocalClockValue(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  const converted = 1000 / value
  return Number.isFinite(converted) ? converted : null
}

export function clockConstraintCandidates(configuredFile?: string): string[] {
  return [
    ...new Set(
      [configuredFile?.trim(), 'design.sdc', 'timing_constraints_template.tcl'].filter(
        (path): path is string => Boolean(path),
      ),
    ),
  ]
}

export function inspectClockConstraint(
  candidates: readonly { file: string; content: string | null }[],
) {
  const constraint = candidates.find(({ content }) => content !== null)
  if (!constraint) return null
  return {
    file: constraint.file,
    periodNs: findClockPeriod(constraint.content ?? '').periodNs ?? null,
  }
}

interface TclWord {
  text: string
  start: number
}

const continuation = /\\\r?\n[ \t]*/y

// Track source offsets while walking top-level Tcl commands. Grouped words are
// opaque to the clock editor, including scripts and command substitutions.
function* tclCommands(source: string, start: number, end: number) {
  let words: TclWord[] = []
  let index = start
  while (index < end) {
    const char = source[index]!
    continuation.lastIndex = index
    if (continuation.test(source)) {
      index = continuation.lastIndex
    } else if (char === '\n' || char === ';') {
      if (words.length) yield words
      words = []
      index++
    } else if (/\s/.test(char)) {
      index++
    } else if (char === '#' && words.length === 0) {
      while (index < end && source[index] !== '\n') {
        continuation.lastIndex = index
        index = continuation.test(source) ? continuation.lastIndex : index + 1
      }
    } else {
      const wordStart = index
      const groups: string[] = []
      while (index < end) {
        const char = source[index]!
        const group = groups[groups.length - 1]
        if (char === '\\') {
          continuation.lastIndex = index
          if (!group && continuation.test(source)) break
          index += 2
          continue
        }
        if (!group && /[\s;]/.test(char)) break
        if (char === group) groups.pop()
        else if (group === '}') {
          if (char === '{') groups.push('}')
        } else if (char === '[') groups.push(']')
        else if (char === '"' && (index === wordStart || group === ']')) groups.push('"')
        else if (char === '{' && (index === wordStart || group === ']')) groups.push('}')
        index++
      }
      if (groups.length) return
      words.push({ text: source.slice(wordStart, index), start: wordStart })
    }
  }
  if (words.length) yield words
}

const decimalPeriod = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const variableReference = /^(?:"(\$[^"]+)"|(\$[^"]+))$/
const variableName = /^(?:::)?[A-Za-z_]\w*(?:::\w+)*$/

function findClockPeriod(content: string) {
  const primaryClocks = /^[ \t]*primary_clocks[ \t]*=[ \t]*("""|''')([\s\S]*?)\1/m.exec(
    content,
  )
  const body = primaryClocks?.[2]
  const start =
    primaryClocks && body !== undefined
      ? primaryClocks.index + primaryClocks[0].length - body.length - 3
      : 0
  const end = body === undefined ? content.length : start + body.length
  const variables = new Map<string, TclWord>()
  for (const words of tclCommands(content, start, end)) {
    const [command, name, value] = words
    if (
      command?.text === 'set' &&
      name &&
      value &&
      words.length === 3 &&
      variableName.test(name.text)
    ) {
      variables.set(name.text, value)
    }
    if (command?.text !== 'create_clock') continue
    const option = words.findIndex(({ text }) => text === '-period')
    const period = option === -1 ? undefined : words[option + 1]
    if (!period) continue

    const variable = variableReference.exec(period.text)
    const reference = (variable?.[1] ?? variable?.[2])?.slice(1)
    const target = reference
      ? variables.get(reference.replace(/^\{(.+)\}$/, '$1'))
      : period
    if (!target) return { found: true } as const
    const wrapped =
      (target.text.startsWith('{') && target.text.endsWith('}')) ||
      (target.text.startsWith('"') && target.text.endsWith('"'))
    const numeric = wrapped ? target.text.slice(1, -1) : target.text
    const periodNs = Number(numeric)
    if (!decimalPeriod.test(numeric) || reciprocalClockValue(periodNs) === null)
      return { found: true } as const
    const offset = target.start + Number(wrapped)
    return { found: true, periodNs, offset, length: numeric.length } as const
  }
  return { found: false } as const
}

export function hasCreateClock(content: string): boolean {
  for (const [command] of tclCommands(content, 0, content.length)) {
    if (command?.text === 'create_clock') return true
  }
  return false
}

export function rewritePrimaryClockPeriod(content: string, targetPeriodNs: number) {
  if (reciprocalClockValue(targetPeriodNs) === null)
    return { ok: false, reason: 'invalid-period' } as const
  const formatted = targetPeriodNs
    .toFixed(4)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
  const nextPeriodNs = Number(formatted)
  if (nextPeriodNs <= 0) return { ok: false, reason: 'invalid-period' } as const

  const { found, periodNs, offset, length } = findClockPeriod(content)
  if (offset === undefined || length === undefined || periodNs === undefined)
    return { ok: false, reason: found ? 'unsupported-period' : 'clock-missing' } as const

  const lineStart = content.lastIndexOf('\n', offset) + 1
  const newline = content.indexOf('\n', offset)
  const lineEnd = newline < 0 ? content.length : newline
  const before = content.slice(0, offset)
  const after = content.slice(offset + length)
  return {
    ok: true,
    updatedContent: before + formatted + after,
    previousPeriodNs: periodNs,
    nextPeriodNs,
    lineNumber: content.slice(0, lineStart).split('\n').length,
    beforeLine: content.slice(lineStart, lineEnd).replace(/\r$/, ''),
    afterLine: (
      content.slice(lineStart, offset) +
      formatted +
      content.slice(offset + length, lineEnd)
    ).replace(/\r$/, ''),
  } as const
}
