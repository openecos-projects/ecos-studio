import type {
  DiagnosticConfidence,
  DiagnosticRecord,
  DiagnosticScope,
  DiagnosticSeverity,
} from './contracts.js';

const SCOPE_RANK: Readonly<Record<DiagnosticScope, number>> = {
  invocation: 10,
  tool: 20,
  step: 30,
  artifact: 40,
  flow: 50,
  workspace: 60,
  project: 70,
  environment: 80,
};

const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> = {
  blocker: 10,
  error: 20,
  warning: 30,
  info: 40,
};

const CONFIDENCE_RANK: Readonly<Record<DiagnosticConfidence, number>> = {
  confirmed: 10,
  likely: 20,
  unknown: 30,
};

export interface RankingOptions {
  /** Only rank records matching this attempt_id (prevents cross-attempt mixing). */
  readonly attemptId?: string | null;
  /** Primary code already frozen by D5 arbitration (D5 always has final precedence). */
  readonly d5PrimaryCode?: string | null;
  /** Ordered flow topology for deterministic tie-breaking by step order. */
  readonly flowTopologyOrder?: readonly string[];
}

export interface RankedDiagnosticsResult {
  readonly primary: DiagnosticRecord | null;
  readonly ranked: readonly DiagnosticRecord[];
  readonly independentRoots: readonly DiagnosticRecord[];
  readonly rejectedCrossAttempt: readonly DiagnosticRecord[];
}

function sourcePriority(record: DiagnosticRecord): number {
  if (record.origin === 'native') return 10;
  if (record.origin === 'runtime_fact') return 20;
  return 30;
}

function stepTopologyIndex(record: DiagnosticRecord, topology: Map<string, number>): number {
  const step = record.cause_step ?? record.correlation.step_id ?? '';
  const idx = topology.get(step);
  return idx !== undefined ? idx : Number.MAX_SAFE_INTEGER;
}

/**
 * ADR-D6 Deterministic Root-Cause Ranker.
 *
 * Strict D5 Precedence Boundary:
 * If `d5PrimaryCode` is set (e.g. confirmed OOM or native crash), diagnostics matching
 * `d5PrimaryCode` always rank strictly ahead of all other diagnostics, preventing a
 * structured tool result from overriding a D5-confirmed OOM or crash.
 */
export function rankDiagnostics(
  records: readonly DiagnosticRecord[],
  options: RankingOptions = {},
): RankedDiagnosticsResult {
  const eligible: DiagnosticRecord[] = [];
  const rejectedCrossAttempt: DiagnosticRecord[] = [];

  for (const record of records) {
    if (
      options.attemptId &&
      record.correlation.attempt_id &&
      record.correlation.attempt_id !== options.attemptId
    ) {
      rejectedCrossAttempt.push(record);
      continue;
    }
    eligible.push(record);
  }

  const topology = new Map<string, number>();
  (options.flowTopologyOrder ?? []).forEach((stepId, index) => {
    topology.set(stepId, index);
  });

  // Identify records that are explicitly downstream consequences (caused_by / blocked_by another eligible record).
  const eligibleIds = new Set(eligible.map((r) => r.occurrence_id));
  const downstreamIds = new Set<string>();
  for (const record of eligible) {
    for (const rel of record.relations) {
      if (
        (rel.type === 'caused_by' || rel.type === 'blocked_by') &&
        eligibleIds.has(rel.target_occurrence_id)
      ) {
        downstreamIds.add(record.occurrence_id);
      }
    }
  }

  const d5PrimaryCode = options.d5PrimaryCode ?? null;
  const d5FatalOverride =
    d5PrimaryCode === 'resource.oom_killed' ||
    (d5PrimaryCode !== null &&
      (d5PrimaryCode.startsWith('tool.segfault') ||
        d5PrimaryCode === 'tool.abort' ||
        d5PrimaryCode === 'tool.bus_error' ||
        d5PrimaryCode === 'tool.floating_point_exception' ||
        d5PrimaryCode === 'tool.illegal_instruction'));

  const compare = (a: DiagnosticRecord, b: DiagnosticRecord): number => {
    // 0. D5 Final Precedence Boundary.
    if (d5PrimaryCode !== null) {
      const aMatchesD5 = a.code === d5PrimaryCode ? 0 : 1;
      const bMatchesD5 = b.code === d5PrimaryCode ? 0 : 1;
      if (aMatchesD5 !== bMatchesD5) return aMatchesD5 - bMatchesD5;
    }

    // 1. Root causes precede downstream blocked/caused consequences.
    const aDownstream = downstreamIds.has(a.occurrence_id) ? 1 : 0;
    const bDownstream = downstreamIds.has(b.occurrence_id) ? 1 : 0;
    if (aDownstream !== bDownstream) return aDownstream - bDownstream;

    // 2. Same-attempt structured result > runtime_fact > unknown (unless D5 fatal override already settled).
    if (!d5FatalOverride) {
      const srcDiff = sourcePriority(a) - sourcePriority(b);
      if (srcDiff !== 0) return srcDiff;
    }

    // 3. Six-tuple deterministic tie-break:
    //    scope_rank -> severity_rank -> confidence_rank -> flow_topology_index -> canonical_code -> occurrence_id
    const scopeDiff = SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope];
    if (scopeDiff !== 0) return scopeDiff;

    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;

    const confDiff = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
    if (confDiff !== 0) return confDiff;

    const topoDiff = stepTopologyIndex(a, topology) - stepTopologyIndex(b, topology);
    if (topoDiff !== 0) return topoDiff;

    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.occurrence_id !== b.occurrence_id) return a.occurrence_id < b.occurrence_id ? -1 : 1;
    return 0;
  };

  const ranked = [...eligible].sort(compare);
  const independentRoots = ranked.filter((r) => !downstreamIds.has(r.occurrence_id));

  return {
    primary: ranked[0] ?? null,
    ranked,
    independentRoots,
    rejectedCrossAttempt,
  };
}
