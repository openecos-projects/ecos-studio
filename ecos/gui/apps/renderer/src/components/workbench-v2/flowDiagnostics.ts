import { eccFlowStepKey, type FlowStepSummary } from '@ecos-studio/shared'
import { sameFlowStepName } from '@/api/type'
import type { FlowEdge } from '../workspace-dashboard/flowTopology'

function failing(step: FlowStepSummary) {
  return (
    step.state === 'failed' ||
    step.state === 'blocked' ||
    (step.state === 'not-started' && step.failure?.kind === 'gate_blocked')
  )
}

function failureIndex(steps: readonly FlowStepSummary[]) {
  return new Map(
    steps
      .filter((step) => failing(step) && step.failure)
      .map((step) => [eccFlowStepKey(step.stepId), step]),
  )
}

function resolveCause(
  step: FlowStepSummary,
  index: ReadonlyMap<string, FlowStepSummary>,
) {
  const seen = new Set<string>([step.stepId])
  let current = step
  while (current.failure?.cause_step) {
    const next = index.get(eccFlowStepKey(current.failure.cause_step))
    if (!next || seen.has(next.stepId)) break
    seen.add(next.stepId)
    current = next
  }
  return current
}

export function rootFailure(steps: readonly FlowStepSummary[], preferred?: string) {
  const index = failureIndex(steps)
  const candidates = [...index.values()]
  const step =
    (preferred && index.get(eccFlowStepKey(preferred))) ||
    candidates.find((step) => step.failure?.kind !== 'gate_blocked') ||
    candidates[0]
  if (!step) return
  const root = resolveCause(step, index)
  const failure = root.failure
  if (!failure) return root
  const rootId = eccFlowStepKey(failure.cause_step ?? root.stepId)
  const blocked = new Set(failure.blocked_steps)
  const affected = new Set(failure.affected_steps)
  for (const candidate of candidates) {
    if (candidate === root || !candidate.failure?.cause_step) continue
    const origin = resolveCause(candidate, index)
    if (eccFlowStepKey(origin.failure?.cause_step ?? origin.stepId) !== rootId) continue
    blocked.add(candidate.stepId)
    for (const id of candidate.failure.blocked_steps ?? []) blocked.add(id)
    for (const id of candidate.failure.affected_steps ?? []) affected.add(id)
  }
  if (!blocked.size && !affected.size) return root
  return {
    ...root,
    failure: {
      ...failure,
      ...(blocked.size && { blocked_steps: [...blocked] }),
      ...(affected.size && { affected_steps: [...affected] }),
    },
  }
}

export interface FlowDiagnosticBadge {
  state: 'failed' | 'waiting' | 'blocked' | 'preflight'
  cause: string
}

export function flowDiagnosticBadges(
  steps: readonly FlowStepSummary[],
  edges: readonly FlowEdge[],
  awaitingMacros: boolean,
  preflightSteps: readonly string[] = [],
) {
  const badges = new Map<string, FlowDiagnosticBadge>()
  const byId = new Map(steps.map((step) => [step.stepId, step]))
  const children = new Map<string, string[]>()
  for (const { from, to } of edges) {
    const targets = children.get(from) ?? []
    targets.push(to)
    children.set(from, targets)
  }
  const index = failureIndex(steps)
  const manual =
    awaitingMacros ||
    steps.some(
      (step) => failing(step) && step.failure?.code === 'macro.manual_placement_required',
    )
  for (const step of steps) {
    if (manual && sameFlowStepName(step.stepId, 'macroPlacement')) {
      badges.set(step.stepId, { state: 'waiting', cause: step.stepId })
      continue
    }
    if (!failing(step) || !step.failure) continue
    const cause = step.failure.cause_step
    if (cause && !sameFlowStepName(cause, step.stepId)) {
      const root = resolveCause(step, index)
      badges.set(step.stepId, {
        state: 'blocked',
        cause: root.failure?.cause_step ?? root.stepId,
      })
    } else if (step.failure.kind !== 'gate_blocked') {
      badges.set(step.stepId, { state: 'failed', cause: step.stepId })
    }
  }
  // The ledger orders prerequisites before their dependants. Traverse each
  // unresolved branch once, keeping independent structured failures intact.
  for (const step of steps) {
    if (!badges.has(step.stepId)) {
      if (!failing(step)) continue
      badges.set(step.stepId, { state: 'failed', cause: step.stepId })
    }
    const cause = badges.get(step.stepId)!.cause
    for (const target of children.get(step.stepId) ?? []) {
      const child = byId.get(target)
      if (
        child &&
        !badges.has(target) &&
        (child.state === 'not-started' || failing(child))
      ) {
        badges.set(target, { state: 'blocked', cause })
      }
    }
  }
  for (const step of steps) {
    if (
      !badges.has(step.stepId) &&
      preflightSteps.some((id) => sameFlowStepName(id, step.stepId))
    )
      badges.set(step.stepId, { state: 'preflight', cause: step.stepId })
  }
  return badges
}
