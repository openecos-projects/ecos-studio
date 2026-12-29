import type {
  Audience,
  DiagnosticAction,
  DiagnosticEvidence,
  DiagnosticRecord,
  EcosError,
  PrivacyDataType,
  PrivacyPurpose,
  PrivacySensitivity,
  RepairCard,
  ScalarValue,
} from './contracts.js'

const AUDIENCE_PURPOSE_MAP: Readonly<Record<Audience, PrivacyPurpose>> = {
  cli_user: 'local_diagnostics',
  web_user: 'local_diagnostics',
  studio_user: 'local_diagnostics',
  admin_ops: 'platform_ops',
  support_export: 'support_export',
  ops_restricted: 'ops_restricted',
  ai_context: 'ai_context',
  benchmark: 'platform_ops',
}

const MAX_SENSITIVITY_BY_AUDIENCE: Readonly<Record<Audience, number>> = {
  cli_user: 2, // confidential allowed locally for owner
  web_user: 1, // project
  studio_user: 2,
  admin_ops: 2,
  support_export: 0, // ExportSafe strictly public/sanitized only
  ops_restricted: 2, // confidential allowed with explicit approval, never secret
  ai_context: 1,
  benchmark: 1,
}

const SENSITIVITY_LEVEL: Readonly<Record<PrivacySensitivity, number>> = {
  public: 0,
  project: 1,
  confidential: 2,
  secret: 3,
}

const KNOWN_DATA_TYPES = new Set<PrivacyDataType>([
  'runtime',
  'metric',
  'log_excerpt',
  'source_rtl',
  'constraints',
  'layout',
  'environment',
  'crash_raw',
  'repro',
  'credential',
])

const EXPORT_SAFE_FORBIDDEN_DATA_TYPES = new Set<PrivacyDataType>([
  'log_excerpt',
  'source_rtl',
  'constraints',
  'layout',
  'environment',
  'crash_raw',
  'repro',
  'credential',
])

const SECRET_PATTERNS: readonly RegExp[] = [
  // P0-N01: No leading \b on distinctive token prefixes so adjacent text like `v1ecc_pat_...` is ALWAYS caught!
  /(?:ecc|ecos)_(?:pat|tok|sk|pk)_[A-Za-z0-9_-]{8,}/gi,
  /(?:ghp|gho|ghu|ghs|glpat)_[A-Za-z0-9_-]{8,}/gi,
  /\b(?:sk|pk|tok|pat|ecos|ecc)_[A-Za-z0-9_-]{8,}/gi,
  /(?:sk-[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})/g,
  /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|OPENSSH PRIVATE KEY|RSA PRIVATE KEY|EC PRIVATE KEY)-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:api[_-]?key|secret|token|password|passwd|authorization|cookie)\s*[:=]\s*['"]?[^\s'",;]{4,}['"]?/gi,
]

const INDEPENDENT_SECRET_SENTINEL =
  /(?:ecc|ecos)_(?:pat|tok|sk|pk)_|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|glpat-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}/i

const IDENTITY_PATTERNS: readonly RegExp[] = [
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
]

