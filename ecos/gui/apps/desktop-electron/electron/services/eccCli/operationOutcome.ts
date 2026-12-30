import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { projectStepStatus, type EccRuntimeOperation } from '@ecos-studio/shared'
import type { PersistedFlow } from './persistedState'

const ADVISORY_STEPS = new Set(['antenna_check', 'antennaCheck', 'emir'])

export interface BlockedFlowStep {
  failedItems: string[]
  step: string
}

export function terminalState(
  flow: PersistedFlow,
  cancelled: boolean,
  noOp = false,
): EccRuntimeOperation['state'] {
  if (cancelled || flow.cancelled) return 'cancelled'
  // Advisory execution failures remain in the ledger; they do not fail the flow.
  const states = flow.steps.map((step) =>
    ADVISORY_STEPS.has(step.name) && step.state === 'Incomplete' ? 'Success' : step.state,
  )
  if (states.some((state) => ['Failed', 'Error'].includes(state))) return 'failed'
  if (
    flow.steps.some((step) => projectStepStatus(step.state, step.failure) === 'cancelled')
  )
    return 'cancelled'
  if (states.some((state) => ['Interrupted', 'Incomplete'].includes(state))) {
    return 'interrupted'
  }
  if (states.every((state) => ['Success', 'Skipped', 'Unstart'].includes(state))) {
    if (noOp === true || flow.steps.some((step) => step.state === 'Success'))
      return 'succeeded'
    if (states.length) return 'failed'
  }
  return 'interrupted'
}

export function blockedFlowStep(flow: PersistedFlow): BlockedFlowStep | null {
  for (const step of flow.steps) {
    if (!step.checklistBlocked) continue
    if (['Success', 'Skipped'].includes(step.state)) continue
    return {
      failedItems: step.checklistFailedItems ?? [],
      step: step.name,
    }
  }
  return null
}

export function flowBlockOutcome(
  flow: PersistedFlow,
  kind: string | undefined,
  terminal: EccRuntimeOperation['state'],
): BlockedFlowStep | null {
  if (kind !== 'flow' || terminal === 'cancelled') return null
  return blockedFlowStep(flow)
}

// Run records are optional on older ECC versions. Use the same path restrictions
// as RunTelemetryTail and ignore records belonging to another operation.
export async function readRunRecord(
  directory: string,
  runId: string,
  workspaceId: string,
) {
  if (!/^[\w.-]+$/.test(runId)) return
  const log = join(directory, 'log')
  try {
    if ((await realpath(log)) !== join(await realpath(directory), 'log')) return
    const file = await open(
      join(log, runId + '.run.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > 1024 * 1024) return
      const buffer = Buffer.alloc(info.size)
      const { bytesRead } = await file.read(buffer)
      if (bytesRead !== info.size) return
      const run = JSON.parse(buffer.toString('utf8'))
      if (
        !run ||
        (run.run_id != null && run.run_id !== runId) ||
        (run.workspace_id != null && run.workspace_id !== workspaceId)
      )
        return
      const error = run.error
      const message = typeof error === 'string' ? error : error?.message
      const hasError =
        typeof error === 'string'
          ? error.trim()
          : error && typeof error === 'object' && Object.keys(error).length
      return {
        cancelled: run.state === 'cancelled',
        failure:
          run.state === 'failed' || hasError
            ? {
                code:
                  typeof error?.code === 'string' && error.code.trim()
                    ? error.code
                    : undefined,
                message:
                  typeof message === 'string' && message.trim() ? message : undefined,
              }
            : undefined,
      }
    } finally {
      await file.close()
    }
  } catch {
    return
  }
}
