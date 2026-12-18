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
} from './contracts.js';

const AUDIENCE_PURPOSE_MAP: Readonly<Record<Audience, PrivacyPurpose>> = {
  cli_user: 'local_diagnostics',
  web_user: 'local_diagnostics',
  studio_user: 'local_diagnostics',
  admin_ops: 'platform_ops',
  support_export: 'support_export',
  ops_restricted: 'ops_restricted',
  ai_context: 'ai_context',
  benchmark: 'platform_ops',
};

const MAX_SENSITIVITY_BY_AUDIENCE: Readonly<Record<Audience, number>> = {
  cli_user: 2, // confidential allowed locally for owner
  web_user: 1, // project
  studio_user: 2,
  admin_ops: 2,
  support_export: 0, // ExportSafe strictly public/sanitized only
  ops_restricted: 2, // confidential allowed with explicit approval, never secret
  ai_context: 1,
  benchmark: 1,
};

const SENSITIVITY_LEVEL: Readonly<Record<PrivacySensitivity, number>> = {
  public: 0,
  project: 1,
  confidential: 2,
  secret: 3,
};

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
]);

const EXPORT_SAFE_FORBIDDEN_DATA_TYPES = new Set<PrivacyDataType>([
  'log_excerpt',
  'source_rtl',
  'constraints',
  'layout',
  'environment',
  'crash_raw',
  'repro',
  'credential',
]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:ecc|ecos)_(?:pat|tok|sk|pk)_[A-Za-z0-9_-]{8,}\b/gi,
  /\b(?:sk|pk|tok|pat|ghp|gho|ghu|ghs|glpat|ecos|ecc)_[A-Za-z0-9_-]{8,}\b/gi,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\b(?:api[_-]?key|secret|token|password|passwd|authorization|cookie)\s*[:=]\s*['"]?[^\s'",;]{4,}['"]?/gi,
];

const IDENTITY_PATTERNS: readonly RegExp[] = [
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
];

const PATH_PATTERNS: readonly RegExp[] = [
  /(?:\/[A-Za-z0-9._-]+){2,}/g,
  /[A-Za-z]:\\(?:[^\\\s"']+\\)*[^\\\s"']+/g,
];

const MEM_ADDR_PATTERN = /\b0x[0-9a-fA-F]{6,16}\b/g;

export interface RedactionOptions {
  readonly stripPaths?: boolean;
  readonly stripMemoryAddresses?: boolean;
  readonly stripIdentities?: boolean;
  readonly customRedactor?: (text: string) => string;
}

/**
 * Fail-closed text redactor. If redaction throws, returns null so caller omits text
 * rather than ever falling back to raw unredacted content.
 */
export function safeRedactText(text: string, options: RedactionOptions = {}): string | null {
  try {
    let out = text;
    if (options.customRedactor) {
      out = options.customRedactor(out);
    }
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, '[REDACTED_SECRET]');
    }
    if (options.stripIdentities) {
      for (const pattern of IDENTITY_PATTERNS) {
        out = out.replace(pattern, '<redacted_id>');
      }
    }
    if (options.stripPaths) {
      for (const pattern of PATH_PATTERNS) {
        out = out.replace(pattern, '<redacted_path>');
      }
    }
    if (options.stripMemoryAddresses) {
      out = out.replace(MEM_ADDR_PATTERN, '<redacted_addr>');
    }
    return out;
  } catch {
    return null;
  }
}

function isExportSafe(audience: Audience): boolean {
  return audience === 'support_export';
}