const PATH_PATTERNS: readonly RegExp[] = [
  /(?:\/[A-Za-z0-9._-]+){2,}/g,
  /[A-Za-z]:\\(?:[^\\\s"']+\\)*[^\\\s"']+/g,
]

const MEM_ADDR_PATTERN = /\b0x[0-9a-fA-F]{6,16}\b/g

export interface RedactionOptions {
  readonly stripPaths?: boolean
  readonly stripMemoryAddresses?: boolean
  readonly stripIdentities?: boolean
  readonly customRedactor?: (text: string) => string
}

export function containsSecretPattern(text: string): boolean {
  return (
    SECRET_PATTERNS.some((pattern) => text.search(pattern) >= 0) ||
    INDEPENDENT_SECRET_SENTINEL.test(text)
  )
}

/**
 * Fail-closed text redactor. If redaction throws, returns null so caller omits text
 * rather than ever falling back to raw unredacted content.
 */
export function safeRedactText(
  text: string,
  options: RedactionOptions = {},
): string | null {
  try {
    let out = text
    if (options.customRedactor) {
      out = options.customRedactor(out)
    }
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, '[REDACTED_SECRET]')
    }
    if (options.stripIdentities) {
      for (const pattern of IDENTITY_PATTERNS) {
        out = out.replace(pattern, '<redacted_id>')
      }
    }
    if (options.stripPaths) {
      for (const pattern of PATH_PATTERNS) {
        out = out.replace(pattern, '<redacted_path>')
      }
    }
    if (options.stripMemoryAddresses) {
      out = out.replace(MEM_ADDR_PATTERN, '<redacted_addr>')
    }
    // Fail-closed post-redaction check: if any secret pattern still survives, omit rather than leak.
    if (containsSecretPattern(out)) {
      return null
    }
    return out
  } catch {
    return null
  }
}

function scrubLeakedSecretsInTree(value: unknown, keyName?: string): unknown {
  if (typeof value === 'string') {
    // Preserve valid v2 fingerprints untouched; scrub any string that matches secret patterns.
    if (keyName === 'fingerprint' && /^v2:[0-9a-f]{32}$/.test(value)) {
      return value
    }
    if (containsSecretPattern(value)) {
      const cleaned = safeRedactText(value, {
        stripPaths: true,
        stripMemoryAddresses: true,
        stripIdentities: true,
      })
      return cleaned !== null && !containsSecretPattern(cleaned)
        ? cleaned
        : '[REDACTED_SECRET]'
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubLeakedSecretsInTree(item))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubLeakedSecretsInTree(v, k)
    }
    return out
  }
  return value
}

function assertNoLeakedSecrets<T>(projected: T): T {
  const scrubbed = scrubLeakedSecretsInTree(projected) as T
  if (containsSecretPattern(JSON.stringify(scrubbed))) {
    throw new Error(
      'Privacy projection fail-closed: secret pattern remained after projection',
    )
  }
  return scrubbed
}

function isExportSafe(audience: Audience): boolean {
  return audience === 'support_export'
}

function sanitizeFacts(
  facts: Readonly<Record<string, ScalarValue>>,
  audience: Audience,
  customRedactor?: (text: string) => string,
): Record<string, ScalarValue> {
  const stripPaths = isExportSafe(audience) || audience === 'ai_context'
  const result: Record<string, ScalarValue> = {}
  for (const [key, value] of Object.entries(facts)) {
    const lowerKey = key.toLowerCase()
    if (
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('password') ||
      (lowerKey.includes('key') &&
        !lowerKey.includes('metric_key') &&
        !lowerKey.includes('message_key'))
    ) {
      continue
    }
    if (
      stripPaths &&
      (lowerKey.includes('path') ||
        lowerKey.includes('host') ||
        lowerKey.includes('addr'))
    ) {
      continue
    }
    if (typeof value === 'string') {
      const redacted = safeRedactText(value, {
        stripPaths,
        stripMemoryAddresses: isExportSafe(audience),
        stripIdentities: isExportSafe(audience),
        customRedactor,
      })
      if (redacted !== null) {
        result[key] = redacted
      }
    } else if (
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean' ||
      value === null
    ) {
      result[key] = value
    }
  }
  return result
}

