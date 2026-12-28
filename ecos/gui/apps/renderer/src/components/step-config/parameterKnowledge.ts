import manifest from './knowledge/manifest.json'
import aspectRatio from './knowledge/floorplan.aspect_ratio.json'
import coreUtil from './knowledge/floorplan.core_util.json'
import cellPadding from './knowledge/place.cell_padding_x.json'
import densityWeight from './knowledge/place.density_weight.json'
import routability from './knowledge/place.routability_opt.json'
import targetDensity from './knowledge/place.target_density.json'
import targetOverflow from './knowledge/place.target_overflow.json'

export type KnowledgeValue = number | boolean

export interface ParameterKnowledgeCard {
  knobId: string
  stage: string
  toolName: string
  reviewStatus: 'source-audited'
  unit: string
  jsonPath: string[]
  writeMapping: { kind: string }
  domain: {
    minimum: number | null
    maximum: number | null
    exclusiveMinimum: boolean
    exclusiveMaximum: boolean
    referenceValues: KnowledgeValue[]
  }
  mechanism: string
  effectivenessConditions: string[]
  metricRelevance: { metricId: string; relation: string }[]
  interactions: { knobId: string; relation: string }[]
}

const sources = [
  aspectRatio,
  coreUtil,
  cellPadding,
  densityWeight,
  routability,
  targetDensity,
  targetOverflow,
]
const byId = new Map(sources.map((card) => [card.knob_id, card]))

export const parameterKnowledgeCatalog: ParameterKnowledgeCard[] = manifest.cards.map(
  ({ knob_id }) => {
    const card = byId.get(knob_id)
    if (!card || card.review.status !== 'source-audited') {
      throw new Error(`Missing source-audited parameter knowledge for ${knob_id}`)
    }
    const domain = card.requested_domain
    return {
      knobId: card.knob_id,
      stage: card.stage,
      toolName: card.tool.name === 'ECC-Floorplan' ? 'iFP' : card.tool.name,
      reviewStatus: card.review.status,
      unit: card.surface.unit,
      jsonPath: card.surface.json_path,
      writeMapping: card.write_mapping,
      domain: {
        minimum: domain.minimum,
        maximum: domain.maximum,
        exclusiveMinimum: domain.exclusive_minimum,
        exclusiveMaximum: domain.exclusive_maximum,
        referenceValues: domain.reference_values,
      },
      mechanism: card.runtime_semantics.mechanism,
      effectivenessConditions: card.effectiveness_conditions.map(
        ({ predicate }) => predicate,
      ),
      metricRelevance: card.runtime_semantics.metric_relevance.map(
        ({ metric_id, relation }) => ({
          metricId: metric_id,
          relation,
        }),
      ),
      interactions: card.runtime_semantics.interactions.map(({ knob_id, relation }) => ({
        knobId: knob_id,
        relation,
      })),
    }
  },
)

const aliases: Record<string, string> = {
  'floorplan.utilization': 'floorplan.core_util',
  'floorplan.die_builder.die_util.utilization': 'floorplan.core_util',
}

export function resolveParameterKnowledge(
  paramKey: string,
  knobToParamIndex?: Readonly<Record<string, string>>,
): ParameterKnowledgeCard | undefined {
  const key = paramKey.toLowerCase()
  // Old catalogs accepted cell padding in DBU. PlaceOpt accepts site counts directly.
  if (key === 'place.cell_padding_x') {
    const padding = parameterKnowledgeCatalog.find((card) => card.knobId === key)
    return padding && { ...padding, writeMapping: { kind: 'site_to_dbu' } }
  }
  return (
    parameterKnowledgeCatalog.find((card) => card.knobId === paramKey) ??
    parameterKnowledgeCatalog.find(
      (card) => knobToParamIndex?.[card.knobId] === paramKey,
    ) ??
    parameterKnowledgeCatalog.find((card) => {
      if (key === card.knobId || aliases[key] === card.knobId) return true
      const group = card.knobId.split('.')[0]
      const suffixes = [
        card.knobId.split('.').pop(),
        card.jsonPath[card.jsonPath.length - 1],
      ]
      return (
        key.startsWith(`${group}.`) &&
        suffixes.some((suffix) => key.endsWith(`.${suffix}`))
      )
    })
  )
}

export function convertKnowledgeReferenceValue(
  card: ParameterKnowledgeCard,
  rawValue: KnowledgeValue,
  siteWidthDbu?: number | null,
):
  | { applicable: true; value: KnowledgeValue; displayLabel: string }
  | { applicable: false; value: null; displayLabel: string } {
  if (card.writeMapping.kind === 'identity') {
    return { applicable: true, value: rawValue, displayLabel: String(rawValue) }
  }
  if (card.writeMapping.kind === 'site_to_dbu') {
    if (
      typeof siteWidthDbu === 'number' &&
      Number.isInteger(siteWidthDbu) &&
      siteWidthDbu > 0
    ) {
      const value = Math.round(Number(rawValue) * siteWidthDbu)
      if (Number.isFinite(value)) {
        return {
          applicable: true,
          value,
          displayLabel: `${rawValue} sites (${value} DBU)`,
        }
      }
    }
    return { applicable: false, value: null, displayLabel: `${rawValue} sites` }
  }
  return { applicable: false, value: null, displayLabel: String(rawValue) }
}
