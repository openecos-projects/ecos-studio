import { isAbsolute } from 'node:path'
import {
  isJsonValue,
  isWorkspaceRepairAction,
  validRepairWorkspaceId,
  type WorkspaceDiagnosticInput,
  type WorkspaceRepairApplyRequest,
} from '@ecos-studio/shared'
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const path = (v: unknown): v is string =>
  typeof v === 'string' && isAbsolute(v) && !v.includes('\0')
export function diagnosticInput(v: unknown): WorkspaceDiagnosticInput {
  if (
    !record(v) ||
    !path(v.projectPath) ||
    !path(v.workspacePath) ||
    (v.workspaceId !== undefined && !validRepairWorkspaceId(v.workspaceId))
  )
    throw new Error('Invalid diagnostic workspace.')
  return {
    projectPath: v.projectPath,
    workspacePath: v.workspacePath,
    workspaceId: v.workspaceId,
  }
}
export function repairInput(v: unknown): WorkspaceRepairApplyRequest {
  const context = diagnosticInput(v)
  if (!record(v) || !isWorkspaceRepairAction(v.action))
    throw new Error('Invalid repair action.')
  if (v.params !== undefined && (!record(v.params) || !isJsonValue(v.params)))
    throw new Error('Invalid repair parameters.')
  if (
    v.expectedFingerprint !== undefined &&
    (typeof v.expectedFingerprint !== 'string' ||
      !/^[\w][\w.-]*$/.test(v.expectedFingerprint))
  )
    throw new Error('Invalid fingerprint.')
  if (v.targetWorkspace !== undefined && !validRepairWorkspaceId(v.targetWorkspace))
    throw new Error('Invalid target workspace.')
  return {
    ...context,
    action: v.action,
    params: v.params,
    targetWorkspace: v.targetWorkspace,
    expectedFingerprint: v.expectedFingerprint,
  }
}
