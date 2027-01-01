import {
  catalogAppliesToFlowStep,
  isHistoricalStep,
  sameFlowStepName,
  type StepEnum,
} from '@/api/type'
import { eccFlowStepKey, type FlowStepState } from '@ecos-studio/shared'
import {
  isStepScopedParameter,
  runtimeConfigurationStep,
  type StagedParameterChange,
} from './stepConfigSession'

interface FlowStage {
  path: string
  stepId?: string
  label: string
  state: string
  runtimeState?: FlowStepState
  tool?: string
}

const executed = new Set([
  'succeeded',
  'warning',
  'failed',
  'running',
  'cancelled',
  'success',
  'incomplete',
  'ongoing',
])

const outputOnly = new Set([
  'geometry.mode',
  'geometry.snapshot',
  'geometry.clock_tree',
  'replay.enabled',
  'flow.skip_display_plots',
])

class ConfigRead {
  constructor(
    readonly key: string,
    readonly path: readonly string[] = [],
  ) {}

  overlaps(key: string, path: readonly string[]): boolean {
    const shared = Math.min(this.path.length, path.length)
    return (
      this.key === key && this.path.slice(0, shared).every((part, i) => part === path[i])
    )
  }
}

type ConfigTarget = [key: string, ...path: string[]]

const sizerReads: ConfigTarget[] = [
  ['db'],
  ['sizer'],
  ['sta', 'liberty'],
  ['routing', 'RT', '-bottom_routing_layer'],
  ['routing', 'RT', '-top_routing_layer'],
]

// Compatibility for catalogs predating firstAffected (ECC 4aca99e5).
const stepConfigReads = new Map<string, ConfigRead[]>()
const readsByTool: Record<string, Record<string, ConfigTarget[]>> = {
  ecc: {
    pre_floorplan: [['db'], ['floorplan']],
    post_floorplan: [['db'], ['floorplan'], ['macro_location']],
    placement: [['db']],
    cts: [['db'], ['cts']],
    legalization: [['db']],
    routing: [['db'], ['routing']],
    filler: [['db'], ['filler']],
    drc: [['db'], ['drc']],
    antenna_check: [['db']],
    rcx: [['db'], ['rcx']],
    sta: [['db'], ['rcx'], ['sta']],
    emir: [['db'], ['emir']],
  },
  placeopt: {
    placement: [['db'], ['placeopt'], ['sta']],
    cts: [['db'], ['cts'], ['sta', 'liberty']],
    routing: [['db'], ['routing'], ['sta', 'liberty']],
  },
  dreamplace: {
    macro_placement: [['dreamplace'], ['macro_location']],
    placement: [['dreamplace'], ['sta']],
    diff_opt: [['dreamplace'], ['sta']],
    diff_sizing: [['dreamplace'], ['sta']],
    legalization: [['dreamplace']],
  },
  sizer: {
    preplace: sizerReads,
    timing_optimization: [...sizerReads, ['dreamplace']],
  },
}
for (const [tool, steps] of Object.entries(readsByTool)) {
  for (const [step, reads] of Object.entries(steps)) {
    stepConfigReads.set(
      `${tool}:${eccFlowStepKey(step)}`,
      reads.map(([key, ...path]) => new ConfigRead(key, path)),
    )
  }
}

function configTargets(param: string): ConfigTarget[] {
  const [group, ...path] = param.split('.')
  switch (param) {
    case 'sta.max_paths':
      return []
    case 'route.bottom_layer':
      return [
        ['routing', 'RT', '-bottom_routing_layer'],
        ['db', 'LayerSettings', 'routing_layer_1st'],
        ['dreamplace', 'gpugr_bottom_routing_layer'],
      ]
    case 'route.top_layer':
      return [
        ['routing', 'RT', '-top_routing_layer'],
        ['dreamplace', 'gpugr_top_routing_layer'],
      ]
    case 'floorplan.core_util':
      return [['floorplan', 'die_builder', 'die_util', 'utilization']]
    case 'floorplan.aspect_ratio':
      return [['floorplan', 'die_builder', 'die_util', 'aspect_ratio']]
    case 'floorplan.core_margin':
      return ['left_micron', 'right_micron', 'top_micron', 'bottom_micron'].map(
        (field) => ['floorplan', 'die_builder', 'margin', field],
      )
    default:
      if (group && ['sta', 'rcx', 'floorplan'].includes(group)) return [[group, ...path]]
      return []
  }
}

