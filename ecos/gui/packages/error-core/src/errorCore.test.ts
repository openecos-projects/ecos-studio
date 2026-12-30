import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildRepairCards,
  computeDiagnosticFingerprint,
  computeSecurityDigestJcs,
  containsSecretPattern,
  createErrorCore,
  decodeDiagnosticInput,
  jcsCanonicalize,
  projectDiagnosticForAudience,
  projectEcosErrorForAudience,
  rankDiagnostics,
  resolveAttemptOutcome,
  safeRedactText,
  sha256Hex,
  validateDiagnosticRecord,
  validateEcosError,
  type ArbitrationInput,
  type DiagnosticRecord,
  type DomainSlice,
  type EcosError,
  type StopDecision,
} from './index.js'

function makeValidDiagnostic(
  overrides: Partial<DiagnosticRecord> = {},
): DiagnosticRecord {
  return {
    schema_version: 2,
    occurrence_id: 'diag_01JH8M1QAAAA',
    fingerprint: 'v2:a81c4f920e317b4d91c04ef283b71a62',
    scope: 'step',
    category: 'domain_gate',
    code: 'placement.area_or_density_infeasible',
    severity: 'blocker',
    confidence: 'confirmed',
    origin: 'native',
    producer: {
      component: 'ecc',
      adapter: 'ecc_sizer',
      tool: 'sizer',
      tool_version: '0.1.0-alpha',
      rule_id: 'physical.utilization_overflow',
      rule_version: 1,
      rule_maturity: 'canonical',
    },
    correlation: {
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      project_id: 'proj_01',
      workspace_id: 'ws_01',
      workspace_revision: 17,
      step_id: 'timing_optimization',
      attempt_id: 'att_01',
    },
    outcome: {
      execution: 'failed',
      domain: 'infeasible',
      gate: 'not_evaluated',
      integrity: 'partial',
    },
    termination_refs: ['term_att_01_inv_2'],
    cause_step: 'timing_optimization',
    substage: 'legalization',
    relations: [],
    summary: 'Utilization 103.44% exceeds limit 99.00% at /nfs/secret/design/top.v',
    facts: {
      observed_util_bp: 10344,
      limit_bp: 9900,
      api_token: 'sk_live_secret_1234567890',
    },
    evidence: [
      {
        type: 'log',
        artifact_ref: 'step://timing_optimization/att_01/log',
        line: 482,
        text: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret /home/user/rtl/top.v 0x7fff12345678',
      },
      {
        type: 'metric',
        artifact_ref: 'step://timing_optimization/att_01/metrics',
        metric_key: 'core_utilization',
        observed: 103.44,
        limit: 99.0,
        unit: '%',
      },
    ],
    actions: [
      {
        id: 'fork_adjust_core_util',
        tier: 'guided',
        label_key: 'diagnostic.action.fork_adjust_core_util',
        label_fallback: 'Fork candidate and reduce core_util',
        ui_target: 'open_params',
        rerun_from_step: 'pre_floorplan',
        prefer_fork: true,
      },
      {
        id: 'auto_retry_step',
        tier: 'auto',
        label_key: 'diagnostic.action.auto_retry',
        label_fallback: 'Auto retry',
      },
    ],
    repro_ref: '.quarantine/att_01/repro/repro-manifest.v1.json',
    privacy_tags: {
      sensitivity: 'project',
      data_types: ['runtime', 'metric'],
      allowed_purposes: [
        'local_diagnostics',
        'platform_ops',
        'support_export',
        'ai_context',
      ],
      handling: ['display', 'summarize'],
    },
    ...overrides,
  }
}

function permute<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]]
  const result: T[][] = []
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)]
    for (const p of permute(rest)) {
      result.push([items[i], ...p])
    }
  }
  return result
}