function projectEvidenceList(
  evidence: readonly DiagnosticEvidence[],
  audience: Audience,
  customRedactor?: (text: string) => string,
): DiagnosticEvidence[] {
  if (isExportSafe(audience)) {
    // ExportSafe forbids raw stderr/log text, source RTL excerpts, layout coordinates, raw crash frames.
    const redactOpt: RedactionOptions = {
      stripPaths: true,
      stripMemoryAddresses: true,
      stripIdentities: true,
      customRedactor,
    }
    const safeList: DiagnosticEvidence[] = []
    for (const item of evidence) {
      if (item.type === 'metric' || item.type === 'checklist') {
        safeList.push({
          type: item.type,
          artifact_ref: '<redacted_ref>',
          section:
            typeof item.section === 'string'
              ? (safeRedactText(item.section, redactOpt) ?? null)
              : null,
          metric_key:
            typeof item.metric_key === 'string'
              ? (safeRedactText(item.metric_key, redactOpt) ?? null)
              : null,
          observed:
            typeof item.observed === 'string'
              ? (safeRedactText(item.observed, redactOpt) ?? null)
              : (item.observed ?? null),
          limit:
            typeof item.limit === 'string'
              ? (safeRedactText(item.limit, redactOpt) ?? null)
              : (item.limit ?? null),
          unit:
            typeof item.unit === 'string'
              ? (safeRedactText(item.unit, redactOpt) ?? null)
              : null,
        })
      }
    }
    return safeList
  }

  const stripPaths = audience === 'ai_context' || audience === 'web_user'
  const projected: DiagnosticEvidence[] = []

  for (const item of evidence) {
    if (item.type === 'log') {
      const redactedText =
        typeof item.text === 'string'
          ? safeRedactText(item.text, {
              stripPaths,
              stripMemoryAddresses: false,
              customRedactor,
            })
          : undefined
      projected.push({
        ...item,
        ...(redactedText !== undefined && redactedText !== null
          ? { text: redactedText }
          : { text: undefined }),
      })
    } else if (item.type === 'source') {
      const redactedExcerpt =
        typeof item.excerpt === 'string'
          ? safeRedactText(item.excerpt, { stripPaths, customRedactor })
          : undefined
      projected.push({
        ...item,
        ...(redactedExcerpt !== undefined && redactedExcerpt !== null
          ? { excerpt: redactedExcerpt }
          : { excerpt: undefined }),
      })
    } else {
      projected.push(item)
    }
  }

  return projected
}

function projectActions(
  actions: readonly DiagnosticAction[],
  audience: Audience,
  isToolCrash: boolean,
  isExperimental: boolean,
): DiagnosticAction[] {
  if (audience === 'support_export' || audience === 'benchmark') {
    return []
  }
  return actions.filter((action) => {
    if (action.tier === 'auto' && (isToolCrash || isExperimental)) {
      return false
    }
    return true
  })
}

export interface ProjectDiagnosticOptions {
  readonly customRedactor?: (text: string) => string
}

/**
 * 4D Privacy Projection across all 7 ECOS exits.
 * - Strictly preserves `fingerprint` (never recomputed after redaction!).
 * - Unknown privacy tags or `secret` sensitivity fail closed.
 * - Redactor exception fails closed by omitting fields rather than leaking raw text.
 */
