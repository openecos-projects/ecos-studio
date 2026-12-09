import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ECC_FLOW_STEPS,
  ECC_PERSISTED_STEP_NAMES,
  persistedStepName,
} from './eccFlowSteps'

// The golden contract generated from the Python owner
// (ecos/agent/src/ecos_agent/ecc_contracts.py); the Python suite pins the same
// file in tests/optimization/test_ecc_contract_names.py.
const GOLDEN_PATH = fileURLToPath(
  new URL(
    '../../../../../agent/tests/optimization/fixtures/persisted_step_names.json',
    import.meta.url,
  ),
)
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, string>

describe('ECC_PERSISTED_STEP_NAMES', () => {
  it('matches the shared golden contract', () => {
    expect(ECC_PERSISTED_STEP_NAMES).toEqual(golden)
  })

  it('covers every catalog stage plus the Floorplan pseudo-target in order', () => {
    expect(Object.keys(ECC_PERSISTED_STEP_NAMES)).toEqual([
      ...ECC_FLOW_STEPS,
      'Floorplan',
    ])
  })
})

describe('persistedStepName', () => {
  it('translates stage ids to ECC persisted names (Python parity)', () => {
    expect(persistedStepName('Harden')).toBe('harden')
    expect(persistedStepName('Floorplan')).toBe('floorplan')
    expect(persistedStepName('place')).toBe('placement')
    expect(persistedStepName('route')).toBe('routing')
    expect(persistedStepName('Timing optimization')).toBe('timing_optimization')
  })

  it('passes already-persisted and inserted step names through', () => {
    expect(persistedStepName('harden')).toBe('harden')
    expect(persistedStepName('placement')).toBe('placement')
    expect(persistedStepName('lec@cts')).toBe('lec@cts')
  })

  it('preserves unknown step names', () => {
    expect(persistedStepName('custom_future_step')).toBe('custom_future_step')
  })

  it('is idempotent for every known spelling', () => {
    const spellings = [
      ...ECC_FLOW_STEPS,
      ...Object.keys(ECC_PERSISTED_STEP_NAMES),
      ...Object.values(ECC_PERSISTED_STEP_NAMES),
    ]
    for (const spelling of spellings) {
      const once = persistedStepName(spelling)
      expect(persistedStepName(once)).toBe(once)
    }
  })
})
