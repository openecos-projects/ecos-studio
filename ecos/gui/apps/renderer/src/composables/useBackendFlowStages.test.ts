import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { DesignRuntimeEvent, EccBackgroundOperation } from '@ecos-studio/shared'

const state = vi.hoisted(() => ({
  currentProject: null as Ref<{ path: string } | null> | null,
  backendRuntimeEvents: null as Ref<DesignRuntimeEvent[]> | null,
  backendNonLogEventVersion: null as Ref<number> | null,
  operation: null as EccBackgroundOperation | null,
  session: {
    clear: vi.fn(),
    load: vi.fn(),
    projection: {
      data: {
        revision: {
          status: 'ready' as const,
          issues: [],
          data: {
            workspaceId: 'engineering-workspace',
            workspaceRevision: 1,
          },
        },
        flow: {
          status: 'ready' as 'ready' | 'partial' | 'unavailable',
          issues: [],
          data: {
            steps: [
              {
                name: 'Synthesis',
                order: 0,
                state: 'not-started' as const,
                stepId: 'synthesis',
              },
              {
                name: 'Floorplan',
                order: 1,
                state: 'not-started' as const,
                stepId: 'Floorplan',
              },
              {
                name: 'fixFanout',
                order: 2,
                state: 'not-started' as const,
                stepId: 'fixFanout',
              },
              {
                name: 'place',
                order: 3,
                state: 'not-started' as const,
                stepId: 'placement',
              },
            ],
          },
        },
      },
      status: 'ready' as 'idle' | 'loading' | 'refreshing' | 'ready' | 'stale' | 'error',
    },
    refresh: vi.fn(),
  },
}))

vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => state.session,
}))

vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({
    operationForWorkspace: () => state.operation ?? undefined,
  }),
}))

vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: state.currentProject,
    backendRuntimeEvents: state.backendRuntimeEvents,
    backendNonLogEventVersion: state.backendNonLogEventVersion,
  }),
}))

import { useBackendFlowStages } from './useBackendFlowStages'
import { clearBackendOptimisticRun } from './backendFlowOptimisticRun'

function runtimeEvent(
  sourceType: string,
  payload: Record<string, unknown> = {},
): DesignRuntimeEvent {
  return {
    designTool: 'backend',
    event: {
      eventId: `event-${sourceType}`,
      kind: 'flow',
      operationId: 'operation-1',
      origin: 'gui',
      payload: { sourceType, ...payload },
      sequence: 1,
      timestamp: 1,
      type: 'execution.progress',
      workspaceId: 'engineering-workspace',
    },
    type: 'runtime.protocol',
  }
}