function sanitizeFacts(
  facts: Readonly<Record<string, ScalarValue>>,
  audience: Audience,
  customRedactor?: (text: string) => string,
): Record<string, ScalarValue> {
  const stripPaths = isExportSafe(audience) || audience === 'ai_context';
  const result: Record<string, ScalarValue> = {};
  for (const [key, value] of Object.entries(facts)) {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('password') ||
      lowerKey.includes('key') && !lowerKey.includes('metric_key') && !lowerKey.includes('message_key')
    ) {
      continue;
    }
    if (stripPaths && (lowerKey.includes('path') || lowerKey.includes('host') || lowerKey.includes('addr'))) {
      continue;
    }
    if (typeof value === 'string') {
      const redacted = safeRedactText(value, {
        stripPaths,
        stripMemoryAddresses: isExportSafe(audience),
        stripIdentities: isExportSafe(audience),
        customRedactor,
      });
      if (redacted !== null) {
        result[key] = redacted;
      }
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      result[key] = value;
    }
  }
  return result;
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
    };
    const safeList: DiagnosticEvidence[] = [];
    for (const item of evidence) {
      if (item.type === 'metric' || item.type === 'checklist') {
        safeList.push({
          type: item.type,
          artifact_ref: '<redacted_ref>',
          section: typeof item.section === 'string' ? (safeRedactText(item.section, redactOpt) ?? null) : null,
          metric_key: typeof item.metric_key === 'string' ? (safeRedactText(item.metric_key, redactOpt) ?? null) : null,
          observed: typeof item.observed === 'string' ? (safeRedactText(item.observed, redactOpt) ?? null) : (item.observed ?? null),
          limit: typeof item.limit === 'string' ? (safeRedactText(item.limit, redactOpt) ?? null) : (item.limit ?? null),
          unit: typeof item.unit === 'string' ? (safeRedactText(item.unit, redactOpt) ?? null) : null,
        });
      }
    }
    return safeList;
  }

  const stripPaths = audience === 'ai_context' || audience === 'web_user';
  const projected: DiagnosticEvidence[] = [];

  for (const item of evidence) {
    if (item.type === 'log') {
      const redactedText =
        typeof item.text === 'string'
          ? safeRedactText(item.text, { stripPaths, stripMemoryAddresses: false, customRedactor })
          : undefined;
      projected.push({
        ...item,
        ...(redactedText !== undefined && redactedText !== null ? { text: redactedText } : { text: undefined }),
      });
    } else if (item.type === 'source') {
      const redactedExcerpt =
        typeof item.excerpt === 'string'
          ? safeRedactText(item.excerpt, { stripPaths, customRedactor })
          : undefined;
      projected.push({
        ...item,
        ...(redactedExcerpt !== undefined && redactedExcerpt !== null
          ? { excerpt: redactedExcerpt }
          : { excerpt: undefined }),
      });
    } else {
      projected.push(item);
    }
  }

  return projected;
}

function projectActions(
  actions: readonly DiagnosticAction[],
  audience: Audience,
  isToolCrash: boolean,
  isExperimental: boolean,
): DiagnosticAction[] {
  if (audience === 'support_export' || audience === 'benchmark') {
    return [];
  }
  return actions.filter((action) => {
    if (action.tier === 'auto' && (isToolCrash || isExperimental)) {
      return false;
    }
    return true;
  });
}

export interface ProjectDiagnosticOptions {
  readonly customRedactor?: (text: string) => string;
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
  const safeAudience: Audience = Object.hasOwn(AUDIENCE_PURPOSE_MAP, audience) ? audience : 'support_export';
  const tags = record.privacy_tags;
  const purpose = AUDIENCE_PURPOSE_MAP[safeAudience];
  const isToolCrash = record.category === 'tool_crash';
  const isExperimental = record.producer.rule_maturity === 'experimental';

  const sensitivityLevel = Object.hasOwn(SENSITIVITY_LEVEL, tags.sensitivity)
    ? SENSITIVITY_LEVEL[tags.sensitivity]
    : 3; // Unknown sensitivity fails closed as secret.
  const hasUnknownDataType = tags.data_types.some((dt) => !KNOWN_DATA_TYPES.has(dt));
  const hasCredential = tags.data_types.includes('credential') || sensitivityLevel >= 3;
  const handlingOmit = tags.handling.includes('omit') || tags.handling.includes('encrypt_isolated');
  const purposeAllowed = tags.allowed_purposes.includes(purpose);
  const sensitivityAllowed = sensitivityLevel <= MAX_SENSITIVITY_BY_AUDIENCE[safeAudience];

  const exportSafeBlocked =
    isExportSafe(safeAudience) &&
    (hasUnknownDataType || tags.data_types.some((dt) => EXPORT_SAFE_FORBIDDEN_DATA_TYPES.has(dt)));

  // P0-N01: ALL 4D dimensions (sensitivity, data_types, allowed_purposes, handling) MUST be satisfied;
  // NEVER skip sensitivity checks for ExportSafe (support_export requires strictly public sensitivity).
  const mustOmitSensitiveFields =
    hasCredential ||
    handlingOmit ||
    hasUnknownDataType ||
    (!purposeAllowed && safeAudience !== 'cli_user' && safeAudience !== 'studio_user') ||
    !sensitivityAllowed ||
    exportSafeBlocked;

