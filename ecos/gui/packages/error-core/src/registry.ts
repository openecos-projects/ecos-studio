import type {
  Audience,
  DiagnosticRecord,
  DomainCodeEntry,
  DomainSlice,
  ErrorCategory,
  RepairCard,
} from './contracts.js';
import { buildRepairCards, projectDiagnosticForAudience } from './privacy.js';
import { isValidCanonicalCode, validateDomainSlice } from './validation.js';

export interface ErrorCoreOptions {
  readonly slices: readonly DomainSlice[];
  /**
   * Open-Core isolation guard: defaults to `false`.
   * Only closed-source commercial composition roots (e.g. Web API) may pass `allowCommercial: true`.
   */
  readonly allowCommercial?: boolean;
}

export interface DiagnosticDisplayModel {
  readonly code: string;
  readonly isKnownCode: boolean;
  readonly category: ErrorCategory;
  readonly occurrenceId: string;
  readonly fingerprint: string;
  readonly severity: DiagnosticRecord['severity'];
  readonly confidence: DiagnosticRecord['confidence'];
  readonly isToolDefect: boolean;
  readonly userNoticeBanner: string | null;
  readonly summary: string;
  readonly automaticAllowed: boolean;
  readonly toolLabel: string;
  readonly ruleMaturity: DiagnosticRecord['producer']['rule_maturity'];
  readonly outcome: DiagnosticRecord['outcome'];
  readonly facts: DiagnosticRecord['facts'];
  readonly evidence: DiagnosticRecord['evidence'];
  readonly actions: DiagnosticRecord['actions'];
  readonly repairCards: readonly RepairCard[];
  readonly reproRef: string | null;
}

export interface ErrorCoreInstance {
  readonly lookupCode: (code: string) => DomainCodeEntry | null;
  readonly hasCode: (code: string) => boolean;
  readonly listDomains: () => readonly string[];
  readonly isAutomaticRecoveryAllowed: (record: DiagnosticRecord) => boolean;
  readonly resolveDisplayModel: (record: DiagnosticRecord, audience: Audience) => DiagnosticDisplayModel;
}

export function createErrorCore(options: ErrorCoreOptions): ErrorCoreInstance {
  const allowCommercial = options.allowCommercial === true;
  const codeMap = new Map<string, DomainCodeEntry>();
  const domainNames: string[] = [];
  const seenDomains = new Set<string>();

  for (const slice of options.slices) {
    const check = validateDomainSlice(slice);
    if (!check.valid) {
      const detail = check.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
      throw new Error(`Invalid domain slice '${slice?.domain ?? 'unknown'}': ${detail}`);
    }
    if (slice.visibility === 'commercial' && !allowCommercial) {
      throw new Error(
        `Open-Core boundary violation: commercial domain slice '${slice.domain}' cannot be registered when allowCommercial=false`,
      );
    }
    if (seenDomains.has(slice.domain)) {
      throw new Error(`Duplicate domain slice registered: '${slice.domain}'`);
    }
    seenDomains.add(slice.domain);
    domainNames.push(slice.domain);

    for (const entry of slice.codes) {
      if (codeMap.has(entry.code)) {
        throw new Error(`Duplicate canonical error code across slices: '${entry.code}'`);
      }
      codeMap.set(entry.code, entry);
    }
  }

  function lookupCode(code: string): DomainCodeEntry | null {
    return codeMap.get(code) ?? null;
  }

  function isAutomaticRecoveryAllowed(record: DiagnosticRecord): boolean {
    if (record.category === 'tool_crash') return false;
    if (record.producer.rule_maturity === 'experimental') return false;
    if (!isValidCanonicalCode(record.code)) return false;
    const entry = codeMap.get(record.code);
    // Safe fallback for unknown valid codes: preserve code, NEVER allow automatic recovery!
    if (!entry) return false;
    return entry.automatic_allowed === true;
  }

  function resolveDisplayModel(record: DiagnosticRecord, audience: Audience): DiagnosticDisplayModel {
    const projected = projectDiagnosticForAudience(record, audience);
    const entry = codeMap.get(projected.code) ?? null;
    const isKnownCode = entry !== null;
    const isToolDefect = projected.category === 'tool_crash';
    const automaticAllowed = isAutomaticRecoveryAllowed(record);

    const userNoticeBanner = isToolDefect
      ? '非操作错误：底层 EDA 工具发生异常崩溃，原始产物已隔离保护。'
      : null;

    const toolLabel = projected.producer.tool_version
      ? `${projected.producer.tool} ${projected.producer.tool_version}`
      : projected.producer.tool;

    return {
      code: projected.code,
      isKnownCode,
      category: projected.category,
      occurrenceId: projected.occurrence_id,
      fingerprint: projected.fingerprint,
      severity: projected.severity,
      confidence: projected.confidence,
      isToolDefect,
      userNoticeBanner,
      summary: projected.summary,
      automaticAllowed,
      toolLabel,
      ruleMaturity: projected.producer.rule_maturity,
      outcome: projected.outcome,
      facts: projected.facts,
      evidence: projected.evidence,
      actions: projected.actions,
      repairCards: buildRepairCards(record, audience),
      reproRef: projected.repro_ref ?? null,
    };
  }

  return {
    lookupCode,
    hasCode: (code: string) => codeMap.has(code),
    listDomains: () => [...domainNames],
    isAutomaticRecoveryAllowed,
    resolveDisplayModel,
  };
}
