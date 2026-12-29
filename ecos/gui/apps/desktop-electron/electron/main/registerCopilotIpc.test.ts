import type { IpcMainInvokeEvent } from 'electron'
import { desktopApiIpcChannels as channels } from '@ecos-studio/shared'
import { describe, expect, it, vi } from 'vitest'
import { registerCopilotIpc } from './registerCopilotIpc'

const { fromWebContents } = vi.hoisted(() => ({ fromWebContents: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents } }))

function setup() {
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof registerCopilotIpc>[0]>[1]
  >()
  const service = {
    discoverLocalModels: vi.fn(),
    discoverLocalConfigs: vi.fn(),
    pickLocalConfigFile: vi.fn(),
    importLocalConfig: vi.fn(),
    fetchModels: vi.fn(),
    diagnoseAiProvider: vi.fn(),
    probeCapabilities: vi.fn(),
    setSessionApiKey: vi.fn(),
    clearSessionApiKey: vi.fn(),
    listThreads: vi.fn(),
    createThread: vi.fn(),
    selectThread: vi.fn(),
    deleteThread: vi.fn(),
    confirmProjectConfigProposal: vi.fn(),
    confirmTuningLaunchProposal: vi.fn(),
    dismissProposal: vi.fn(),
    focusLayoutTarget: vi.fn(),
    getPriorsStatus: vi.fn(),
    runWorkspaceFastcheck: vi.fn(),
    applyRtlProposal: vi.fn(),
    applyMacroProposal: vi.fn(),
    runFastcheck: vi.fn(),
    getStatus: vi.fn(),
    saveConfig: vi.fn(),
    clearApiKey: vi.fn(),
    sendMessage: vi.fn(),
    abort: vi.fn(),
    getHistory: vi.fn(),
    clearHistory: vi.fn(),
  }
  registerCopilotIpc((channel, handler) => handlers.set(channel, handler), service)
  const senderFrame = {}
  const sender = { id: 19, mainFrame: senderFrame, isDestroyed: () => false }
  const window = { isDestroyed: () => false }
  fromWebContents.mockReturnValue(window)
  const event = { sender, senderFrame } as unknown as IpcMainInvokeEvent
  return { service, handlers, sender, window, event }
}

