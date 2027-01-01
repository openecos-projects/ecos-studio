const testState = vi.hoisted(() => ({
  currentProject: null as import('vue').Ref<{ path: string } | null> | null,
  workspaceSession: null as
    | import('vue').Ref<import('./useWorkspaceLifecycle').WorkspaceSession>
    | null,
  readWorkspaceStepConfigurationApi: vi.fn(),
  route: {
    path: '/workspace/floorplan',
    query: { projectRoot: '/projects/gcd' } as Record<string, unknown>,
  },
  showToast: vi.fn(),
  updateWorkspaceStepConfigurationApi: vi.fn(),
}))

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('vue-router', () => ({ useRoute: () => testState.route }))
vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: testState.currentProject,
    showToast: testState.showToast,
    workspaceSession: testState.workspaceSession,
  }),
}))
vi.mock('@/api/workspace', () => ({
  readWorkspaceStepConfigurationApi: testState.readWorkspaceStepConfigurationApi,
  updateWorkspaceStepConfigurationApi: testState.updateWorkspaceStepConfigurationApi,
}))

import { useStepConfigInfo } from './useStepConfigInfo'
import {
  clearFlowExecutionActiveForWorkspace,
  markFlowExecutionActiveForWorkspace,
} from './useFlowRunner'
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle'

function available(
  values: Record<string, unknown>,
  step = 'pre_floorplan',
  types: Record<string, string> = {},
) {
  return {
    parameters: Object.entries(values).map(([param, value]) => ({
      applies: step,
      default: value,
      description: param,
      param,
      type: types[param] ?? typeof value,
      value,
    })),
    status: 'available',
    step,
    stepId: step,
    workspaceId: 'engineering-workspace-demo',
    workspaceRevision: 1,
  }
}

