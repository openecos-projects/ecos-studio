// Bounded desktop port of the ECC Web waveform reader.
export type WaveformRadix = 'hex' | 'bin' | 'dec' | 'signed'
export interface WaveformSignal {
  id: string
  code: string
  name: string
  fullPath: string
  scope: string[]
  kind: string
  width: number
}
export interface WaveformChange {
  time: number
  value: string
}
export interface ParsedWaveform {
  timescale: string
  timescaleNs: number
  endTime: number
  truncated: boolean
  truncationReason?: string
  parseWarnings?: string[]
  signals: WaveformSignal[]
  changesBySignalId: Record<string, WaveformChange[]>
  totalTransitions: number
}
const nanosecondsPerUnit: Record<string, number> = {
  fs: 1e-6,
  ps: 1e-3,
  ns: 1,
  us: 1e3,
  ms: 1e6,
  s: 1e9,
}
export const defaultVcdLimits = Object.freeze({
  maxBytes: 2 * 1024 ** 2,
  maxSignals: 128,
  maxTransitions: 50_000,
})
type VcdLimits = Partial<Record<keyof typeof defaultVcdLimits | 'maxTime', number>>

function limit(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isSafeInteger(value) || value < 0
    ? fallback
    : Math.min(value, fallback)
}

function utf8Prefix(text: string, maxBytes: number): string {
  if (text.length * 3 <= maxBytes) return text
  let bytes = 0
  let offset = 0
  for (const char of text) {
    const point = char.codePointAt(0)!
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
    if (bytes > maxBytes) return text.slice(0, offset)
    offset += char.length
  }
  return text
}

