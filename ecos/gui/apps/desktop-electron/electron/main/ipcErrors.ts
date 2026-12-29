import {
  projectDiagnosticForAudience,
  validateDiagnosticRecord,
  type DiagnosticRecord,
  type DiagnosticSummary,
  type EcosError,
  type ErrorCategory,
  type RetryMode,
} from '@ecos/error-core'
import {
  boundedText,
  desktopText,
  errorEnvelope,
  privateDetail,
  projectEnvelope,
  readEnvelope,
  redactCredentials,
} from '../services/errorEnvelope'

export interface DesktopBridgeErrorResult {
  error: {
    code?: string
    details?: unknown
    diagnostic?: DiagnosticRecord
    ecos_error: EcosError
    message: string
    name: string
    requestId: string
    retryable: boolean
  }
  ok: false
}

const desktopCodes = {
  'desktop.ipc_handler_failed': ['engine_internal', 'never'],
  'desktop.ipc_unauthorized': ['auth_security', 'never'],
  'desktop.sidecar_unavailable': ['external_dependency', 'transient'],
  'desktop.settings_corrupt': ['contract', 'with_changes'],
  'desktop.log_storage_degraded': ['resource', 'transient'],
} as const satisfies Record<string, [ErrorCategory, RetryMode]>

const legacyCodes = new Map<string, keyof typeof desktopCodes>([
  ['EACCES', 'desktop.ipc_unauthorized'],
  ['EPERM', 'desktop.ipc_unauthorized'],
  ['IPC_UNAUTHORIZED', 'desktop.ipc_unauthorized'],
  ['PROJECT_PATH_ACCESS_DENIED', 'desktop.ipc_unauthorized'],
  ['PROJECT_SCOPE_DENIED', 'desktop.ipc_unauthorized'],
  ['SIDECAR_UNAVAILABLE', 'desktop.sidecar_unavailable'],
  ['ECC_SIDECAR_UNAVAILABLE', 'desktop.sidecar_unavailable'],
  ['ECC_SIDECAR_FORCE_QUIT', 'desktop.sidecar_unavailable'],
  ['ECONNRESET', 'desktop.sidecar_unavailable'],
  ['SETTINGS_CORRUPT', 'desktop.settings_corrupt'],
  ['LOG_STORAGE_DEGRADED', 'desktop.log_storage_degraded'],
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeBridgeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (depth > 4) return '[TRUNCATED]'
  if (typeof value === 'string') return desktopText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value))
    return value.slice(0, 32).map((item) => sanitizeBridgeValue(item, depth + 1))
  if (!isRecord(value)) return
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value).slice(0, 32)) {
    if (privateDetail(key)) continue
    out[desktopText(key)] =
      /token|secret|password|authorization|cookie|(?:api|private)[_-]?key/i.test(key)
        ? '[REDACTED]'
        : sanitizeBridgeValue(item, depth + 1)
  }
  return out
}

function projectRecord(raw: unknown): DiagnosticRecord | undefined {
  if (!isRecord(raw)) return
  const validated = validateDiagnosticRecord(raw)
  if (!validated.valid || !validated.value) return
  const diagnostic = projectDiagnosticForAudience(validated.value, 'studio_user', {
    customRedactor: redactCredentials,
  })
  return { ...diagnostic, summary: boundedText(diagnostic.summary, 512) }
}

function summarize(diagnostic: DiagnosticRecord): DiagnosticSummary {
  return {
    occurrence_id: diagnostic.occurrence_id,
    fingerprint: diagnostic.fingerprint,
    code: diagnostic.code,
    category: diagnostic.category,
    severity: diagnostic.severity,
    confidence: diagnostic.confidence,
    origin: diagnostic.origin,
    step_id: diagnostic.correlation.step_id ?? null,
    tool: diagnostic.producer.tool,
    rule_id: diagnostic.producer.rule_id,
    rule_maturity: diagnostic.producer.rule_maturity,
    summary: diagnostic.summary,
    outcome: diagnostic.outcome,
  }
}

