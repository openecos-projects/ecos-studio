import { useI18n, type MessageKey } from '@/i18n'
import type { ParameterKnowledgeCard } from './parameterKnowledge'

const translations = {
  'floorplan.aspect_ratio': [
    'stepConfigAspectRatioMechanism',
    'stepConfigAspectRatioCondition',
  ],
  'floorplan.core_util': ['stepConfigCoreUtilMechanism', 'stepConfigCoreUtilCondition'],
  'place.cell_padding_x': [
    'stepConfigCellPaddingMechanism',
    'stepConfigCellPaddingCondition',
  ],
  'place.density_weight': [
    'stepConfigDensityWeightMechanism',
    'stepConfigDensityWeightCondition',
  ],
  'place.routability_opt': [
    'stepConfigRoutabilityMechanism',
    'stepConfigRoutabilityCondition',
  ],
  'place.target_density': [
    'stepConfigTargetDensityMechanism',
    'stepConfigTargetDensityCondition',
  ],
  'place.target_overflow': [
    'stepConfigTargetOverflowMechanism',
    'stepConfigTargetOverflowCondition',
  ],
} satisfies Record<string, [MessageKey, MessageKey]>

const unitKeys: Record<string, MessageKey> = {
  ratio: 'stepConfigUnitRatio',
  site: 'stepConfigUnitSite',
  boolean: 'stepConfigUnitBoolean',
  objective_weight: 'stepConfigUnitWeight',
}

export function useParameterKnowledgeCopy() {
  const { t } = useI18n()
  function copy(card: ParameterKnowledgeCard) {
    const keys = translations[card.knobId as keyof typeof translations]
    const condition = keys && t(keys[1])
    return {
      mechanism: (keys && t(keys[0])) || card.mechanism,
      conditions: condition ? [condition] : card.effectivenessConditions,
      unit: unitKeys[card.unit] ? t(unitKeys[card.unit]) : card.unit,
    }
  }
  return copy
}
