/** Read-only names from historical ECC ledgers. Never add these to a run plan. */
export const ECC_LEGACY_RETIRED_FLOW_STEPS = [
  'preplace',
  'diff_opt',
  'diff_sizing',
  'legalization',
  'Timing optimization',
] as const

export const ECC_LEGACY_RETIRED_PERSISTED_STEPS = [
  'preplace',
  'diff_opt',
  'diff_sizing',
  'legalization',
  'timing_optimization',
] as const

const retired = new Set<string>(ECC_LEGACY_RETIRED_PERSISTED_STEPS)

export function isRetiredEccFlowStep(step: string): boolean {
  return retired.has(
    step
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_'),
  )
}
