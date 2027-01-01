import {
  ECC_FLOW_STEPS,
  eccFlowStepKey,
  workspaceParameterCatalogEntries,
} from '@ecos-studio/shared'

export function supportsGeometryMode(discovery: unknown): boolean {
  return workspaceParameterCatalogEntries(discovery).some(
    ({ id }) => id === 'geometry.mode',
  )
}

const clockTreeSteps = new Set(['postfloorplan', 'cts', 'filler'])

export function isClockTreeStage(step: string): boolean {
  return clockTreeSteps.has(eccFlowStepKey(step))
}

export function includesClockTreeStage(
  steps: string[],
  start?: string,
  end?: string,
): boolean {
  if (steps.length) return steps.some(isClockTreeStage)
  // Range-only requests can span a clock-tree stage without naming it at either end.
  const index = (name: string) =>
    ECC_FLOW_STEPS.findIndex((step) => eccFlowStepKey(step) === eccFlowStepKey(name))
  const first = start ? index(start) : 0
  const last = end ? index(end) : ECC_FLOW_STEPS.length - 1
  return first >= 0 && ECC_FLOW_STEPS.slice(first, last + 1).some(isClockTreeStage)
}
