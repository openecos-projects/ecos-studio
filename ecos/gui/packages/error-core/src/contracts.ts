export const ERROR_CORE_VERSION = '1.0.0';
export const ERROR_ENVELOPE_SCHEMA_VERSION = 1 as const;
export const DIAGNOSTIC_SCHEMA_VERSION = 2 as const;

export const ERROR_CATEGORIES = [
  'validation',
  'domain_gate',
  'tool_crash',
  'resource',
  'concurrency',
  'contract',
  'auth_security',
  'quota',
  'external_dependency',
  'engine_internal',
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export const RETRY_MODES = [
  'never',
  'transient',
  'after_reset',
  'with_changes',
  'with_resources',
  'reconcile_remote',
] as const;
export type RetryMode = (typeof RETRY_MODES)[number];

export const DIAGNOSTIC_SCOPES = [
  'project',
  'workspace',
  'flow',
  'step',
  'invocation',
  'tool',
  'artifact',
  'environment',
] as const;
export type DiagnosticScope = (typeof DIAGNOSTIC_SCOPES)[number];

export const DIAGNOSTIC_SEVERITIES = ['info', 'warning', 'error', 'blocker'] as const;
export type DiagnosticSeverity = (typeof DIAGNOSTIC_SEVERITIES)[number];

export const DIAGNOSTIC_CONFIDENCES = ['confirmed', 'likely', 'unknown'] as const;
export type DiagnosticConfidence = (typeof DIAGNOSTIC_CONFIDENCES)[number];

export const DIAGNOSTIC_ORIGINS = ['native', 'runtime_fact', 'unknown'] as const;
export type DiagnosticOrigin = (typeof DIAGNOSTIC_ORIGINS)[number];

export const RULE_MATURITIES = ['experimental', 'observed', 'reviewed', 'canonical'] as const;
export type RuleMaturity = (typeof RULE_MATURITIES)[number];

export const EXECUTION_STATUSES = [
  'completed',
  'failed',
  'crashed',
  'timed_out',
  'cancelled',
  'interrupted',
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const DOMAIN_STATUSES = [
  'passed',
  'invalid_input',
  'infeasible',
  'violated',
  'different',
  'inconclusive',
  'unsupported',
  'unverified',
  'unknown',
  'not_applicable',
] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

export const GATE_STATUSES = ['pass', 'fail', 'unknown', 'not_evaluated'] as const;
export type GateStatus = (typeof GATE_STATUSES)[number];

export const INTEGRITY_STATUSES = ['verified', 'partial', 'stale', 'corrupt', 'unverified'] as const;
export type IntegrityStatus = (typeof INTEGRITY_STATUSES)[number];

export const IMPACT_LEVELS = [
  'none',
  'degraded',
  'step_blocked',
  'flow_blocked',
  'session_fatal',
] as const;
export type ImpactLevel = (typeof IMPACT_LEVELS)[number];

export const RECOVERY_STRATEGIES = [
  'none',
  'retry_transient',
  'retry_with_resources',
  'resume_verified',
  'repair_input',
  'repair_environment',
  'fork_and_tune',
  'refresh_revision',
  'reconcile_remote',
  'degrade',
  'manual_intervention',
  'escalate',
] as const;
export type RecoveryStrategy = (typeof RECOVERY_STRATEGIES)[number];

export const RELATION_TYPES = [
  'caused_by',
  'blocked_by',
  'derived_from',
  'supersedes',
  'related_to',
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const PRIVACY_SENSITIVITIES = ['public', 'project', 'confidential', 'secret'] as const;
export type PrivacySensitivity = (typeof PRIVACY_SENSITIVITIES)[number];

export const PRIVACY_DATA_TYPES = [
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
] as const;
export type PrivacyDataType = (typeof PRIVACY_DATA_TYPES)[number];

export const PRIVACY_PURPOSES = [
  'local_diagnostics',
  'platform_ops',
  'support_export',
  'ops_restricted',
  'ai_context',
] as const;
export type PrivacyPurpose = (typeof PRIVACY_PURPOSES)[number];

export const PRIVACY_HANDLINGS = [
  'display',
  'summarize',
  'redact',
  'omit',
  'encrypt_isolated',
] as const;
export type PrivacyHandling = (typeof PRIVACY_HANDLINGS)[number];

export const ACTION_TIERS = ['guided', 'decision', 'auto'] as const;
export type ActionTier = (typeof ACTION_TIERS)[number];

export const ACTION_UI_TARGETS = [
  'open_params',
  'open_rtl',
  'open_layout',
  'open_log',
  'open_macro_editor',
  'export_bundle',
  'recreate_workspace',
] as const;
export type ActionUiTarget = (typeof ACTION_UI_TARGETS)[number];

export type ScalarValue = string | number | boolean | null;

export interface OutcomeFacts {
  readonly execution: ExecutionStatus;
  readonly domain: DomainStatus;
  readonly gate: GateStatus;
  readonly integrity: IntegrityStatus;
}

export interface SixDimensionalOutcome extends OutcomeFacts {
  readonly impact: ImpactLevel;
  readonly recovery: RecoveryStrategy;
}

export interface FieldError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface DiagnosticSummary {
  readonly occurrence_id: string;
  readonly fingerprint: string;
  readonly code: string;
  readonly category: ErrorCategory;
  readonly severity: DiagnosticSeverity;
  readonly confidence: DiagnosticConfidence;
  readonly origin: DiagnosticOrigin;
  readonly step_id?: string | null;
  readonly tool?: string | null;
  readonly rule_id?: string | null;
  readonly rule_maturity?: RuleMaturity | null;
  readonly summary: string;
  readonly outcome: OutcomeFacts;
}

export interface EcosError {
  readonly schema_version: typeof ERROR_ENVELOPE_SCHEMA_VERSION;
  readonly occurrence_id: string;
  readonly code: string;
  readonly category: ErrorCategory;
  readonly request_id?: string | null;
  readonly trace_id?: string | null;
  readonly retryable: boolean;
  readonly retry_mode: RetryMode;
  readonly message: string;
  readonly message_key?: string | null;
  readonly field_errors?: readonly FieldError[];
  readonly details?: Readonly<Record<string, ScalarValue>>;
  readonly diagnostic?: DiagnosticSummary;
}

export interface DiagnosticProducer {
  readonly component: string;
  readonly adapter: string;
  readonly tool: string;
  readonly tool_version: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly rule_maturity: RuleMaturity;
}

export interface DiagnosticCorrelation {
  readonly trace_id?: string | null;
  readonly project_id?: string | null;
  readonly workspace_id?: string | null;
  readonly workspace_revision?: number | null;
  readonly job_id?: string | null;
  readonly job_attempt?: number | null;
  readonly run_id?: string | null;
  readonly step_id?: string | null;
  readonly attempt_id?: string | null;
  readonly invocation_id?: string | null;
}

export interface DiagnosticRelation {
  readonly type: RelationType;
  readonly target_occurrence_id: string;
}

export interface LogEvidence {
  readonly type: 'log';
  readonly artifact_ref: string;
  readonly invocation_id?: string | null;
  readonly line: number;
  readonly end_line?: number;
  readonly level?: string;
  readonly trust?: 'tool_output' | 'supervisor' | 'adapter' | 'untrusted';
  readonly text?: string;
}

export interface SourceEvidence {
  readonly type: 'source';
  readonly artifact_ref: string;
  readonly revision?: number | null;
  readonly start_line: number;
  readonly start_column?: number;
  readonly end_line?: number;
  readonly end_column?: number;
  readonly excerpt?: string;
}

export interface LayoutMarkerEvidence {
  readonly type: 'layout_marker';
  readonly artifact_ref: string;
  readonly generation_id: string;
  readonly coordinate_space: 'design_dbu';
  readonly dbu_per_micron: number;
  readonly bbox: readonly [number, number, number, number];
  readonly layer: string;
  readonly rule: string;
}

export type StructuredReportEvidenceType =
  | 'report'
  | 'metric'
  | 'checklist'
  | 'config'
  | 'telemetry'
  | 'artifact';

export interface StructuredReportEvidence {
  readonly type: StructuredReportEvidenceType;
  readonly artifact_ref: string;
  readonly section?: string | null;
  readonly metric_key?: string | null;
  readonly observed?: ScalarValue;
  readonly limit?: ScalarValue;
  readonly unit?: string | null;
  readonly text?: string;
}

export interface UnknownEvidence {
  readonly type: string;
  readonly artifact_ref?: string;
  readonly [key: string]: unknown;
}

export type KnownDiagnosticEvidence =
  | LogEvidence
  | SourceEvidence
  | LayoutMarkerEvidence
  | StructuredReportEvidence;

export type DiagnosticEvidence = KnownDiagnosticEvidence | UnknownEvidence;

export interface DiagnosticAction {
  readonly id: string;
  readonly tier: ActionTier;
  readonly label_key: string;
  readonly label_fallback: string;
  readonly ui_target?: ActionUiTarget | null;
  readonly evidence_ref?: string | null;
  readonly allowed_knobs?: readonly string[];
  readonly rerun_from_step?: string | null;
  readonly prefer_fork?: boolean;
  readonly params?: Readonly<Record<string, ScalarValue>>;
}

export interface PrivacyTags {
  readonly sensitivity: PrivacySensitivity;
  readonly data_types: readonly PrivacyDataType[];
  readonly allowed_purposes: readonly PrivacyPurpose[];
  readonly handling: readonly PrivacyHandling[];
}

export interface DiagnosticRecord {
  readonly schema_version: typeof DIAGNOSTIC_SCHEMA_VERSION;
  readonly occurrence_id: string;
  readonly fingerprint: string;
  readonly scope: DiagnosticScope;
  readonly category: ErrorCategory;
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly confidence: DiagnosticConfidence;
  readonly origin: DiagnosticOrigin;
  readonly producer: DiagnosticProducer;
  readonly correlation: DiagnosticCorrelation;
  readonly outcome: OutcomeFacts;
  readonly termination_refs: readonly string[];
  readonly cause_step?: string | null;
  readonly substage?: string | null;
  readonly recovery_start_step?: string | null;
  readonly blocked_steps?: readonly string[];
  readonly affected_steps?: readonly string[];
  readonly relations: readonly DiagnosticRelation[];
  readonly summary: string;
  readonly message_key?: string | null;
  readonly facts: Readonly<Record<string, ScalarValue>>;
  readonly evidence: readonly DiagnosticEvidence[];
  readonly actions: readonly DiagnosticAction[];
  readonly repro_ref?: string | null;
  readonly privacy_tags: PrivacyTags;
}

export type DomainSliceVisibility = 'public' | 'internal' | 'commercial';

export interface DomainCodeEntry {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly default_severity?: DiagnosticSeverity;
  readonly retryable?: boolean;
  readonly retry_mode?: RetryMode;
  readonly http_status?: number;
  readonly cli_exit_code?: number;
  readonly summary?: string;
  readonly automatic_allowed?: boolean;
}

export interface DomainSlice {
  readonly schema_version: number;
  readonly domain: string;
  readonly owner: string;
  readonly slice_version: string;
  readonly requires_core: string;
  readonly visibility: DomainSliceVisibility;
  readonly codes: readonly DomainCodeEntry[];
}

export interface RepairCard {
  readonly action_id: string;
  readonly label: string;
  readonly tier: ActionTier;
  readonly requires_confirmation: boolean;
  readonly authorization_level: 'A0' | 'A1' | 'A2' | 'A3' | 'A4';
  readonly ui_target?: ActionUiTarget | null;
  readonly rerun_from_step?: string | null;
  readonly prefer_fork: boolean;
  readonly numeric_facts_bp?: Readonly<Record<string, number>>;
}

export type Audience =
  | 'cli_user'
  | 'web_user'
  | 'studio_user'
  | 'admin_ops'
  | 'support_export'
  | 'ops_restricted'
  | 'ai_context'
  | 'benchmark';

export type DesktopResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly ecos_error: EcosError };

export interface FlowStepDescriptor {
  readonly step_id: string;
  readonly step_kind: string;
  readonly capability: string;
  readonly tool_id: string;
  readonly optional?: boolean;
  readonly depends_on?: readonly string[];
}

export interface FlowCatalog {
  readonly schema_version: 1;
  readonly flow_name: string;
  readonly steps: readonly FlowStepDescriptor[];
}

export interface ResolvedFlowPlan {
  readonly schema_version: 1;
  readonly flow_name: string;
  readonly required_steps: readonly string[];
  readonly optional_steps: readonly string[];
  readonly step_order: readonly string[];
  readonly step_providers: Readonly<Record<string, string>>;
}
