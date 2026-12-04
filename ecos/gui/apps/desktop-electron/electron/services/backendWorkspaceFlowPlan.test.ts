import { describe, expect, it } from 'vitest'
import type { FlowStepSummary } from '@ecos-studio/shared'
import type { PersistedFlowTopology } from './eccCli/persistedState'
import { matchWorkspaceFlowTopology } from './backendWorkspaceFlowPlan'

const steps = ['filler', 'rcx', 'drc', 'sta', 'power_analysis'].map(
  (stepId, order): FlowStepSummary => ({
    stepId,
    order,
    name: stepId,
    toolId: 'ecc',
    state: 'not-started',
  }),
)

const topology: PersistedFlowTopology = {
  schemaVersion: 1,
  steps: {
    filler: { stage: 1, designSource: null, needs: { routed: null } },
    rcx: { stage: 2, designSource: 'filler', needs: { filled: 'filler' } },
    drc: { stage: 2, designSource: 'filler', needs: { filled: 'filler' } },
    sta: {
      stage: 3,
      designSource: 'filler',
      needs: { filled: 'filler', parasitics: 'rcx' },
    },
    power_analysis: {
      stage: 3,
      designSource: 'filler',
      needs: { filled: 'filler', parasitics: 'rcx' },
    },
  },
}

describe('matchWorkspaceFlowTopology', () => {
  it('returns stages, design sources, and input producers for a matching ledger', () => {
    expect(matchWorkspaceFlowTopology(topology, steps)).toEqual([
      { stage: 1, designSource: null, inputProducers: { routed: null } },
      { stage: 2, designSource: 'filler', inputProducers: { filled: 'filler' } },
      { stage: 2, designSource: 'filler', inputProducers: { filled: 'filler' } },
      {
        stage: 3,
        designSource: 'filler',
        inputProducers: { filled: 'filler', parasitics: 'rcx' },
      },
      {
        stage: 3,
        designSource: 'filler',
        inputProducers: { filled: 'filler', parasitics: 'rcx' },
      },
    ])
  })

  it('validates explicit design inputs on a trimmed derived workspace', () => {
    const ledger = steps
      .slice(1, 4)
      .map((step) => (step.stepId === 'sta' ? { ...step, inputStep: 'drc' } : step))
    const trimmed: PersistedFlowTopology = {
      schemaVersion: 1,
      steps: {
        rcx: { stage: 1, designSource: null, needs: { filled: null } },
        drc: { stage: 1, designSource: null, needs: { filled: null } },
        sta: { stage: 2, designSource: 'drc', needs: { parasitics: 'rcx' } },
      },
    }

    expect(matchWorkspaceFlowTopology(trimmed, ledger)).toEqual([
      { stage: 1, designSource: null, inputProducers: { filled: null } },
      { stage: 1, designSource: null, inputProducers: { filled: null } },
      { stage: 2, designSource: 'drc', inputProducers: { parasitics: 'rcx' } },
    ])

    const mismatchedInput: PersistedFlowTopology = {
      ...trimmed,
      steps: {
        ...trimmed.steps,
        sta: { stage: 2, designSource: 'rcx', needs: { parasitics: 'rcx' } },
      },
    }
    expect(matchWorkspaceFlowTopology(mismatchedInput, ledger)).toBeUndefined()
  })

  it('rejects mismatched steps, stage gaps, and same-stage references', () => {
    expect(matchWorkspaceFlowTopology(topology, steps.slice(1))).toBeUndefined()
    expect(matchWorkspaceFlowTopology(undefined, steps)).toBeUndefined()

    const sameStageRef: PersistedFlowTopology = {
      schemaVersion: 1,
      steps: {
        ...topology.steps,
        drc: { stage: 2, designSource: 'rcx', needs: { filled: 'filler' } },
      },
    }
    expect(matchWorkspaceFlowTopology(sameStageRef, steps)).toBeUndefined()

    const stageGap: PersistedFlowTopology = {
      schemaVersion: 1,
      steps: {
        ...topology.steps,
        sta: { stage: 4, designSource: 'filler', needs: { parasitics: 'rcx' } },
        power_analysis: {
          stage: 4,
          designSource: 'filler',
          needs: { parasitics: 'rcx' },
        },
      },
    }
    expect(matchWorkspaceFlowTopology(stageGap, steps)).toBeUndefined()
  })
})
