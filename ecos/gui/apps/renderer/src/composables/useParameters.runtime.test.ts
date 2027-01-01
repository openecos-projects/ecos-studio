import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

const {
  currentProject,
  getWorkspaceRuntimeSnapshotApi,
  readProjectTextFile,
  resourceVersions,
  workspaceSession,
  resolveProjectPathAccess,
} = vi.hoisted(() => ({
  currentProject: {
    value: { path: '/workspace/demo' } as {
      path: string
      designTool?: 'backend' | 'frontend'
    } | null,
  },
  workspaceSession: {
    value: null as { workspaceId: string } | null,
  },
  getWorkspaceRuntimeSnapshotApi: vi.fn(),
  readProjectTextFile: vi.fn(),
  resourceVersions: {
    __v_isRef: true,
    value: {
      flow: 0,
      parameters: 0,
      step: 0,
      'step-config': 0,
      maps: 0,
      logs: 0,
      all: 0,
    },
  },
  resolveProjectPathAccess: vi.fn(async (path: string) => path),
}))

vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject,
    resourceVersions,
    workspaceSession,
  }),
}))

vi.mock('@/utils/projectFiles', () => ({
  readProjectTextFile,
}))

vi.mock('@/utils/projectFs', () => ({
  resolveProjectPathAccess,
}))

vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceRuntimeSnapshotApi,
}))

import { useParameters } from './useParameters'
import {
  clearFlowExecutionActiveForWorkspace,
  markFlowExecutionActiveForWorkspace,
} from './useFlowRunner'
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle'
import { requestHomeRunArtifactReset } from './homeRunArtifacts'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function parametersJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    PDK: 'ics55',
    Design: 'demo',
    'Top module': 'chip_top',
    Die: { Size: [100, 100], Area: 10000 },
    Core: {
      Size: [80, 80],
      Area: 6400,
      'Bounding box': '(0,0) (80,80)',
      Utilitization: 0.5,
      Margin: [4, 4],
      'Aspect ratio': 1,
    },
    'Max fanout': 20,
    'Target density': 0.3,
    'Target overflow': 0.1,
    'Global right padding': 0,
    'Cell padding x': 600,
    'Routability opt flag': 1,
    Clock: 'clk',
    'Frequency max [MHz]': 100,
    'Bottom layer': 'MET2',
    'Top layer': 'MET5',
    'PDK Root': '/pdks/ics55',
    ...overrides,
  })
}

function workspaceSnapshotParameters(overrides: Record<string, unknown> = {}) {
  return {
    pdk: 'ics55',
    design: 'demo',
    top_module: 'chip_top',
    die: { size: [100, 100], area: 10000 },
    core: {
      size: [80, 80],
      area: 6400,
      bounding_box: '(0,0) (80,80)',
      utilitization: 0.5,
      margin: [4, 4],
      aspect_ratio: 1,
    },
    max_fanout: 20,
    global_right_padding: 0,
    placeopt: {
      target_density: 0.2,
      stop_overflow: 0.07,
      cell_padding_sites: 2,
      routability_opt_flag: 0,
    },
    clock: 'clk',
    frequency_max: 100,
    bottom_layer: 'MET2',
    top_layer: 'MET5',
    pdk_root: '/pdks/ics55',
    ...overrides,
  }
}