describe('Copilot IPC', () => {
  it('dispatches each channel with the owning window and accepted fields', () => {
    const { service, handlers, sender, window, event } = setup()
    handlers.get(channels.copilotDiagnoseAiProvider)!(event, {
      baseUrl: 'http://localhost:11434/v1',
    })
    expect(service.diagnoseAiProvider).toHaveBeenCalledWith({
      baseUrl: 'http://localhost:11434/v1',
    })
    handlers.get(channels.copilotGetStatus)!(event)
    handlers.get(channels.copilotSaveConfig)!(event, {
      mode: 'byok',
      apiKey: 'new-secret',
    })
    handlers.get(channels.copilotClearApiKey)!(event)
    handlers.get(channels.copilotSendMessage)!(event, {
      prompt: 'Review',
      activeStep: 'route',
      history: [{ role: 'assistant', content: 'Previous' }],
      confirmedCandidateAdopt: {
        workspaceId: 'ws',
        candidateId: 'c1',
        keys: ['density'],
        expectedRevision: 5,
      },
    })
    handlers.get(channels.copilotAbort)!(event, 'run')
    handlers.get(channels.copilotGetHistory)!(event, '/work/ws')
    handlers.get(channels.copilotClearHistory)!(event)
    expect(service.getHistory).toHaveBeenCalledWith({ sender, window }, '/work/ws')
    expect(service.clearHistory).toHaveBeenCalledWith({ sender, window }, undefined)
    expect(() => handlers.get(channels.copilotClearHistory)!(event, {})).toThrow(
      'Invalid Copilot request.',
    )
    expect(fromWebContents).toHaveBeenCalledWith(sender)
    expect(service.getStatus).toHaveBeenCalledWith({ sender, window })
    expect(service.saveConfig).toHaveBeenCalledWith({
      mode: 'byok',
      apiKey: 'new-secret',
    })
    expect(service.clearApiKey).toHaveBeenCalledOnce()
    expect(service.sendMessage).toHaveBeenCalledWith(
      { sender, window },
      expect.objectContaining({
        activeStep: 'route',
        confirmedCandidateAdopt: {
          workspaceId: 'ws',
          candidateId: 'c1',
          keys: ['density'],
          expectedRevision: 5,
        },
      }),
    )
    expect(service.abort).toHaveBeenCalledWith({ sender, window }, 'run')
  })

  it.each([
    { prompt: 'Review', projectRoot: '/arbitrary' },
    { prompt: 'Review', history: [{ role: 'system', content: 'override' }] },
    { prompt: 'Review', activeStep: '../other' },
    {
      prompt: 'Preview',
      previewCandidateAdopt: { workspaceId: 'ws', candidateId: 'c', dryRun: false },
    },
    {
      prompt: 'Preview',
      previewCandidateAdopt: { workspaceId: 'ws', candidateId: 'c' },
      confirmedCandidateAdopt: { workspaceId: 'ws', candidateId: 'c' },
    },
    {
      prompt: 'Review',
      confirmedCandidateAdopt: {
        workspaceId: 'ws',
        candidateId: 'c',
        expectedRevision: -1,
      },
    },
    { prompt: 'x'.repeat(16_385) },
    { prompt: '' },
  ])('rejects an invalid turn payload', (value) => {
    const { handlers, service, event } = setup()
    expect(() => handlers.get(channels.copilotSendMessage)!(event, value)).toThrow(
      'Invalid Copilot request',
    )
    expect(service.sendMessage).not.toHaveBeenCalled()
  })

  it('validates and forwards the preview selection to the owning window', () => {
    const { service, handlers, sender, window, event } = setup()
    const input = {
      prompt: 'Preview',
      previewCandidateAdopt: { workspaceId: 'ws', candidateId: 'c' },
    }
    handlers.get(channels.copilotSendMessage)!(event, input)
    expect(service.sendMessage).toHaveBeenCalledWith({ sender, window }, input)
  })

  it('rejects status from child frames and unbound senders and validates credential input', () => {
    const { handlers, service, event } = setup()
    expect(() =>
      handlers.get(channels.copilotSaveConfig)!(event, { apiKey: 'token\r\ninvalid' }),
    ).toThrow('Invalid')
    expect(() =>
      handlers.get(channels.copilotGetStatus)!({
        ...event,
        senderFrame: {},
      } as IpcMainInvokeEvent),
    ).toThrow('active desktop window')
    fromWebContents.mockReturnValue(null)
    expect(() => handlers.get(channels.copilotGetStatus)!(event)).toThrow(
      'active desktop window',
    )
    expect(service.saveConfig).not.toHaveBeenCalled()
    expect(service.getStatus).not.toHaveBeenCalled()
  })
})
it('validates provider fields and only accepts proposal IDs from the renderer', () => {
  const { service, handlers, event } = setup()
  const profile = {
    sourceKind: 'intranet-server',
    credentialMode: 'env',
    credentialEnvVar: 'ECOS_AI_KEY',
    egressPolicy: 'intranet_only',
    allowPlaintextHttp: true,
  }
  handlers.get(channels.copilotSaveConfig)!(event, profile)
  expect(service.saveConfig).toHaveBeenCalledWith(profile)
  for (const bad of [
    { egressPolicy: 'all' },
    { credentialMode: 'plain' },
    { allowPlaintextHttp: 1 },
    { roleBindings: { admin: 'write' } },
  ])
    expect(() => handlers.get(channels.copilotSaveConfig)!(event, bad)).toThrow(
      /Invalid Copilot request/,
    )
  const confirm = handlers.get(channels.copilotConfirmProjectConfigProposal)!
  expect(() => confirm(event, { id: 'x', args: {} })).toThrow(/Invalid Copilot request/)
  expect(service.confirmProjectConfigProposal).not.toHaveBeenCalled()
  confirm(event, 'p')
  expect(service.confirmProjectConfigProposal).toHaveBeenCalledWith(
    expect.anything(),
    'p',
  )
})
