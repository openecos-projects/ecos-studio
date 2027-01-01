import { createHash } from 'node:crypto'
import { isWorkspaceStepDirectory } from './workspaceStepDirectory'

const PROJECTION_RESULT_FIELDS = [
  'state',
  'runtime',
  'peak memory (mb)',
  'checklist',
  'checklist_status',
  'resource_observation',
  'checklist_waiver',
  'skip_reason',
  'skipped_at',
  'failure',
  'notices',
  'active_generation_id',
  'manifest_sha256',
] as const
const PROJECTION_RUN_MARKERS = ['execution', 'runtime_operation'] as const

const RAW_JSON_NUMBER = Symbol('rawJsonNumber')
interface RawJsonNumber {
  [RAW_JSON_NUMBER]: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRawJsonNumber(value: unknown): value is RawJsonNumber {
  return typeof value === 'object' && value !== null && RAW_JSON_NUMBER in value
}

function encodePyJsonString(text: string): string {
  let out = '"'
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0x22) out += '\\"'
    else if (code === 0x5c) out += '\\\\'
    else if (code === 0x08) out += '\\b'
    else if (code === 0x0c) out += '\\f'
    else if (code === 0x0a) out += '\\n'
    else if (code === 0x0d) out += '\\r'
    else if (code === 0x09) out += '\\t'
    else if (code < 0x20 || code >= 0x7f) {
      out += '\\u' + code.toString(16).padStart(4, '0')
    } else {
      out += text[i]
    }
  }
  return out + '"'
}

