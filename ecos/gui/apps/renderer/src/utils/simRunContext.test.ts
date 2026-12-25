import { describe, expect, it } from 'vitest'

import {
  normalizeSimCaseNameForComparison,
  SIM_SUITE_IDS,
  simContextsEqual,
  restoreSimSelection,
} from './simRunContext'

describe('simRunContext', () => {
  it('exposes only the supported simulation suites', () => {
    expect(SIM_SUITE_IDS).toEqual(['cpu_tests', 'coremark'])
  })

  it('treats CPU test source names and generated SoC case names as the same selection', () => {
    expect(
      simContextsEqual(
        { suite: 'cpu_tests', mode: 'selected', cases: ['add'] },
        { suite: 'cpu_tests', mode: 'selected', cases: ['add.soc'] },
      ),
    ).toBe(true)
  })

  it('normalizes generated SoC image names without hiding real case differences', () => {
    expect(normalizeSimCaseNameForComparison('cases/add.soc.bin')).toBe('add')
    expect(normalizeSimCaseNameForComparison('quick-sort.soc')).toBe('quick-sort')
    expect(
      simContextsEqual(
        { suite: 'cpu_tests', mode: 'selected', cases: ['add'] },
        { suite: 'cpu_tests', mode: 'selected', cases: ['sub.soc'] },
      ),
    ).toBe(false)
  })

  it('still requires the same suite and mode', () => {
    expect(
      simContextsEqual(
        { suite: 'cpu_tests', mode: 'selected', cases: ['add'] },
        { suite: 'coremark', mode: 'selected', cases: ['add.soc'] },
      ),
    ).toBe(false)
    expect(
      simContextsEqual(
        { suite: 'cpu_tests', mode: 'all', cases: [] },
        { suite: 'cpu_tests', mode: 'selected', cases: ['add.soc'] },
      ),
    ).toBe(false)
  })
})

it('restores CoreMark without converting it to a CPU test', () => {
  const coremark = {
    suite: 'coremark',
    mode: 'selected',
    cases: ['coremark.soc'],
  } as const
  expect(
    restoreSimSelection({ ...coremark, cases: [...coremark.cases] }, ['add'], ['add']),
  ).toEqual(coremark)
})

it('restores an entire saved selection or falls back without running an unintended subset', () => {
  const saved = {
    suite: 'cpu_tests' as const,
    mode: 'selected' as const,
    cases: ['cases/sub.soc.bin', 'mul.soc'],
  }
  expect(restoreSimSelection(saved, ['add', 'mul', 'sub'], ['add']).cases).toEqual([
    'sub',
    'mul',
  ])
  expect(restoreSimSelection(saved, ['add', 'sub'], ['add']).cases).toEqual(['add'])
})
