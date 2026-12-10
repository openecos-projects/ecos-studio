import type {
  WorkspaceDiagnosticInput,
  WorkspaceRepairRequest,
  WorkspaceRepairApplyRequest,
  WorkspaceRepairResult,
  DiagnosticBundleExportResult,
} from './workspaceRepair.ts'
import { parseRepairResult } from './workspaceRepair.ts'
export type * from './workspaceRepair.ts'

export function parseWorkspaceRepairPayload(
  value: unknown,
): WorkspaceRepairResult | undefined {
  return parseRepairResult(value, parseDiagnosticRecord)
}
import type { ProjectDoctorFinding } from './projectDoctor.ts'
export type { ProjectDoctorFinding } from './projectDoctor.ts'
export type DiagnosticConfidence = 'confirmed' | 'likely' | 'unknown'
export type DiagnosticSeverity = 'blocker' | 'warning' | 'notice'
export type RemediationActionTier = 'auto' | 'guided' | 'decision'

export interface RemediationAction {
  id: string
  tier: RemediationActionTier
  label_key: string
  label_fallback: string
  ui_target?: string
  params?: Record<string, unknown>
  cli_command?: string
  invalidates_steps?: string[]
  rerun_from_step?: string
  prefer_fork?: boolean
}

export interface StepFailureEvidence {
  line?: number
  level?: string
  text?: string
  type?: 'log' | 'checklist' | 'artifact' | 'config' | 'telemetry'
  path?: string
  item?: string
}

interface DiagnosticDetails {
  substage?: string
  cause_step?: string
  blocked_steps?: string[]
  affected_steps?: string[]
  recovery_start_step?: string
  facts?: Record<string, unknown>
  evidence?: StepFailureEvidence[]
  actions?: RemediationAction[]
  hint?: string
}

export interface PersistedStepFailure extends DiagnosticDetails {
  kind: string
  summary: string
  message: string
  log?: string
  code?: string
  confidence?: DiagnosticConfidence
}

export interface PersistedStepNotice {
  code: string
  message: string
  level?: 'warning' | 'info'
  param?: string
  values?: Record<string, number>
}

export interface DiagnosticRecord extends DiagnosticDetails {
  schema_version: 1
  id: string
  scope: 'project' | 'workspace' | 'step' | 'environment'
  severity: DiagnosticSeverity
  confidence: DiagnosticConfidence
  kind: string
  code: string
  summary: string
  fingerprint: string
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function string(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((v): v is string => !!string(v)) : undefined
}

function member<const T extends string>(value: unknown, ...choices: T[]) {
  return choices.find((choice) => choice === value)
}

function evidence(value: unknown): StepFailureEvidence | undefined {
  if (!record(value)) return
  const item = {
    line:
      typeof value.line === 'number' && Number.isSafeInteger(value.line) && value.line > 0
        ? value.line
        : undefined,
    type: member(value.type, 'log', 'checklist', 'artifact', 'config', 'telemetry'),
    text: string(value.text),
    level: string(value.level),
    path: string(value.path),
    item: string(value.item),
  }
  return Object.values(item).some((v) => v !== undefined) ? item : undefined
}

function action(value: unknown): RemediationAction | undefined {
  if (!record(value)) return
  const id = string(value.id),
    tier = member(value.tier, 'auto', 'guided', 'decision')
  const label_key = string(value.label_key),
    label_fallback = string(value.label_fallback)
  if (!id || !tier || !label_key || !label_fallback) return
  return {
    id,
    tier,
    label_key,
    label_fallback,
    ui_target: string(value.ui_target),
    cli_command: string(value.cli_command),
    params: record(value.params) ? value.params : undefined,
    invalidates_steps: strings(value.invalidates_steps),
    rerun_from_step: string(value.rerun_from_step),
    prefer_fork: typeof value.prefer_fork === 'boolean' ? value.prefer_fork : undefined,
  }
}

function list<T>(value: unknown, parse: (item: unknown) => T | undefined) {
  return Array.isArray(value)
    ? value.map(parse).filter((item) => item !== undefined)
    : undefined
}

function details(value: Record<string, unknown>): DiagnosticDetails {
  return {
    hint: string(value.hint),
    substage: string(value.substage),
    cause_step: string(value.cause_step),
    recovery_start_step: string(value.recovery_start_step),
    blocked_steps: strings(value.blocked_steps),
    affected_steps: strings(value.affected_steps),
    facts: record(value.facts) ? value.facts : undefined,
    evidence: list(value.evidence, evidence),
    actions: list(value.actions, action),
  }
}

export function parsePersistedStepFailure(
  value: unknown,
): PersistedStepFailure | undefined {
  if (!record(value)) return
  const kind = string(value.kind),
    message = string(value.message),
    summary = string(value.summary)
  if (!kind || !summary || !message) return
  return {
    ...details(value),
    kind,
    summary,
    message,
    code: string(value.code),
    log: string(value.log),
    confidence: member(value.confidence, 'confirmed', 'likely', 'unknown'),
  }
}

export function parsePersistedStepNotices(value: unknown): PersistedStepNotice[] {
  return (
    list(value, (item) => {
      if (!record(item)) return
      const code = string(item.code),
        message = string(item.message)
      if (!code || !message) return
      return {
        code,
        message,
        level: member(item.level, 'warning', 'info'),
        param: string(item.param),
        values: record(item.values)
          ? Object.fromEntries(
              Object.entries(item.values).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === 'number' && Number.isFinite(entry[1]),
              ),
            )
          : undefined,
      }
    }) ?? []
  )
}

