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

const EXPORT_SAFE_FORBIDDEN_DATA_TYPES = new Set<PrivacyDataType>([
  'source_rtl',
  'constraints',
  'layout',
  'environment',
  'crash_raw',
  'repro',
  'credential',
]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|tok|pat|ghp|glpat|ecos)_[A-Za-z0-9_-]{8,}\b/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\b(?:api[_-]?key|secret|token|password|passwd|authorization)\s*[:=]\s*['"]?[^\s'",;]{4,}['"]?/gi,
];

const PATH_PATTERNS: readonly RegExp[] = [
  /(?:\/[A-Za-z0-9._-]+){2,}/g,
  /[A-Za-z]:\\(?:[^\\\s"']+\\)*[^\\\s"']+/g,
];

const MEM_ADDR_PATTERN = /\b0x[0-9a-fA-F]{6,16}\b/g;

export interface RedactionOptions {
  readonly stripPaths?: boolean;
  readonly stripMemoryAddresses?: boolean;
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
        customRedactor,
      });
      if (redacted !== null) {
        result[key] = redacted;
      }
    } else {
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
    const safeList: DiagnosticEvidence[] = [];
    for (const item of evidence) {
      if (item.type === 'metric' || item.type === 'checklist') {
        safeList.push({
          type: item.type,
          artifact_ref: '<redacted_ref>',
          section: item.section ?? null,
          metric_key: item.metric_key ?? null,
          observed: typeof item.observed === 'string' ? (safeRedactText(item.observed, { stripPaths: true, stripMemoryAddresses: true, customRedactor }) ?? null) : (item.observed ?? null),
          limit: typeof item.limit === 'string' ? (safeRedactText(item.limit, { stripPaths: true, stripMemoryAddresses: true, customRedactor }) ?? null) : (item.limit ?? null),
          unit: item.unit ?? null,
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
  const tags = record.privacy_tags;
  const purpose = AUDIENCE_PURPOSE_MAP[audience];
  const isToolCrash = record.category === 'tool_crash';
  const isExperimental = record.producer.rule_maturity === 'experimental';

  const hasCredential = tags.data_types.includes('credential') || tags.sensitivity === 'secret';
  const handlingOmit = tags.handling.includes('omit') || tags.handling.includes('encrypt_isolated');
  const purposeAllowed = tags.allowed_purposes.includes(purpose);
  const sensitivityAllowed =
    SENSITIVITY_LEVEL[tags.sensitivity] <= MAX_SENSITIVITY_BY_AUDIENCE[audience];

  const exportSafeBlocked =
    isExportSafe(audience) &&
    tags.data_types.some((dt) => EXPORT_SAFE_FORBIDDEN_DATA_TYPES.has(dt));

  const mustOmitSensitiveFields =
    hasCredential ||
    handlingOmit ||
    (!purposeAllowed && audience !== 'cli_user' && audience !== 'studio_user') ||
    (!sensitivityAllowed && !isExportSafe(audience)) ||
    exportSafeBlocked;

  const redactedSummary = mustOmitSensitiveFields
    ? `[Redacted summary for ${record.code}]`
    : (safeRedactText(record.summary, {
        stripPaths: isExportSafe(audience) || audience === 'ai_context',
        stripMemoryAddresses: isExportSafe(audience),
        customRedactor: options.customRedactor,
      }) ?? `[Redacted summary for ${record.code}]`);

  const correlation = isExportSafe(audience)
    ? {
        trace_id: record.correlation.trace_id ?? null,
        step_id: record.correlation.step_id ?? null,
      }
    : record.correlation;

  const reproRef =
    audience === 'cli_user' || audience === 'studio_user' || audience === 'ops_restricted'
      ? (record.repro_ref ?? null)
      : null;

  return {
    ...record,
    // Fingerprint is NEVER recomputed after projection/redaction!
    fingerprint: record.fingerprint,
    correlation,
    summary: redactedSummary,
    facts: mustOmitSensitiveFields
      ? {}
      : sanitizeFacts(record.facts, audience, options.customRedactor),
    evidence: mustOmitSensitiveFields
      ? []
      : projectEvidenceList(record.evidence, audience, options.customRedactor),
    actions: projectActions(record.actions, audience, isToolCrash, isExperimental),
    repro_ref: reproRef,
  };
}

export function projectEcosErrorForAudience(
  error: EcosError,
  audience: Audience,
  options: ProjectDiagnosticOptions = {},
): EcosError {
  const stripPaths = audience !== 'cli_user' && audience !== 'studio_user';
  const safeMessage =
    safeRedactText(error.message, {
      stripPaths,
      stripMemoryAddresses: isExportSafe(audience),
      customRedactor: options.customRedactor,
    }) ?? `Operation failed (${error.code})`;

  const safeDetails = error.details
    ? sanitizeFacts(error.details, audience, options.customRedactor)
    : undefined;

  const safeDiagnostic = error.diagnostic
    ? {
        ...error.diagnostic,
        // Never recompute fingerprint!
        fingerprint: error.diagnostic.fingerprint,
        summary:
          safeRedactText(error.diagnostic.summary, {
            stripPaths,
            stripMemoryAddresses: isExportSafe(audience),
            customRedactor: options.customRedactor,
          }) ?? `Diagnostic ${error.diagnostic.code}`,
      }
    : undefined;

  return {
    ...error,
    message: safeMessage,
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