export function formatPyFloat(n: number): string {
  if (Object.is(n, -0)) return '-0.0'
  if (n === 0) return '0.0'
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  const raw = abs.toString()
  let digits: string
  let exp: number
  const eIdx = raw.indexOf('e')
  if (eIdx >= 0) {
    const mantissa = raw.slice(0, eIdx)
    exp = Number(raw.slice(eIdx + 1))
    const dot = mantissa.indexOf('.')
    digits = dot >= 0 ? mantissa.slice(0, dot) + mantissa.slice(dot + 1) : mantissa
  } else {
    const dot = raw.indexOf('.')
    if (dot >= 0) {
      const intPart = raw.slice(0, dot)
      const fracPart = raw.slice(dot + 1)
      if (intPart === '0') {
        let z = 0
        while (z < fracPart.length && fracPart[z] === '0') z++
        digits = fracPart.slice(z)
        exp = -(z + 1)
      } else {
        digits = intPart + fracPart
        exp = intPart.length - 1
      }
    } else {
      digits = raw.replace(/0+$/, '')
      exp = raw.length - 1
    }
  }
  digits = digits.replace(/0+$/, '') || '0'
  if (exp < -4 || exp >= 16) {
    const mant = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits
    const expSign = exp >= 0 ? '+' : '-'
    const expStr = String(Math.abs(exp)).padStart(2, '0')
    return `${sign}${mant}e${expSign}${expStr}`
  }
  if (exp < 0) {
    return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`
  }
  const intDigits = exp + 1
  if (digits.length <= intDigits) {
    return `${sign}${digits}${'0'.repeat(intDigits - digits.length)}.0`
  }
  return `${sign}${digits.slice(0, intDigits)}.${digits.slice(intDigits)}`
}

function encodePyJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (isRawJsonNumber(value)) return value[RAW_JSON_NUMBER]
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return encodePyJsonString(value)
  if (Array.isArray(value)) {
    return '[' + value.map((item) => encodePyJson(item)).join(', ') + ']'
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )
    return (
      '{' +
      entries.map(([k, v]) => `${encodePyJsonString(k)}: ${encodePyJson(v)}`).join(', ') +
      '}'
    )
  }
  return encodePyJsonString(String(value))
}

function isEccSingleDirName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('\0') &&
    !/[/\\:]/.test(value)
  )
}

function computeStepResultsDigest(rawSteps: unknown[]): string {
  const payload: unknown[] = []
  for (const entry of rawSteps) {
    if (!isRecord(entry)) continue
    const results: Record<string, unknown> = {}
    for (const field of PROJECTION_RESULT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(entry, field)) {
        results[field] = entry[field]
      }
    }
    if (isRecord(entry.info)) {
      const markers: Record<string, unknown> = {}
      let hasMarker = false
      for (const marker of PROJECTION_RUN_MARKERS) {
        if (Object.prototype.hasOwnProperty.call(entry.info, marker)) {
          markers[marker] = entry.info[marker]
          hasMarker = true
        }
      }
      if (hasMarker) results.run_markers = markers
    }
    payload.push([
      Object.prototype.hasOwnProperty.call(entry, 'name') ? entry.name : null,
      Object.prototype.hasOwnProperty.call(entry, 'tool') ? entry.tool : null,
      isEccSingleDirName(entry.directory) ? entry.directory : null,
      results,
    ])
  }
  const digest = createHash('sha256').update(encodePyJson(payload), 'utf8').digest('hex')
  return `sha256:${digest}`
}

function validateGenerationPointer(stored: Record<string, unknown>): boolean {
  const hasGen = Object.prototype.hasOwnProperty.call(stored, 'active_generation_id')
  const hasSha = Object.prototype.hasOwnProperty.call(stored, 'manifest_sha256')
  if (!hasGen && !hasSha) return true
  if (hasGen !== hasSha) return false
  const gen = stored.active_generation_id
  const sha = stored.manifest_sha256
  return (
    typeof gen === 'string' &&
    gen.trim().length > 0 &&
    typeof sha === 'string' &&
    /^[0-9a-f]{64}$/.test(sha)
  )
}

function matchesStepProjection(
  record: Record<string, unknown>,
  stored: Record<string, unknown>,
): boolean {
  if (
    stored.schema_version !== 1 ||
    stored.step !== record.name ||
    stored.tool !== record.tool
  ) {
    return false
  }
  if (!validateGenerationPointer(stored)) return false
  if (stored.state !== 'Success') return true
  return record.state === 'Ongoing' || record.state === 'Success'
}

function applyProjectionToRecord(
  record: Record<string, unknown>,
  stored: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...record }
  for (const field of PROJECTION_RESULT_FIELDS) {
    if (field === 'active_generation_id' || field === 'manifest_sha256') continue
    if (Object.prototype.hasOwnProperty.call(stored, field)) {
      next[field] = stored[field]
    } else {
      delete next[field]
    }
  }
  if (!Object.prototype.hasOwnProperty.call(next, 'state')) {
    next.state = ''
  }
  const gen = stored.active_generation_id
  const sha = stored.manifest_sha256
  if (
    typeof gen === 'string' &&
    gen.trim().length > 0 &&
    typeof sha === 'string' &&
    sha.trim().length > 0
  ) {
    next.active_generation_id = gen
    next.manifest_sha256 = sha
  } else {
    delete next.active_generation_id
    delete next.manifest_sha256
  }
  const present = isRecord(stored.run_markers) ? stored.run_markers : null
  if (isRecord(next.info) || (present && Object.keys(present).length > 0)) {
    const info: Record<string, unknown> = isRecord(next.info) ? { ...next.info } : {}
    for (const marker of PROJECTION_RUN_MARKERS) {
      if (present && Object.prototype.hasOwnProperty.call(present, marker)) {
        info[marker] = present[marker]
      } else {
        delete info[marker]
      }
    }
    next.info = info
  }
  return next
}

/**
 * Parse raw `home/flow.json` text and mirror ECC `apply_step_results`:
 * when `step_results_digest` matches the canonical Python digest of `steps`,
 * reconcile each step record against its `<directory>/state.json` projection.
 */
export async function reconcileFlowDocumentText(
  rawFlowText: string,
  readStepStateJson: (stepDirectory: string) => Promise<Record<string, unknown> | null>,
): Promise<Record<string, unknown> | null> {
  let flow: unknown
  let rawWithTokens: unknown
  try {
    flow = JSON.parse(rawFlowText)
    rawWithTokens = JSON.parse(
      rawFlowText,
      (_key: string, value: unknown, context?: { source?: string }) => {
        if (typeof value !== 'number' || !context?.source) return value
        const token = /[.eE]/.test(context.source) ? formatPyFloat(value) : context.source
        return { [RAW_JSON_NUMBER]: token } satisfies RawJsonNumber
      },
    )
  } catch {
    return null
  }
  if (!isRecord(flow)) return null
  const steps = Array.isArray(flow.steps) ? flow.steps : null
  const recordedDigest =
    typeof flow.step_results_digest === 'string' ? flow.step_results_digest.trim() : ''
  const rawSteps =
    isRecord(rawWithTokens) && Array.isArray(rawWithTokens.steps)
      ? rawWithTokens.steps
      : null
  if (
    !steps ||
    !recordedDigest ||
    !rawSteps ||
    recordedDigest !== computeStepResultsDigest(rawSteps)
  ) {
    return flow
  }
  const reconciledSteps = await Promise.all(
    steps.map(async (entry) => {
      if (!isRecord(entry) || !isWorkspaceStepDirectory(entry.directory)) return entry
      const stored = await readStepStateJson(entry.directory)
      if (!stored || !matchesStepProjection(entry, stored)) return entry
      return applyProjectionToRecord(entry, stored)
    }),
  )
  return { ...flow, steps: reconciledSteps }
}
