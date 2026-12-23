import { isUnsupportedTuningKey, supportsTuningProposal } from '@ecos/ai-core'
import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'
import { workspaceFlowStepStatus } from '../workspaceQorAnalysis'

export interface TuningParameters {
  select(sets: readonly string[], fromStep: string, throughStep: string): string[]
  restart(sets: readonly string[], fromStep: string): string
  includes(step: string): boolean
}

interface Step {
  name: string
  state?: string
  checklist_status?: { blocked?: boolean; status?: string }
}

/** Select changes that can be consumed within the requested flow interval.
 * Older ECC catalogs expose only applies, which is not a safe reuse boundary. */
export function tuningParameters(
  catalog: unknown,
  steps?: Step[],
  skipSteps?: string[],
): TuningParameters {
  if (!Array.isArray(catalog) || catalog.length === 0)
    throw Error('missing_tuning_catalog')
  const parameters = new Map<string, Record<string, unknown>>()
  for (const row of catalog) {
    if (!row || typeof row.param !== 'string' || parameters.has(row.param))
      throw Error('missing_tuning_catalog')
    parameters.set(row.param, row)
  }
  if (
    steps &&
    (!Array.isArray(steps) || steps.some((step) => typeof step?.name !== 'string'))
  )
    throw Error('missing_tuning_catalog')
  const order = steps?.length
    ? steps.map((step) => persistedStepName(step.name))
    : ECC_FLOW_STEPS.map(persistedStepName)
  const skipped = new Set(
    steps
      ?.filter((step) => /^skipped$/i.test(step.state ?? ''))
      .map((step) => persistedStepName(step.name)),
  )
  for (const name of skipSteps ?? []) skipped.add(persistedStepName(name))
  function affected(set: string) {
    const key = set.split('=')[0]
    const name = key.split(':').at(-1)!
    const row = parameters.get(key) ?? parameters.get(name)
    if (isUnsupportedTuningKey(key) || !row || !supportsTuningProposal(row)) return
    const legacy = !Object.hasOwn(row, 'firstAffected') && row.support === undefined
    const first = legacy ? row.applies : row.firstAffected
    if (typeof first !== 'string') return
    const stage = persistedStepName(first)
    if (skipped.has(stage)) return
    const index = order.indexOf(stage)
    if (index >= 0) return { index, legacy }
  }
  function select(sets: readonly string[], fromStep: string, throughStep: string) {
    const from = order.indexOf(persistedStepName(fromStep))
    const to = order.indexOf(persistedStepName(throughStep))
    if (from < 0 || to < from) throw Error('flow_range_invalid')
    return sets.filter((set) => {
      const impact = affected(set)
      return (
        impact &&
        (!impact.legacy || (from === 0 && order[0] === 'synthesis')) &&
        impact.index >= from &&
        impact.index <= to
      )
    })
  }
  function restart(sets: readonly string[], fromStep: string) {
    if (!steps?.length || !sets.length) return fromStep
    let start = order.length
    for (const set of sets) {
      const impact = affected(set)
      if (!impact || impact.legacy) return fromStep
      start = Math.min(start, impact.index)
    }
    const floor = order.indexOf(persistedStepName(fromStep))
    if (floor < 0 || start < floor) throw Error('flow_range_invalid')
    for (let i = floor; i < start; i++) {
      if (skipped.has(order[i])) continue
      const step = steps[i]
      const status = workspaceFlowStepStatus(step.state)
      if (
        step.checklist_status?.blocked ||
        step.checklist_status?.status === 'blocked' ||
        !['success', 'warning', 'reused'].includes(status ?? '')
      )
        return order[i]
    }
    return order[start]
  }
  function includes(step: string) {
    const name = persistedStepName(step)
    return order.includes(name) && !skipped.has(name)
  }
  return { select, restart, includes }
}
