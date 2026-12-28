import type { WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { readWorkspaceStepConfigurationApi } from '@/api/workspace'
import { isHistoricalStep, sameFlowStepName, type StepEnum } from '@/api/type'
import { configurableFlowStep } from '@/composables/stepConfigDialogState'
import { toStepParameterMeta } from '@/components/step-config/stepConfigMetadata'
import {
  runtimeConfigurationStep,
  type createStepConfigSession,
} from '@/components/step-config/stepConfigSession'
import type { JourneyStep } from './workspaceJourney'

export async function prepareSnapshot(
  snapshot: WorkspaceIterationSnapshot,
  steps: readonly JourneyStep[],
  workspaceHandle: string,
  revision: number,
) {
  if (steps.some(({ id }) => isHistoricalStep(id)))
    throw new Error('Historical flow steps are read-only.')
  const sets = snapshot.sets.map((set) => {
    const separator = set.indexOf('=')
    if (separator <= 0) throw new Error(set)
    const key = set.slice(0, separator)
    const scope = key.indexOf(':')
    return {
      key,
      step: scope < 0 ? undefined : key.slice(0, scope),
      param: key.slice(scope + 1),
      value: JSON.parse(set.slice(separator + 1)) as unknown,
    }
  })
  const configs = await Promise.all(
    steps.flatMap(({ id }) => {
      const step = configurableFlowStep(id)
      if (!step || !sameFlowStepName(runtimeConfigurationStep(step), id)) return []
      if (!sets.some((set) => !set.step || sameFlowStepName(set.step, id))) return []
      return [
        readWorkspaceStepConfigurationApi({
          workspaceHandle,
          expectedWorkspaceRevision: revision,
          step: id,
        })
          .then((config) =>
            config.status === 'available' && config.workspaceRevision === revision
              ? { step, config }
              : undefined,
          )
          .catch(() => undefined),
      ]
    }),
  )
  type Config = NonNullable<(typeof configs)[number]>
  const patches = new Map<Config, Record<string, unknown>>()
  for (const { key, step, param, value } of sets) {
    const target = configs.find(
      (candidate) =>
        candidate &&
        (!step || sameFlowStepName(step, candidate.config.stepId)) &&
        candidate.config.parameters.some((record) => record.param === param),
    )
    if (!target) throw new Error(key)
    patches.set(target, { ...patches.get(target), [param]: value })
  }

  return (session: ReturnType<typeof createStepConfigSession>): StepEnum | undefined => {
    for (const [{ step, config }, patch] of patches) {
      const values = Object.fromEntries(
        config.parameters.map(({ param, value }) => [param, value]),
      )
      session.load(
        step,
        config.stepId,
        revision,
        values,
        Object.fromEntries(
          config.parameters.map((record) => [record.param, toStepParameterMeta(record)]),
        ),
      )
      session.updateDraft(step, { ...values, ...patch })
    }
    return patches.keys().next().value?.step
  }
}
