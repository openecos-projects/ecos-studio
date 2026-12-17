import type { CopilotEccProposal, TuningStartRequest } from '@ecos-studio/shared'
import { mergeTuningTargets } from '@ecos/ai-core/tuning'
import { fields, validateStart } from './runnerValidation'

// Only called with the original, single-use proposal held by CopilotService.
// Never accept replacement arguments, credentials or model choices from the renderer.
export function confirmedTuningRequest(
  projectRoot: string,
  p: CopilotEccProposal,
): TuningStartRequest {
  const args = p.args
  fields(
    args,
    'action projectId workspaceId label plannerMode objective from to targets maxRounds candidatesPerRound stagnationLimit enableStagePruning maxWallSec',
  )
  if (
    p.tool !== 'ecc_tune_session' ||
    args.action !== 'start' ||
    args.plannerMode !== 'deterministic' ||
    args.projectId !== '.'
  )
    throw Error('Invalid tuning proposal')
  const {
    workspaceId,
    label,
    objective,
    from,
    to,
    targets,
    action: _action,
    projectId: _projectId,
    plannerMode,
    ...budget
  } = args
  if (targets !== undefined)
    fields(
      targets,
      'targetFrequencyMhz minSetupWnsNs minHoldWnsNs maxDieAreaUm2 maxDrcCount maxPowerMw maxIrDropMv maxTdrcCount',
    )
  const request = {
    projectRoot,
    sourceWorkspaceId: workspaceId,
    label,
    plannerMode,
    budget,
    idempotencyKey: p.id,
    targets: {
      ...targets,
      objective: objective ?? 'balanced',
      fromStep: from ?? 'synthesis',
      toStep: to ?? 'sta',
    },
  } as TuningStartRequest
  validateStart(request, 'tuning')
  request.targets = mergeTuningTargets(null, request.targets)
  return request
}
