import {
  DIAGNOSTIC_CONFIDENCES,
  DIAGNOSTIC_ORIGINS,
  DIAGNOSTIC_SCHEMA_VERSION,
  DIAGNOSTIC_SCOPES,
  DIAGNOSTIC_SEVERITIES,
  DOMAIN_STATUSES,
  ERROR_CATEGORIES,
  ERROR_ENVELOPE_SCHEMA_VERSION,
  EXECUTION_STATUSES,
  GATE_STATUSES,
  INTEGRITY_STATUSES,
  PRIVACY_DATA_TYPES,
  PRIVACY_HANDLINGS,
  PRIVACY_PURPOSES,
  PRIVACY_SENSITIVITIES,
  RETRY_MODES,
  RULE_MATURITIES,
  type DiagnosticRecord,
  type DomainSlice,
  type EcosError,
} from './contracts.js'
import type { TerminationRecord } from './arbitration.js'
import { parseJsonStrictNumbers } from './jcs.js'

const ERR_ID_RE = /^err_[A-Za-z0-9_-]{8,64}$/
const DIAG_ID_RE = /^diag_[A-Za-z0-9_-]{8,64}$/
const FINGERPRINT_RE = /^v2:[0-9a-f]{32}$/
const CODE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const TRACE_ID_RE = /^[0-9a-f]{32}$/

const CATEGORY_SET = new Set<string>(ERROR_CATEGORIES)
const RETRY_MODE_SET = new Set<string>(RETRY_MODES)
const SCOPE_SET = new Set<string>(DIAGNOSTIC_SCOPES)
const SEVERITY_SET = new Set<string>(DIAGNOSTIC_SEVERITIES)
const CONFIDENCE_SET = new Set<string>(DIAGNOSTIC_CONFIDENCES)
const ORIGIN_SET = new Set<string>(DIAGNOSTIC_ORIGINS)
const MATURITY_SET = new Set<string>(RULE_MATURITIES)
const EXEC_SET = new Set<string>(EXECUTION_STATUSES)
const DOMAIN_SET = new Set<string>(DOMAIN_STATUSES)
const GATE_SET = new Set<string>(GATE_STATUSES)
const INTEGRITY_SET = new Set<string>(INTEGRITY_STATUSES)
const SENSITIVITY_SET = new Set<string>(PRIVACY_SENSITIVITIES)
const DATA_TYPE_SET = new Set<string>(PRIVACY_DATA_TYPES)
const PURPOSE_SET = new Set<string>(PRIVACY_PURPOSES)
const HANDLING_SET = new Set<string>(PRIVACY_HANDLINGS)

export interface ValidationIssue {
  readonly path: string
  readonly message: string
}

export interface ValidationResult<T> {
  readonly valid: boolean
  readonly value?: T
  readonly issues: readonly ValidationIssue[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/** JSON Schema Draft 2020-12 string length counts Unicode code points, not UTF-16 code units (R6-17). */
function codePointLength(value: string): number {
  return Array.from(value).length
}

export function isValidCanonicalCode(code: unknown): code is string {
  return typeof code === 'string' && CODE_RE.test(code)
}

function checkKeys(
  raw: Record<string, unknown>,
  keys: readonly string[],
  prefix: string,
  issues: ValidationIssue[],
) {
  for (const key of Object.keys(raw)) {
    if (!keys.includes(key))
      issues.push({ path: prefix + key, message: 'unknown property' })
  }
}

function checkTextFields(
  raw: Record<string, unknown>,
  limits: Record<string, number>,
  prefix: string,
  issues: ValidationIssue[],
  optional = true,
) {
  for (const [key, max] of Object.entries(limits)) {
    const value = raw[key]
    if (optional && (!Object.hasOwn(raw, key) || value === null)) continue
    if (typeof value !== 'string' || codePointLength(value) > max) {
      issues.push({ path: prefix + key, message: `must be a string <= ${max} chars` })
    }
  }
}

function validateOutcome(raw: unknown, prefix: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    issues.push({ path: prefix, message: 'must be an object' })
    return
  }
  if (typeof raw.execution !== 'string' || !EXEC_SET.has(raw.execution)) {
    issues.push({ path: `${prefix}.execution`, message: 'invalid execution enum' })
  }
  if (typeof raw.domain !== 'string' || !DOMAIN_SET.has(raw.domain)) {
    issues.push({ path: `${prefix}.domain`, message: 'invalid domain enum' })
  }
  if (typeof raw.gate !== 'string' || !GATE_SET.has(raw.gate)) {
    issues.push({ path: `${prefix}.gate`, message: 'invalid gate enum' })
  }
  if (typeof raw.integrity !== 'string' || !INTEGRITY_SET.has(raw.integrity)) {
    issues.push({ path: `${prefix}.integrity`, message: 'invalid integrity enum' })
  }
}

export function validateEcosError(raw: unknown): ValidationResult<EcosError> {
  const issues: ValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return {
      valid: false,
      issues: [{ path: '$', message: 'EcosError must be an object' }],
    }
  }