export function parseDiagnosticRecord(value: unknown): DiagnosticRecord | undefined {
  if (!record(value) || value.schema_version !== 1) return
  const scope = member(value.scope, 'project', 'workspace', 'step', 'environment')
  const severity = member(value.severity, 'blocker', 'warning', 'notice')
  const confidence = member(value.confidence, 'confirmed', 'likely', 'unknown')
  const id = string(value.id),
    kind = string(value.kind),
    code = string(value.code),
    summary = string(value.summary),
    fingerprint = string(value.fingerprint)
  if (
    !scope ||
    !severity ||
    !confidence ||
    !id ||
    !kind ||
    !code ||
    !summary ||
    !fingerprint
  )
    return
  return {
    ...details(value),
    schema_version: 1,
    scope,
    severity,
    confidence,
    id,
    kind,
    code,
    summary,
    fingerprint,
  }
}

export interface WorkspaceCheckItem {
  id: string
  category: string
  status: 'pass' | 'pending_upstream' | 'unverified' | 'blocker' | 'warning' | 'notice'
  step?: string
  summary: string
}

export interface WorkspaceCheckResult {
  availability: 'checked' | 'unavailable'
  mode?: 'fast' | 'deep'
  status?: 'ready' | 'warning' | 'blocked'
  earliestBlockedStep?: string
  checks: WorkspaceCheckItem[]
  diagnostics: DiagnosticRecord[]
  reason?: string
}

export interface ProjectDoctorResult {
  availability: 'checked' | 'unavailable'
  status?: 'ok' | 'failed' | 'fixed'
  checked: number
  inconsistent: number
  fixed?: number
  findings: ProjectDoctorFinding[]
  reason?: string
  reconcile?: { repairs: string[]; busy: string[]; errors: string[] }
}

export interface WorkspaceDiagnosticsApi {
  previewWorkspaceRepair(input: WorkspaceRepairRequest): Promise<WorkspaceRepairResult>
  applyWorkspaceRepair(input: WorkspaceRepairApplyRequest): Promise<WorkspaceRepairResult>
  exportDiagnosticBundle(
    input: WorkspaceDiagnosticInput,
  ): Promise<DiagnosticBundleExportResult>
  checkWorkspaceReadiness(input: {
    projectPath: string
    workspacePath: string
    workspaceId?: string
    mode?: 'fast' | 'deep'
  }): Promise<WorkspaceCheckResult>
  inspectProjectDoctor(input: { projectPath: string }): Promise<ProjectDoctorResult>
  repairProjectDoctor(input: {
    projectPath: string
    action: 'fix' | 'reconcile'
  }): Promise<ProjectDoctorResult>
}

function strictList<T>(value: unknown, parse: (item: unknown) => T | undefined) {
  const items = list(value, parse)
  return Array.isArray(value) && items?.length === value.length ? items : undefined
}