describe('@ecos/error-core SHA-256 & JCS fingerprint', () => {
  it('matches Node node:crypto SHA-256 bit-for-bit across ASCII, Unicode, empty, and multi-block inputs', () => {
    const samples = [
      '',
      'abc',
      'ECOS 统一异常处理架构 v3.0 🚀',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(64),
      'a'.repeat(200),
      JSON.stringify({ z: 1, a: 'hello\nworld', u: '\u0000\u001f' }),
    ]
    for (const sample of samples) {
      const expected = createHash('sha256').update(sample, 'utf8').digest('hex')
      expect(sha256Hex(sample)).toBe(expected)
    }
  })

  it('canonicalizes JSON per RFC 8785 JCS deterministically and computes 32-hex v2 fingerprint', () => {
    const c1 = jcsCanonicalize({ b: 2, a: -0, nested: { y: true, x: 'hi' } })
    const c2 = jcsCanonicalize({ nested: { x: 'hi', y: true }, a: 0, b: 2 })
    expect(c1).toBe('{"a":0,"b":2,"nested":{"x":"hi","y":true}}')
    expect(c1).toBe(c2)

    const fp1 = computeDiagnosticFingerprint({
      code: 'placement.area_or_density_infeasible',
      scope: 'step',
      canonicalStepToken: 'placement',
      toolName: 'placeopt',
      substage: 'legalization',
      terminationSignalOrType: null,
      normalizedPublicFactSignature: { limit_bp: 9900, observed_util_bp: 10344 },
    })
    const fp2 = computeDiagnosticFingerprint({
      code: 'placement.area_or_density_infeasible',
      scope: 'step',
      canonicalStepToken: 'placement',
      toolName: 'placeopt',
      substage: 'legalization',
      terminationSignalOrType: null,
      normalizedPublicFactSignature: { observed_util_bp: 10344, limit_bp: 9900 },
    })
    expect(fp1).toMatch(/^v2:[0-9a-f]{32}$/)
    expect(fp1).toBe(fp2)
    expect(computeSecurityDigestJcs({ a: 1, b: 2 })).toMatch(/^[0-9a-f]{64}$/)
  })

  it('enforces RFC 8785 ES2015 number serialization boundaries and rejects unsafe integers (P1-N01)', () => {
    expect(jcsCanonicalize(1e-6)).toBe('0.000001')
    expect(jcsCanonicalize(1e-5)).toBe('0.00001')
    expect(jcsCanonicalize(1e-7)).toBe('1e-7')
    expect(jcsCanonicalize(1e20)).toBe('100000000000000000000')
    expect(jcsCanonicalize(1e21)).toBe('1e+21')
    expect(jcsCanonicalize(1.0000000000000001e18)).toBe('1000000000000000100')
    expect(jcsCanonicalize(-0)).toBe('0')
    expect(() => jcsCanonicalize(Number.NaN)).toThrow(RangeError)
    expect(() => jcsCanonicalize(Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(() => jcsCanonicalize(9007199254740993n as unknown)).toThrow(RangeError)
    expect(() => jcsCanonicalize(-9007199254740993n as unknown)).toThrow(RangeError)
    expect(jcsCanonicalize(9007199254740991n as unknown)).toBe('9007199254740991')
  })
})

describe('@ecos/error-core ADR-D5 arbitration golden differential suite (SPI-18)', () => {
  const candidateGoldenPaths = [
    fileURLToPath(
      new URL(
        '../../../../ecos-studio/ecc/contracts/fixtures/d5-arbitration-golden.json',
        import.meta.url,
      ),
    ),
    fileURLToPath(
      new URL(
        '../../../../../ecc/contracts/fixtures/d5-arbitration-golden.json',
        import.meta.url,
      ),
    ),
  ]
  const goldenPath = candidateGoldenPaths.find((p) => existsSync(p))
  // A missing external fixture must fail verification without preventing the
  // independent diagnostic and fingerprint tests from running.
  it('requires the authoritative D5 arbitration fixture', () => {
    expect(
      goldenPath,
      `Could not locate d5-arbitration-golden.json in ${candidateGoldenPaths.join(', ')}`,
    ).toBeDefined()
  })
  const golden =
    goldenPath !== undefined
      ? (JSON.parse(readFileSync(goldenPath, 'utf8')) as {
          cases: Array<
            ArbitrationInput & {
              id: string
              expected: Record<string, unknown>
            }
          >
        })
      : undefined

  for (const testCase of golden?.cases ?? []) {
    it(`passes golden case '${testCase.id}' across all stop_decisions permutations`, () => {
      const permutations = permute<StopDecision>(testCase.stop_decisions)
      const baseline = resolveAttemptOutcome(testCase)

      for (const [key, expectedValue] of Object.entries(testCase.expected)) {
        expect((baseline as unknown as Record<string, unknown>)[key]).toEqual(
          expectedValue,
        )
      }

      for (const perm of permutations) {
        const result = resolveAttemptOutcome({
          ...testCase,
          stop_decisions: perm,
        })
        expect(result).toEqual(baseline)
      }
    })
  }

  it('never infers confirmed native crash from positive container/shell exit code 139 alone', () => {
    const res = resolveAttemptOutcome({
      execution_facts: {
        attempt_id: 'att_pos_139',
        alive: false,
        exit_kind: 'container_exit',
        raw_returncode: 139,
        signal_number: null,
        step_bound: true,
      },
      stop_decisions: [],
      committed_results: { all_required_committed: false, current_step_committed: false },
      resource_evidence: {
        oom_kill_delta: 0,
        docker_oom_killed: false,
        process_tree_isolated: true,
        resource_domain_exclusive: true,
        victim_identity_verified: false,
        evidence_complete: true,
      },
    })
    expect(res.primary_code).not.toBe('tool.segfault')
    expect(res.confidence).toBe('unknown')
  })

  it('rejects malformed D5 arbitration counters and types strictly (P1-N02)', () => {
    const baseInput = {
      execution_facts: {
        attempt_id: 'att_bad',
        alive: false,
        exit_kind: 'posix_child' as const,
        raw_returncode: 1,
        signal_number: null,
        step_bound: true,
      },
      stop_decisions: [],
      committed_results: { all_required_committed: false, current_step_committed: false },
      resource_evidence: {
        oom_kill_delta: 0.5,
        docker_oom_killed: false,
        process_tree_isolated: true,
        resource_domain_exclusive: true,
        victim_identity_verified: false,
        evidence_complete: true,
      },
    }
    expect(() => resolveAttemptOutcome(baseInput)).toThrow(RangeError)
    expect(() =>
      resolveAttemptOutcome({
        ...baseInput,
        resource_evidence: { ...baseInput.resource_evidence, oom_kill_delta: -1 },
      }),
    ).toThrow(RangeError)
    expect(() =>
      resolveAttemptOutcome({
        ...baseInput,
        resource_evidence: {
          ...baseInput.resource_evidence,
          oom_kill_delta: 0,
          docker_oom_killed: 'true' as unknown as boolean,
        },
      }),
    ).toThrow(TypeError)
  })
})

describe('@ecos/error-core ADR-D6 strict ingestion & ranking', () => {
  it('enforces D5 fatal crash precedence over structured tool result and rejects cross-attempt mixing', () => {
    const domainDiag = makeValidDiagnostic({
      occurrence_id: 'diag_domain_0001',
      code: 'placement.area_or_density_infeasible',
      origin: 'native',
      correlation: { attempt_id: 'att_1', step_id: 'placement' },
    })
    const crashDiag = makeValidDiagnostic({
      occurrence_id: 'diag_crash_0002',
      category: 'tool_crash',
      code: 'tool.segfault',
      origin: 'runtime_fact',
      correlation: { attempt_id: 'att_1', step_id: 'placement' },
    })
    const staleAttempt = makeValidDiagnostic({
      occurrence_id: 'diag_stale_0003',
      code: 'synthesis.top_not_found',
      correlation: { attempt_id: 'att_0', step_id: 'synthesis' },
    })

    const ranked = rankDiagnostics([domainDiag, crashDiag, staleAttempt], {
      attemptId: 'att_1',
      d5PrimaryCode: 'tool.segfault',
      flowTopologyOrder: ['synthesis', 'placement'],
    })
    expect(ranked.primary?.occurrence_id).toBe('diag_crash_0002')
    expect(ranked.rejectedCrossAttempt.map((r) => r.occurrence_id)).toEqual([
      'diag_stale_0003',
    ])
  })

  it('strictly rejects v1 schema and preserves independent termination fact when JSON is corrupt', () => {
    const termination = {
      schema_version: 1 as const,
      termination_id: 'term_1',
      attempt_id: 'att_1',
      scope: 'invocation' as const,
      runtime_identity: {},
      observed_exit: {
        kind: 'posix_child' as const,
        raw_returncode: -11,
        signal_number: 11,
        signal_name: 'SIGSEGV',
        source: 'waitpid',
      },
      stop_events: [],
      resource_events: [],
      effective_stop_event_id: null,
      evidence_complete: true,
    }

    const v1 = decodeDiagnosticInput({ schema_version: 1, id: 'old' }, { termination })
    expect(v1.status).toBe('schema_incompatible')
    expect(v1.errorCode).toBe('contract.incompatible_schema')
    expect(v1.termination).toBe(termination)

    const corrupt = decodeDiagnosticInput(
      { schema_version: 2, code: 'INVALID' },
      { termination },
    )
    expect(corrupt.status).toBe('contract_invalid')
    expect(corrupt.errorCode).toBe('diagnostic.contract_invalid')
    expect(corrupt.termination).toBe(termination)
  })

  it('validates canonical EcosError and DiagnosticRecord fixtures', () => {
    const validErr = validateEcosError({
      schema_version: 1,
      occurrence_id: 'err_01JH8M1QAAAA',
      code: 'operation.compilation_failed',
      category: 'domain_gate',
      retryable: false,
      retry_mode: 'with_changes',
      message: 'Compilation failed',
    })
    expect(validErr.valid).toBe(true)
    expect(validateDiagnosticRecord(makeValidDiagnostic()).valid).toBe(true)
  })
})

describe('EcosError v1 envelope boundaries', () => {
  const {
    occurrence_id,
    fingerprint,
    code,
    category,
    severity,
    confidence,
    origin,
    outcome,
  } = makeValidDiagnostic()
  const diagnostic = {
    occurrence_id,
    fingerprint,
    code,
    category,
    severity,
    confidence,
    origin,
    outcome,
    summary: '😀'.repeat(512),
    step_id: null,
    tool: '😀'.repeat(64),
    rule_maturity: null,
  }
  const field = {
    path: 'p'.repeat(256),
    code: 'c'.repeat(128),
    message: '😀'.repeat(512),
  }
  const error: EcosError = {
    schema_version: 1,
    occurrence_id: 'err_12345678',
    code: 'operation.compilation_failed',
    category: 'domain_gate',
    retryable: false,
    retry_mode: 'with_changes',
    message: '😀'.repeat(1024),
    diagnostic,
    request_id: '😀'.repeat(128),
    message_key: null,
  }

  it('accepts inclusive bounds and nullable summary metadata', () => {
    expect(
      validateEcosError({
        ...error,
        field_errors: Array(64).fill(field),
        details: Object.fromEntries(
          Array.from({ length: 32 }, (_, i) => [i, [null, true, 2.5, 'ok'][i % 4]]),
        ),
      }).valid,
    ).toBe(true)
  })

  it.each([
    { unknown: 'extra' },
    { message: '😀'.repeat(1025) },
    { request_id: 'x'.repeat(129) },
    { message_key: 'x'.repeat(161) },
    { field_errors: {} },
    { field_errors: Array(65).fill(field) },
    { field_errors: [{ ...field, extra: true }] },
    { field_errors: [{ code: 'missing' }] },
    { field_errors: [{ ...field, path: field.path + 'x' }] },
    { field_errors: [{ ...field, code: field.code + 'x' }] },
    { field_errors: [{ ...field, message: field.message + 'x' }] },
    { details: [] },
    { details: null },
    { details: { nested: {} } },
    { details: { value: Infinity } },
    { details: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, null])) },
    { diagnostic: { ...diagnostic, extra: true } },
    { diagnostic: { ...diagnostic, summary: diagnostic.summary + 'x' } },
    { diagnostic: { ...diagnostic, step_id: 12 } },
    { diagnostic: { ...diagnostic, rule_id: 'x'.repeat(129) } },
    { diagnostic: { ...diagnostic, tool: 'x'.repeat(65) } },
    { diagnostic: { ...diagnostic, rule_maturity: 'unreviewed' } },
    { diagnostic: { ...diagnostic, outcome: { ...outcome, extra: true } } },
    { diagnostic: makeValidDiagnostic() },
  ])('rejects out-of-contract envelope fields (case %#)', (invalid) => {
    expect(validateEcosError({ ...error, ...invalid }).valid).toBe(false)
  })

  it('bounds messages after redaction expands text without splitting Unicode characters', () => {
    const projected = projectEcosErrorForAudience(error, 'web_user', {
      customRedactor: (value) => (value.startsWith('😀') ? 'x' + value : value),
    })
    expect(projected.message).toBe('x' + '😀'.repeat(1023))
    expect(projected.diagnostic?.summary).toBe('x' + '😀'.repeat(511))
    expect(validateEcosError(projected).valid).toBe(true)
  })

  it('keeps projected details and field errors within the envelope limits', () => {
    const projected = projectEcosErrorForAudience(
      {
        ...error,
        details: {
          bad: NaN,
          ...Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['metric' + i, i])),
        },
        field_errors: Array(65).fill(field),
      },
      'support_export',
    )
    expect(projected.details).not.toHaveProperty('bad')
    expect(Object.keys(projected.details!)).toHaveLength(32)
    expect(projected.field_errors).toHaveLength(64)
    expect(validateEcosError(projected).valid).toBe(true)
  })
})