describe('useStepConfigInfo', () => {
  let scope: EffectScope

  beforeEach(() => {
    scope = effectScope()
    const lifecycle = useWorkspaceLifecycle()
    lifecycle.closeSession()
    const session = lifecycle.beginSession({
      workspaceId: 'workspace-demo',
      projectRoot: '/workspace/demo',
    })
    lifecycle.activateSession(session.sessionId, {
      workspaceId: 'workspace-demo',
      projectRoot: '/workspace/demo',
      workspaceRevision: 1,
    })
    testState.workspaceSession = lifecycle.session
    testState.currentProject = ref({ path: '/workspace/demo' })
    testState.route.path = '/workspace/floorplan'
    testState.showToast.mockReset()
    testState.readWorkspaceStepConfigurationApi.mockReset()
    testState.updateWorkspaceStepConfigurationApi.mockReset()
    testState.updateWorkspaceStepConfigurationApi.mockResolvedValue({
      workspaceRevision: 2,
    })
    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  afterEach(() => scope.stop())

  it('maps the combined Floorplan view to the preFloorplan runtime configuration', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'floorplan.ifp.thread_number': 16 }),
    )

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() =>
      expect(result.stepConfigDraft.value).toEqual({ 'floorplan.ifp.thread_number': 16 }),
    )
    expect(result.stepConfigPathResolved.value).toBe('Floorplan parameters')
    expect(result.workspaceRevision.value).toBe(1)
    expect(result.persistedStepId.value).toBe('pre_floorplan')
    expect(result.isEmpty.value).toBe(false)
    expect(testState.readWorkspaceStepConfigurationApi).toHaveBeenCalledWith({
      step: 'preFloorplan',
      workspaceHandle: 'workspace-demo',
    })
    expect(result.stepConfigParameterDescriptions.value).toEqual({
      'floorplan.ifp.thread_number': 'floorplan.ifp.thread_number',
    })
    expect(result.stepConfigParameterTypes.value).toEqual({
      'floorplan.ifp.thread_number': 'number',
    })
  })

  it('keeps parameter types for numeric editor steps', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'floorplan.core_util': 1 }, 'preFloorplan', {
        'floorplan.core_util': 'float',
      }),
    )

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() =>
      expect(result.stepConfigDraft.value).toEqual({ 'floorplan.core_util': 1 }),
    )
    expect(result.stepConfigParameterTypes.value).toEqual({
      'floorplan.core_util': 'float',
    })
  })

  it('does not read until the current Workspace Session becomes active', async () => {
    const lifecycle = useWorkspaceLifecycle()
    lifecycle.closeSession()
    testState.workspaceSession = lifecycle.session
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue({
      ...available({ 'floorplan.ifp.thread_number': 16 }),
      workspaceRevision: 3,
    })

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(testState.readWorkspaceStepConfigurationApi).not.toHaveBeenCalled()
    expect(result.error.value).toBe('Workspace Session is unavailable.')

    const session = lifecycle.beginSession({ projectRoot: '/workspace/demo' })
    lifecycle.activateSession(session.sessionId, {
      workspaceId: 'workspace-restored',
      projectRoot: '/workspace/demo',
      workspaceRevision: 3,
    })

    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    expect(testState.readWorkspaceStepConfigurationApi).toHaveBeenCalledWith({
      step: 'preFloorplan',
      workspaceHandle: 'workspace-restored',
    })
  })

  it('rejects a response from an earlier Workspace Revision', async () => {
    let resolveRequest!: (value: ReturnType<typeof available>) => void
    testState.readWorkspaceStepConfigurationApi.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve
      }),
    )
    const result = scope.run(() => useStepConfigInfo())!
    useWorkspaceLifecycle().updateWorkspaceRevision(2)

    resolveRequest(available({ 'floorplan.ifp.thread_number': 8 }))

    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(result.error.value).toContain('another Workspace Revision')
    expect(result.stepConfigDraft.value).toBeNull()
  })

  it('rejects a response for another Flow Step', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'cts.max_fanout': 32 }, 'CTS'),
    )

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(result.error.value).toContain('another Flow Step')
    expect(result.stepConfigDraft.value).toBeNull()
  })

  it('keeps an unavailable Step reason visible without reporting a Flow failure', async () => {
    testState.route.path = '/workspace/Synthesis'
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue({
      reason: 'step_configuration_unavailable',
      status: 'missing',
      step: 'Synthesis',
      workspaceId: 'workspace-demo',
      workspaceRevision: 1,
    })

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(result.responseKind.value).toBe('warning')
    expect(result.runtimeMessages.value).toEqual([
      'This Flow Step has no configurable parameters.',
    ])
    expect(result.isEmpty.value).toBe(true)
    expect(result.error.value).toBeNull()
  })

  it('keeps every returned Step parameter and reports its count', async () => {
    const parameters = Object.fromEntries(
      Array.from({ length: 24 }, (_, index) => [`floorplan.parameter_${index}`, index]),
    )
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(available(parameters))

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() => expect(result.stepConfigParameterCount.value).toBe(24))
    expect(result.stepConfigDraft.value).toEqual(parameters)
  })

  it('exposes full schema metadata while retaining legacy description and type maps', async () => {
    const param = 'floorplan.core_margin'
    const projection = available({ [param]: [2, 3] })
    Object.assign(projection.parameters[0]!, {
      default: null,
      type: 'optional[list[float]]',
      description: 'Core margin',
      choices: [],
      range: [0, 10],
      unit: 'um',
      source: 'ifp',
      firstAffected: 'pre_floorplan',
      support: {
        schemaVersion: 1,
        catalogued: true,
        native: 'unknown',
        consumption: 'unknown',
        recommendable: true,
      },
    })
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(projection)
    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(result.stepConfigParameterDescriptions.value[param]).toBe('Core margin')
    expect(result.stepConfigParameterTypes.value[param]).toBe('optional[list[float]]')
    expect(result.stepConfigParameterMeta.value[param]).toEqual({
      param,
      type: 'optional[list[float]]',
      description: 'Core margin',
      defaultValue: null,
      hasDefault: true,
      choices: [],
      range: [0, 10],
      unit: 'um',
      source: 'ifp',
      applies: 'pre_floorplan',
      firstAffected: 'pre_floorplan',
      committedValue: [2, 3],
    })
    result.stepConfigDraft.value = { [param]: [4, 5] }
    expect(result.pendingChanges.value[0]).toMatchObject({
      param,
      after: [4, 5],
      firstAffected: 'pre_floorplan',
    })
  })

  it.each([true, false])(
    'shows exactly one geometry editor (mode available: %s)',
    async (hasMode) => {
      const geometry = hasMode
        ? { 'geometry.mode': 'lazy' }
        : { 'geometry.snapshot': true }
      testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
        available({ 'geometry.snapshot': true, ...geometry }),
      )
      const result = scope.run(() => useStepConfigInfo())!
      await vi.waitFor(() => expect(result.stepConfigDraft.value).toEqual(geometry))
    },
  )

  it('hides Flow Setup and ECC DB parameters from the step configuration', async () => {
    testState.route.path = '/workspace/Synthesis'
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue({
      ...available(
        { 'design.frequency_mhz': 200, 'geometry.clock_tree': true },
        'Synthesis',
      ),
      parameters: [
        {
          applies: 'synthesis',
          default: 200,
          description: 'Frequency',
          param: 'design.frequency_mhz',
          type: 'int',
          value: 200,
        },
        {
          applies: 'all',
          default: false,
          description: 'Clock tree',
          output_only: true,
          param: 'geometry.clock_tree',
          type: 'bool',
          value: true,
        },
        ...['db.thread_number', 'db.spef_path', 'db.vcd_path'].map((param) => ({
          param,
          applies: 'all',
          value: 4,
        })),
      ],
    })

    const result = scope.run(() => useStepConfigInfo())!

    await vi.waitFor(() =>
      expect(result.stepConfigDraft.value).toEqual({ 'design.frequency_mhz': 200 }),
    )
    expect(result.stepConfigParameterCount.value).toBe(1)
    expect(result.stepConfigParameterDescriptions.value).toEqual({
      'design.frequency_mhz': 'Frequency',
    })
    expect(result.stepConfigParameterTypes.value).toEqual({
      'design.frequency_mhz': 'int',
    })
  })

  it('saves Step Parameters through one Product Command and advances Revision', async () => {
    testState.readWorkspaceStepConfigurationApi.mockImplementation(async () => {
      const revision = useWorkspaceLifecycle().session.value.workspaceRevision ?? 1
      return {
        ...available({ 'floorplan.ifp.thread_number': revision === 1 ? 16 : 8 }),
        workspaceRevision: revision,
      }
    })
    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    result.stepConfigDraft.value = { 'floorplan.ifp.thread_number': 8 }

    await expect(result.saveStepConfig()).resolves.toBe(true)
    expect(testState.readWorkspaceStepConfigurationApi).toHaveBeenCalledTimes(2)

    expect(testState.updateWorkspaceStepConfigurationApi).toHaveBeenCalledWith({
      commandId: expect.any(String),
      expectedWorkspaceRevision: 1,
      parameters: { 'floorplan.ifp.thread_number': 8 },
      stepId: 'pre_floorplan',
      workspaceHandle: 'workspace-demo',
    })
    expect(useWorkspaceLifecycle().session.value.workspaceRevision).toBe(2)
    expect(result.hasStepConfigChanges.value).toBe(false)
  })

  it.each([null, 0.05])(
    'removes a nullable override and displays the effective value %s',
    async (inherited) => {
      testState.route.path = '/workspace/place'
      const param = 'place.placement_initial_learning_rate_max'
      testState.readWorkspaceStepConfigurationApi.mockImplementation(async () => {
        const revision = useWorkspaceLifecycle().session.value.workspaceRevision ?? 1
        return {
          ...available({ [param]: revision === 1 ? 0.05 : inherited }, 'placement', {
            [param]: 'optional[float]',
          }),
          workspaceRevision: revision,
        }
      })
      const result = scope.run(() => useStepConfigInfo())!
      await vi.waitFor(() =>
        expect(result.stepConfigDraft.value).toEqual({ [param]: 0.05 }),
      )
      result.stepConfigDraft.value = { [param]: null }
      await expect(result.saveStepConfig()).resolves.toBe(true)
      expect(
        testState.updateWorkspaceStepConfigurationApi,
      ).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          stepId: 'placement',
          parameters: {},
          unsetParameters: [param],
        }),
      )
      expect(result.stepConfigDraft.value).toEqual({ [param]: inherited })
      expect(result.hasStepConfigChanges.value).toBe(false)
      if (inherited !== null) {
        expect(testState.showToast).toHaveBeenCalledWith(
          expect.objectContaining({ severity: 'info' }),
        )
      }
    },
  )

  it('preserves a conflicting standalone draft on refetch and prevents a stale write', async () => {
    const param = 'floorplan.core_util'
    const lifecycle = useWorkspaceLifecycle()
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ [param]: 0.5 }),
    )
    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).toEqual({ [param]: 0.5 }))
    result.stepConfigDraft.value = { [param]: 0.6 }
    lifecycle.updateWorkspaceRevision(2, lifecycle.currentSessionId.value)
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue({
      ...available({ [param]: 0.7 }),
      workspaceRevision: 2,
    })
    await result.refetch()
    expect(result.stepConfigDraft.value).toEqual({ [param]: 0.6 })
    await expect(result.saveStepConfig()).resolves.toBe(false)
    expect(result.stepConfigSaveError.value).toMatch(
      /External Conflict.*floorplan.core_util.*0.6.*0.7/,
    )
    expect(testState.updateWorkspaceStepConfigurationApi).not.toHaveBeenCalled()
  })

  it('keeps Step configuration read-only while execution is active', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'floorplan.ifp.thread_number': 16 }),
    )
    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    markFlowExecutionActiveForWorkspace('/workspace/demo')

    await expect(result.saveStepConfig()).resolves.toBe(false)

    expect(result.stepConfigSaveError.value).toContain('read-only')
    expect(testState.updateWorkspaceStepConfigurationApi).not.toHaveBeenCalled()
  })

  it('saves canonical CTS parameters atomically', async () => {
    testState.route.path = '/workspace/CTS'
    testState.readWorkspaceStepConfigurationApi.mockImplementation(async () => {
      const revision = useWorkspaceLifecycle().session.value.workspaceRevision ?? 1
      return {
        ...available(
          { 'cts.skew_bound': 0.08, 'cts.max_fanout': revision === 1 ? 32 : 24 },
          'CTS',
        ),
        workspaceRevision: revision,
      }
    })

    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    result.stepConfigDraft.value = { 'cts.skew_bound': 0.08, 'cts.max_fanout': 24 }

    await expect(result.saveStepConfig()).resolves.toBe(true)

    expect(testState.updateWorkspaceStepConfigurationApi).toHaveBeenCalledWith({
      commandId: expect.any(String),
      expectedWorkspaceRevision: 1,
      parameters: { 'cts.max_fanout': 24 },
      stepId: 'CTS',
      workspaceHandle: 'workspace-demo',
    })
    expect(testState.readWorkspaceStepConfigurationApi.mock.calls.length).toBeGreaterThan(
      1,
    )
    expect(useWorkspaceLifecycle().session.value.workspaceRevision).toBe(2)
    expect(result.hasStepConfigChanges.value).toBe(false)
  })

  it('does not issue an apply when the committed Step projection is unchanged', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'floorplan.ifp.thread_number': 16 }),
    )
    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())

    await expect(result.saveStepConfig()).resolves.toBe(true)

    expect(testState.updateWorkspaceStepConfigurationApi).not.toHaveBeenCalled()
    expect(testState.readWorkspaceStepConfigurationApi).toHaveBeenCalledTimes(1)
  })

  it('keeps the editor dirty when a Step Parameter update fails', async () => {
    testState.route.path = '/workspace/CTS'
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'cts.skew_bound': 0.08, 'cts.max_fanout': 32 }, 'CTS'),
    )
    testState.updateWorkspaceStepConfigurationApi.mockRejectedValue(
      new Error('ECC rejected CTS parameters'),
    )

    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    result.stepConfigDraft.value = { 'cts.skew_bound': 0.1, 'cts.max_fanout': 24 }

    await expect(result.saveStepConfig()).resolves.toBe(false)

    expect(result.stepConfigSaveError.value).toBe('ECC rejected CTS parameters')
    expect(result.hasStepConfigChanges.value).toBe(true)
    expect(useWorkspaceLifecycle().session.value.workspaceRevision).toBe(1)
    expect(testState.showToast).toHaveBeenCalledWith({
      severity: 'error',
      summary: 'Failed to save parameters',
      detail: 'ECC rejected CTS parameters',
      life: 6000,
    })
  })

  it('keeps the editor dirty and toasts an out-of-range Floorplan parameter', async () => {
    testState.readWorkspaceStepConfigurationApi.mockResolvedValue(
      available({ 'floorplan.core_util': 0.7 }),
    )
    testState.updateWorkspaceStepConfigurationApi.mockRejectedValue(
      new Error('value 1.3 out of range [0.01, 1.0] for floorplan.core_util'),
    )

    const result = scope.run(() => useStepConfigInfo())!
    await vi.waitFor(() => expect(result.stepConfigDraft.value).not.toBeNull())
    result.stepConfigDraft.value = { 'floorplan.core_util': 1.3 }

    await expect(result.saveStepConfig()).resolves.toBe(false)

    expect(result.stepConfigSaveError.value).toBe(
      'value 1.3 out of range [0.01, 1.0] for floorplan.core_util',
    )
    expect(result.hasStepConfigChanges.value).toBe(true)
    expect(useWorkspaceLifecycle().session.value.workspaceRevision).toBe(1)
    expect(testState.showToast).toHaveBeenCalledWith({
      severity: 'error',
      summary: 'Failed to save parameters',
      detail: 'value 1.3 out of range [0.01, 1.0] for floorplan.core_util',
      life: 6000,
    })
  })

  it('discards a response after the Workspace session changes', async () => {
    let resolveRequest!: (value: ReturnType<typeof available>) => void
    testState.readWorkspaceStepConfigurationApi.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve
      }),
    )
    const result = scope.run(() => useStepConfigInfo())!
    const lifecycle = useWorkspaceLifecycle()
    lifecycle.beginSession({
      workspaceId: 'workspace-next',
      projectRoot: '/workspace/next',
    })
    lifecycle.closeSession()

    resolveRequest(available({ 'floorplan.ifp.thread_number': 8 }))

    await vi.waitFor(() => expect(result.loading.value).toBe(false))
    expect(result.stepConfigDraft.value).toBeNull()
  })
})