export function sortEditedSteps(
  steps: readonly StepEnum[],
  stages: readonly FlowStage[],
): StepEnum[] {
  const order = (step: StepEnum) => {
    const index = stages.findIndex(({ path }) =>
      catalogAppliesToFlowStep(runtimeConfigurationStep(step), path),
    )
    return index < 0 ? stages.length : index
  }
  return [...steps].sort((a, b) => order(a) - order(b))
}

export interface DownstreamInvalidation {
  changes: readonly StagedParameterChange[]
  affectedSteps: FlowStage[]
  earliestStepId?: string | null
  earliestStepLabel?: string | null
  startsWithFirstStep: boolean
  impactUnknown: boolean
}

export function computeDownstreamInvalidation(
  changes: readonly StagedParameterChange[],
  flowStages: readonly FlowStage[],
  options?: { flowProjectionAvailable?: boolean },
): DownstreamInvalidation {
  const hasStep = (name: string) =>
    flowStages.some((stage) => sameFlowStepName(stage.stepId ?? stage.path, name))
  function firstReader(change: StagedParameterChange) {
    const { param, firstAffected, persistedStepId } = change
    // Respect explicit catalog readers, including an unknown boundary (null).
    // Retired readers from a stale catalog only apply to a matching legacy flow.
    if (
      firstAffected !== undefined &&
      (!firstAffected || hasStep(firstAffected) || !isHistoricalStep(firstAffected))
    ) {
      return firstAffected
    }
    if (param.startsWith('timing_opt.')) {
      if (hasStep('timing_optimization')) return 'timing_optimization'
      return hasStep('routing') ? 'routing' : 'cts'
    }
    if (param.startsWith('cts.')) return 'cts'
    if (isStepScopedParameter(param)) {
      return isHistoricalStep(persistedStepId) && hasStep(persistedStepId)
        ? persistedStepId
        : 'placement'
    }
    return firstAffected
  }
  const edits = changes
    .filter(({ param }) => !outputOnly.has(param))
    .map((change) => ({
      ...change,
      firstAffected: firstReader(change),
      targets: change.firstAffected === undefined ? configTargets(change.param) : [],
    }))
  const unknownReader = edits.some(
    ({ firstAffected }) =>
      firstAffected !== undefined &&
      (!firstAffected ||
        !flowStages.some((stage) =>
          sameFlowStepName(stage.stepId ?? stage.path, firstAffected),
        )),
  )
  if (unknownReader || (options?.flowProjectionAvailable === false && edits.length > 0)) {
    return {
      changes,
      affectedSteps: [],
      earliestStepId: null,
      earliestStepLabel: null,
      startsWithFirstStep: false,
      impactUnknown: true,
    }
  }
  const first = flowStages.findIndex((stage) => {
    const id = stage.stepId ?? stage.path
    const tool = stage.tool?.toLowerCase().replace(/^ecc[_-]/, '')
    const reads = stepConfigReads.get(`${tool}:${eccFlowStepKey(id)}`)
    return edits.some((change) => {
      if (change.firstAffected) return sameFlowStepName(id, change.firstAffected)
      return (
        change.applies === 'all' ||
        (change.applies
          ? catalogAppliesToFlowStep(change.applies, id)
          : sameFlowStepName(id, change.persistedStepId)) ||
        reads?.some((read) =>
          change.targets.some(([key, ...path]) => read.overlaps(key, path)),
        )
      )
    })
  })
  const earliest = flowStages[first]
  return {
    changes,
    affectedSteps: earliest
      ? flowStages
          .slice(first)
          .filter((stage) =>
            executed.has((stage.runtimeState ?? stage.state).toLowerCase()),
          )
      : [],
    earliestStepId: earliest?.stepId ?? earliest?.path,
    earliestStepLabel: earliest?.label,
    startsWithFirstStep: first === 0,
    impactUnknown: false,
  }
}

export function needsInvalidationConfirmation(impact: DownstreamInvalidation): boolean {
  return impact.affectedSteps.length > 0 || impact.impactUnknown
}
