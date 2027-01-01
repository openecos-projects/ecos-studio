import { describe, expect, it } from 'vitest'
import { buildWorkspaceKnobIndex } from '@ecos-studio/shared'
import manifest from './knowledge/manifest.json'
import {
  convertKnowledgeReferenceValue,
  parameterKnowledgeCatalog,
  resolveParameterKnowledge,
} from './parameterKnowledge'

describe('parameter knowledge catalog', () => {
  const specKeys: Record<string, string> = {
    'floorplan.aspect_ratio': 'floorplan.die_builder.die_util.aspect_ratio',
    'floorplan.core_util': 'floorplan.die_builder.die_util.utilization',
    'place.cell_padding_x': 'place.cell_padding_sites',
    'place.density_weight': 'place.density_weight',
    'place.routability_opt': 'place.routability_opt_flag',
    'place.target_density': 'place.target_density',
    'place.target_overflow': 'place.stop_overflow',
  }

  it('loads exactly the source-audited manifest entries', () => {
    expect(parameterKnowledgeCatalog.map(({ knobId }) => knobId)).toEqual(
      manifest.cards.map(({ knob_id }) => knob_id),
    )
  })

  it.each(manifest.cards)(
    'resolves $knob_id by direct id and real ECC spec key',
    ({ knob_id }) => {
      const key = specKeys[knob_id]!
      expect(key).toBeTruthy()
      const card = resolveParameterKnowledge(knob_id)
      expect(card).toMatchObject({ knobId: knob_id, reviewStatus: 'source-audited' })
      expect(card?.mechanism.length).toBeGreaterThan(0)
      expect(card?.effectivenessConditions.length).toBeGreaterThan(0)
      expect(card?.domain.referenceValues.length).toBeGreaterThan(0)
      expect(resolveParameterKnowledge(key)?.knobId).toBe(card?.knobId)
      expect(
        resolveParameterKnowledge(key, buildWorkspaceKnobIndex([{ id: key, knob_id }]))
          ?.knobId,
      ).toBe(card?.knobId)
    },
  )

  it('uses the catalog mapping ahead of suffix fallback and scopes fallback by group', () => {
    const index = buildWorkspaceKnobIndex([
      { id: 'place.custom_stop', knob_id: 'place.target_overflow' },
    ])
    expect(resolveParameterKnowledge('place.custom_stop', index)?.knobId).toBe(
      'place.target_overflow',
    )
    expect(resolveParameterKnowledge('route.target_density')).toBeUndefined()
  })
})

it('converts site references and fails closed for unavailable or unknown mappings', () => {
  const card = resolveParameterKnowledge('place.cell_padding_x')!
  expect(card.writeMapping.kind).toBe('site_to_dbu')
  expect(convertKnowledgeReferenceValue(card, 4, 190)).toEqual({
    applicable: true,
    value: 760,
    displayLabel: '4 sites (760 DBU)',
  })
  for (const width of [null, undefined, 0, -3, 190.5, Infinity, NaN]) {
    expect(convertKnowledgeReferenceValue(card, 4, width)).toEqual({
      applicable: false,
      value: null,
      displayLabel: '4 sites',
    })
  }
  expect(
    convertKnowledgeReferenceValue({ ...card, writeMapping: { kind: 'future' } }, 4, 190),
  ).toEqual({ applicable: false, value: null, displayLabel: '4' })
})
