import type { FlowStepSummary } from '@ecos-studio/shared'
import type { PersistedFlowTopology } from './eccCli/persistedState'

type FlowPlanStep = Pick<FlowStepSummary, 'stage' | 'inputProducers' | 'designSource'>

export function matchWorkspaceFlowTopology(
  topology: PersistedFlowTopology | undefined,
  steps: readonly FlowStepSummary[],
): FlowPlanStep[] | undefined {
  if (!topology || topology.schemaVersion !== 1) return
  if (Object.keys(topology.steps).length !== steps.length) return

  const stageOf = new Map<string, number>()
  const result: FlowPlanStep[] = []
  let previousStage = 0

  for (const step of steps) {
    if (
      stageOf.has(step.stepId) ||
      !Object.prototype.hasOwnProperty.call(topology.steps, step.stepId)
    ) {
      return
    }
    const entry = topology.steps[step.stepId]
    if (
      !entry ||
      !Number.isSafeInteger(entry.stage) ||
      entry.stage < Math.max(1, previousStage) ||
      entry.stage > previousStage + 1
    ) {
      return
    }
    const { stage, designSource } = entry
    if (
      designSource !== null &&
      (typeof designSource !== 'string' ||
        (stageOf.get(designSource) ?? Infinity) >= stage)
    ) {
      return
    }
    if (step.inputStep && designSource !== step.inputStep) return

    const inputProducers: Record<string, string | null> = {}
    for (const [input, producer] of Object.entries(entry.needs)) {
      if (
        !/^[a-z][a-z0-9_]*$/.test(input) ||
        input === 'constructor' ||
        input === '__proto__'
      ) {
        return
      }
      if (
        producer !== null &&
        (typeof producer !== 'string' || (stageOf.get(producer) ?? Infinity) >= stage)
      ) {
        return
      }
      inputProducers[input] = producer
    }

    previousStage = stage
    stageOf.set(step.stepId, stage)
    result.push({
      stage,
      inputProducers,
      designSource,
    })
  }
  return result
}