  const redactOpts: RedactionOptions = {
    stripPaths: isExportSafe(safeAudience) || safeAudience === 'ai_context',
    stripMemoryAddresses: isExportSafe(safeAudience),
    stripIdentities: isExportSafe(safeAudience),
    customRedactor: options.customRedactor,
  };

  const redactedSummary = mustOmitSensitiveFields
    ? `[Redacted summary for ${record.code}]`
    : (safeRedactText(record.summary, redactOpts) ?? `[Redacted summary for ${record.code}]`);

  const correlation = isExportSafe(safeAudience)
    ? {
        trace_id: typeof record.correlation.trace_id === 'string'
          ? (safeRedactText(record.correlation.trace_id, redactOpts) ?? null)
          : null,
        step_id: typeof record.correlation.step_id === 'string'
          ? (safeRedactText(record.correlation.step_id, redactOpts) ?? null)
          : null,
      }
    : {
        ...(record.correlation.trace_id !== undefined ? { trace_id: record.correlation.trace_id } : {}),
        ...(record.correlation.project_id !== undefined ? { project_id: record.correlation.project_id } : {}),
        ...(record.correlation.workspace_id !== undefined ? { workspace_id: record.correlation.workspace_id } : {}),
        ...(record.correlation.workspace_revision !== undefined ? { workspace_revision: record.correlation.workspace_revision } : {}),
        ...(record.correlation.job_id !== undefined ? { job_id: record.correlation.job_id } : {}),
        ...(record.correlation.job_attempt !== undefined ? { job_attempt: record.correlation.job_attempt } : {}),
        ...(record.correlation.run_id !== undefined ? { run_id: record.correlation.run_id } : {}),
        ...(record.correlation.step_id !== undefined ? { step_id: record.correlation.step_id } : {}),
        ...(record.correlation.attempt_id !== undefined ? { attempt_id: record.correlation.attempt_id } : {}),
        ...(record.correlation.invocation_id !== undefined ? { invocation_id: record.correlation.invocation_id } : {}),
      };

  const reproRef =
    safeAudience === 'cli_user' || safeAudience === 'studio_user' || safeAudience === 'ops_restricted'
      ? (record.repro_ref ?? null)
      : null;

