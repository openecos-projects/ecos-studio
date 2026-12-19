import type { DiagnosticConfidence, ExecutionStatus } from './contracts.js'

export type StopReason =
  | 'user_cancel'
  | 'host_protection'
  | 'job_timeout'
  | 'step_timeout'
  | 'startup_timeout'
  | 'worker_shutdown'

export type StopDispatchState =
  | 'not_sent'
  | 'sent'
  | 'effective'
  | 'blocked_remaining_steps'

export interface StopDecision {
  readonly event_id: string
  readonly reason: StopReason
  readonly accepted_seq: number
  readonly dispatch_state: StopDispatchState
}

export type ExitKind = 'posix_child' | 'container_exit' | 'shell_exit' | 'unknown'

export interface ExecutionFacts {
  readonly attempt_id: string
  readonly alive: boolean | 'unknown'
  readonly exit_kind: ExitKind
  readonly raw_returncode: number | null
  readonly signal_number: number | null
  readonly step_bound: boolean
  readonly structured_tool_result_status?:
    | 'ok'
    | 'failed'
    | 'invalid'
    | 'mismatch'
    | 'missing'
    | null
  readonly domain_failure_code?: string | null
  readonly domain_failure_confidence?: DiagnosticConfidence | null
  readonly fencing_mismatch?: boolean
  readonly terminal_committed?: ArbitrationResolution | null
}

export interface CommittedResults {
  readonly all_required_committed: boolean
  readonly current_step_committed: boolean
}

export interface ResourceEvidence {
  readonly oom_kill_delta: number
  readonly docker_oom_killed: boolean
  readonly process_tree_isolated: boolean
  readonly resource_domain_exclusive: boolean
  readonly victim_identity_verified: boolean
  readonly evidence_complete: boolean
}

export type JobStatus =
  | 'succeeded'
  | 'failed'
  | 'oom_killed'
  | 'timeout'
  | 'cancelled'
  | 'reconciling'

export type CancelDisposition =
  | 'none'
  | 'effective'
  | 'late_after_commit'
  | 'overtaken_by_failure'

export interface ArbitrationInput {
  readonly execution_facts: ExecutionFacts
  readonly stop_decisions: readonly StopDecision[]
  readonly committed_results: CommittedResults
  readonly resource_evidence: ResourceEvidence
  readonly policy_version?: string
}

export interface ArbitrationResolution {
  readonly job_status: JobStatus
  readonly step_execution: ExecutionStatus
  readonly primary_code: string | null
  readonly confidence: DiagnosticConfidence
  readonly cancel_disposition: CancelDisposition
  readonly secondary_codes: readonly string[]
  readonly auto_requeue_allowed: boolean
  readonly publish_allowed: boolean
  readonly effective_stop_event_id: string | null
  readonly release_write_lock_allowed: boolean
}

export interface ObservedExit {
  readonly kind: ExitKind
  readonly raw_returncode: number | null
  readonly signal_number: number | null
  readonly signal_name: string | null
  readonly source: string
}

export interface ResourceEvent {
  readonly kind: string
  readonly domain: string
  readonly attribution: 'job' | 'step' | 'unknown'
  readonly process_tree_isolated: boolean
  readonly resource_domain_exclusive: boolean
  readonly victim_identity_verified: boolean
  readonly oom_kill_delta: number
  readonly docker_oom_killed: boolean
  readonly source: string
}

export interface TerminationRecord {
  readonly schema_version: 1
  readonly termination_id: string
  readonly attempt_id: string
  readonly scope: 'container' | 'process_group' | 'worker' | 'invocation'
  readonly runtime_identity: Readonly<Record<string, string | number | boolean | null>>
  readonly observed_exit: ObservedExit
  readonly stop_events: readonly StopDecision[]
  readonly resource_events: readonly ResourceEvent[]
  readonly effective_stop_event_id: string | null
  readonly evidence_complete: boolean
}

const FATAL_NATIVE_SIGNAL_CODES: Readonly<Record<number, string>> = {
  4: 'tool.illegal_instruction',
  6: 'tool.abort',
  7: 'tool.bus_error',
  8: 'tool.floating_point_exception',
  11: 'tool.segfault',
}

const STOP_REASON_CODE: Readonly<Record<StopReason, string>> = {
  host_protection: 'resource.host_protection',
  job_timeout: 'resource.wall_timeout',
  step_timeout: 'resource.step_timeout',
  startup_timeout: 'resource.startup_timeout',
  user_cancel: 'operation.cancelled',
  worker_shutdown: 'worker.interrupted',
}