  checkKeys(
    raw,
    [
      'schema_version',
      'occurrence_id',
      'code',
      'category',
      'request_id',
      'trace_id',
      'retryable',
      'retry_mode',
      'message',
      'message_key',
      'field_errors',
      'details',
      'diagnostic',
    ],
    '',
    issues,
  )
  checkTextFields(raw, { request_id: 128, message_key: 160 }, '', issues)
  if (raw.schema_version !== ERROR_ENVELOPE_SCHEMA_VERSION) {
    issues.push({
      path: 'schema_version',
      message: `must equal ${ERROR_ENVELOPE_SCHEMA_VERSION}`,
    })
  }
  if (typeof raw.occurrence_id !== 'string' || !ERR_ID_RE.test(raw.occurrence_id)) {
    issues.push({
      path: 'occurrence_id',
      message: 'must match ^err_[A-Za-z0-9_-]{8,64}$',
    })
  }
  if (!isValidCanonicalCode(raw.code)) {
    issues.push({ path: 'code', message: 'invalid canonical error code format' })
  }
  if (typeof raw.category !== 'string' || !CATEGORY_SET.has(raw.category)) {
    issues.push({ path: 'category', message: 'invalid category' })
  }
  if (typeof raw.retryable !== 'boolean') {
    issues.push({ path: 'retryable', message: 'must be boolean' })
  }
  if (typeof raw.retry_mode !== 'string' || !RETRY_MODE_SET.has(raw.retry_mode)) {
    issues.push({ path: 'retry_mode', message: 'invalid retry_mode' })
  }
  if (
    typeof raw.message !== 'string' ||
    codePointLength(raw.message) < 1 ||
    codePointLength(raw.message) > 1024
  ) {
    issues.push({ path: 'message', message: 'must be non-empty string <= 1024 chars' })
  }
  if (
    Object.hasOwn(raw, 'trace_id') &&
    raw.trace_id !== null &&
    (typeof raw.trace_id !== 'string' || !TRACE_ID_RE.test(raw.trace_id))
  ) {
    issues.push({ path: 'trace_id', message: 'must be 32 lowercase hex chars or null' })
  }

