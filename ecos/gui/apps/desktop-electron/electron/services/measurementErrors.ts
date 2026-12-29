import type { EcosError, ErrorCategory, RetryMode } from '@ecos/error-core'
import {
  desktopText,
  errorEnvelope,
  externalEnvelope,
  readEnvelope,
} from './errorEnvelope'

const failures = {
  'tool.not_available': ['external_dependency', 'with_changes'],
  'diagnostic.contract_invalid': ['contract', 'with_changes'],
  'validation.invalid_input': ['validation', 'with_changes'],
  'resource.wall_timeout': ['resource', 'with_resources'],
  'operation.cancelled': ['engine_internal', 'never'],
  'operation.compilation_failed': ['domain_gate', 'with_changes'],
} as const satisfies Record<string, [ErrorCategory, RetryMode]>

function asError(ecos_error: EcosError, code = ecos_error.code) {
  return Object.assign(new Error(ecos_error.message), {
    code,
    ecos_error,
    ...(ecos_error.details ? { details: ecos_error.details } : {}),
  })
}

export function measurementError(
  code: keyof typeof failures,
  message: string,
  legacyCode?: string,
  details?: EcosError['details'],
) {
  const [category, retryMode] = failures[code]
  return asError(
    {
      ...errorEnvelope(code, category, retryMode, message),
      ...(details ? { details } : {}),
    },
    legacyCode,
  )
}

export function unavailableCli() {
  return measurementError('tool.not_available', '请先在资源管理中安装 ECC。')
}

/** Only wraps local request validators, which use static, actionable messages. */
export function validateRequest<T>(parse: (input: unknown) => T, input: unknown): T {
  try {
    return parse(input)
  } catch (error) {
    throw measurementError(
      'validation.invalid_input',
      error instanceof Error ? desktopText(error.message) : '请检查预估参数。',
    )
  }
}

