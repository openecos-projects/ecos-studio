import { expect, it } from 'vitest'
import { resolveParameterKnowledge } from './parameterKnowledge'
import {
  enumChoices,
  initialValueForNullableType,
  isNullable,
  numericBounds,
  pairControlSpec,
  violatedNumericRange,
} from './stepConfigControlSpecs'

const meta = { param: 'demo', defaultValue: null, hasDefault: true }

it('accepts scalar choices without coercing them', () => {
  expect(enumChoices({ ...meta, choices: [null, true, '1', 1] })).toEqual([
    null,
    true,
    '1',
    1,
  ])
  expect(enumChoices({ ...meta, choices: [] })).toBeUndefined()
  expect(enumChoices({ ...meta, choices: [{ name: 'M2' }] })).toBeUndefined()
})

it('uses paired inputs for dimensional fields and explicitly typed pairs only', () => {
  expect(
    pairControlSpec('floorplan.core_margin', [0, 1], { ...meta, unit: 'um' }),
  ).toMatchObject({
    kind: 'pair',
    labels: ['stepConfigHorizontal', 'stepConfigVertical'],
    unit: 'um',
  })
  expect(
    pairControlSpec('demo', [1, 2], { ...meta, type: 'tuple[float, float]' })?.kind,
  ).toBe('pair')
  expect(pairControlSpec('demo', [1, 2], { ...meta, type: 'pair[int]' })?.kind).toBe(
    'pair',
  )
  expect(
    pairControlSpec('demo', [1, 2], { ...meta, type: 'list[float]' }),
  ).toBeUndefined()
  expect(pairControlSpec('floorplan.core_margin', [1, 2, 3, 4])).toMatchObject({
    malformed: true,
    repairedValue: [1, 2],
  })
  expect(
    pairControlSpec('floorplan.core_margin', ['2.7'], {
      ...meta,
      type: 'tuple[int, float]',
      defaultValue: [0, 1.5],
    }),
  ).toMatchObject({ malformed: true, repairedValue: [2, 1.5] })
})

it.each([
  ['int | null', 0],
  ['Optional[float]', 0],
  ['optional[bool]', false],
  ['list[str]', []],
  ['str', ''],
])('initializes nullable %s from its underlying type', (type, expected) => {
  expect(initialValueForNullableType({ ...meta, type })).toEqual(expected)
})

it('clones schema defaults and recognizes explicitly nullable types', () => {
  const value = [{ name: 'demo' }]
  const schema = { ...meta, defaultValue: value, type: 'optional[list[str]]' }
  const initialized = initialValueForNullableType(schema)
  expect(initialized).toEqual(value)
  expect(initialized).not.toBe(value)
  expect(isNullable(schema)).toBe(true)
  expect(isNullable({ ...meta, defaultValue: 1, type: 'int' })).toBe(false)
})

it('warns outside the schema range and honors exclusive knowledge endpoints', () => {
  const card = resolveParameterKnowledge('place.stop_overflow')
  const bounds = numericBounds(undefined, card)
  expect(bounds).toEqual({ min: 0, max: 1, exclusiveMin: true, exclusiveMax: true })
  expect(violatedNumericRange(0, bounds)).toBe('(0, 1)')
  expect(violatedNumericRange(1, bounds)).toBe('(0, 1)')
  expect(violatedNumericRange(0.1, bounds)).toBeUndefined()
  expect(
    violatedNumericRange([0.2, 4], numericBounds({ ...meta, range: [0.2, 0.8] }, card)),
  ).toBe('[0.2, 0.8]')
})