  if (Object.hasOwn(raw, 'field_errors')) {
    if (!Array.isArray(raw.field_errors) || raw.field_errors.length > 64) {
      issues.push({
        path: 'field_errors',
        message: 'must be an array of at most 64 field errors',
      })
    } else {
      const limits = { path: 256, code: 128, message: 512 }
      for (const [index, field] of raw.field_errors.entries()) {
        const path = `field_errors[${index}]`
        if (!isPlainObject(field)) {
          issues.push({ path, message: 'must be an object' })
          continue
        }
        checkKeys(field, Object.keys(limits), path + '.', issues)
        checkTextFields(field, limits, path + '.', issues, false)
      }
    }
  }
  if (Object.hasOwn(raw, 'details')) {
    if (!isPlainObject(raw.details) || Object.keys(raw.details).length > 32) {
      issues.push({
        path: 'details',
        message: 'must be an object with at most 32 properties',
      })
    } else {
      for (const [key, value] of Object.entries(raw.details)) {
        if (
          value !== null &&
          typeof value !== 'string' &&
          typeof value !== 'boolean' &&
          !Number.isFinite(value)
        ) {
          issues.push({ path: 'details.' + key, message: 'must be a JSON scalar' })
        }
      }
    }
  }
  if (Object.hasOwn(raw, 'diagnostic')) {
    const diag = raw.diagnostic
    if (!isPlainObject(diag)) {
      issues.push({ path: 'diagnostic', message: 'must be a DiagnosticSummary object' })
    } else {
      checkKeys(
        diag,
        [
          'occurrence_id',
          'fingerprint',
          'code',
          'category',
          'severity',
          'confidence',
          'origin',
          'step_id',
          'tool',
          'rule_id',
          'rule_maturity',
          'summary',
          'outcome',
        ],
        'diagnostic.',
        issues,
      )
      checkTextFields(
        diag,
        { step_id: 128, tool: 64, rule_id: 128 },
        'diagnostic.',
        issues,
      )
      if (
        Object.hasOwn(diag, 'rule_maturity') &&
        diag.rule_maturity !== null &&
        (typeof diag.rule_maturity !== 'string' || !MATURITY_SET.has(diag.rule_maturity))
      ) {
        issues.push({
          path: 'diagnostic.rule_maturity',
          message: 'invalid rule maturity',
        })
      }
      if (
        typeof diag.occurrence_id !== 'string' ||
        !DIAG_ID_RE.test(diag.occurrence_id)
      ) {
        issues.push({
          path: 'diagnostic.occurrence_id',
          message: 'invalid diag occurrence_id',
        })
      }
      if (
        typeof diag.fingerprint !== 'string' ||
        !FINGERPRINT_RE.test(diag.fingerprint)
      ) {
        issues.push({
          path: 'diagnostic.fingerprint',
          message: 'must match ^v2:[0-9a-f]{32}$',
        })
      }
      if (!isValidCanonicalCode(diag.code)) {
        issues.push({ path: 'diagnostic.code', message: 'invalid canonical code' })
      }
      if (typeof diag.category !== 'string' || !CATEGORY_SET.has(diag.category)) {
        issues.push({ path: 'diagnostic.category', message: 'invalid category' })
      }
      if (typeof diag.severity !== 'string' || !SEVERITY_SET.has(diag.severity)) {
        issues.push({ path: 'diagnostic.severity', message: 'invalid severity' })
      }
      if (typeof diag.confidence !== 'string' || !CONFIDENCE_SET.has(diag.confidence)) {
        issues.push({ path: 'diagnostic.confidence', message: 'invalid confidence' })
      }
      if (typeof diag.origin !== 'string' || !ORIGIN_SET.has(diag.origin)) {
        issues.push({ path: 'diagnostic.origin', message: 'invalid origin' })
      }
      if (
        typeof diag.summary !== 'string' ||
        !diag.summary ||
        codePointLength(diag.summary) > 512
      ) {
        issues.push({
          path: 'diagnostic.summary',
          message: 'must be non-empty string <= 512 chars',
        })
      }
      if (isPlainObject(diag.outcome)) {
        checkKeys(
          diag.outcome,
          ['execution', 'domain', 'gate', 'integrity'],
          'diagnostic.outcome.',
          issues,
        )
      }
      validateOutcome(diag.outcome, 'diagnostic.outcome', issues)
    }
  }

  return issues.length === 0
    ? { valid: true, value: raw as unknown as EcosError, issues: [] }
    : { valid: false, issues }
}

