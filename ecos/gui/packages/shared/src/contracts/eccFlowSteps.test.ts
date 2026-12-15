import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ECC_DISABLED_RERUN_TARGETS,
  ECC_FLOW_STEPS,
  ECC_PERSISTED_STEP_NAMES,
  flowStepNameMatches,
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

describe('flowStepNameMatches', () => {
  // Mirrors Python's `matches_flow_step_name`
  // (ecos/agent/src/ecos_agent/ecc_contracts.py): a flow record names its
  // stage in the spelling of the ledger's era, the agent API speaks the
  // RPC-era stage id.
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

describe('ECC_DISABLED_RERUN_TARGETS', () => {
  it('mirrors the disabled CANDIDATE_TARGET_BACKENDS entries', () => {
    // Keys are catalog stages; the reason strings are the `disabled_reason`
    // values of CANDIDATE_TARGET_BACKENDS in ecc/agent/data/candidate_registry.py.
    expect(ECC_DISABLED_RERUN_TARGETS).toEqual({
      filler: 'ECC filler backend is not implemented in the current runtime',
    })
    for (const stage of Object.keys(ECC_DISABLED_RERUN_TARGETS)) {
      expect(ECC_FLOW_STEPS).toContain(stage)
    }
  })
})