function fallbackEnvelope(
  rawCode: string,
  message: string,
  requestId: string,
  diagnostic?: DiagnosticRecord,
) {
  const code = Object.hasOwn(desktopCodes, rawCode)
    ? (rawCode as keyof typeof desktopCodes)
    : (legacyCodes.get(rawCode) ?? 'desktop.ipc_handler_failed')
  const [category, mode] = desktopCodes[code]
  const retryMode = ['EAGAIN', 'EBUSY', 'ETIMEDOUT'].includes(rawCode)
    ? 'transient'
    : mode
  return {
    ...errorEnvelope(
      diagnostic?.code ?? code,
      diagnostic?.category ?? category,
      retryMode,
      message,
    ),
    request_id: requestId,
    ...(diagnostic ? { diagnostic: summarize(diagnostic) } : {}),
  }
}

// Mask only complete public identifiers while the audience projector redacts the rest.
const publicEccCode =
  /^ECC_(?:CLI_PLATFORM_UNSUPPORTED|(?:AREA|TIMING)_ESTIMATE_(?:CANCELLED|TIMEOUT|UNSUPPORTED))$/

function projectIpcEnvelope(envelope: EcosError): EcosError {
  const identifiers = new Map<string, string>()
  const message = envelope.message.replace(/\bECC_[\w-]+/g, (token) => {
    if (
      !publicEccCode.test(token) &&
      !legacyCodes.has(token) &&
      token !== 'ECC_TIMING_ESTIMATE_BIN' &&
      token !== 'ECC_AREA_ESTIMATE_BIN'
    )
      return token
    const masked = token.replace('ECC_', 'ECC~')
    identifiers.set(masked, token)
    return masked
  })
  if (!identifiers.size) return projectEnvelope(envelope)
  const projected = projectEnvelope({ ...envelope, message })
  return {
    ...projected,
    message: projected.message.replace(
      /\bECC~[\w-]+/g,
      (token) => identifiers.get(token) ?? token,
    ),
  }
}

export function serializeIpcError(
  error: unknown,
  requestId: string,
): DesktopBridgeErrorResult['error'] {
  const incoming = readEnvelope(error)
  const source = isRecord(error) ? error : {}
  const rawCode =
    typeof source.code === 'string' && /^[\w.-]{1,128}$/.test(source.code)
      ? source.code
      : ''
  const publicCode = publicEccCode.test(rawCode)
  const legacyCode =
    legacyCodes.has(rawCode) || publicCode ? rawCode : desktopText(rawCode)
  const details = source.details
  const diagnostic = projectRecord(
    source.diagnostic ??
      (isRecord(source.ecos_error) ? source.ecos_error.diagnostic : undefined) ??
      (isRecord(source.ecosError) ? source.ecosError.diagnostic : undefined) ??
      (isRecord(details) ? details.diagnostic : undefined),
  )
  const envelope = incoming
    ? { ...incoming, request_id: incoming.request_id ?? requestId }
    : fallbackEnvelope(
        rawCode,
        typeof source.message === 'string' && source.message
          ? source.message
          : 'Desktop request failed.',
        requestId,
        diagnostic,
      )
  const projected = projectIpcEnvelope(envelope)
  const code = incoming && !publicCode ? projected.code : legacyCode
  const safeDetails = incoming?.details === undefined ? details : projected.details
  return {
    ...(code ? { code } : {}),
    ...(isRecord(safeDetails) || Array.isArray(safeDetails)
      ? { details: sanitizeBridgeValue(safeDetails) }
      : {}),
    ...(diagnostic ? { diagnostic } : {}),
    ecos_error: projected,
    message: projected.message,
    name: error instanceof Error ? desktopText(error.name) : 'Error',
    requestId,
    retryable: projected.retryable,
  }
}
