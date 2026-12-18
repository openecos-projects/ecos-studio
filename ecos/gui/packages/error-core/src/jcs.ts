import { sha256Hex } from './sha256.js';

function compareUtf16CodeUnits(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS).
 * Produces deterministic UTF-8 canonical JSON without whitespace.
 */
export function jcsCanonicalize(value: unknown): string {
  if (value === null) return 'null';

  const kind = typeof value;
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError('JCS does not permit NaN or Infinity numbers');
    }
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (kind === 'bigint') {
    const bi = value as bigint;
    if (bi > BigInt(Number.MAX_SAFE_INTEGER) || bi < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new RangeError('JCS integer exceeds IEEE-754 safe integer range');
    }
    return bi.toString(10);
  }

  if (Array.isArray(value)) {
    const parts = value.map((item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        return 'null';
      }
      return jcsCanonicalize(item);
    });
    return `[${parts.join(',')}]`;
  }

  if (kind === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareUtf16CodeUnits);
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${jcsCanonicalize(prop)}`);
    }
    return `{${entries.join(',')}}`;
  }

  throw new TypeError(`Unsupported value type for JCS canonicalization: ${kind}`);
}

export interface DiagnosticFingerprintInput {
  readonly code: string;
  readonly scope: string;
  readonly canonicalStepToken: string | null;
  readonly toolName: string | null;
  readonly substage: string | null;
  readonly terminationSignalOrType: string | null;
  readonly normalizedPublicFactSignature: Record<string, string | number | boolean | null> | string | null;
}

/**
 * Computes the authoritative ECOS DiagnosticRecord v2 fingerprint:
 *   "v2:" + sha256(JCS([code, scope, canonical_step_token, tool_name, substage,
 *                       termination_signal_or_type, normalized_public_fact_signature]))[:32]
 * Never includes arbitrary rule_id, tool_version, or private design identifiers.
 */
export function computeDiagnosticFingerprint(input: DiagnosticFingerprintInput): string {
  const tuple = [
    input.code,
    input.scope,
    input.canonicalStepToken ?? '',
    input.toolName ?? '',
    input.substage ?? '',
    input.terminationSignalOrType ?? '',
    input.normalizedPublicFactSignature ?? null,
  ];
  const digest = sha256Hex(jcsCanonicalize(tuple));
  return `v2:${digest.slice(0, 32)}`;
}

/**
 * Full 256-bit (64-hex) SHA-256 over JCS canonical form for security decisions
 * (attempt_signature, plan_digest, replay defense).
 */
export function computeSecurityDigestJcs(payload: unknown): string {
  return sha256Hex(jcsCanonicalize(payload));
}