export function validateDiagnosticRecord(
  raw: unknown,
): ValidationResult<DiagnosticRecord> {
  const issues: ValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return {
      valid: false,
      issues: [{ path: '$', message: 'DiagnosticRecord must be an object' }],
    }
  }

  if (raw.schema_version !== DIAGNOSTIC_SCHEMA_VERSION) {
    issues.push({
      path: 'schema_version',
      message: `must equal ${DIAGNOSTIC_SCHEMA_VERSION}`,
    })
  }
  if (typeof raw.occurrence_id !== 'string' || !DIAG_ID_RE.test(raw.occurrence_id)) {
    issues.push({
      path: 'occurrence_id',
      message: 'must match ^diag_[A-Za-z0-9_-]{8,64}$',
    })
  }
  if (typeof raw.fingerprint !== 'string' || !FINGERPRINT_RE.test(raw.fingerprint)) {
    issues.push({ path: 'fingerprint', message: 'must match ^v2:[0-9a-f]{32}$' })
  }
  if (typeof raw.scope !== 'string' || !SCOPE_SET.has(raw.scope)) {
    issues.push({ path: 'scope', message: 'invalid scope' })
  }
  if (typeof raw.category !== 'string' || !CATEGORY_SET.has(raw.category)) {
    issues.push({ path: 'category', message: 'invalid category' })
  }
  if (!isValidCanonicalCode(raw.code)) {
    issues.push({ path: 'code', message: 'invalid canonical code' })
  }
  if (typeof raw.severity !== 'string' || !SEVERITY_SET.has(raw.severity)) {
    issues.push({ path: 'severity', message: 'invalid severity' })
  }
  if (typeof raw.confidence !== 'string' || !CONFIDENCE_SET.has(raw.confidence)) {
    issues.push({ path: 'confidence', message: 'invalid confidence' })
  }
  if (typeof raw.origin !== 'string' || !ORIGIN_SET.has(raw.origin)) {
    issues.push({ path: 'origin', message: 'invalid origin' })
  }

  // Producer validation
  if (!isPlainObject(raw.producer)) {
    issues.push({ path: 'producer', message: 'must be an object' })
  } else {
    for (const field of [
      'component',
      'adapter',
      'tool',
      'tool_version',
      'rule_id',
    ] as const) {
      if (
        typeof raw.producer[field] !== 'string' ||
        (raw.producer[field] as string).length < 1
      ) {
        issues.push({ path: `producer.${field}`, message: 'must be non-empty string' })
      }
    }
    if (
      typeof raw.producer.rule_version !== 'number' ||
      !Number.isInteger(raw.producer.rule_version) ||
      raw.producer.rule_version < 1
    ) {
      issues.push({ path: 'producer.rule_version', message: 'must be integer >= 1' })
    }
    if (
      typeof raw.producer.rule_maturity !== 'string' ||
      !MATURITY_SET.has(raw.producer.rule_maturity)
    ) {
      issues.push({ path: 'producer.rule_maturity', message: 'invalid rule_maturity' })
    }
  }

  if (!isPlainObject(raw.correlation)) {
    issues.push({ path: 'correlation', message: 'must be an object' })
  }

  validateOutcome(raw.outcome, 'outcome', issues)

  if (!Array.isArray(raw.termination_refs)) {
    issues.push({ path: 'termination_refs', message: 'must be an array' })
  }
  if (!Array.isArray(raw.relations)) {
    issues.push({ path: 'relations', message: 'must be an array' })
  }
  if (
    typeof raw.summary !== 'string' ||
    codePointLength(raw.summary) < 1 ||
    codePointLength(raw.summary) > 1024
  ) {
    issues.push({ path: 'summary', message: 'must be non-empty string <= 1024 chars' })
  }
  if (!isPlainObject(raw.facts)) {
    issues.push({ path: 'facts', message: 'must be an object' })
  }
  if (!Array.isArray(raw.evidence)) {
    issues.push({ path: 'evidence', message: 'must be an array' })
  } else {
    raw.evidence.forEach((item, index) => {
      if (!isPlainObject(item) || typeof item.type !== 'string') {
        issues.push({
          path: `evidence[${index}]`,
          message: 'must be object with string type',
        })
        return
      }
      if (item.type === 'layout_marker') {
        if (item.coordinate_space !== 'design_dbu') {
          issues.push({
            path: `evidence[${index}].coordinate_space`,
            message: 'must be design_dbu',
          })
        }
        if (
          typeof item.dbu_per_micron !== 'number' ||
          !Number.isInteger(item.dbu_per_micron) ||
          item.dbu_per_micron < 1
        ) {
          issues.push({
            path: `evidence[${index}].dbu_per_micron`,
            message: 'must be integer >= 1',
          })
        }
        if (
          !Array.isArray(item.bbox) ||
          item.bbox.length !== 4 ||
          !item.bbox.every((v) => typeof v === 'number' && Number.isInteger(v))
        ) {
          issues.push({
            path: `evidence[${index}].bbox`,
            message: 'must be 4-integer tuple',
          })
        }
        if (typeof item.generation_id !== 'string' || item.generation_id.length < 1) {
          issues.push({
            path: `evidence[${index}].generation_id`,
            message: 'must be non-empty string',
          })
        }
      }
    })
  }
  if (!Array.isArray(raw.actions)) {
    issues.push({ path: 'actions', message: 'must be an array' })
  } else {
    if (raw.actions.length > 16) {
      issues.push({ path: 'actions', message: 'must contain at most 16 items' })
    }
    const ACTION_ID_RE = /^[a-z][a-z0-9_]{1,63}$/
    const ACTION_TIER_SET = new Set(['guided', 'decision', 'auto'])
    const ACTION_UI_TARGET_SET = new Set([
      'open_params',
      'open_rtl',
      'open_layout',
      'open_log',
      'open_macro_editor',
      'export_bundle',
      'recreate_workspace',
    ])
    const ACTION_ALLOWED_FIELDS = new Set([
      'id',
      'tier',
      'label_key',
      'label_fallback',
      'ui_target',
      'evidence_ref',
      'allowed_knobs',
      'rerun_from_step',
      'prefer_fork',
      'params',
    ])
    const KNOWN_ACTION_PARAM_SPECS: Record<
      string,
      Record<string, (val: unknown) => boolean>
    > = {
      open_step_log: {
        step_id: (v) => typeof v === 'string' && codePointLength(v) <= 128,
        artifact_ref: (v) => typeof v === 'string' && codePointLength(v) <= 256,
        line: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1,
        tail_lines: (v) =>
          typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5000,
      },
      open_step_report: {
        step_id: (v) => typeof v === 'string' && codePointLength(v) <= 128,
        artifact_ref: (v) => typeof v === 'string' && codePointLength(v) <= 256,
        section: (v) => typeof v === 'string' && codePointLength(v) <= 128,
      },
      export_diagnostic_bundle: {
        attempt_id: (v) => typeof v === 'string' && codePointLength(v) <= 128,
        projection: (v) => v === 'ExportSafe' || v === 'OpsRestricted',
      },
      open_rtl_source: {
        artifact_ref: (v) => typeof v === 'string' && codePointLength(v) <= 256,
        line: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1,
        column: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1,
      },
      open_layout_marker: {
        generation_id: (v) => typeof v === 'string' && codePointLength(v) <= 128,
        layer: (v) => typeof v === 'string' && codePointLength(v) <= 64,
        rule: (v) => typeof v === 'string' && codePointLength(v) <= 128,
      },
      recreate_workspace: {
        source_workspace_id: (v) => typeof v === 'string' && codePointLength(v) <= 128,
        preserve_rtl: (v) => typeof v === 'boolean',
      },
    }
    raw.actions.forEach((action, index) => {
      const pfx = `actions[${index}]`
      if (!isPlainObject(action)) {
        issues.push({ path: pfx, message: 'must be an object' })
        return
      }
      for (const k of Object.keys(action)) {
        if (!ACTION_ALLOWED_FIELDS.has(k)) {
          issues.push({ path: `${pfx}.${k}`, message: 'unexpected action property' })
        }
      }
      if (typeof action.id !== 'string' || !ACTION_ID_RE.test(action.id)) {
        issues.push({ path: `${pfx}.id`, message: 'must match ^[a-z][a-z0-9_]{1,63}$' })
      }
      if (typeof action.tier !== 'string' || !ACTION_TIER_SET.has(action.tier)) {
        issues.push({ path: `${pfx}.tier`, message: 'must be guided | decision | auto' })
      }
      if (
        typeof action.label_key !== 'string' ||
        codePointLength(action.label_key) < 1 ||
        codePointLength(action.label_key) > 160
      ) {
        issues.push({
          path: `${pfx}.label_key`,
          message: 'must be non-empty string <= 160 chars',
        })
      }
      if (
        typeof action.label_fallback !== 'string' ||
        codePointLength(action.label_fallback) < 1 ||
        codePointLength(action.label_fallback) > 256
      ) {
        issues.push({
          path: `${pfx}.label_fallback`,
          message: 'must be non-empty string <= 256 chars',
        })
      }
      if (
        action.ui_target !== undefined &&
        action.ui_target !== null &&
        (typeof action.ui_target !== 'string' ||
          !ACTION_UI_TARGET_SET.has(action.ui_target))
      ) {
        issues.push({ path: `${pfx}.ui_target`, message: 'invalid ui_target enum' })
      }
      if (
        action.evidence_ref !== undefined &&
        action.evidence_ref !== null &&
        (typeof action.evidence_ref !== 'string' ||
          codePointLength(action.evidence_ref) > 256)
      ) {
        issues.push({
          path: `${pfx}.evidence_ref`,
          message: 'must be string <= 256 chars or null',
        })
      }
      if (action.allowed_knobs !== undefined) {
        if (
          !Array.isArray(action.allowed_knobs) ||
          action.allowed_knobs.length > 16 ||
          !action.allowed_knobs.every(
            (k) => typeof k === 'string' && codePointLength(k) <= 128,
          )
        ) {
          issues.push({
            path: `${pfx}.allowed_knobs`,
            message: 'must be array of up to 16 strings (<= 128 code points each)',
          })
        }
      }
      if (
        action.rerun_from_step !== undefined &&
        action.rerun_from_step !== null &&
        (typeof action.rerun_from_step !== 'string' ||
          codePointLength(action.rerun_from_step) > 128)
      ) {
        issues.push({
          path: `${pfx}.rerun_from_step`,
          message: 'must be string <= 128 chars or null',
        })
      }
      if (action.prefer_fork !== undefined && typeof action.prefer_fork !== 'boolean') {
        issues.push({ path: `${pfx}.prefer_fork`, message: 'must be a boolean' })
      }
      if (action.params !== undefined) {
        if (!isPlainObject(action.params)) {
          issues.push({ path: `${pfx}.params`, message: 'must be an object' })
        } else {
          const entries = Object.entries(action.params)
          if (entries.length > 16) {
            issues.push({
              path: `${pfx}.params`,
              message: 'must contain at most 16 properties',
            })
          }
          const knownSpec =
            typeof action.id === 'string' &&
            Object.hasOwn(KNOWN_ACTION_PARAM_SPECS, action.id)
              ? KNOWN_ACTION_PARAM_SPECS[action.id]
              : undefined
          for (const [pk, pv] of entries) {
            const isScalar =
              pv === null ||
              typeof pv === 'string' ||
              (typeof pv === 'number' && Number.isFinite(pv)) ||
              typeof pv === 'boolean'
            if (!isScalar) {
              issues.push({
                path: `${pfx}.params.${pk}`,
                message: 'must be scalar string | number | boolean | null',
              })
              continue
            }
            if (knownSpec) {
              const check = Object.hasOwn(knownSpec, pk) ? knownSpec[pk] : undefined
              if (!check) {
                issues.push({
                  path: `${pfx}.params.${pk}`,
                  message: `unexpected param '${pk}' for action '${action.id}'`,
                })
              } else if (!check(pv)) {
                issues.push({
                  path: `${pfx}.params.${pk}`,
                  message: `invalid value for param '${pk}' on action '${action.id}'`,
                })
              }
            }
          }
        }
      }
    })
  }

  // Privacy tags
  if (!isPlainObject(raw.privacy_tags)) {
    issues.push({ path: 'privacy_tags', message: 'must be an object' })
  } else {
    if (
      typeof raw.privacy_tags.sensitivity !== 'string' ||
      !SENSITIVITY_SET.has(raw.privacy_tags.sensitivity)
    ) {
      issues.push({ path: 'privacy_tags.sensitivity', message: 'invalid sensitivity' })
    }
    if (
      !Array.isArray(raw.privacy_tags.data_types) ||
      raw.privacy_tags.data_types.length < 1 ||
      !raw.privacy_tags.data_types.every(
        (t) => typeof t === 'string' && DATA_TYPE_SET.has(t),
      )
    ) {
      issues.push({
        path: 'privacy_tags.data_types',
        message: 'must be non-empty array of known data_types',
      })
    }
    if (
      !Array.isArray(raw.privacy_tags.allowed_purposes) ||
      !raw.privacy_tags.allowed_purposes.every(
        (p) => typeof p === 'string' && PURPOSE_SET.has(p),
      )
    ) {
      issues.push({
        path: 'privacy_tags.allowed_purposes',
        message: 'invalid allowed_purposes',
      })
    }
    if (
      !Array.isArray(raw.privacy_tags.handling) ||
      !raw.privacy_tags.handling.every(
        (h) => typeof h === 'string' && HANDLING_SET.has(h),
      )
    ) {
      issues.push({ path: 'privacy_tags.handling', message: 'invalid handling' })
    }
  }

  return issues.length === 0
    ? { valid: true, value: raw as unknown as DiagnosticRecord, issues: [] }
    : { valid: false, issues }
}