export function projectDiagnosticForAudience(
  record: DiagnosticRecord,
  audience: Audience,
  options: ProjectDiagnosticOptions = {},
): DiagnosticRecord {
  const safeAudience: Audience = Object.hasOwn(AUDIENCE_PURPOSE_MAP, audience)
    ? audience
    : 'support_export'
  const tags = record.privacy_tags
  const purpose = AUDIENCE_PURPOSE_MAP[safeAudience]
  const isToolCrash = record.category === 'tool_crash'
  const isExperimental = record.producer.rule_maturity === 'experimental'

  const sensitivityLevel = Object.hasOwn(SENSITIVITY_LEVEL, tags.sensitivity)
    ? SENSITIVITY_LEVEL[tags.sensitivity]
    : 3 // Unknown sensitivity fails closed as secret.
  const hasUnknownDataType = tags.data_types.some((dt) => !KNOWN_DATA_TYPES.has(dt))
  const hasCredential = tags.data_types.includes('credential') || sensitivityLevel >= 3
  const handlingOmit =
    tags.handling.includes('omit') || tags.handling.includes('encrypt_isolated')
  const purposeAllowed = tags.allowed_purposes.includes(purpose)
  const sensitivityAllowed = sensitivityLevel <= MAX_SENSITIVITY_BY_AUDIENCE[safeAudience]

  const exportSafeBlocked =
    isExportSafe(safeAudience) &&
    (hasUnknownDataType ||
      tags.data_types.some((dt) => EXPORT_SAFE_FORBIDDEN_DATA_TYPES.has(dt)))

  // P0-N01: ALL 4D dimensions (sensitivity, data_types, allowed_purposes, handling) MUST be satisfied;
  // NEVER skip sensitivity checks for ExportSafe (support_export requires strictly public sensitivity).
  const mustOmitSensitiveFields =
    hasCredential ||
    handlingOmit ||
    hasUnknownDataType ||
    (!purposeAllowed && safeAudience !== 'cli_user' && safeAudience !== 'studio_user') ||
    !sensitivityAllowed ||
    exportSafeBlocked

  const redactOpts: RedactionOptions = {
    stripPaths: isExportSafe(safeAudience) || safeAudience === 'ai_context',
    stripMemoryAddresses: isExportSafe(safeAudience),
    stripIdentities: isExportSafe(safeAudience),
    customRedactor: options.customRedactor,
  }

  const redactedSummary = mustOmitSensitiveFields
    ? `[Redacted summary for ${record.code}]`
    : (safeRedactText(record.summary, redactOpts) ??
      `[Redacted summary for ${record.code}]`)

  const redactMetaRequired = (
    val: string,
    fallback: string,
    maxLen: number,
    omitWhenSensitive = false,
  ): string => {
    if (omitWhenSensitive && mustOmitSensitiveFields) {
      return fallback.slice(0, maxLen)
    }
    const cleaned = safeRedactText(val, redactOpts)
    if (cleaned === null || cleaned.length === 0) {
      return fallback.slice(0, maxLen)
    }
    return cleaned.slice(0, maxLen)
  }

  const redactMetaOptional = (
    val: string | null | undefined,
    maxLen: number,
    omitWhenSensitive = false,
  ): string | null | undefined => {
    if (val === undefined) return undefined
    if (val === null) return null
    if (omitWhenSensitive && mustOmitSensitiveFields) return undefined
    const cleaned = safeRedactText(val, redactOpts)
    if (cleaned === null) return undefined
    return cleaned.slice(0, maxLen)
  }

  const redactStringList = (
    items: readonly string[] | undefined,
    maxLen: number,
    omitWhenSensitive = false,
  ): string[] | undefined => {
    if (items === undefined) return undefined
    if (omitWhenSensitive && mustOmitSensitiveFields) return undefined
    const out: string[] = []
    for (const item of items) {
      const cleaned = safeRedactText(item, redactOpts)
      if (cleaned !== null && cleaned.length > 0) {
        out.push(cleaned.slice(0, maxLen))
      }
    }
    return out
  }

  const redactCorrelationVal = (
    val: string | null | undefined,
    maxLen: number,
  ): string | null | undefined => {
    if (val === undefined) return undefined
    if (val === null) return null
    const cleaned = safeRedactText(val, redactOpts)
    return cleaned === null ? null : cleaned.slice(0, maxLen)
  }

  const correlation = isExportSafe(safeAudience)
    ? {
        trace_id:
          typeof record.correlation.trace_id === 'string' &&
          /^[0-9a-f]{32}$/.test(record.correlation.trace_id)
            ? record.correlation.trace_id
            : null,
        step_id: mustOmitSensitiveFields
          ? null
          : typeof record.correlation.step_id === 'string'
            ? (redactCorrelationVal(record.correlation.step_id, 128) ?? null)
            : null,
      }
    : {
        ...(record.correlation.trace_id !== undefined
          ? { trace_id: redactCorrelationVal(record.correlation.trace_id, 32) ?? null }
          : {}),
        ...(record.correlation.project_id !== undefined
          ? {
              project_id:
                redactCorrelationVal(record.correlation.project_id, 128) ?? null,
            }
          : {}),
        ...(record.correlation.workspace_id !== undefined
          ? {
              workspace_id:
                redactCorrelationVal(record.correlation.workspace_id, 128) ?? null,
            }
          : {}),
        ...(record.correlation.workspace_revision !== undefined
          ? { workspace_revision: record.correlation.workspace_revision }
          : {}),
        ...(record.correlation.job_id !== undefined
          ? { job_id: redactCorrelationVal(record.correlation.job_id, 128) ?? null }
          : {}),
        ...(record.correlation.job_attempt !== undefined
          ? { job_attempt: record.correlation.job_attempt }
          : {}),
        ...(record.correlation.run_id !== undefined
          ? { run_id: redactCorrelationVal(record.correlation.run_id, 128) ?? null }
          : {}),
        ...(record.correlation.step_id !== undefined
          ? { step_id: redactCorrelationVal(record.correlation.step_id, 128) ?? null }
          : {}),
        ...(record.correlation.attempt_id !== undefined
          ? {
              attempt_id:
                redactCorrelationVal(record.correlation.attempt_id, 128) ?? null,
            }
          : {}),
        ...(record.correlation.invocation_id !== undefined
          ? {
              invocation_id:
                redactCorrelationVal(record.correlation.invocation_id, 128) ?? null,
            }
          : {}),
      }

  const rawReproRef =
    !mustOmitSensitiveFields &&
    (safeAudience === 'cli_user' ||
      safeAudience === 'studio_user' ||
      safeAudience === 'ops_restricted')
      ? (record.repro_ref ?? null)
      : null
  const reproRef =
    typeof rawReproRef === 'string'
      ? (safeRedactText(rawReproRef, { customRedactor: options.customRedactor }) ?? null)
      : null

  const safeCauseStep = redactMetaOptional(record.cause_step, 128, true)
  const safeSubstage = redactMetaOptional(record.substage, 128, true)
  const safeRecoveryStartStep = redactMetaOptional(record.recovery_start_step, 128, true)
  const safeMessageKey = redactMetaOptional(record.message_key, 160, false)
  const safeBlockedSteps = redactStringList(record.blocked_steps, 128, true)
  const safeAffectedSteps = redactStringList(record.affected_steps, 128, true)
  const safeTerminationRefs =
    isExportSafe(safeAudience) || mustOmitSensitiveFields
      ? []
      : (redactStringList(record.termination_refs, 128, false) ?? [])

  const safeActions: DiagnosticAction[] = projectActions(
    record.actions,
    safeAudience,
    isToolCrash,
    isExperimental,
  ).map((action) => ({
    ...action,
    label_fallback: safeRedactText(action.label_fallback, redactOpts) ?? action.id,
    ...(action.rerun_from_step !== undefined
      ? {
          rerun_from_step: redactMetaOptional(action.rerun_from_step, 128, false) ?? null,
        }
      : {}),
  }))

  // P0-N01: Construct projected record strictly from empty whitelist object — NEVER spread unknown keys!
  // All string metadata fields (including producer.tool_version & substage) are redacted AND obey `omit`/sensitivity!
  const projected: DiagnosticRecord = {
    schema_version: record.schema_version,
    occurrence_id: redactMetaRequired(record.occurrence_id, 'diag_redacted00', 69),
    // Fingerprint is NEVER recomputed after projection/redaction!
    fingerprint: record.fingerprint,
    scope: record.scope,
    category: record.category,
    code: record.code,
    severity: record.severity,
    confidence: record.confidence,
    origin: record.origin,
    producer: {
      component: redactMetaRequired(record.producer.component, 'redacted', 64),
      adapter: redactMetaRequired(record.producer.adapter, 'redacted', 64),
      tool: redactMetaRequired(record.producer.tool, 'redacted', 64),
      tool_version: redactMetaRequired(
        record.producer.tool_version,
        'redacted',
        128,
        true,
      ),
      rule_id: redactMetaRequired(record.producer.rule_id, 'redacted', 128),
      rule_version: record.producer.rule_version,
      rule_maturity: record.producer.rule_maturity,
    },
    correlation,
    outcome: {
      execution: record.outcome.execution,
      domain: record.outcome.domain,
      gate: record.outcome.gate,
      integrity: record.outcome.integrity,
    },
    termination_refs: safeTerminationRefs,
    ...(safeCauseStep !== undefined ? { cause_step: safeCauseStep } : {}),
    ...(safeSubstage !== undefined ? { substage: safeSubstage } : {}),
    ...(safeRecoveryStartStep !== undefined
      ? { recovery_start_step: safeRecoveryStartStep }
      : {}),
    ...(safeBlockedSteps !== undefined ? { blocked_steps: safeBlockedSteps } : {}),
    ...(safeAffectedSteps !== undefined ? { affected_steps: safeAffectedSteps } : {}),
    relations: record.relations.map((r) => ({
      type: r.type,
      target_occurrence_id: redactMetaRequired(
        r.target_occurrence_id,
        'diag_redacted00',
        69,
      ),
    })),
    summary: redactedSummary,
    ...(safeMessageKey !== undefined ? { message_key: safeMessageKey } : {}),
    facts: mustOmitSensitiveFields
      ? {}
      : sanitizeFacts(record.facts, safeAudience, options.customRedactor),
    evidence: mustOmitSensitiveFields
      ? []
      : projectEvidenceList(record.evidence, safeAudience, options.customRedactor),
    actions: safeActions,
    repro_ref: reproRef,
    privacy_tags: {
      sensitivity: tags.sensitivity,
      data_types: [...tags.data_types],
      allowed_purposes: [...tags.allowed_purposes],
      handling: [...tags.handling],
    },
  }
  return assertNoLeakedSecrets(projected)
}

