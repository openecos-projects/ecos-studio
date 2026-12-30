// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import type {
  CopilotStatus,
  CopilotStreamEvent,
  CopilotVisualAction,
} from '@ecos-studio/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCopilotStore } from './copilotStore'

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: bridge }))

const context = {
  workspacePath: '/work/demo/ws',
  workspaceId: 'ws',
  projectRoot: '/work/demo',
  projectId: 'demo',
}
const candidate = {
  candidateId: 'candidate',
  workspaceId: 'ws',
  summary: 'Diff',
  diffPreview: {},
  requiresConfirmation: true,
  keys: ['density'],
  expectedRevision: 5,
}

function setup() {
  const status = {
    config: { mode: 'byok', policy: 'workspace-write' },
    eccMcp: { availability: 'ready', prerequisitesReady: true, mcpSupported: true },
    activeContext: context,
    activeRunId: null,
  } as CopilotStatus
  let listener: ((event: CopilotStreamEvent) => void) | undefined
  const unsubscribe = vi.fn()
  let calls = 0
  const api = {
    copilot: {
      getStatus: vi.fn(async () => structuredClone(status)),
      sendMessage: vi.fn(async () => ({ runId: `r${++calls}` })),
      applyRtlProposal: vi.fn(),
      applyMacroProposal: vi.fn(),
      runFastcheck: vi.fn(),
      abort: vi.fn(),
      onEvent: vi.fn((callback) => {
        listener = callback
        return unsubscribe
      }),
    },
    chipViewer: {
      isOpen: vi.fn(),
      open: vi.fn(),
      setOverlay: vi.fn(),
      visualFocusTarget: vi.fn(),
      captureViewport: vi.fn().mockResolvedValue({ path: '/captures/copilot.png' }),
    },
  }
  bridge.mockReturnValue(api)
  return {
    api,
    store: useCopilotStore(),
    dispatch: (event: CopilotStreamEvent) => listener?.(event),
    unsubscribe,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('Copilot renderer store', () => {
  it('opens and closes settings independently of the drawer and remembers the view', () => {
    const { store } = setup()
    expect(store.showConfig).toBe(false)
    store.openSettings()
    expect(store.showConfig).toBe(true)
    expect(store.settingsView).toBe('simple')
    expect(store.open).toBe(false)
    store.openSettings('advanced')
    expect(store.settingsView).toBe('advanced')
    expect(store.open).toBe(false)
    store.closeSettings()
    expect(store.showConfig).toBe(false)
    expect(store.open).toBe(false)

    store.open = true
    store.openSettings()
    expect(store.settingsView).toBe('advanced')
    expect(store.open).toBe(true)
    store.closeSettings()
    expect(store.open).toBe(true)
  })

  it('starts closed, clamps width, and streams events for the active run', async () => {
    const { store, dispatch, api, unsubscribe } = setup()
    expect(store.open).toBe(false)
    expect(store.width).toBe(420)
    store.setWidth(100)
    expect(store.width).toBe(340)
    store.setWidth(900)
    expect(store.width).toBe(640)
    await store.refresh()
    await store.sendMessage('Review', 'route')
    expect(api.copilot.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ activeStep: 'route' }),
    )
    await store.sendMessage('Duplicate')
    expect(api.copilot.sendMessage).toHaveBeenCalledOnce()
    dispatch({ runId: 'r1', type: 'turn.started', context })
    dispatch({ runId: 'another', type: 'text.delta', text: 'ignore' })
    dispatch({ runId: 'r1', type: 'text.delta', text: 'Reply' })
    dispatch({
      runId: 'r1',
      type: 'tool.call',
      id: 't1',
      name: 'ecc_diagnose',
      source: 'ecc-mcp',
      args: {},
    })
    dispatch({
      runId: 'r1',
      type: 'tool.result',
      id: 't1',
      ok: true,
      durationMs: 1,
      result: {},
    })
    await store.stop()
    expect(api.copilot.abort).toHaveBeenCalledWith('r1')
    dispatch({ runId: 'r1', type: 'turn.completed' })
    expect(store.turns[0]).toMatchObject({
      text: 'Reply',
      traces: [{ call: { id: 't1' }, result: { ok: true } }],
      state: 'completed',
    })
    store.disconnect()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it.each(['applyRtlProposal', 'applyMacroProposal', 'runFastcheck'] as const)(
    'guards duplicate %s and ignores failures from the previous workspace',
    async (method) => {
      const { store, api } = setup()
      store.setWorkspace('/a')
      const proposal = {
        id: 'p1',
        status: 'pending',
        validation: { blockingCount: 0 },
      } as never
      api.copilot[method].mockRejectedValue(Error('old workspace'))
      const pending = store[method](proposal)
      const duplicate = store[method](proposal)
      store.setWorkspace('/b')
      await Promise.all([pending, duplicate])
      expect(api.copilot[method]).toHaveBeenCalledOnce()
      expect(store.error).toBe('')
      await store[method](proposal)
      expect(api.copilot[method]).toHaveBeenCalledTimes(2)
      expect(store.error).toBe('old workspace')
    },
  )

  it('opens the viewer and captures inside the active workspace', async () => {
    const { store, api } = setup()
    const action: CopilotVisualAction = {
      id: 'capture',
      label: 'Capture',
      step: 'route',
      kind: 'captureViewport',
      args: { outputPath: 'copilot.png' },
      needsViewerOpen: true,
    }
    await store.executeVisualAction(action, context)
    expect(api.chipViewer.open).toHaveBeenCalledWith({
      projectPath: context.workspacePath,
      step: 'route',
      mode: 'view',
    })
    expect(api.chipViewer.captureViewport).toHaveBeenCalledWith(
      expect.objectContaining({ outputPath: 'copilot.png' }),
    )
    expect(action).toMatchObject({
      executed: true,
      capturedPath: '/captures/copilot.png',
    })
    await store.executeVisualAction(
      { ...action, id: 'stale' },
      { ...context, workspacePath: '/other' },
    )
    expect(api.chipViewer.captureViewport).toHaveBeenCalledOnce()
    expect(store.error).toContain('workspace')
  })

  it('sends a separate confirmation and marks the original preview adopted', async () => {
    const { store, api, dispatch } = setup()
    await store.refresh()
    await store.sendMessage('Preview')
    dispatch({ runId: 'r1', type: 'candidate.summary', candidate })
    dispatch({ runId: 'r1', type: 'turn.completed' })
    await store.confirmAdoptCandidate(store.turns[0]!.candidates[0]!, 'route')
    expect(api.copilot.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        confirmedCandidateAdopt: {
          workspaceId: 'ws',
          candidateId: 'candidate',
          keys: ['density'],
          expectedRevision: 5,
        },
      }),
    )
    dispatch({
      runId: 'r2',
      type: 'candidate.summary',
      candidate: { ...candidate, adopted: true, requiresConfirmation: false },
    })
    expect(store.turns[0]?.candidates[0]).toMatchObject({
      adopted: true,
      requiresConfirmation: false,
    })
  })

  it('refreshes status and resets coding_repair role after importing a local config', async () => {
    const { store, api } = setup()
    const imported = {
      mode: 'byok',
      sourceKind: 'cloud-byok',
      policy: 'workspace-write',
      model: 'deepseek-flash',
      byokProvider: 'anthropic',
      baseUrl: 'https://api.example.test',
      localCliTool: 'claude',
      credentialMode: 'file',
      hasApiKey: true,
      encryptionAvailable: false,
      roleBindings: { chat: '', coding_repair: '' },
    }
    ;(api.copilot as Record<string, unknown>).importLocalConfig = vi.fn(
      async () => imported,
    )
    await store.refresh()
    store.role = 'coding_repair'
    const callsBefore = api.copilot.getStatus.mock.calls.length
    const saved = await store.importLocalConfig({
      sourcePath: '/tmp/ai.env',
      allowExternal: true,
    })
    expect(saved).toEqual(imported)
    expect(store.role).toBe('chat')
    expect(api.copilot.getStatus.mock.calls.length).toBeGreaterThan(callsBefore)
  })
})
