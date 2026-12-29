import { randomUUID } from 'node:crypto'
import {
  RULE_MATURITIES,
  projectEcosErrorForAudience,
  safeRedactText,
  validateEcosError,
  type DiagnosticSummary,
  type EcosError,
  type ErrorCategory,
  type RetryMode,
} from '@ecos/error-core'

export function errorEnvelope(
  code: string,
  category: ErrorCategory,
  retryMode: RetryMode,
  message: string,
): EcosError {
  return {
    schema_version: 1,
    occurrence_id: 'err_' + randomUUID().replaceAll('-', ''),
    code,
    category,
    retry_mode: retryMode,
    retryable: retryMode === 'transient',
    message,
  }
}

export function boundedText(text: string, limit = 1024) {
  return text.length > limit
    ? Array.from(text.slice(0, 2 * limit))
        .slice(0, limit)
        .join('')
    : text
}

// Also cover quoted JSON keys and short credentials in CLI and provider messages.
export function redactCredentials(text: string) {
  return text.replace(
    /\b(?:bearer\s+|(?:authorization|(?:access|refresh)[_-]?token|api[_-]?key|password|secret|token|cookie)["']?\s*[:=]\s*["']?(?:Bearer\s+)?)[^\s"',;}]+/gi,
    '[REDACTED]',
  )
}

export function desktopText(text: string) {
  return boundedText(
    safeRedactText(text, { customRedactor: redactCredentials }) ?? '[REDACTED]',
  )
}

export function privateDetail(key: string) {
  return (
    key === '__proto__' ||
    /^(?:stack|stdout|stderr|body|response|response[_-]?body|headers|authorization|cookie)$/i.test(
      key,
    )
  )
}

/** Bound after redaction, which may expand a short value into a longer placeholder. */
export function projectEnvelope(error: EcosError): EcosError {
  const safe = projectEcosErrorForAudience(error, 'studio_user', {
    customRedactor: redactCredentials,
  })
  const details =
    safe.details &&
    Object.fromEntries(
      Object.entries(safe.details)
        .filter(([key]) => !privateDetail(key))
        .slice(0, 32)
        .map(([key, value]) => [
          key,
          typeof value === 'string' ? boundedText(value, 512) : value,
        ]),
    )
  return {
    ...safe,
    message: boundedText(safe.message),
    ...(details ? { details } : {}),
    ...(safe.diagnostic
      ? {
          diagnostic: {
            ...safe.diagnostic,
            summary: boundedText(safe.diagnostic.summary, 512),
          },
        }
      : {}),
  }
}

/** Accept a transport envelope or a directly thrown EcosError. Never cast a summary to a record. */
export function readEnvelope(error: unknown): EcosError | undefined {
  if (!error || typeof error !== 'object') return
  const raw =
    'ecos_error' in error
      ? error.ecos_error
      : 'ecosError' in error
        ? error.ecosError
        : error
  if (!raw || typeof raw !== 'object' || !('schema_version' in raw)) return
  const { valid, value } = validateEcosError(raw)
  if (!valid || !value) return
  // Bound optional fields before the audience projector iterates untrusted input.
  const { field_errors, diagnostic, details } = value
  if (
    value.code.length > 128 ||
    (value.request_id != null && typeof value.request_id !== 'string') ||
    (value.message_key != null && typeof value.message_key !== 'string') ||
    (field_errors !== undefined &&
      (!Array.isArray(field_errors) ||
        field_errors.length > 64 ||
        field_errors.some(
          (item) =>
            !item ||
            typeof item.path !== 'string' ||
            typeof item.code !== 'string' ||
            typeof item.message !== 'string',
        ))) ||
    (details !== undefined &&
      (!details || typeof details !== 'object' || Array.isArray(details))) ||
    (diagnostic &&
      (diagnostic.code.length > 128 ||
        [diagnostic.step_id, diagnostic.tool, diagnostic.rule_id].some(
          (v) => v != null && (typeof v !== 'string' || v.length > 128),
        ) ||
        (diagnostic.rule_maturity != null &&
          !RULE_MATURITIES.includes(diagnostic.rule_maturity))))
  )
    return
  return value
}

/**
 * External tools can put arbitrary response bodies in details and field errors.
 * Retain the validated identity and outcome, with a caller-owned display message.
 */
export function externalEnvelope(
  error: EcosError,
  message: string,
  source: 'provider' | 'measurement',
): EcosError {
  const { diagnostic, request_id, trace_id } = error
  let summary: DiagnosticSummary | undefined
  if (diagnostic) {
    const {
      occurrence_id,
      fingerprint,
      code,
      category,
      severity,
      confidence,
      origin,
      outcome,
    } = diagnostic
    summary =
      source === 'provider'
        ? {
            occurrence_id,
            fingerprint,
            code,
            category,
            severity,
            confidence,
            origin,
            outcome,
            summary: message,
          }
        : diagnostic
  }
  return projectEnvelope({
    schema_version: 1,
    occurrence_id: error.occurrence_id,
    code: error.code,
    category: error.category,
    retryable: error.retryable,
    retry_mode: error.retry_mode,
    message,
    ...(typeof request_id === 'string' && /^[\w.:-]{1,128}$/.test(request_id)
      ? { request_id }
      : {}),
    ...(trace_id ? { trace_id } : {}),
    ...(summary ? { diagnostic: summary } : {}),
  })
}