function checkItem(value: unknown): WorkspaceCheckItem | undefined {
  if (!record(value)) return
  const id = string(value.id),
    category = string(value.category),
    summary = string(value.summary)
  const status = member(
    value.status,
    'pass',
    'pending_upstream',
    'unverified',
    'blocker',
    'warning',
    'notice',
  )
  if (
    !id ||
    !category ||
    !summary ||
    !status ||
    (value.step !== undefined && typeof value.step !== 'string')
  )
    return
  return { id, category, summary, status, step: string(value.step) }
}

export function parseWorkspaceCheckPayload(
  value: unknown,
): WorkspaceCheckResult | undefined {
  if (
    !record(value) ||
    value.schema_version !== 1 ||
    !string(value.project) ||
    !string(value.workspace) ||
    !string(value.workspace_id)
  )
    return
  const mode = member(value.mode, 'fast', 'deep'),
    status = member(value.status, 'ready', 'warning', 'blocked')
  const checks = strictList(value.checks, checkItem),
    diagnostics = strictList(value.diagnostics, parseDiagnosticRecord)
  if (
    !mode ||
    !status ||
    !checks ||
    !diagnostics ||
    (value.earliest_blocked_step != null && !string(value.earliest_blocked_step))
  )
    return
  return {
    availability: 'checked',
    mode,
    status,
    earliestBlockedStep: string(value.earliest_blocked_step),
    checks,
    diagnostics,
  }
}

export function parseDryRunPayload(value: unknown) {
  if (
    !record(value) ||
    value.schema_version !== 1 ||
    value.dry_run !== true ||
    typeof value.ready !== 'boolean' ||
    !record(value.plan)
  )
    return
  const project = string(value.project),
    workspace_id = string(value.workspace_id),
    workspace_path = string(value.workspace_path)
  if (!project || !workspace_id || !workspace_path) return
  const operation = member(value.operation, 'workspace.create', 'workspace.fork')
  const steps = strictList(value.plan.steps, string),
    kept_steps = strictList(value.plan.kept_steps, string),
    rerun_steps = strictList(value.plan.rerun_steps, string)
  const diagnostics = strictList(value.diagnostics, parseDiagnosticRecord)
  if (
    !operation ||
    !steps ||
    !kept_steps ||
    !rerun_steps ||
    !diagnostics ||
    value.ready === diagnostics.some((d) => d.severity === 'blocker')
  )
    return
  return {
    schema_version: 1 as const,
    dry_run: true as const,
    operation,
    project,
    workspace_id,
    workspace_path,
    ready: value.ready,
    plan: { steps, kept_steps, rerun_steps },
    diagnostics,
  }
}

function doctorFinding(value: unknown): ProjectDoctorFinding | undefined {
  if (!record(value) || value.status !== 'fail') return
  const check = member(
    value.check,
    'missing-directory',
    'invalid-workspace',
    'refresh-staging',
    'unregistered-directory',
  )
  const workspace_id = string(value.workspace_id),
    workspace = string(value.workspace),
    detail = string(value.detail)
  const fix = member(
    value.fix,
    'registered',
    'removed',
    'existing',
    'unchanged',
    'failed',
  )
  if (
    !check ||
    !workspace_id ||
    !workspace ||
    !detail ||
    (value.fix !== undefined && !fix) ||
    (value.remediation !== undefined && !string(value.remediation)) ||
    (value.fix_detail !== undefined && !string(value.fix_detail))
  )
    return
  return {
    check,
    status: 'fail',
    workspace_id,
    workspace,
    detail,
    remediation: string(value.remediation),
    fix,
    fix_detail: string(value.fix_detail),
  }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseProjectDoctorRecords(
  value: unknown,
): ProjectDoctorResult | undefined {
  if (!Array.isArray(value)) return
  const [head, ...tail] = value
  if (
    !record(head) ||
    head.doctor !== 'project' ||
    !count(head.checked) ||
    !count(head.inconsistent)
  )
    return
  const status = member(head.status, 'ok', 'failed', 'fixed')
  const findings = strictList(tail, doctorFinding)
  if (
    !status ||
    !findings ||
    findings.length !== head.inconsistent ||
    (head.fixed !== undefined && !count(head.fixed))
  )
    return
  return {
    availability: 'checked',
    status,
    findings,
    checked: head.checked,
    inconsistent: head.inconsistent,
    fixed: head.fixed,
  }
}