describe('useParameters desktop bridge integration', () => {
  beforeEach(() => {
    const lifecycle = useWorkspaceLifecycle()
    lifecycle.closeSession()
    lifecycle.resourceVersions.value = {
      flow: 0,
      parameters: 0,
      step: 0,
      'step-config': 0,
      maps: 0,
      logs: 0,
      all: 0,
    }
    const session = lifecycle.beginSession({
      workspaceId: 'workspace-demo',
      projectRoot: '/workspace/demo',
    })
    lifecycle.activateSession(session.sessionId)
    currentProject.value = { path: '/workspace/demo' }
    resourceVersions.value = {
      flow: 0,
      parameters: 0,
      step: 0,
      'step-config': 0,
      maps: 0,
      logs: 0,
      all: 0,
    }
    workspaceSession.value = null
    getWorkspaceRuntimeSnapshotApi.mockReset()
    readProjectTextFile.mockReset()
    resolveProjectPathAccess.mockClear()
    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  afterEach(() => {
    vi.useRealTimers()
    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  it('loads parameters through the bridge-backed file helpers', async () => {
    readProjectTextFile.mockResolvedValue(
      parametersJson({
        'Bottom layer': 'MET3',
        'Top layer': 'MET6',
      }),
    )

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(readProjectTextFile).toHaveBeenCalledWith(
        '/workspace/demo/home/parameters.json',
      )
    })

    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.bottomLayer).toBe('MET2')
    expect(parameters.config.topLayer).toBe('MET5')
  })

  it('keeps displayed parameters unchanged when rerun reset is requested before parameters.json changes', async () => {
    readProjectTextFile
      .mockResolvedValueOnce(
        JSON.stringify({
          PDK: 'ics55',
          Design: 'demo',
          'Top module': 'chip_top',
          Die: { Size: [100, 100], Area: 10000 },
          Core: {
            Size: [80, 80],
            Area: 6400,
            'Bounding box': '(0,0) (80,80)',
            Utilitization: 0.5,
            Margin: [4, 4],
            'Aspect ratio': 1,
          },
          'Max fanout': 20,
          'Target density': 0.3,
          'Target overflow': 0.1,
          'Global right padding': 0,
          'Cell padding x': 600,
          'Routability opt flag': 1,
          Clock: 'clk',
          'Frequency max [MHz]': 100,
          'Bottom layer': 'MET2',
          'Top layer': 'MET5',
          'PDK Root': '/pdks/ics55',
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          PDK: 'ics55',
          Design: 'demo',
          'Top module': 'chip_top',
          Die: { Size: [110, 110], Area: 12100 },
          Core: {
            Size: [88, 88],
            Area: 7744,
            'Bounding box': '(0,0) (88,88)',
            Utilitization: 0.5,
            Margin: [4, 4],
            'Aspect ratio': 1,
          },
          'Max fanout': 20,
          'Target density': 0.3,
          'Target overflow': 0.1,
          'Global right padding': 0,
          'Cell padding x': 600,
          'Routability opt flag': 1,
          Clock: 'clk',
          'Frequency max [MHz]': 100,
          'Bottom layer': 'MET2',
          'Top layer': 'MET5',
          'PDK Root': '/pdks/ics55',
        }),
      )

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('demo')
    })

    requestHomeRunArtifactReset('/workspace/demo')

    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.frequencyMax).toBe(100)
    expect(parameters.config.bottomLayer).toBe('MET2')
    expect(parameters.config.topLayer).toBe('MET5')
    expect(parameters.config.die.Size).toEqual([100, 100])
    expect(parameters.config.die.area).toBe(10000)
    expect(parameters.config.core.Size).toEqual([80, 80])
    expect(parameters.config.core.area).toBe(6400)
    expect(parameters.config.core.boundingBox).toBe('(0,0) (80,80)')
    expect(parameters.config.core.utilization).toBe(0.5)
    expect(parameters.config.core.margin).toEqual([4, 4])
    await vi.waitFor(() => {})

    await parameters.loadParameters()

    await vi.waitFor(() => {
      expect(parameters.config.die.Size).toEqual([110, 110])
    })
    expect(parameters.config.core.Size).toEqual([88, 88])
    expect(parameters.config.core.boundingBox).toBe('(0,0) (88,88)')
  })

  it('keeps the last valid parameters during a transient rerun reload', async () => {
    readProjectTextFile
      .mockResolvedValueOnce(
        JSON.stringify({
          PDK: 'ics55',
          Design: 'demo',
          'Top module': 'chip_top',
          Die: { Size: [100, 100], Area: 10000 },
          Core: {
            Size: [80, 80],
            Area: 6400,
            'Bounding box': '(0,0) (80,80)',
            Utilitization: 0.5,
            Margin: [4, 4],
            'Aspect ratio': 1,
          },
          'Max fanout': 20,
          'Target density': 0.3,
          'Target overflow': 0.1,
          'Global right padding': 0,
          'Cell padding x': 600,
          'Routability opt flag': 1,
          Clock: 'clk',
          'Frequency max [MHz]': 100,
          'Bottom layer': 'MET2',
          'Top layer': 'MET5',
          'PDK Root': '/pdks/ics55',
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          PDK: 'ics55',
          Design: 'demo',
          'Top module': 'chip_top',
          Die: { Size: [], Area: 0 },
          Core: {
            Size: [],
            Area: 0,
            'Bounding box': '',
            Utilitization: 0.5,
            Margin: [4, 4],
            'Aspect ratio': 1,
          },
          'Max fanout': 20,
          'Target density': 0.3,
          'Target overflow': 0.1,
          'Global right padding': 0,
          'Cell padding x': 600,
          'Routability opt flag': 1,
          Clock: 'clk',
          'Frequency max [MHz]': 100,
          'Bottom layer': 'MET2',
          'Top layer': 'MET5',
          'PDK Root': '/pdks/ics55',
        }),
      )

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('demo')
    })

    markFlowExecutionActiveForWorkspace('/workspace/demo')
    await parameters.loadParameters()

    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.die.Size).toEqual([100, 100])
    expect(parameters.config.core.Size).toEqual([80, 80])

    await parameters.loadParameters()

    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.die.Size).toEqual([100, 100])
    expect(parameters.config.core.Size).toEqual([80, 80])

    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  it('loads chip identity from the canonical parameters path after rerun', async () => {
    readProjectTextFile.mockResolvedValue(parametersJson())

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.pdk).toBe('ics55')
    })
    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.die.area).toBe(10000)
    expect(readProjectTextFile).toHaveBeenCalledWith(
      '/workspace/demo/home/parameters.json',
    )
  })

  it('loads backend parameters only from the ECC runtime snapshot', async () => {
    currentProject.value = { path: '/workspace/demo', designTool: 'backend' }
    workspaceSession.value = { workspaceId: 'workspace-demo' }
    getWorkspaceRuntimeSnapshotApi.mockResolvedValue({
      parameters: workspaceSnapshotParameters(),
    })

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('demo')
    })
    expect(parameters.config.pdk).toBe('ics55')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.die.area).toBe(10000)
    expect(parameters.config.targetDensity).toBe(0.2)
    expect(parameters.config.targetOverflow).toBe(0.07)
    expect(parameters.config.cellPaddingSites).toBe(2)
    expect(parameters.config.routabilityOptFlag).toBe(false)
    expect(getWorkspaceRuntimeSnapshotApi).toHaveBeenCalledWith('workspace-demo')
    expect(readProjectTextFile).not.toHaveBeenCalled()
  })

  it('opens a DreamPlace-only file for inspection without writing it back', async () => {
    readProjectTextFile.mockResolvedValue(
      JSON.stringify(
        workspaceSnapshotParameters({
          placeopt: undefined,
          dreamplace: { target_density: 0.65, cell_padding_x: 300 },
        }),
      ),
    )
    const parameters = useParameters()
    await vi.waitFor(() => expect(parameters.config.targetDensity).toBe(0.65))
    expect(parameters.config.cellPaddingX).toBe(300)
    expect(parameters.config.cellPaddingSites).toBeUndefined()
    expect(parameters).not.toHaveProperty('saveParameters')
  })

  it('does not expose default parameters before the backend snapshot is ready', async () => {
    currentProject.value = { path: '/workspace/demo', designTool: 'backend' }
    workspaceSession.value = { workspaceId: 'workspace-demo' }
    const snapshot = createDeferred<{
      parameters: ReturnType<typeof workspaceSnapshotParameters>
    }>()
    getWorkspaceRuntimeSnapshotApi.mockReturnValue(snapshot.promise)

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(getWorkspaceRuntimeSnapshotApi).toHaveBeenCalledWith('workspace-demo')
    })
    expect(parameters.isLoaded.value).toBe(false)

    snapshot.resolve({
      parameters: workspaceSnapshotParameters({
        core: { ...workspaceSnapshotParameters().core, utilitization: 0.67 },
      }),
    })

    await vi.waitFor(() => expect(parameters.isLoaded.value).toBe(true))
    expect(parameters.config.core.utilization).toBe(0.67)
  })

  it('clears loading when the workspace closes during a snapshot request', async () => {
    currentProject.value = { path: '/workspace/demo', designTool: 'backend' }
    workspaceSession.value = { workspaceId: 'workspace-demo' }
    const snapshot = createDeferred<{
      parameters: ReturnType<typeof workspaceSnapshotParameters>
    }>()
    getWorkspaceRuntimeSnapshotApi.mockReturnValue(snapshot.promise)

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(getWorkspaceRuntimeSnapshotApi).toHaveBeenCalledWith('workspace-demo')
    })
    expect(parameters.isLoading.value).toBe(true)

    currentProject.value = null
    await parameters.loadParameters()

    expect(parameters.isLoading.value).toBe(false)
    snapshot.resolve({ parameters: workspaceSnapshotParameters() })
  })

  it('clears loading when the same path is replaced by a new Workspace Session', async () => {
    currentProject.value = { path: '/workspace/demo', designTool: 'backend' }
    workspaceSession.value = { workspaceId: 'workspace-demo' }
    const oldSnapshot = createDeferred<{
      parameters: ReturnType<typeof workspaceSnapshotParameters>
    }>()
    getWorkspaceRuntimeSnapshotApi
      .mockReturnValueOnce(oldSnapshot.promise)
      .mockResolvedValueOnce({
        parameters: workspaceSnapshotParameters({ design: 'replacement-demo' }),
      })

    const parameters = useParameters()

    await vi.waitFor(() => expect(parameters.isLoading.value).toBe(true))

    const lifecycle = useWorkspaceLifecycle()
    const nextSession = lifecycle.beginSession({ projectRoot: '/workspace/demo' })
    expect(parameters.isLoading.value).toBe(false)
    workspaceSession.value = { workspaceId: 'workspace-replacement' }
    lifecycle.activateSession(nextSession.sessionId, {
      workspaceId: 'workspace-replacement',
      projectRoot: '/workspace/demo',
      workspaceRevision: 2,
    })
    void parameters.loadParameters()

    await vi.waitFor(() => expect(parameters.config.design).toBe('replacement-demo'))
    oldSnapshot.resolve({ parameters: workspaceSnapshotParameters() })
  })

  it('does not fall back to derived JSON when ECC parameters are unavailable', async () => {
    currentProject.value = { path: '/workspace/demo', designTool: 'backend' }
    workspaceSession.value = { workspaceId: 'workspace-demo' }
    getWorkspaceRuntimeSnapshotApi.mockResolvedValue({ parameters: {} })
    readProjectTextFile.mockResolvedValue(parametersJson())

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.error.value).toBe('ECC Workspace Parameters are unavailable.')
    })
    expect(readProjectTextFile).not.toHaveBeenCalled()
  })

  it('keeps the last parameters snapshot while a flow is running', async () => {
    readProjectTextFile.mockResolvedValueOnce(parametersJson()).mockResolvedValueOnce(
      parametersJson({
        Die: { Size: [], Area: 0 },
        Core: {
          Size: [],
          Area: 0,
          'Bounding box': '',
          Utilitization: 0.5,
          Margin: [4, 4],
          'Aspect ratio': 1,
        },
      }),
    )

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('demo')
    })
    expect(parameters.config.die.Size).toEqual([100, 100])

    markFlowExecutionActiveForWorkspace('/workspace/demo')
    await parameters.refreshParameters()

    expect(parameters.config.design).toBe('demo')
    expect(parameters.config.topModule).toBe('chip_top')
    expect(parameters.config.clock).toBe('clk')
    expect(parameters.config.die.Size).toEqual([100, 100])
    expect(parameters.config.core.Size).toEqual([80, 80])
    expect(readProjectTextFile).toHaveBeenCalledTimes(1)

    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  it('does not replace config objects when a direct running-flow refresh reads unchanged parameters', async () => {
    readProjectTextFile.mockResolvedValue(parametersJson())

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('demo')
    })

    const dieRef = parameters.config.die
    const coreRef = parameters.config.core

    markFlowExecutionActiveForWorkspace('/workspace/demo')
    await parameters.refreshParameters()

    expect(parameters.config.die).toBe(dieRef)
    expect(parameters.config.core).toBe(coreRef)

    clearFlowExecutionActiveForWorkspace('/workspace/demo')
  })

  it('does not poll the parameters file while a flow is running', async () => {
    vi.useFakeTimers()
    readProjectTextFile.mockResolvedValueOnce(parametersJson()).mockResolvedValueOnce(
      parametersJson({
        Die: { Size: [], Area: 0 },
        Core: {
          Size: [],
          Area: 0,
          'Bounding box': '',
          Utilitization: 0.5,
          Margin: [4, 4],
          'Aspect ratio': 1,
        },
      }),
    )

    const scope = effectScope()
    const parameters = scope.run(() => useParameters())!

    try {
      await vi.waitFor(() => {
        expect(parameters.config.die.Size).toEqual([100, 100])
      })

      markFlowExecutionActiveForWorkspace('/workspace/demo')
      await vi.advanceTimersByTimeAsync(1600)

      expect(parameters.config.die.Size).toEqual([100, 100])
      expect(parameters.config.core.Size).toEqual([80, 80])

      clearFlowExecutionActiveForWorkspace('/workspace/demo')
      await vi.advanceTimersByTimeAsync(1600)

      expect(readProjectTextFile).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })

  it('ignores stale parameter reads after the workspace session changes', async () => {
    let resolveOldRead: ((content: string) => void) | undefined
    readProjectTextFile
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOldRead = resolve
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          PDK: 'ics55',
          Design: 'current-demo',
          'Top module': 'chip_top',
          Die: { Size: [100, 100], Area: 10000 },
          Core: {
            Size: [80, 80],
            Area: 6400,
            'Bounding box': '(0,0) (80,80)',
            Utilitization: 0.5,
            Margin: [4, 4],
            'Aspect ratio': 1,
          },
          'Max fanout': 20,
          'Target density': 0.3,
          'Target overflow': 0.1,
          'Global right padding': 0,
          'Cell padding x': 600,
          'Routability opt flag': 1,
          Clock: 'clk',
          'Frequency max [MHz]': 100,
          'Bottom layer': 'MET2',
          'Top layer': 'MET5',
        }),
      )

    const parameters = useParameters()

    await vi.waitFor(() => {
      expect(readProjectTextFile).toHaveBeenCalledWith(
        '/workspace/demo/home/parameters.json',
      )
    })

    const lifecycle = useWorkspaceLifecycle()
    const nextSession = lifecycle.beginSession({
      workspaceId: 'workspace-other',
      projectRoot: '/workspace/other',
    })
    lifecycle.activateSession(nextSession.sessionId)
    currentProject.value = { path: '/workspace/other' }
    resourceVersions.value = {
      ...resourceVersions.value,
      parameters: 1,
    }
    void parameters.loadParameters()

    await vi.waitFor(() => {
      expect(parameters.config.design).toBe('current-demo')
    })

    resolveOldRead?.(
      JSON.stringify({
        PDK: 'ics55',
        Design: 'stale-demo',
        'Top module': 'old_top',
        Die: { Size: [100, 100], Area: 10000 },
        Core: {
          Size: [80, 80],
          Area: 6400,
          'Bounding box': '(0,0) (80,80)',
          Utilitization: 0.5,
          Margin: [4, 4],
          'Aspect ratio': 1,
        },
        'Max fanout': 20,
        'Target density': 0.3,
        'Target overflow': 0.1,
        'Global right padding': 0,
        'Cell padding x': 600,
        'Routability opt flag': 1,
        Clock: 'clk',
        'Frequency max [MHz]': 100,
        'Bottom layer': 'MET2',
        'Top layer': 'MET5',
      }),
    )
    await Promise.resolve()

    expect(parameters.config.design).toBe('current-demo')
    expect(parameters.config.topModule).toBe('chip_top')
  })
})