export function validateDomainSlice(raw: unknown): ValidationResult<DomainSlice> {
  const issues: ValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return {
      valid: false,
      issues: [{ path: '$', message: 'DomainSlice must be an object' }],
    }
  }
  if (raw.schema_version !== 1) {
    issues.push({ path: 'schema_version', message: 'must equal 1' })
  }
  for (const field of ['domain', 'owner', 'slice_version', 'requires_core'] as const) {
    if (typeof raw[field] !== 'string' || (raw[field] as string).length < 1) {
      issues.push({ path: field, message: 'must be non-empty string' })
    }
  }
  if (
    raw.visibility !== 'public' &&
    raw.visibility !== 'internal' &&
    raw.visibility !== 'commercial'
  ) {
    issues.push({ path: 'visibility', message: 'must be public | internal | commercial' })
  }
  if (!Array.isArray(raw.codes)) {
    issues.push({ path: 'codes', message: 'must be an array' })
  } else {
    raw.codes.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        issues.push({ path: `codes[${index}]`, message: 'must be an object' })
        return
      }
      if (!isValidCanonicalCode(entry.code)) {
        issues.push({ path: `codes[${index}].code`, message: 'invalid canonical code' })
      }
      if (typeof entry.category !== 'string' || !CATEGORY_SET.has(entry.category)) {
        issues.push({ path: `codes[${index}].category`, message: 'invalid category' })
      }
    })
  }

  return issues.length === 0
    ? { valid: true, value: raw as unknown as DomainSlice, issues: [] }
    : { valid: false, issues }
}

