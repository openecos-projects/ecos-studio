const stepAliases = new Map([
  ['synth', 'synthesis'],
  ['floor', 'floorplan'],
  ['place', 'placement'],
  ['route', 'routing'],
  ['timingopt', 'timing_optimization'],
  ['timingoptimization', 'timing_optimization'],
  ['diffsizing', 'diff_sizing'],
  ['diffopt', 'diff_opt'],
  ['sizer', 'timing_optimization'],
  ['timing_opt', 'timing_optimization'],
  ['legal', 'legalization'],
  ['antenna', 'antenna_check'],
  ['postlec', 'post_route_lec'],
  ['macro', 'macro_placement'],
  ['macroplace', 'macro_placement'],
])

export function normalizeAutopilotStepToken(step?: string | null): string {
  const token = (step ?? '')
    .trim()
    .replace(/^\d+[_ -]+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(
      /_(ecc|yosys|placeopt|dreamplace|sizer|kepler_formal|opensta|magic|netgen|klayout|yosys_lec)$/,
      '',
    )
  return stepAliases.get(token) ?? token
}

/**
 * Translate historical selectors for a new PlaceOpt plan, including LEC anchors.
 * Validate the result against the runtime catalog before execution. For evidence
 * and existing ledgers, use normalizeAutopilotStepToken instead.
 */
export function activePlanStep(step: string): string {
  const token = normalizeAutopilotStepToken(step)
  const anchor = /^lec@([^@]+)$/.exec(token)
  if (anchor) return 'lec@' + activePlanStep(anchor[1])
  switch (token) {
    case 'preplace':
    case 'diff_opt':
    case 'diff_sizing':
    case 'dreamplace':
      return 'placement'
    case 'legalization':
      return 'cts'
    case 'timing_optimization':
      return 'routing'
    case 'floorplan':
      return 'pre_floorplan'
    default:
      return token
  }
}

export const retiredAdvice =
  /timing[_ -]?opt(?:imization)?(?:[.: ]|$)|sizer|dreamplace|diff[_ -]?(?:sizing|opt)|preplace|legalization/i