// Redaction can expand even schema-valid input. Count Unicode code points on output.
function limitText(text: string, maximum: number): string {
  let end = 0
  for (const char of text) {
    if (maximum-- === 0) break
    end += char.length
  }
  return text.slice(0, end).toWellFormed()
}

export function projectEcosErrorForAudience(
  error: EcosError,
  audience: Audience,
  options: ProjectDiagnosticOptions = {},
): EcosError {
  const safeAudience: Audience = Object.hasOwn(AUDIENCE_PURPOSE_MAP, audience)
    ? audience
    : 'support_export'
  const stripPaths = safeAudience !== 'cli_user' && safeAudience !== 'studio_user'
  const redactOpts: RedactionOptions = {
    stripPaths,
    stripMemoryAddresses: isExportSafe(safeAudience),
    stripIdentities: isExportSafe(safeAudience),
    customRedactor: options.customRedactor,
  }
  const redact = (value: string, max: number, fallback: string) =>
    limitText(safeRedactText(value, redactOpts) || fallback, max)
  const optionalText = (value: string | null | undefined, max: number) => {
    if (typeof value !== 'string') return value
    const cleaned = safeRedactText(value, redactOpts)
    return cleaned === null ? null : limitText(cleaned, max)
  }
  const safeMessage = redact(error.message, 1024, `Operation failed (${error.code})`)

  const safeDetails = error.details
    ? Object.fromEntries(
        Object.entries(
          sanitizeFacts(error.details, safeAudience, options.customRedactor),
        ).slice(0, 32),
      )
    : undefined

  const safeFieldErrors = error.field_errors
    ? error.field_errors.slice(0, 64).map((fe) => ({
        path: redact(fe.path, 256, 'redacted'),
        code: redact(fe.code, 128, 'invalid'),
        message: redact(fe.message, 512, 'Invalid field'),
      }))
    : undefined

  const safeDiagnostic = error.diagnostic
    ? {
        occurrence_id:
          safeRedactText(error.diagnostic.occurrence_id, redactOpts) ?? 'diag_redacted00',
        // Never recompute fingerprint!
        fingerprint: error.diagnostic.fingerprint,
        code: error.diagnostic.code,
        category: error.diagnostic.category,
        severity: error.diagnostic.severity,
        confidence: error.diagnostic.confidence,
        origin: error.diagnostic.origin,
        ...(error.diagnostic.step_id !== undefined
          ? { step_id: optionalText(error.diagnostic.step_id, 128) }
          : {}),
        ...(error.diagnostic.tool !== undefined
          ? { tool: optionalText(error.diagnostic.tool, 64) }
          : {}),
        ...(error.diagnostic.rule_id !== undefined
          ? { rule_id: optionalText(error.diagnostic.rule_id, 128) }
          : {}),
        ...(error.diagnostic.rule_maturity !== undefined
          ? { rule_maturity: error.diagnostic.rule_maturity }
          : {}),
        summary: redact(
          error.diagnostic.summary,
          512,
          `Diagnostic ${error.diagnostic.code}`,
        ),
        outcome: {
          execution: error.diagnostic.outcome.execution,
          domain: error.diagnostic.outcome.domain,
          gate: error.diagnostic.outcome.gate,
          integrity: error.diagnostic.outcome.integrity,
        },
      }
    : undefined

  const safeRequestId = optionalText(error.request_id, 128)
  const safeTraceId =
    typeof error.trace_id === 'string'
      ? (safeRedactText(error.trace_id, redactOpts) ?? null)
      : error.trace_id
  const safeMessageKey = optionalText(error.message_key, 160)

  // P0-N01: Build strictly from explicit whitelist — NEVER copy unknown extra fields.
  return assertNoLeakedSecrets({
    schema_version: error.schema_version,
    occurrence_id: safeRedactText(error.occurrence_id, redactOpts) ?? 'err_redacted00',
    code: error.code,
    category: error.category,
    ...(safeRequestId !== undefined ? { request_id: safeRequestId } : {}),
    ...(safeTraceId !== undefined ? { trace_id: safeTraceId } : {}),
    retryable: error.retryable,
    retry_mode: error.retry_mode,
    message: safeMessage,
    ...(safeMessageKey !== undefined ? { message_key: safeMessageKey } : {}),
    ...(safeFieldErrors !== undefined ? { field_errors: safeFieldErrors } : {}),
    ...(safeDetails !== undefined ? { details: safeDetails } : {}),
    ...(safeDiagnostic !== undefined ? { diagnostic: safeDiagnostic } : {}),
  })
}