export type DiagnosticIngestionStatus =
  | 'native'
  | 'runtime_fact'
  | 'unknown'
  | 'contract_invalid'
  | 'schema_incompatible'
  | 'attempt_mismatch'

export interface DiagnosticIngestionResult {
  readonly status: DiagnosticIngestionStatus
  readonly record: DiagnosticRecord | null
  readonly termination: TerminationRecord | null
  readonly errorCode: string | null
  readonly automaticAllowed: boolean
  readonly issues: readonly ValidationIssue[]
}

/**
 * ADR-D6 Strict Consumer Ingestion Table (Alpha Direct Cut).
 * Zero fallback to v1 / StepFailure / legacy log regexes.
 * Preserves independent trusted TerminationRecord even when diagnostic JSON is corrupt.
 */
export function decodeDiagnosticInput(
  rawInput: unknown,
  options: {
    readonly expectedAttemptId?: string | null
    readonly termination?: TerminationRecord | null
  } = {},
): DiagnosticIngestionResult {
  const termination = options.termination ?? null

  // P1-N01: Parse raw JSON strings strictly with IEEE-754 safe-integer verification (rejects > 2^53-1 precision loss).
  let raw: unknown = rawInput
  if (typeof rawInput === 'string') {
    try {
      raw = parseJsonStrictNumbers(rawInput)
    } catch (err) {
      return {
        status: 'contract_invalid',
        record: null,
        termination,
        errorCode: 'diagnostic.contract_invalid',
        automaticAllowed: false,
        issues: [
          {
            path: '$',
            message: err instanceof Error ? err.message : 'invalid JSON payload',
          },
        ],
      }
    }
  }

  if (raw === null || raw === undefined) {
    if (termination !== null) {
      return {
        status: 'runtime_fact',
        record: null,
        termination,
        errorCode: null,
        automaticAllowed: false,
        issues: [],
      }
    }
    return {
      status: 'unknown',
      record: null,
      termination: null,
      errorCode: null,
      automaticAllowed: false,
      issues: [],
    }
  }

  // Unwrap an envelope only if its embedded diagnostic is a full DiagnosticRecord v2 object.
  if (
    isPlainObject(raw) &&
    raw.schema_version === ERROR_ENVELOPE_SCHEMA_VERSION &&
    isPlainObject(raw.diagnostic) &&
    raw.diagnostic.schema_version === DIAGNOSTIC_SCHEMA_VERSION
  ) {
    raw = raw.diagnostic
  }

  if (
    isPlainObject(raw) &&
    typeof raw.schema_version === 'number' &&
    raw.schema_version !== DIAGNOSTIC_SCHEMA_VERSION
  ) {
    return {
      status: 'schema_incompatible',
      record: null,
      termination,
      errorCode: 'contract.incompatible_schema',
      automaticAllowed: false,
      issues: [
        {
          path: 'schema_version',
          message: `unsupported DiagnosticRecord schema_version=${String(raw.schema_version)} (expected ${DIAGNOSTIC_SCHEMA_VERSION})`,
        },
      ],
    }
  }

  const validation = validateDiagnosticRecord(raw)
  if (!validation.valid || !validation.value) {
    return {
      status: 'contract_invalid',
      record: null,
      termination,
      errorCode: 'diagnostic.contract_invalid',
      automaticAllowed: false,
      issues: validation.issues,
    }
  }

  const record = validation.value
  if (
    options.expectedAttemptId &&
    record.correlation.attempt_id &&
    record.correlation.attempt_id !== options.expectedAttemptId
  ) {
    return {
      status: 'attempt_mismatch',
      record: null,
      termination,
      errorCode: 'diagnostic.attempt_mismatch',
      automaticAllowed: false,
      issues: [
        {
          path: 'correlation.attempt_id',
          message: `expected ${options.expectedAttemptId}, got ${record.correlation.attempt_id}`,
        },
      ],
    }
  }

  return {
    status: 'native',
    record,
    termination,
    errorCode: null,
    automaticAllowed:
      record.producer.rule_maturity !== 'experimental' &&
      record.category !== 'tool_crash',
    issues: [],
  }
}
