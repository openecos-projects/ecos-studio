import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ECC_CATALOG_END_STEP,
  ECC_DEFAULT_STEP_TOOLS,
  ECC_FLOW_STEPS,
  ECC_PERSISTED_STEP_NAMES,
  flowStepNameMatches,
  persistedStepName,
} from './eccFlowSteps'

const GOLDEN_PATH = fileURLToPath(
  new URL('./fixtures/persisted_step_names.json', import.meta.url),
)
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, string>

it('keeps the 22-step executable catalog ending at Harden with ECC macro placement', () => {
  expect(ECC_FLOW_STEPS).toHaveLength(22)
  expect(ECC_CATALOG_END_STEP).toBe('Harden')
  expect(ECC_DEFAULT_STEP_TOOLS.macroPlacement).toBe('ecc')
  expect(Object.keys(ECC_DEFAULT_STEP_TOOLS).sort()).toEqual([...ECC_FLOW_STEPS].sort())
})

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

describe('flowStepNameMatches', () => {
  it('matches a flow record name to its stage under either spelling', () => {
    expect(flowStepNameMatches('place', 'place')).toBe(true)
    expect(flowStepNameMatches('placement', 'place')).toBe(true)
    expect(flowStepNameMatches('harden', 'Harden')).toBe(true)
    expect(flowStepNameMatches('Harden', 'Harden')).toBe(true)
    expect(flowStepNameMatches('post_route_lec', 'postRouteLec')).toBe(true)
    expect(flowStepNameMatches('timing_optimization', 'Timing optimization')).toBe(true)
    expect(flowStepNameMatches('routing', 'route')).toBe(true)
  })

  it('does not conflate neighboring stages or non-strings', () => {
    expect(flowStepNameMatches('preplace', 'place')).toBe(false)
    expect(flowStepNameMatches('place', 'preplace')).toBe(false)
    expect(flowStepNameMatches('placement', 'route')).toBe(false)
    expect(flowStepNameMatches(undefined, 'place')).toBe(false)
    expect(flowStepNameMatches(7, 'place')).toBe(false)
  })
})
