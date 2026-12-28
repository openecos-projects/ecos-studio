import { describe, expect, it } from 'vitest'
import { resolveParameterKnowledge } from './parameterKnowledge'
import {
  filterStepParameters,
  formatParameterTitle,
  isEssentialParameter,
  isModifiedFromDefault,
  toStepParameterMeta,
} from './stepConfigMetadata'

describe('step parameter metadata', () => {
  it.each([
    ['place.target_density', 'Target Density'],
    ['floorplan.die_builder.die_util.utilization', 'Die Util · Utilization'],
    ['cts.max_fanout', 'Max Fanout'],
    ['FLOORPLAN.ASPECT_RATIO', 'Aspect Ratio'],
    ['sta.io_sdc_url_id', 'IO SDC URL ID'],
  ])('formats %s as %s', (key, title) => expect(formatParameterTitle(key)).toBe(title))

  it('compares object keys recursively, preserves array order, and distinguishes null defaults', () => {
    const meta = {
      param: 'demo.param',
      hasDefault: true,
      defaultValue: { a: 1, b: [2, 3] },
    }
    expect(isModifiedFromDefault({ b: [2, 3], a: 1 }, meta)).toBe(false)
    expect(isModifiedFromDefault({ b: [3, 2], a: 1 }, meta)).toBe(true)
    expect(isModifiedFromDefault(null, { ...meta, defaultValue: null })).toBe(false)
    expect(isModifiedFromDefault(0, { ...meta, defaultValue: null })).toBe(true)
    expect(isModifiedFromDefault(0, { ...meta, hasDefault: false })).toBe(false)
  })

  it('includes curated, known, and modified parameters in essential mode', () => {
    expect(isEssentialParameter('route.RT.-thread_number')).toBe(true)
    expect(isEssentialParameter('demo.param', undefined, true)).toBe(true)
    expect(isEssentialParameter('demo.param')).toBe(false)
    const keys = ['route.top_layer', 'place.target_density', 'demo.param', 'demo.hidden']
    const options = {
      metadata: {
        'demo.param': { param: 'demo.param', defaultValue: 2, hasDefault: true },
      },
      descriptions: { 'demo.hidden': 'Legacy tuning switch' },
      values: { 'demo.param': 3 },
      knowledge: resolveParameterKnowledge,
    }
    expect(filterStepParameters(keys)).toEqual(keys)
    expect(filterStepParameters(keys, { ...options, mode: 'essential' })).toEqual(
      keys.slice(0, 3),
    )
    expect(filterStepParameters(keys, { ...options, mode: 'modified' })).toEqual([
      'demo.param',
    ])
    expect(filterStepParameters(keys, { ...options, query: ' TOP layer ' })).toEqual([
      'route.top_layer',
    ])
    expect(filterStepParameters(keys, { ...options, query: 'legacy switch' })).toEqual([
      'demo.hidden',
    ])
    expect(
      filterStepParameters(keys, { ...options, query: 'spread movable cells' }),
    ).toEqual(['place.target_density'])
    expect(filterStepParameters(keys, { ...options, query: 'demo.param' })).toEqual([
      'demo.param',
    ])
  })

  it('retains a declared null default and full schema metadata', () => {
    const metadata = toStepParameterMeta({
      param: 'route.top_layer',
      type: 'optional[str]',
      description: 'Top layer',
      default: null,
      value: null,
      source: 'config',
      applies: 'route',
      unit: 'layer',
      range: [1, 10],
      choices: ['M2', 'M4'],
    })
    expect(metadata).toEqual({
      param: 'route.top_layer',
      type: 'optional[str]',
      description: 'Top layer',
      defaultValue: null,
      hasDefault: true,
      committedValue: null,
      source: 'config',
      applies: 'route',
      unit: 'layer',
      range: [1, 10],
      choices: ['M2', 'M4'],
    })
  })
})
