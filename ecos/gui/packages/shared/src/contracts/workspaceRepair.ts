import type { DiagnosticRecord } from './diagnostics.ts'

export interface WorkspaceDiagnosticInput {
  projectPath: string
  workspacePath: string
  workspaceId?: string
}
export const isWorkspaceRepairAction = (id: unknown): id is string =>
  typeof id === 'string' &&
  [
    'set_param',
    'fork_candidate',
    'refresh_workspace',
    'fix_project_doctor',
    'reconcile_project',
    'rerun_step',
  ].includes(id)

export interface WorkspaceRepairRequest extends WorkspaceDiagnosticInput {
  action: string
  params?: Record<string, unknown>
  targetWorkspace?: string
}
export interface WorkspaceRepairApplyRequest extends WorkspaceRepairRequest {
  expectedFingerprint?: string
}
export interface DiagnosticBundleExportResult {
  exported: boolean
  path?: string
  cancelled?: boolean
  reason?: string
}
export type JsonValue =
  | null
  | string
  | boolean
  | number
  | JsonValue[]
  | { [key: string]: JsonValue }
export function isJsonValue(
  value: unknown,
  ancestors = new Set<object>(),
): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || ancestors.has(value)) return false
  if (
    !Array.isArray(value) &&
    ![null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
    return false
  ancestors.add(value)
  const valid = Object.values(value).every((item) => isJsonValue(item, ancestors))
  ancestors.delete(value)
  return valid
}
export const validRepairWorkspaceId = (id: unknown): id is string =>
  typeof id === 'string' && id.length <= 200 && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)
export interface WorkspaceRepairChange {
  target: string
  scope: string
  before?: JsonValue
  after?: JsonValue
  change?: string
}
export interface WorkspaceRepairVerification {
  blocker_resolved: boolean
  remaining_blockers: number
  diagnostics: DiagnosticRecord[]
}
interface RepairDetails {
  changes: WorkspaceRepairChange[]
  invalidates_steps: string[]
  warnings: string[]
  reason?: string
}
export type WorkspaceRepairResult = RepairDetails &
  (
    | {
        availability: 'available'
        mode: 'dry_run' | 'apply'
        status: 'planned' | 'applied' | 'already_applied' | 'rejected' | 'failed'
        action: string
        tier: 'auto' | 'guided' | 'decision'
        project: string
        workspace: string
        target_workspace?: string
        fingerprint?: string
        rerun_from_step?: string
        verification?: WorkspaceRepairVerification
        command?: string
      }
    | { availability: 'unavailable'; cli_command?: string }
  )

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const token = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(token)
function change(v: unknown): v is WorkspaceRepairChange {
  return (
    record(v) &&
    token(v.scope) &&
    token(v.target) &&
    (v.change === undefined || token(v.change)) &&
    ((isJsonValue(v.before) && isJsonValue(v.after)) ||
      (token(v.change) && v.before === undefined && v.after === undefined))
  )
}
export function parseRepairResult(
  v: unknown,
  parseDiagnosticRecord: (value: unknown) => DiagnosticRecord | undefined,
): WorkspaceRepairResult | undefined {
  if (!record(v) || v.schema_version !== 1) return
  const {
    mode,
    status,
    action,
    tier,
    project,
    workspace,
    changes,
    warnings,
    invalidates_steps,
    verification,
  } = v
  if (
    (mode !== 'apply' && mode !== 'dry_run') ||
    (status !== 'planned' &&
      status !== 'applied' &&
      status !== 'already_applied' &&
      status !== 'rejected' &&
      status !== 'failed') ||
    (mode === 'apply' && status === 'planned') ||
    (mode === 'dry_run' && (status === 'applied' || status === 'already_applied')) ||
    (tier !== 'auto' && tier !== 'guided' && tier !== 'decision') ||
    !token(action) ||
    !token(project) ||
    !token(workspace) ||
    !Array.isArray(changes) ||
    !changes.every(change) ||
    !strings(warnings) ||
    !strings(invalidates_steps)
  )
    return
  for (const key of [
    'target_workspace',
    'fingerprint',
    'rerun_from_step',
    'reason',
    'error',
    'command',
  ]) {
    if (v[key] != null && !token(v[key])) return
  }
  if (status === 'planned' && !token(v.fingerprint)) return
  if ((status === 'applied' || status === 'already_applied') && !verification) return
  let verified: WorkspaceRepairVerification | undefined
  if (verification !== undefined) {
    if (
      !record(verification) ||
      typeof verification.blocker_resolved !== 'boolean' ||
      typeof verification.remaining_blockers !== 'number' ||
      !Number.isSafeInteger(verification.remaining_blockers) ||
      verification.remaining_blockers < 0 ||
      !Array.isArray(verification.diagnostics)
    )
      return
    const diagnostics = verification.diagnostics.map(parseDiagnosticRecord)
    if (!diagnostics.every((d): d is DiagnosticRecord => !!d)) return
    verified = {
      blocker_resolved: verification.blocker_resolved,
      remaining_blockers: verification.remaining_blockers,
      diagnostics,
    }
  }
  const optional = (key: string) => (typeof v[key] === 'string' ? v[key] : undefined)
  return {
    availability: 'available',
    mode,
    status,
    action,
    tier,
    project,
    workspace,
    changes,
    warnings,
    invalidates_steps,
    fingerprint: optional('fingerprint'),
    target_workspace: optional('target_workspace'),
    rerun_from_step: optional('rerun_from_step'),
    command: optional('command'),
    reason: optional('reason') ?? optional('error'),
    verification: verified,
  }
}