describe('@ecos/error-core Privacy projection, Open-Core guard, SPI-06 & SPI-08', () => {
  it.each([
    ['/tmp/ecos_qa_studio_gui/projects/gcd_qa/ws_signoff', '<redacted_path>'],
    ['/opt/ecos_repos/ecc_placeopt_run/ws_01', '<redacted_path>'],
    ['ecos_qa_studio_gui', 'ecos_qa_studio_gui'],
    ['ecc_placeopt_run', 'ecc_placeopt_run'],
  ])('preserves %s in Studio and strips only paths on export', (text, exported) => {
    const error: EcosError = {
      schema_version: 1,
      occurrence_id: 'err_1234567890',
      code: 'platform.internal_error',
      category: 'engine_internal',
      retryable: false,
      retry_mode: 'never',
      message: text,
    }
    const record = makeValidDiagnostic({
      summary: text,
      privacy_tags: {
        sensitivity: 'public',
        data_types: ['runtime'],
        allowed_purposes: ['local_diagnostics', 'support_export'],
        handling: ['display'],
      },
    })

    expect(containsSecretPattern(text)).toBe(false)
    expect(safeRedactText(text)).toBe(text)
    expect(projectEcosErrorForAudience(error, 'studio_user').message).toBe(text)
    expect(projectDiagnosticForAudience(record, 'studio_user').summary).toBe(text)
    expect(projectEcosErrorForAudience(error, 'support_export').message).toBe(exported)
    expect(projectDiagnosticForAudience(record, 'support_export').summary).toBe(exported)
  })

  it.each([
    ['ecos_pat_1234567890abcdef', '[REDACTED_SECRET]'],
    ['ecc_sk_1234567890abcdef', '[REDACTED_SECRET]'],
    ['ecc_pat_deadbeef12345678', '[REDACTED_SECRET]'],
    ['v1ecc_pat_deadbeef12345678', 'v1[REDACTED_SECRET]'],
    ['sk_live_secret_1234567890', '[REDACTED_SECRET]'],
    ['pk_test_1234567890', '[REDACTED_SECRET]'],
    ['tok_1234567890', '[REDACTED_SECRET]'],
    ['pat_1234567890', '[REDACTED_SECRET]'],
  ])('detects and redacts the credential in %s', (text, redacted) => {
    expect(containsSecretPattern(text)).toBe(true)
    expect(safeRedactText(text)).toBe(redacted)
  })

  it('enforces ExportSafe whitelist, redacts ecc_pat_, strips unknown fields, enforces sensitivity, and fails closed', () => {
    const publicRecord = makeValidDiagnostic({
      privacy_tags: {
        sensitivity: 'public',
        data_types: ['runtime', 'metric'],
        allowed_purposes: [
          'local_diagnostics',
          'platform_ops',
          'support_export',
          'ai_context',
        ],
        handling: ['display', 'summarize'],
      },
      summary:
        'Utilization 103.44% with ecc_pat_deadbeef1234567890 at /nfs/secret/design/top.v',
    })
    const withUnknown = {
      ...publicRecord,
      extra_secret_field: 'ecc_pat_should_be_stripped_9999',
    } as DiagnosticRecord
    const exported = projectDiagnosticForAudience(withUnknown, 'support_export')
    expect(exported.fingerprint).toBe(publicRecord.fingerprint)
    expect(exported.summary).not.toContain('/nfs/secret')
    expect(exported.summary).not.toContain('ecc_pat_deadbeef')
    expect(exported.facts).not.toHaveProperty('api_token')
    expect(exported).not.toHaveProperty('extra_secret_field')
    expect(exported.repro_ref).toBeNull()
    expect(exported.actions).toEqual([])
    expect(
      exported.evidence.every((e) => e.type === 'metric' || e.type === 'checklist'),
    ).toBe(true)

    // P0-N01: confidential record MUST omit summary/facts/evidence in support_export even when support_export is in allowed_purposes.
    const confidentialRecord = makeValidDiagnostic({
      privacy_tags: {
        sensitivity: 'confidential',
        data_types: ['runtime'],
        allowed_purposes: ['support_export'],
        handling: ['display'],
      },
      summary: 'Secret token ecc_pat_confidential_leak_12345678',
    })
    const confExported = projectDiagnosticForAudience(
      confidentialRecord,
      'support_export',
    )
    expect(confExported.summary).toBe(
      '[Redacted summary for placement.area_or_density_infeasible]',
    )
    expect(confExported.facts).toEqual({})
    expect(confExported.evidence).toEqual([])

    const record = makeValidDiagnostic()
    const throwingProjected = projectDiagnosticForAudience(record, 'web_user', {
      customRedactor: () => {
        throw new Error('redactor boom')
      },
    })
    expect(throwingProjected.summary).toBe(
      '[Redacted summary for placement.area_or_density_infeasible]',
    )
    expect(throwingProjected.fingerprint).toBe(record.fingerprint)

    const safeErr = projectEcosErrorForAudience(
      {
        schema_version: 1,
        occurrence_id: 'err_1234567890',
        code: 'platform.internal_error',
        category: 'engine_internal',
        retryable: false,
        retry_mode: 'never',
        message:
          'Failed at /secret/path with sk_live_secret_1234567890 and ecc_pat_test_12345678',
      },
      'support_export',
    )
    expect(safeErr.message).not.toContain('/secret/path')
    expect(safeErr.message).not.toContain('sk_live_secret')
    expect(safeErr.message).not.toContain('ecc_pat_test')
  })

  it('rejects commercial slices by default (Open-Core), keeps unknown valid codes safe (SPI-08), and disables auto on experimental rules (SPI-06)', () => {
    const commercialSlice: DomainSlice = {
      schema_version: 1,
      domain: 'ai.managed',
      owner: 'ecc_web',
      slice_version: '1.0.0',
      requires_core: '1.0.0',
      visibility: 'commercial',
      codes: [{ code: 'ai.managed.daily_quota_exceeded', category: 'quota' }],
    }

    expect(() => createErrorCore({ slices: [commercialSlice] })).toThrow(/Open-Core/)
    const commercialCore = createErrorCore({
      slices: [commercialSlice],
      allowCommercial: true,
    })
    expect(commercialCore.hasCode('ai.managed.daily_quota_exceeded')).toBe(true)

    const publicCore = createErrorCore({
      slices: [
        {
          schema_version: 1,
          domain: 'eda',
          owner: 'ecc',
          slice_version: '1.0.0',
          requires_core: '1.0.0',
          visibility: 'public',
          codes: [
            {
              code: 'placement.area_or_density_infeasible',
              category: 'domain_gate',
              automatic_allowed: true,
            },
          ],
        },
      ],
    })

    // SPI-08: unknown valid code preserves code + fingerprint, automaticAllowed = false
    const unknownCodeRecord = makeValidDiagnostic({ code: 'routing.future_new_code' })
    const unknownDisplay = publicCore.resolveDisplayModel(unknownCodeRecord, 'web_user')
    expect(unknownDisplay.code).toBe('routing.future_new_code')
    expect(unknownDisplay.fingerprint).toBe(unknownCodeRecord.fingerprint)
    expect(unknownDisplay.isKnownCode).toBe(false)
    expect(unknownDisplay.automaticAllowed).toBe(false)

    // SPI-06: experimental rule forces automaticAllowed = false and strips auto actions
    const expRecord = makeValidDiagnostic({
      producer: { ...makeValidDiagnostic().producer, rule_maturity: 'experimental' },
    })
    const expDisplay = publicCore.resolveDisplayModel(expRecord, 'web_user')
    expect(expDisplay.automaticAllowed).toBe(false)
    expect(expDisplay.actions.some((a) => a.tier === 'auto')).toBe(false)

    // Tool crash banner + RepairCard integer bp
    const crashRecord = makeValidDiagnostic({
      category: 'tool_crash',
      code: 'tool.segfault',
    })
    const crashDisplay = publicCore.resolveDisplayModel(crashRecord, 'studio_user')
    expect(crashDisplay.isToolDefect).toBe(true)
    expect(crashDisplay.userNoticeBanner).toContain('非操作错误')
    expect(crashDisplay.automaticAllowed).toBe(false)

    const cards = buildRepairCards(makeValidDiagnostic(), 'web_user')
    expect(cards[0]?.numeric_facts_bp).toEqual({
      observed_util_bp: 10344,
      limit_bp: 9900,
    })
  })
})