describe('useBackendFlowStages runtime projection', () => {
  beforeEach(() => {
    state.currentProject = ref({ path: '/project/ws-a' })
    state.backendRuntimeEvents = ref([])
    state.backendNonLogEventVersion = ref(0)
    state.operation = null
    state.session.projection.status = 'ready'
    state.session.projection.data.flow.status = 'ready'
    clearBackendOptimisticRun()
  })

  it.each(['idle', 'loading', 'refreshing', 'error', 'stale'] as const)(
    'reports flow state as unavailable while the overview is %s',
    (status) => {
      state.session.projection.status = status
      expect(useBackendFlowStages().flowProjectionAvailable.value).toBe(false)
    },
  )

  it.each([
    ['ready', true],
    ['partial', true],
    ['unavailable', false],
  ] as const)('reports availability for a %s flow section', (status, available) => {
    state.session.projection.data.flow.status = status
    expect(useBackendFlowStages().flowProjectionAvailable.value).toBe(available)
  })

  it('does not rebuild the DAG on log pushes, but consumes the next non-log event', () => {
    const flow = useBackendFlowStages()
    const before = flow.projectedSteps.value
    state.backendRuntimeEvents!.value.push(runtimeEvent('step.log'))
    expect(flow.projectedSteps.value).toBe(before)
    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { step: 'Synthesis' }),
    )
    state.backendNonLogEventVersion!.value++
    expect(flow.projectedSteps.value).not.toBe(before)
  })

  it('lets a real step-start event replace the optimistic first step', () => {
    const flow = useBackendFlowStages()
    expect(flow.dynamicFlowStages.value.map((step) => step.label)).not.toContain(
      'fixFanout',
    )
    expect(
      flow.dynamicFlowStages.value.find(({ path }) => path === 'place'),
    ).toMatchObject({
      path: 'place',
      stepId: 'placement',
    })
    flow.setFirstRunStepOngoing()
    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Synthesis' })])

    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'Ongoing', step: 'place' }),
    )
    state.backendNonLogEventVersion!.value++

    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Place' })])
  })

  it('clears a rejected optimistic start without clearing a newer start', () => {
    const flow = useBackendFlowStages()
    const clearStep = flow.setRunStepOngoingByPath('place')
    expect(flow.hasOngoingRunStage.value).toBe(true)
    clearStep()
    expect(flow.hasOngoingRunStage.value).toBe(false)
    const clearPrevious = flow.setFirstRunStepOngoing()
    const clearCurrent = flow.setRunStepOngoingByPath('place')
    clearPrevious()
    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Place' })])
    clearCurrent()
    expect(flow.hasOngoingRunStage.value).toBe(false)
  })

  it('does not restore optimistic running state after the operation fails', () => {
    const flow = useBackendFlowStages()
    flow.setFirstRunStepOngoing()
    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'running', step: 'Synthesis' }),
      runtimeEvent('operation.failed', { step: 'Synthesis' }),
    )

    expect(flow.dynamicFlowStages.value[0]).toMatchObject({
      label: 'Synthesis',
      state: 'Incomplete',
    })
    expect(flow.hasOngoingRunStage.value).toBe(false)
  })

  it('does not resurrect a running step after the runtime event connection resets', () => {
    const flow = useBackendFlowStages()
    flow.setFirstRunStepOngoing()
    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'running', step: 'Synthesis' }),
      runtimeEvent('operation.failed', { step: 'Synthesis' }),
    )
    expect(flow.hasOngoingRunStage.value).toBe(false)

    // An in-place workspace update reconnects runtime events: the event
    // buffer is dropped and disconnectRuntimeEvents clears the optimistic
    // run request whose cursor pointed into it.
    state.backendRuntimeEvents!.value = []
    clearBackendOptimisticRun()

    expect(flow.hasOngoingRunStage.value).toBe(false)
    expect(flow.dynamicFlowStages.value[0]).toMatchObject({
      label: 'Synthesis',
      state: 'Unstart',
    })
  })

  it('uses the global Operation projection when route-local events are absent', () => {
    state.session.projection.data.flow.status = 'unavailable'
    state.operation = {
      cancelRequested: false,
      createdAt: 1,
      currentStep: 'place',
      currentTool: 'openroad',
      error: null,
      flow: {
        steps: [
          {
            name: 'Synthesis',
            peakMemory: 68.3,
            runtime: '0:0:19',
            state: 'Success',
            tool: 'yosys',
          },
          {
            name: 'place',
            peakMemory: 0,
            runtime: '',
            state: 'Ongoing',
            tool: 'openroad',
          },
        ],
      },
      kind: 'flow',
      operationId: 'operation-background',
      origin: 'gui',
      rerun: false,
      result: null,
      state: 'running',
      step: 'place',
      updatedAt: 2,
      workspaceDirectory: '/project/ws-a',
      workspaceHandle: 'handle-a',
      workspaceId: 'engineering-workspace',
      workspaceRevision: 1,
    }

    const flow = useBackendFlowStages()

    expect(flow.flowProjectionAvailable.value).toBe(true)
    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Place', tool: 'openroad' })])
    expect(flow.dynamicFlowStages.value[0]).toMatchObject({
      label: 'Synthesis',
      'peak memory (mb)': 68.3,
      runtime: '00:00:19',
      state: 'Success',
    })
  })

  it('keeps the three ECC Floorplan stages as separate sidebar entries', () => {
    state.session.projection.data.flow.data.steps = [
      {
        name: 'preFloorplan',
        order: 2,
        state: 'not-started',
        stepId: 'preFloorplan',
      },
      {
        name: 'macroPlacement',
        order: 3,
        state: 'not-started',
        stepId: 'macroPlacement',
      },
      {
        name: 'postFloorplan',
        order: 4,
        state: 'not-started',
        stepId: 'postFloorplan',
      },
    ]

    const flow = useBackendFlowStages()

    expect(
      flow.dynamicFlowStages.value.map((stage) => [stage.path, stage.label]),
    ).toEqual([
      ['preFloorplan', 'Pre Floorplan'],
      ['macroPlacement', 'Macro Placement'],
      ['postFloorplan', 'Post Floorplan'],
    ])
  })
})

it('keeps the cancelled state when ECC records an incomplete step with a cancellation summary', () => {
  state.currentProject = ref({ path: '/project/ws-a' })
  state.backendRuntimeEvents = ref([])
  const stages = state.session.projection.data.flow.data.steps
  const previous = stages[0]
  stages[0] = {
    ...previous,
    state: 'failed',
    failure: { summary: 'Run cancelled by operator' },
  } as unknown as typeof previous
  try {
    expect(useBackendFlowStages().dynamicFlowStages.value[0]).toMatchObject({
      state: 'Cancelled',
      runtimeState: 'cancelled',
    })
  } finally {
    stages[0] = previous
  }
})