function unsupportedCommand(command: string) {
  if (command === 'timing-estimate')
    return measurementError(
      'tool.not_available',
      '当前 ECC 不支持 timing-estimate。请更新 ECC 或设置 ECC_TIMING_ESTIMATE_BIN。',
      'ECC_TIMING_ESTIMATE_UNSUPPORTED',
    )
  if (command === 'area-estimate')
    return measurementError(
      'tool.not_available',
      '当前 ECC 不支持 area-estimate。请在资源管理中更新 ECC，或设置 ECC_AREA_ESTIMATE_BIN 指向支持面积预估的可执行文件。',
      'ECC_AREA_ESTIMATE_UNSUPPORTED',
    )
  return measurementError(
    'tool.not_available',
    '当前 ECC 不支持 pdk inspect，请更新 ECC。',
  )
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function invalidDocument() {
  return measurementError(
    'diagnostic.contract_invalid',
    'ECC 返回了无效的 JSON 数据或预估结果。',
  )
}

export const staTimeoutWarning = 'Post-Synth STA 超时，已保留综合实测面积和宏单元统计。'

function diagnostics(document: Record<string, unknown>) {
  const area = record(document.areaMeasurement)
  return [
    document.error,
    document.failure,
    ...(Array.isArray(document.warnings) ? document.warnings : []),
    ...(Array.isArray(area?.warnings) ? area.warnings : []),
  ]
    .map((item) =>
      typeof item === 'string' ? item : (record(item)?.message ?? record(item)?.summary),
    )
    .filter((item): item is string => typeof item === 'string')
    .flatMap((item) => item.split(/\r?\n/))
}

function errorSummary(document: Record<string, unknown>) {
  const line = diagnostics(document).find((item) =>
    /\b(?:error|fatal|failed|unknown module|unresolved|exited with code|timed? out|timeout)\b/i.test(
      item,
    ),
  )
  if (!line) return ''
  // Keep just the diagnostic, removing location prefixes, local paths and secrets.
  return desktopText(
    line
      .replace(/^.*?\b(error|fatal):/i, '$1:')
      .replace(/(?:[A-Za-z]:)?[\\/][^\s,'"]+/g, '[path]')
      .replace(
        /\b(?:credential|token|password|key|secret|api[_-]?key)\s*[:=].*$/i,
        '[REDACTED]',
      )
      .trim(),
  ).slice(0, 220)
}

export function withMeasurementLibraries(error: unknown, pdk: string, paths: string[]) {
  const envelope = readEnvelope(error)
  if (envelope?.code !== 'operation.compilation_failed') return error
  const libraries = [
    ...new Set(
      paths
        .map((path) => path.split(/[\\/]/).pop())
        .filter((name) => name && /^[\w.+-]+\.(?:lib|lef)(?:\.gz)?$/i.test(name)),
    ),
  ]
  const family = /^[\w.-]{1,50}$/.test(pdk) ? pdk : 'ECC 默认'
  const summary =
    'PDK ' +
    family +
    ' · LEF / Liberty（含 IO、Macro）' +
    (libraries.length ? libraries.join(', ') : '使用 PDK 默认库')
  return asError({ ...envelope, message: desktopText(envelope.message + ' ' + summary) })
}

function failureStatus(
  args: string[],
  document: Record<string, unknown>,
  exit: number | null,
) {
  const { schemaVersion, profileId, status } = document
  const timing = args[0] === 'timing-estimate'
  const profile = args.indexOf('--profile')
  if (
    (exit !== 1 && exit !== 0) ||
    (!timing && args[0] !== 'area-estimate') ||
    schemaVersion !==
      (timing ? 'ecc-timing-measurement-v1' : 'ecc-area-measurement-v1') ||
    profile < 0 ||
    typeof profileId !== 'string' ||
    profileId !== args[profile + 1] ||
    !(
      status === 'failed' ||
      status === 'resource_limit' ||
      (timing && status === 'sta_failed')
    )
  )
    return invalidDocument()

  // A limit alone establishes neither a wall timeout nor an OOM kill.
  const usage = record(document.resourceUsage)
  const details: Record<string, string | number> = { profileId, status }
  for (const key of ['wallMs', 'peakRssMb']) {
    const value = usage?.[key]
    if (typeof value === 'number' && value >= 0 && value <= Number.MAX_SAFE_INTEGER)
      details[key] = value
  }
  const message =
    status === 'resource_limit'
      ? 'ECC 预估达到资源限制，请检查设计规模与可用资源。'
      : status === 'sta_failed'
        ? 'ECC 静态时序分析失败，请检查时钟和 SDC。'
        : 'ECC 综合失败，请检查设计和综合配置。'
  const stage =
    status === 'sta_failed' ||
    (record(document.areaMeasurement)?.status === 'complete' &&
      status === 'resource_limit')
      ? 'Post-Synth STA'
      : 'Yosys'
  const summary = errorSummary(document)
  return measurementError(
    'operation.compilation_failed',
    [stage, message, summary].filter(Boolean).join(' · '),
    undefined,
    details,
  )
}

/** Decode each stream independently. Never forward raw subprocess streams to IPC. */
export function decodeMeasurementOutput(
  args: string[],
  exit: number | null,
  stdout: string,
  stderr: string,
): unknown {
  const output = json(stdout)
  const errorOutput = exit === 0 ? undefined : json(stderr)
  for (const stream of [output, errorOutput]) {
    const candidate = Array.isArray(stream)
      ? stream.find((item) => record(item)?.ecos_error !== undefined)
      : stream
    const envelope = readEnvelope(candidate)
    if (envelope) {
      const usage =
        envelope.code === 'cli.usage_error' || envelope.code === 'cli.command_error'
      const safe = externalEnvelope(
        envelope,
        usage ? '请检查 ECC 预估参数。' : 'ECC 预估失败，请检查设计和 ECC 环境。',
        'measurement',
      )
      // Normalize legacy CLI codes without issuing another occurrence ID.
      if (usage)
        throw asError({
          ...safe,
          code: 'validation.invalid_input',
          category: 'validation',
          retry_mode: 'with_changes',
          retryable: false,
        })
      throw asError(safe)
    }
    if (record(candidate)?.ecos_error !== undefined) throw invalidDocument()
  }

  const document = record(output)
  if (
    typeof document?.status === 'string' &&
    ['failed', 'resource_limit', 'sta_failed'].includes(document.status)
  ) {
    if (
      args[0] === 'timing-estimate' &&
      (exit === 0 || exit === 1) &&
      (document.status === 'sta_failed' || document.status === 'resource_limit') &&
      record(document.areaMeasurement)?.status === 'complete' &&
      diagnostics(document).some((line) =>
        /\b(?:timed? out|timeout|wall_timeout)\b/i.test(line),
      )
    ) {
      // The timing service validates the entire snapshot and its profile before use.
      return { ...document, status: 'sta_failed', warnings: [staTimeoutWarning] }
    }
    throw failureStatus(args, document, exit)
  }
  if (exit === 0) {
    if (!document) throw invalidDocument()
    return document
  }
  if (output !== undefined) throw invalidDocument()
  const unsupported =
    /no such command|unknown command|invalid choice|unrecognized (?:command|subcommand)|unknown subcommand/i
  if (unsupported.test(stderr.slice(0, 4096)) || unsupported.test(stdout.slice(0, 4096)))
    throw unsupportedCommand(args[0])
  if (exit === 2)
    throw measurementError('validation.invalid_input', '请检查 ECC 预估参数。')
  if (/^\s*[[{]/.test(stdout)) throw invalidDocument()
  throw measurementError(
    'operation.compilation_failed',
    'ECC 预估失败，请检查设计和 ECC 环境。',
  )
}