  // P0-N01: Construct projected record strictly from empty whitelist object — NEVER spread unknown keys!
  const projected: DiagnosticRecord = {
    schema_version: record.schema_version,
    occurrence_id: record.occurrence_id,
    // Fingerprint is NEVER recomputed after projection/redaction!
    fingerprint: record.fingerprint,
    scope: record.scope,
    category: record.category,
    code: record.code,
    severity: record.severity,
    confidence: record.confidence,
    origin: record.origin,
    producer: {
      component: record.producer.component,
      adapter: record.producer.adapter,
      tool: record.producer.tool,
      tool_version: record.producer.tool_version,
      rule_id: record.producer.rule_id,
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
    termination_refs: isExportSafe(safeAudience) ? [] : [...record.termination_refs],
    ...(record.cause_step !== undefined ? { cause_step: record.cause_step } : {}),
    ...(record.substage !== undefined ? { substage: record.substage } : {}),
    ...(record.recovery_start_step !== undefined ? { recovery_start_step: record.recovery_start_step } : {}),
    ...(record.blocked_steps !== undefined ? { blocked_steps: [...record.blocked_steps] } : {}),
    ...(record.affected_steps !== undefined ? { affected_steps: [...record.affected_steps] } : {}),
    relations: record.relations.map((r) => ({
      type: r.type,
      target_occurrence_id: r.target_occurrence_id,
    })),
    summary: redactedSummary,
    ...(record.message_key !== undefined ? { message_key: record.message_key } : {}),
    facts: mustOmitSensitiveFields
      ? {}
      : sanitizeFacts(record.facts, safeAudience, options.customRedactor),
    evidence: mustOmitSensitiveFields
      ? []
      : projectEvidenceList(record.evidence, safeAudience, options.customRedactor),
    actions: projectActions(record.actions, safeAudience, isToolCrash, isExperimental),
    repro_ref: reproRef,
    privacy_tags: {
      sensitivity: tags.sensitivity,
      data_types: [...tags.data_types],
      allowed_purposes: [...tags.allowed_purposes],
      handling: [...tags.handling],
    },
  };
  return projected;
}

export function projectEcosErrorForAudience(
  error: EcosError,
  audience: Audience,
  options: ProjectDiagnosticOptions = {},
): EcosError {
  const safeAudience: Audience = Object.hasOwn(AUDIENCE_PURPOSE_MAP, audience) ? audience : 'support_export';
  const stripPaths = safeAudience !== 'cli_user' && safeAudience !== 'studio_user';
  const redactOpts: RedactionOptions = {
    stripPaths,
    stripMemoryAddresses: isExportSafe(safeAudience),
    stripIdentities: isExportSafe(safeAudience),
    customRedactor: options.customRedactor,
  };
  const safeMessage =
    safeRedactText(error.message, redactOpts) ?? `Operation failed (${error.code})`;

  const safeDetails = error.details
    ? sanitizeFacts(error.details, safeAudience, options.customRedactor)
    : undefined;

  const safeFieldErrors = error.field_errors
    ? error.field_errors.map((fe) => ({
        path: fe.path,
        code: fe.code,
        message: safeRedactText(fe.message, redactOpts) ?? 'Invalid field',
      }))
    : undefined;

  const safeDiagnostic = error.diagnostic
    ? {
        occurrence_id: error.diagnostic.occurrence_id,
        // Never recompute fingerprint!
        fingerprint: error.diagnostic.fingerprint,
        code: error.diagnostic.code,
        category: error.diagnostic.category,
        severity: error.diagnostic.severity,
        confidence: error.diagnostic.confidence,
        origin: error.diagnostic.origin,
        ...(error.diagnostic.step_id !== undefined ? { step_id: error.diagnostic.step_id } : {}),
        ...(error.diagnostic.tool !== undefined ? { tool: error.diagnostic.tool } : {}),
        ...(error.diagnostic.rule_id !== undefined ? { rule_id: error.diagnostic.rule_id } : {}),
        ...(error.diagnostic.rule_maturity !== undefined ? { rule_maturity: error.diagnostic.rule_maturity } : {}),
        summary:
          safeRedactText(error.diagnostic.summary, redactOpts) ?? `Diagnostic ${error.diagnostic.code}`,
        outcome: {
          execution: error.diagnostic.outcome.execution,
          domain: error.diagnostic.outcome.domain,
          gate: error.diagnostic.outcome.gate,
          integrity: error.diagnostic.outcome.integrity,
        },
      }
    : undefined;

  // P0-N01: Build strictly from explicit whitelist — NEVER copy unknown extra fields.
  return {
    schema_version: error.schema_version,
    occurrence_id: error.occurrence_id,
    code: error.code,
    category: error.category,
    ...(error.request_id !== undefined ? { request_id: error.request_id } : {}),
    ...(error.trace_id !== undefined ? { trace_id: error.trace_id } : {}),
    retryable: error.retryable,
    retry_mode: error.retry_mode,
    message: safeMessage,
    ...(error.message_key !== undefined ? { message_key: error.message_key } : {}),
    ...(safeFieldErrors !== undefined ? { field_errors: safeFieldErrors } : {}),
    ...(safeDetails !== undefined ? { details: safeDetails } : {}),
    ...(safeDiagnostic !== undefined ? { diagnostic: safeDiagnostic } : {}),
  };
}

/**
 * Builds controlled RepairCard projections from DiagnosticRecord actions.
 * Numeric percentages use integer basis points (`_bp`) to avoid 0.78 vs 78% ambiguity.
 */
export function buildRepairCards(record: DiagnosticRecord, audience: Audience): readonly RepairCard[] {
  const projected = projectDiagnosticForAudience(record, audience);
  const numericFactsBp: Record<string, number> = {};
  for (const [key, val] of Object.entries(projected.facts)) {
    if (key.endsWith('_bp') && typeof val === 'number' && Number.isInteger(val)) {
      numericFactsBp[key] = val;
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
            : 'A2';
    return {
      action_id: action.id,
      label: action.label_fallback,
      tier: action.tier,
      requires_confirmation: authLevel === 'A4' || action.tier === 'decision',
      authorization_level: authLevel,
      ui_target: action.ui_target ?? null,
      rerun_from_step: action.rerun_from_step ?? null,
      prefer_fork: action.prefer_fork ?? false,
      ...(Object.keys(numericFactsBp).length > 0 ? { numeric_facts_bp: numericFactsBp } : {}),
    };
  });
}