const STOP_CONFLICT_PRIORITY: Readonly<Record<StopReason, number>> = {
  host_protection: 30,
  job_timeout: 40,
  step_timeout: 41,
  startup_timeout: 42,
  user_cancel: 50,
  worker_shutdown: 70,
}

function isConfirmedNativeFatalSignal(facts: ExecutionFacts): string | null {
  if (facts.exit_kind !== 'posix_child') return null
  const sig =
    facts.signal_number !== null && facts.signal_number > 0
      ? facts.signal_number
      : facts.raw_returncode !== null && facts.raw_returncode < 0
        ? -facts.raw_returncode
        : null
  if (sig === null) return null
  return FATAL_NATIVE_SIGNAL_CODES[sig] ?? null
}

function isConfirmedPosixSignalDeath(facts: ExecutionFacts): boolean {
  if (facts.exit_kind !== 'posix_child') return false
  if (facts.signal_number !== null && facts.signal_number > 0) return true
  return facts.raw_returncode !== null && facts.raw_returncode < 0
}

function assertNonNegativeSafeInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative safe integer`)
  }
  return value
}

function assertStrictBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`${field} must be a strict boolean`)
  }
  return value
}

function validateArbitrationInput(input: ArbitrationInput): void {
  const {
    execution_facts: facts,
    stop_decisions: stops,
    committed_results: committed,
    resource_evidence: resource,
  } = input
  assertNonNegativeSafeInteger(
    resource.oom_kill_delta,
    'resource_evidence.oom_kill_delta',
  )
  assertStrictBoolean(resource.docker_oom_killed, 'resource_evidence.docker_oom_killed')
  assertStrictBoolean(
    resource.process_tree_isolated,
    'resource_evidence.process_tree_isolated',
  )
  assertStrictBoolean(
    resource.resource_domain_exclusive,
    'resource_evidence.resource_domain_exclusive',
  )
  assertStrictBoolean(
    resource.victim_identity_verified,
    'resource_evidence.victim_identity_verified',
  )
  assertStrictBoolean(resource.evidence_complete, 'resource_evidence.evidence_complete')
  assertStrictBoolean(
    committed.all_required_committed,
    'committed_results.all_required_committed',
  )
  assertStrictBoolean(
    committed.current_step_committed,
    'committed_results.current_step_committed',
  )
  if (
    facts.raw_returncode !== null &&
    (typeof facts.raw_returncode !== 'number' ||
      !Number.isSafeInteger(facts.raw_returncode))
  ) {
    throw new RangeError('execution_facts.raw_returncode must be a safe integer or null')
  }
  if (
    facts.signal_number !== null &&
    (typeof facts.signal_number !== 'number' ||
      !Number.isSafeInteger(facts.signal_number) ||
      facts.signal_number <= 0)
  ) {
    throw new RangeError(
      'execution_facts.signal_number must be a positive safe integer or null',
    )
  }
  if (facts.alive !== 'unknown' && typeof facts.alive !== 'boolean') {
    throw new TypeError("execution_facts.alive must be a boolean or 'unknown'")
  }
  for (let i = 0; i < stops.length; i += 1) {
    assertNonNegativeSafeInteger(
      stops[i].accepted_seq,
      `stop_decisions[${i}].accepted_seq`,
    )
  }
}

function isConfirmedOom(evidence: ResourceEvidence): boolean {
  const oomObserved = evidence.oom_kill_delta > 0 || evidence.docker_oom_killed
  if (!oomObserved) return false
  if (!evidence.evidence_complete) return false
  return evidence.resource_domain_exclusive || evidence.victim_identity_verified
}

function isEffectiveStop(stop: StopDecision): boolean {
  return (
    stop.dispatch_state === 'effective' ||
    stop.dispatch_state === 'blocked_remaining_steps'
  )
}

function isDispatchedOrEffective(stop: StopDecision): boolean {
  return (
    stop.dispatch_state === 'sent' ||
    stop.dispatch_state === 'effective' ||
    stop.dispatch_state === 'blocked_remaining_steps'
  )
}

function sortStopsDeterministically(stops: readonly StopDecision[]): StopDecision[] {
  return [...stops].sort((a, b) => {
    if (a.accepted_seq !== b.accepted_seq) return a.accepted_seq - b.accepted_seq
    if (a.event_id < b.event_id) return -1
    if (a.event_id > b.event_id) return 1
    return 0
  })
}

function collectSecondaryStopCodes(
  sortedStops: readonly StopDecision[],
  excludeEventId: string | null,
  excludeCode: string | null,
): string[] {
  const seen = new Set<string>()
  const codes: string[] = []
  for (const stop of sortedStops) {
    if (stop.event_id === excludeEventId) continue
    if (!isDispatchedOrEffective(stop)) continue
    const code = STOP_REASON_CODE[stop.reason]
    if (code === excludeCode || seen.has(code)) continue
    seen.add(code)
    codes.push(code)
  }
  return codes
}

/**
 * ADR-D5 Single Authoritative Pure Function Outcome Resolver.
 * Deterministic and permutation-invariant across Python (ECC) and TypeScript (Web/Studio).
 */
export function resolveAttemptOutcome(input: ArbitrationInput): ArbitrationResolution {
  validateArbitrationInput(input)
  const {
    execution_facts: facts,
    committed_results: committed,
    resource_evidence: resource,
  } = input
  const sortedStops = sortStopsDeterministically(input.stop_decisions)
  const hasUserCancel = sortedStops.some((stop) => stop.reason === 'user_cancel')

  // Level 1.1: Already TERMINAL_COMMITTED -> immutable freeze.
  if (facts.terminal_committed) {
    return facts.terminal_committed
  }

  // Level 1.2 & 1.3: Fencing mismatch or unknown liveness -> RECONCILING, never release write lock.
  if (facts.fencing_mismatch || facts.alive === 'unknown' || facts.alive === true) {
    return {
      job_status: 'reconciling',
      step_execution: 'interrupted',
      primary_code: null,
      confidence: 'unknown',
      cancel_disposition: 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: false,
    }
  }

  // Level 1.4: Complete selected scope already legitimately committed.
  if (committed.all_required_committed) {
    return {
      job_status: 'succeeded',
      step_execution: 'completed',
      primary_code: null,
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'late_after_commit' : 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: true,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  // Level 2 · Priority 10: Confirmed OOM kill directly linked to failure.
  if (isConfirmedOom(resource)) {
    const primaryCode = 'resource.oom_killed'
    return {
      job_status: 'oom_killed',
      step_execution: facts.step_bound ? 'crashed' : 'interrupted',
      primary_code: primaryCode,
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: collectSecondaryStopCodes(sortedStops, null, primaryCode),
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  // Level 2 · Priority 20: Confirmed independent native fatal signal (never positive container/shell exit alone).
  const fatalSignalCode = isConfirmedNativeFatalSignal(facts)
  if (fatalSignalCode !== null) {
    return {
      job_status: 'failed',
      step_execution: 'crashed',
      primary_code: fatalSignalCode,
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: collectSecondaryStopCodes(sortedStops, null, fatalSignalCode),
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  // Level 2 · Causal Effective Stop Selection (explicit causal order beats conflict table).
  const effectiveStops = sortedStops.filter(isEffectiveStop)
  let chosenStop: StopDecision | null = null
  if (effectiveStops.length > 0) {
    // Earliest accepted_seq is causally first; tie-break by conflict priority then event_id.
    chosenStop = [...effectiveStops].sort((a, b) => {
      if (a.accepted_seq !== b.accepted_seq) return a.accepted_seq - b.accepted_seq
      const pa = STOP_CONFLICT_PRIORITY[a.reason]
      const pb = STOP_CONFLICT_PRIORITY[b.reason]
      if (pa !== pb) return pa - pb
      return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0
    })[0]
  } else {
    // No explicit effective stop; check dispatched stops (e.g., timeout/host_protection/user_cancel sent)
    // when the process terminated abnormally (non-zero returncode or signal).
    const terminatedAbnormally =
      facts.raw_returncode !== 0 ||
      (facts.signal_number !== null && facts.signal_number > 0)
    const dispatchedStops = sortedStops.filter((stop) => stop.dispatch_state === 'sent')
    if (terminatedAbnormally && dispatchedStops.length > 0) {
      chosenStop = [...dispatchedStops].sort((a, b) => {
        const pa = STOP_CONFLICT_PRIORITY[a.reason]
        const pb = STOP_CONFLICT_PRIORITY[b.reason]
        if (pa !== pb) return pa - pb
        if (a.accepted_seq !== b.accepted_seq) return a.accepted_seq - b.accepted_seq
        return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0
      })[0]
    }
  }

  if (chosenStop !== null) {
    const primaryCode = STOP_REASON_CODE[chosenStop.reason]
    const secondary = collectSecondaryStopCodes(
      sortedStops,
      chosenStop.event_id,
      primaryCode,
    )

    if (chosenStop.reason === 'host_protection') {
      return {
        job_status: 'failed',
        step_execution: committed.current_step_committed ? 'completed' : 'interrupted',
        primary_code: primaryCode,
        confidence: 'confirmed',
        cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
        secondary_codes: secondary,
        auto_requeue_allowed: !hasUserCancel,
        publish_allowed: committed.current_step_committed,
        effective_stop_event_id: chosenStop.event_id,
        release_write_lock_allowed: true,
      }
    }

    if (
      chosenStop.reason === 'job_timeout' ||
      chosenStop.reason === 'step_timeout' ||
      chosenStop.reason === 'startup_timeout'
    ) {
      return {
        job_status: 'timeout',
        step_execution: committed.current_step_committed ? 'completed' : 'timed_out',
        primary_code: primaryCode,
        confidence: 'confirmed',
        cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
        secondary_codes: secondary,
        auto_requeue_allowed: false,
        publish_allowed: committed.current_step_committed,
        effective_stop_event_id: chosenStop.event_id,
        release_write_lock_allowed: true,
      }
    }

    if (chosenStop.reason === 'user_cancel') {
      return {
        job_status: 'cancelled',
        step_execution: committed.current_step_committed ? 'completed' : 'cancelled',
        primary_code: primaryCode,
        confidence: 'confirmed',
        cancel_disposition: 'effective',
        secondary_codes: secondary,
        auto_requeue_allowed: false,
        publish_allowed: committed.current_step_committed,
        effective_stop_event_id: chosenStop.event_id,
        release_write_lock_allowed: true,
      }
    }

    // worker_shutdown
    return {
      job_status: 'failed',
      step_execution: committed.current_step_committed ? 'completed' : 'interrupted',
      primary_code: primaryCode,
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: secondary,
      auto_requeue_allowed: !hasUserCancel,
      publish_allowed: committed.current_step_committed,
      effective_stop_event_id: chosenStop.event_id,
      release_write_lock_allowed: true,
    }
  }

  // Level 2 · Priority 60: Confirmed domain / tool / artifact failure.
  if (facts.domain_failure_code) {
    return {
      job_status: 'failed',
      step_execution: facts.raw_returncode === 0 ? 'completed' : 'failed',
      primary_code: facts.domain_failure_code,
      confidence: facts.domain_failure_confidence ?? 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: collectSecondaryStopCodes(
        sortedStops,
        null,
        facts.domain_failure_code,
      ),
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  if (facts.structured_tool_result_status === 'missing') {
    return {
      job_status: 'failed',
      step_execution: 'failed',
      primary_code: 'tool.protocol_violation',
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  if (
    facts.structured_tool_result_status === 'invalid' ||
    facts.structured_tool_result_status === 'mismatch'
  ) {
    return {
      job_status: 'failed',
      step_execution: 'failed',
      primary_code: 'diagnostic.contract_invalid',
      confidence: 'confirmed',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  // Level 2 · Priority 70: Unattributed kill or interruption.
  if (isConfirmedPosixSignalDeath(facts)) {
    return {
      job_status: 'failed',
      step_execution: 'crashed',
      primary_code: 'step.killed',
      confidence: 'unknown',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  if (facts.raw_returncode !== null && facts.raw_returncode !== 0) {
    return {
      job_status: 'failed',
      step_execution: 'failed',
      primary_code: 'tool.unclassified_failure',
      confidence: 'unknown',
      cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
      secondary_codes: [],
      auto_requeue_allowed: false,
      publish_allowed: false,
      effective_stop_event_id: null,
      release_write_lock_allowed: true,
    }
  }

  return {
    job_status: 'failed',
    step_execution: 'interrupted',
    primary_code: 'worker.interrupted',
    confidence: 'unknown',
    cancel_disposition: hasUserCancel ? 'overtaken_by_failure' : 'none',
    secondary_codes: [],
    auto_requeue_allowed: false,
    publish_allowed: false,
    effective_stop_event_id: null,
    release_write_lock_allowed: true,
  }
}
