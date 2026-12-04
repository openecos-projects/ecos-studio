import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref, type Ref } from 'vue'
import type { DesignRuntimeEvent, EccBackgroundOperation } from '@ecos-studio/shared'

const state = vi.hoisted(() => ({
  currentProject: null as Ref<{ path: string } | null> | null,
  backendRuntimeEvents: null as Ref<DesignRuntimeEvent[]> | null,
  operation: null as EccBackgroundOperation | null,
  session: null as any,
}))

function createSession() {
  return reactive({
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
          status: 'ready' as const,
          issues: [],
          data: {
            steps: [
              {
                name: 'synthesis',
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
                name: 'placement',
                order: 3,
                state: 'not-started' as const,
                stepId: 'placement',
              },
            ],
            activeRun: undefined,
            topologyStatus: undefined,
            topologyMessage: undefined,
          },
        },
      },
      status: 'ready' as const,
    },
    refresh: vi.fn(),
  })
}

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
  }),
}))

import { useBackendFlowStages } from './useBackendFlowStages'
import {
  backendOptimisticRunValue,
  clearBackendOptimisticRun,
} from './backendFlowOptimisticRun'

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
    state.operation = null
    state.session = createSession()
    clearBackendOptimisticRun()
  })

  it('lets a real step-start event replace the optimistic first step', () => {
    const flow = useBackendFlowStages()
    expect(flow.dynamicFlowStages.value.map((step) => step.label)).not.toContain(
      'fixFanout',
    )
    flow.setFirstRunStepOngoing()
    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Synthesis' })])

    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'Ongoing', step: 'placement' }),
    )

    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([expect.objectContaining({ label: 'Place' })])
  })

  it('does not restore optimistic running state after the operation fails', () => {
    const flow = useBackendFlowStages()
    flow.setFirstRunStepOngoing()
    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'running', step: 'synthesis' }),
      runtimeEvent('operation.failed', { step: 'synthesis' }),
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
      runtimeEvent('step.started', { state: 'running', step: 'synthesis' }),
      runtimeEvent('operation.failed', { step: 'synthesis' }),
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
    state.operation = {
      cancelRequested: false,
      createdAt: 1,
      currentStep: 'placement',
      currentTool: 'openroad',
      error: null,
      flow: {
        steps: [
          {
            name: 'synthesis',
            peakMemory: 68.3,
            runtime: '0:0:19',
            state: 'Success',
            tool: 'yosys',
          },
          {
            name: 'placement',
            peakMemory: 0,
            runtime: '',
            state: 'Ongoing',
            tool: 'openroad',
          },
          {
            name: 'drc',
            peakMemory: 0,
            runtime: '',
            state: 'Ongoing',
            tool: 'ecc',
          },
        ],
      },
      kind: 'flow',
      operationId: 'operation-background',
      origin: 'gui',
      rerun: false,
      result: null,
      state: 'running',
      step: 'placement',
      updatedAt: 2,
      workspaceDirectory: '/project/ws-a',
      workspaceHandle: 'handle-a',
      workspaceId: 'engineering-workspace',
      workspaceRevision: 1,
    }

    const flow = useBackendFlowStages()

    expect(
      flow.dynamicFlowStages.value.filter((step) => step.state === 'Ongoing'),
    ).toEqual([
      expect.objectContaining({ label: 'Place', tool: 'openroad' }),
      expect.objectContaining({ label: 'DRC', tool: 'ecc' }),
    ])
    expect(flow.dynamicFlowStages.value[0]).toMatchObject({
      label: 'Synthesis',
      'peak memory (mb)': 68.3,
      runtime: '00:00:19',
      state: 'Success',
    })
    expect(flow.activeRun.value).toMatchObject({
      operationId: 'operation-background',
      state: 'running',
      currentStep: 'placement',
      cancellable: true,
    })
  })

  it('passes authoritative run and topology details through from the workspace summary', () => {
    const mainRun = {
      operationId: 'operation-main',
      state: 'running' as const,
      currentStep: 'placement',
      cancellable: true,
    }
    state.session.projection.data.flow.data.activeRun = mainRun
    state.session.projection.data.flow.data.topologyStatus = 'fallback-linear'
    state.session.projection.data.flow.data.topologyMessage =
      'ECC topology metadata is unavailable.'
    state.operation = {
      cancelRequested: false,
      createdAt: 1,
      currentStep: 'Floorplan',
      currentTool: 'openroad',
      error: null,
      flow: { steps: [] },
      kind: 'flow',
      operationId: 'operation-background',
      origin: 'gui',
      rerun: false,
      result: null,
      state: 'running',
      step: 'Floorplan',
      updatedAt: 2,
      workspaceDirectory: '/project/ws-a',
      workspaceHandle: 'handle-a',
      workspaceId: 'engineering-workspace',
      workspaceRevision: 1,
    }

    const flow = useBackendFlowStages()

    expect(flow.activeRun.value).toEqual(mainRun)
    expect(flow.topologyStatus.value).toBe('fallback-linear')
    expect(flow.topologyMessage.value).toBe('ECC topology metadata is unavailable.')
  })

  it('does not overlay events or operation steps on Main merged steps', () => {
    const committed = [
      {
        name: 'synthesis',
        order: 0,
        state: 'succeeded' as const,
        stepId: 'synthesis',
      },
      {
        name: 'placement',
        order: 1,
        state: 'running' as const,
        stepId: 'placement',
        toolId: 'openroad',
      },
    ]
    state.session.projection.data.flow.data.steps = committed
    state.session.projection.data.flow.data.activeRun = {
      operationId: 'operation-main',
      state: 'running',
      currentStep: 'placement',
      cancellable: true,
    }
    state.operation = {
      cancelRequested: false,
      createdAt: 1,
      currentStep: 'Floorplan',
      currentTool: 'openroad',
      error: null,
      flow: {
        steps: [
          {
            name: 'Floorplan',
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
      step: 'Floorplan',
      updatedAt: 2,
      workspaceDirectory: '/project/ws-a',
      workspaceHandle: 'handle-a',
      workspaceId: 'engineering-workspace',
      workspaceRevision: 1,
    }
    state.backendRuntimeEvents!.value.push(
      runtimeEvent('step.started', { state: 'running', step: 'Floorplan' }),
    )

    const flow = useBackendFlowStages()

    expect(flow.projectedSteps.value).toEqual(committed)
  })

  it('clears the optimistic run when Main publishes an active run', async () => {
    state.session.projection.data.flow.data.activeRun = null
    const flow = useBackendFlowStages()
    flow.setFirstRunStepOngoing()
    expect(backendOptimisticRunValue()).not.toBeNull()
    expect(flow.dynamicFlowStages.value[0]?.state).toBe('Ongoing')

    state.session.projection.data.flow.data.activeRun = {
      operationId: 'operation-main',
      state: 'running',
      currentStep: 'placement',
      cancellable: true,
    }
    state.session.projection.data.flow.data.steps[0].state = 'succeeded'
    state.session.projection.data.flow.data.steps[3].state = 'running'
    await nextTick()

    expect(backendOptimisticRunValue()).toBeNull()
    expect(flow.projectedSteps.value[0]?.state).toBe('succeeded')
    expect(flow.projectedSteps.value[3]?.state).toBe('running')
  })

  it('keeps the three ECC Floorplan stages as separate sidebar entries', () => {
    state.session.projection.data.flow.data.steps = [
      {
        name: 'pre_floorplan',
        order: 2,
        state: 'not-started',
        stepId: 'pre_floorplan',
      },
      {
        name: 'macro_placement',
        order: 3,
        state: 'not-started',
        stepId: 'macro_placement',
      },
      {
        name: 'post_floorplan',
        order: 4,
        state: 'not-started',
        stepId: 'post_floorplan',
      },
    ]

    const flow = useBackendFlowStages()

    expect(
      flow.dynamicFlowStages.value.map((stage) => [stage.path, stage.label]),
    ).toEqual([
      ['pre_floorplan', 'Pre Floorplan'],
      ['macro_placement', 'Macro Placement'],
      ['post_floorplan', 'Post Floorplan'],
    ])
  })
})
