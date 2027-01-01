import { eccFlowStepKey } from '@ecos-studio/shared'
import { getStepMetadata } from '@/api/type'
import { stepAliases } from './stepAliases'
import { ui } from './messages'
import { EDA_FLOW_STEPS, LEGACY_EDA_FLOW_STEPS, edaGlossary } from './shared'

// Resolve legacy display and persisted names without grouping floorplan substages.
const names = new Map<string, string>(
  [...EDA_FLOW_STEPS, ...LEGACY_EDA_FLOW_STEPS, edaGlossary.Floorplan].map((name) => [
    eccFlowStepKey(name),
    name,
  ]),
)
for (const [alias, name] of Object.entries(stepAliases)) {
  names.set(eccFlowStepKey(alias), name)
}

export function stepTitleFor(id: string | null | undefined) {
  if (!id) return ''
  const name = names.get(eccFlowStepKey(id))
  if (name) return name
  const step = getStepMetadata(id)
  return step ? ui(step.label) : id
}