export function parseVcd(text: string, limits: VcdLimits = {}): ParsedWaveform {
  const maxBytes = limit(limits.maxBytes, defaultVcdLimits.maxBytes)
  const maxSignals = limit(limits.maxSignals, defaultVcdLimits.maxSignals)
  const maxTransitions = limit(limits.maxTransitions, defaultVcdLimits.maxTransitions)
  const maxTime = limit(limits.maxTime, Infinity)
  const source = utf8Prefix(text, maxBytes)
  const result: ParsedWaveform = {
    timescale: '1ns',
    timescaleNs: 1,
    endTime: 0,
    truncated: false,
    signals: [],
    changesBySignalId: Object.create(null) as Record<string, WaveformChange[]>,
    totalTransitions: 0,
  }
  function truncate(reason: string) {
    result.truncated = true
    result.truncationReason ??= reason
  }
  function malformed(message: string) {
    ;(result.parseWarnings ??= []).push(message)
    return result
  }
  if (source.length < text.length) truncate('maxBytes')

  const tokens = source.matchAll(/\S+/g)
  const next = () => {
    const token = tokens.next().value
    if (
      token &&
      (source.length === text.length ||
        token.index + token[0].length < source.length ||
        /\s/.test(text[source.length]))
    )
      return token[0]
  }
  const scopes: string[] = []
  let depth = 0
  const byCode = new Map<
    string,
    { signal: WaveformSignal; changes: WaveformChange[] }[]
  >()
  let definitions = true
  let time = 0
  let valueBytes = 0
  for (let token = next(); token !== undefined; token = next()) {
    if (token.startsWith('$')) {
      if (token === '$end' || /^\$dump(vars|all|off|on)$/.test(token)) continue
      const fields: string[] = []
      const requiredFields = token === '$scope' ? 2 : 0
      for (let index = 0; index < requiredFields; index++) {
        const field = next()
        if (field === undefined) return result
        fields.push(field)
      }
      let entry = next()
      while (entry !== undefined && entry !== '$end') {
        if (fields.length < 7 && (token === '$timescale' || token === '$var'))
          fields.push(entry)
        entry = next()
      }
      if (entry === undefined) {
        if (token === '$var' && result.truncationReason !== 'maxBytes')
          return malformed('Incomplete VCD $var declaration.')
        break
      }
      if (token === '$enddefinitions') definitions = false
      if (!definitions) continue
      if (token === '$timescale' && fields.join('').length < 32) {
        const parsed = /^(\d+)(fs|ps|ns|us|ms|s)$/.exec(fields.join(''))
        if (parsed && Number(parsed[1]) > 0) {
          result.timescale = parsed[0]
          result.timescaleNs = Number(parsed[1]) * nanosecondsPerUnit[parsed[2]]
        }
      }
      if (token === '$scope' && fields[1]) {
        if (depth < 64) scopes.push(fields[1].slice(0, 256))
        if (depth >= 64 || fields[1].length > 256) truncate('scopeSize')
        depth++
      }
      if (token === '$upscope' && depth > 0) {
        if (depth <= 64) scopes.pop()
        depth--
      }
      if (token === '$var') {
        const [kind, size, code, name, range] = fields
        const width = Number(size)
        if (
          !kind ||
          kind.startsWith('$') ||
          !code ||
          !name ||
          !/^\d+$/.test(size) ||
          !Number.isSafeInteger(width) ||
          width < 1 ||
          fields.length > 5 ||
          (range && !/^\[-?\d+(?::-?\d+)?\]$/.test(range))
        ) {
          return malformed('Malformed VCD $var declaration.')
        }
        if (result.signals.length >= maxSignals) {
          truncate('maxSignals')
          continue
        }
        if (
          width > 65_536 ||
          Math.max(kind.length, code.length, name.length, range?.length ?? 0) > 256
        ) {
          truncate('signalSize')
          continue
        }
        const reference = range ? name + ' ' + range : name
        const signal: WaveformSignal = {
          id: 'signal-' + result.signals.length,
          code,
          name: reference,
          fullPath: [...scopes, reference].join('.'),
          scope: [...scopes],
          kind,
          width,
        }
        const changes: WaveformChange[] = []
        result.signals.push(signal)
        result.changesBySignalId[signal.id] = changes
        const alias = { signal, changes }
        const group = byCode.get(code)
        if (group) group.push(alias)
        else byCode.set(code, [alias])
      }
      continue
    }
    if (definitions) continue
    if (token.startsWith('#')) {
      const stamp = Number(token.slice(1))
      if (!/^#\d+$/.test(token) || !Number.isSafeInteger(stamp) || stamp < 0) {
        return malformed('Invalid or out-of-range VCD timestamp.')
      }
      if (stamp < time) return malformed('VCD timestamp moved backwards.')
      if (stamp > maxTime) {
        truncate('maxTime')
        result.endTime = maxTime
        return result
      }
      time = stamp
      result.endTime = time
      continue
    }
    const vector = /^[bB]/.test(token)
    const real = /^[rR]/.test(token)
    if (!vector && !real && !/^[01xz]/i.test(token)) {
      if (/^[sS]/.test(token)) next()
      continue
    }
    const raw = vector || real ? token.slice(1) : token[0]
    const code = vector || real ? next() : token.slice(1)
    const group = code === undefined ? undefined : byCode.get(code)
    if ((vector || real) && code === undefined && result.truncationReason === 'maxBytes')
      return result
    if (
      (vector || real) &&
      (!code || (!group && (code === '$end' || /^#[+-]?\d/.test(code))))
    ) {
      return malformed(
        vector ? 'Missing VCD vector identifier.' : 'Missing VCD real identifier.',
      )
    }
    const numeric = real ? Number(raw) : 0
    if (vector && !/^[01xz]+$/i.test(raw)) return malformed('Malformed VCD vector value.')
    if (
      real &&
      (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) ||
        !Number.isFinite(numeric))
    ) {
      return malformed('Malformed VCD real value.')
    }
    if (!group) continue
    const aliases = group.filter(({ signal }) => (signal.kind === 'real') === real)
    const value = real ? String(numeric) : raw.toLowerCase()
    const decodedBytes = aliases.reduce(
      (bytes, { signal }) => bytes + (real ? value.length : signal.width),
      0,
    )
    if (result.totalTransitions + aliases.length > maxTransitions) {
      truncate('maxTransitions')
      return result
    }
    if (valueBytes + decodedBytes > defaultVcdLimits.maxBytes) {
      truncate('valueSize')
      return result
    }
    const extension = /^[xz]/.test(value) ? value[0] : '0'
    for (const { signal, changes } of aliases) {
      const normalized = real
        ? value
        : value.slice(-signal.width).padStart(signal.width, extension)
      changes.push({ time, value: normalized })
    }
    valueBytes += decodedBytes
    result.totalTransitions += aliases.length
  }
  return result
}

export function formatSignalValue(
  value: string | undefined,
  width: number,
  radix: WaveformRadix,
  kind?: string,
): string {
  if (!value) return '—'
  if (kind === 'real') return value
  const bits = value.toUpperCase()
  if ((width === 1 && radix !== 'signed') || radix === 'bin') return bits
  if (radix === 'hex') {
    const digits: string[] = []
    for (let end = bits.length; end > 0; end -= 4) {
      const nibble = bits.slice(Math.max(0, end - 4), end)
      digits.push(
        /^Z+$/.test(nibble)
          ? 'Z'
          : /[XZ]/.test(nibble)
            ? 'X'
            : parseInt(nibble, 2).toString(16).toUpperCase(),
      )
    }
    return '0x' + digits.reverse().join('')
  }
  if (/[XZ]/.test(bits)) return /^Z+$/.test(bits) ? 'Z' : 'X'
  const unsigned = BigInt('0b' + bits)
  return (radix === 'signed' ? BigInt.asIntN(width, unsigned) : unsigned).toString()
}
