import { randomUUID } from 'node:crypto'

import type {
  DesktopAgentWorkspaceRerunContract,
  EccWorkspaceStepConfigurationUpdateRequest,
} from '@ecos-studio/shared'

export interface PreparedRerun {
  directory: string
  stepName: string
}

export interface WorkspaceRerunRuntime {
  startFlowOperation(request: {
    expectedWorkspaceRevision: number
    idempotencyKey: string
    rerun: boolean
    workspaceHandle: string
  }): Promise<{ operationId: string }>
  startStepOperation(request: {
    expectedWorkspaceRevision: number
    idempotencyKey: string
    rerun: boolean
    step: string
    workspaceHandle: string
  }): Promise<{ operationId: string }>
  updateWorkspaceStepConfiguration(
    request: EccWorkspaceStepConfigurationUpdateRequest,
  ): Promise<{ workspaceRevision: number }>
  waitForOperation(request: {
    operationId: string
    workspaceHandle: string
  }): Promise<{ error: { message: string } | null; state: string }>
}

export function isWorkspaceRerunParameterValue(value: unknown): boolean {
  if (typeof value === 'boolean') return true
  if (typeof value === 'string') return isSafeParameterString(value)
  if (typeof value === 'number') return Number.isFinite(value)
  if (!Array.isArray(value) || value.length > 64) return false
  return value.every(
    (item) =>
      (typeof item === 'number' && Number.isFinite(item)) ||
      (typeof item === 'string' && isSafeParameterString(item)),
  )
}

export function hasValidWorkspaceRerunDomainUpdates(
  contract: DesktopAgentWorkspaceRerunContract,
): contract is DesktopAgentWorkspaceRerunContract & {
  workspace_parameters: Record<string, unknown>
} {
  if (
    !contract.workspace_parameters ||
    typeof contract.workspace_parameters !== 'object' ||
    Array.isArray(contract.workspace_parameters) ||
    !Array.isArray(contract.step_configurations) ||
    contract.step_configurations.length !== 0
  ) {
    return false
  }
  const validOptions = (value: unknown): boolean => {
    if (isWorkspaceRerunParameterValue(value)) return true
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    return Object.entries(value).every(
      ([key, entry]) =>
        !['__proto__', 'prototype', 'constructor'].includes(key) && validOptions(entry),
    )
  }
  return validOptions(contract.workspace_parameters)
}

// A cold catalog uses the legacy Agent knob ids. ECC param apply needs spec keys.
const ECC_PARAMETER_KEYS = new Map([
  ['place.target_overflow', 'place.stop_overflow'],
  ['place.routability_opt', 'place.routability_opt_flag'],
])

export async function executeWorkspaceRerunDomain(
  contract: DesktopAgentWorkspaceRerunContract,
  runtime: WorkspaceRerunRuntime,
  workspaceHandle: string,
  initialWorkspaceRevision: number | undefined,
  prepared: PreparedRerun,
): Promise<void> {
  if (!hasValidWorkspaceRerunDomainUpdates(contract)) {
    throw new Error('Workspace rerun contract is invalid.')
  }
  if (
    initialWorkspaceRevision === undefined ||
    !Number.isInteger(initialWorkspaceRevision)
  ) {
    throw new Error('Workspace rerun revision is unavailable.')
  }
  const workspaceParameters = contract.workspace_parameters
  let workspaceRevision = initialWorkspaceRevision
  if (Object.keys(workspaceParameters).length) {
    const updated = await runtime.updateWorkspaceStepConfiguration({
      commandId: randomUUID(),
      expectedWorkspaceRevision: workspaceRevision,
      workspaceHandle,
      stepId: prepared.stepName,
      parameters: Object.fromEntries(
        Object.entries(workspaceParameters).map(([key, value]) => [
          ECC_PARAMETER_KEYS.get(key) ?? key,
          value,
        ]),
      ),
    })
    workspaceRevision = updated.workspaceRevision
  }
  const operationRequest = {
    expectedWorkspaceRevision: workspaceRevision,
    idempotencyKey: randomUUID(),
    rerun: false,
    workspaceHandle,
  }
  const operation =
    contract.execution_scope === 'full_flow'
      ? await runtime.startFlowOperation(operationRequest)
      : await runtime.startStepOperation({ ...operationRequest, step: prepared.stepName })
  const completed = await runtime.waitForOperation({
    operationId: operation.operationId,
    workspaceHandle,
  })
  if (completed.state !== 'succeeded') {
    throw new Error(
      completed.error?.message ||
        (contract.execution_scope === 'full_flow'
          ? 'Rerun flow failed'
          : `Rerun step failed: ${contract.target_step}`),
    )
  }
}

function isSafeParameterString(value: string): boolean {
  return (
    value.length <= 256 &&
    !value.includes('`') &&
    !value.includes('..') &&
    !value.split('').some((character) => character.charCodeAt(0) < 32) &&
    !/[;&|]|\$\(/.test(value)
  )
}