/**
 * Builds controlled RepairCard projections from DiagnosticRecord actions.
 * Numeric percentages use integer basis points (`_bp`) to avoid 0.78 vs 78% ambiguity.
 */
export function buildRepairCards(
  record: DiagnosticRecord,
  audience: Audience,
): readonly RepairCard[] {
  const projected = projectDiagnosticForAudience(record, audience)
  const numericFactsBp: Record<string, number> = {}
  for (const [key, val] of Object.entries(projected.facts)) {
    if (key.endsWith('_bp') && typeof val === 'number' && Number.isInteger(val)) {
      numericFactsBp[key] = val
    }
  }

  return projected.actions.map((action) => {
    const authLevel =
      action.tier === 'decision'
        ? 'A4'
        : action.tier === 'auto'
          ? 'A3'
          : action.ui_target === 'open_rtl' || action.ui_target === 'recreate_workspace'
            ? 'A4'
            : 'A2'
    return {
      action_id: action.id,
      label: action.label_fallback,
      tier: action.tier,
      requires_confirmation: authLevel === 'A4' || action.tier === 'decision',
      authorization_level: authLevel,
      ui_target: action.ui_target ?? null,
      rerun_from_step: action.rerun_from_step ?? null,
      prefer_fork: action.prefer_fork ?? false,
      ...(Object.keys(numericFactsBp).length > 0
        ? { numeric_facts_bp: numericFactsBp }
        : {}),
    }
  })
}
