import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CopilotStreamEvent } from '@ecos-studio/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workspaceWindowRegistry } from '../workspaceWindowRegistry'
import { CopilotHistoryStore } from './copilotHistoryStore'
import { CopilotService } from './copilotService'

let path: string
beforeEach(async () => {
  path = await realpath(await mkdtemp(join(tmpdir(), 'copilot-workspace-')))
})
afterEach(async () => {
  workspaceWindowRegistry.clearAll()
  await rm(path, { recursive: true, force: true })
})

function setup() {
  let config: unknown = null
  let key: string | null = null
  const settings = {
    get: vi.fn(async () => config),
    set: vi.fn(async (_name, value) => {
      config = value
    }),
  }
  const secrets = {
    encryptionAvailable: vi.fn(() => true),
    hasApiKey: vi.fn(async () => Boolean(key)),
    getApiKey: vi.fn(async () => key),
    setApiKey: vi.fn(async (input: string) => {
      key = input
    }),
    clearApiKey: vi.fn(async () => {
      key = null
    }),
  }
  const options: ConstructorParameters<typeof CopilotService>[0] = {
    settings: settings as ConstructorParameters<typeof CopilotService>[0]['settings'],
    secrets,
    history: new CopilotHistoryStore(join(path, 'userdata')),
    local: {
      probe: async (tool) => ({
        tool,
        availability: 'ready',
        command: tool,
        version: '1.0',
        detail: null,
      }),
      run: vi.fn(),
    },
    byok: { run: vi.fn() },
    getEccStatus: async () => ({
      availability: 'ready',
      command: '/ecc',
      commandSource: 'shim',
      eccVersion: '1',
      mcpSupported: true,
      detail: null,
      defaultCloudUrl: 'https://factory.openecos.com/eda',
      defaultTokenEnv: 'ECC_API_TOKEN',
    }),
    getAuthorizedWorkspacePath: vi.fn(async () => path),
    discoverProject: vi.fn(async () => ({
      projectRoot: '/project',
      projectId: 'project',
    })),
    findWorkspaceId: async () => 'ws',
    getEnv: async () => ({
      BYOK_FROM_PARENT: 'private-secret-123',
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'different',
      DEEPSEEK_API_KEY: 'another-key',
      ECOS_AI_PRIVATE: 'headless-only',
    }),
  }
  const makeCaller = (id: number) => {
    const events: CopilotStreamEvent[] = []
    const caller = {
      window: {
        isDestroyed: () => false,
        isMinimized: () => false,
        focus: vi.fn(),
        restore: vi.fn(),
        show: vi.fn(),
      },
      sender: {
        id,
        isDestroyed: () => false,
        send: vi.fn((_channel, payload: CopilotStreamEvent) => events.push(payload)),
      },
    }
    return { caller, events }
  }
  const first = makeCaller(1)
  const second = makeCaller(2)
  workspaceWindowRegistry.register(path, first.caller.window)
  return {
    service: new CopilotService(options),
    options,
    settings,
    secrets,
    first,
    second,
  }
}

describe('Copilot main service', () => {
  it('exposes discovered models and runs loopback without reading a keyring', async () => {
    const { service, options, secrets, first } = setup()
    const baseUrl = 'http://127.0.0.1:11434/v1'
    const model = 'local'
    options.discoverLocalModels = async () => [
      {
        providerLabel: 'Ollama',
        baseUrl,
        model,
        transport: 'openai-compatible',
        requiresApiKey: false,
        networkScope: 'loopback',
        status: 'ready',
      },
    ]
    secrets.encryptionAvailable.mockReturnValue(false)
    expect((await service.getStatus(first.caller)).localModels?.[0]).toMatchObject({
      baseUrl,
      model,
    })
    await service.saveConfig({ mode: 'byok', baseUrl, model })
    service.sendMessage(first.caller, { prompt: 'hello' })
    await vi.waitFor(() =>
      expect(options.byok.run).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ baseUrl }),
        null,
      ),
    )
    expect(secrets.getApiKey).not.toHaveBeenCalled()
  })

  it('keeps main-only credentials out of status and drops them on an endpoint change', async () => {
    const { service, options, first, settings } = setup()
    const baseUrl = 'http://127.0.0.1:11434/v1'
    await service.saveConfig({ mode: 'byok', baseUrl, model: 'local' })
    await service.useCredential(
      baseUrl,
      { kind: 'session_memory', profileId: 'test' },
      'private-session-value',
    )
    service.sendMessage(first.caller, { prompt: 'hello' })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
    expect(options.byok.run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'private-session-value',
    )
    expect(
      JSON.stringify([await service.getStatus(first.caller), settings.set.mock.calls]),
    ).not.toContain('private-session-value')
    await service.saveConfig({ baseUrl: baseUrl + '/other' })
    await service.saveConfig({ baseUrl })
    service.sendMessage(first.caller, { prompt: 'hello' })
    await vi.waitFor(() =>
      expect(options.byok.run).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        null,
      ),
    )
  })

  it('binds RTL and macro confirms to the window and original revision and only records summaries', async () => {
    const { service, options, first, second } = setup()
    await service.saveConfig({
      mode: 'byok',
      policy: 'workspace-write',
      baseUrl: 'http://localhost:1234',
    })
    const result = {
      ok: false as const,
      code: 'FILE_CONTENT_CHANGED' as const,
      currentSha256: 'b'.repeat(64),
      message: 'Source file changed on disk since diff was generated.',
    }
    options.applyRtlPatch = vi.fn().mockResolvedValue(result)
    options.importMacro = vi.fn().mockResolvedValue(undefined)
    vi.mocked(options.byok.run).mockImplementation(async (turn) => {
      turn.emit({
        type: 'rtl.proposal',
        proposal: {
          id: 'r',
          projectRoot: '/project',
          path: 'top.v',
          baseSha256: 'a'.repeat(64),
          nextSha256: 'c'.repeat(64),
          proposedContent: 'long HDL blob',
          unifiedDiff: 'diff',
          addedLines: 1,
          removedLines: 0,
          summary: 'top.v edit',
          fastcheck: null,
          status: 'pending',
        },
      })
      const macro = {
        id: 'm',
        workspaceId: 'ws',
        expectedRevision: 6,
        dbuPerMicron: 1000,
        placements: [],
        beforePlacements: [],
        dieArea: { lx: 0, ly: 0, hx: 1, hy: 1 },
        coreArea: null,
        validation: { blockingCount: 0, warningCount: 0, passed: true, issues: [] },
        summary: 'move',
        status: 'pending' as const,
        tclContent: 'tcl',
      }
      turn.emit({ type: 'macro.proposal', proposal: macro })
      turn.emit({
        type: 'macro.proposal',
        proposal: {
          ...macro,
          id: 'blocked',
          validation: { ...macro.validation, blockingCount: 1, passed: false },
        },
      })
    })
    service.sendMessage(first.caller, { prompt: 'preview' })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
    await expect(service.applyRtlProposal(second.caller, 'r')).rejects.toThrow(
      /Proposal unavailable/,
    )
    expect(await service.applyRtlProposal(first.caller, 'r')).toEqual(result)
    await expect(service.applyRtlProposal(first.caller, 'r')).rejects.toThrow(
      /Proposal unavailable/,
    )
    await expect(service.applyMacroProposal(first.caller, 'blocked')).rejects.toThrow(
      /cannot be applied/,
    )
    await service.applyMacroProposal(first.caller, 'm')
    expect(options.importMacro).toHaveBeenCalledExactlyOnceWith(
      path,
      expect.objectContaining({ expectedRevision: 6, tclContent: 'tcl' }),
    )
    const history = await service.getHistory(first.caller)
    expect(history[0]?.proposalSummaries).toHaveLength(3)
    expect(JSON.stringify(history)).not.toContain('long HDL blob')
  })

  it('keeps API keys out of settings and status and resolves context per window', async () => {
    const { service, first, second, settings, secrets } = setup()
    const config = await service.saveConfig({
      mode: 'byok',
      apiKey: 'private-secret-123',
    })
    expect(config).toMatchObject({ hasApiKey: true, encryptionAvailable: true })
    expect(config).not.toHaveProperty('apiKey')
    expect(settings.set).toHaveBeenCalledWith(
      'copilot.config',
      expect.not.objectContaining({ apiKey: expect.anything() }),
    )
    expect(secrets.setApiKey).toHaveBeenCalledWith('private-secret-123')
    await expect(service.getStatus(first.caller)).resolves.toMatchObject({
      activeContext: { workspacePath: path, projectRoot: '/project', workspaceId: 'ws' },
    })
    await expect(service.getStatus(second.caller)).resolves.toMatchObject({
      activeContext: { workspacePath: null, projectRoot: null },
    })
    await expect(service.clearApiKey()).resolves.toMatchObject({ hasApiKey: false })
  })

  it('saves a valid endpoint and clears the API key when the persisted URL is corrupted', async () => {
    const { service, settings, secrets } = setup()
    await settings.set('copilot.config', { mode: 'byok', baseUrl: 'not-a-url' })
    await secrets.setApiKey('stale-key')

    const baseUrl = 'https://provider.example/v1'
    await expect(service.saveConfig({ baseUrl })).resolves.toMatchObject({
      baseUrl,
      hasApiKey: false,
    })
    expect(secrets.clearApiKey).toHaveBeenCalledOnce()
    expect(settings.set).toHaveBeenLastCalledWith(
      'copilot.config',
      expect.objectContaining({ baseUrl }),
    )
  })

  it('blocks a workspace registry path without a matching main-process scope', async () => {
    const { service, first, options } = setup()
    vi.mocked(options.getAuthorizedWorkspacePath).mockResolvedValue('/different')
    service.sendMessage(first.caller, { prompt: 'hello' })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
    expect(options.discoverProject).not.toHaveBeenCalled()
    expect(options.local.run).not.toHaveBeenCalled()
  })

  it('redacts credentials split across deltas and nested tool output and isolates events', async () => {
    const { service, options, first, second } = setup()
    await service.saveConfig({ mode: 'byok', apiKey: 'private-secret-123' })
    vi.mocked(options.byok.run).mockImplementation(async (turn, _config, key) => {
      expect(key).toBe('private-secret-123')
      expect(turn.env).toEqual({ PATH: '/bin' })
      for (const text of [
        'a private-sec',
        'ret-123 and Bear',
        'er another-value with x-api-key:',
        ' sk-ant-123 and ecc_pat_abc done.',
      ]) {
        turn.emit({ type: 'text.delta', text })
      }
      turn.emit({
        type: 'tool.result',
        id: 'x',
        ok: false,
        durationMs: 1,
        result: { headers: { 'x-api-key': 'another-key' }, prompt: 'private-secret-123' },
      })
      throw new Error('provider failed with sk-another-secret')
    })
    service.sendMessage(first.caller, { prompt: 'Review' })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
    const serialized = JSON.stringify(first.events)
    for (const token of [
      'private-sec',
      'another-value',
      'sk-ant-123',
      'ecc_pat_abc',
      'another-key',
      'sk-another-secret',
    ])
      expect(serialized).not.toContain(token)
    expect(serialized).toContain('[REDACTED]')
    expect(second.events).toEqual([])
  })

  it('holds one turn per window, ignores foreign aborts, then cancels on window close', async () => {
    const { service, options, first, second } = setup()
    vi.mocked(options.local.run).mockImplementation(
      async (_tool, turn) =>
        new Promise((_resolve, reject) => {
          turn.signal.addEventListener('abort', () => reject(turn.signal.reason), {
            once: true,
          })
        }),
    )
    const { runId } = service.sendMessage(first.caller, { prompt: 'Review' })
    expect(() => service.sendMessage(first.caller, { prompt: 'Duplicate' })).toThrow(
      'already running',
    )
    await vi.waitFor(() => expect(options.local.run).toHaveBeenCalledOnce())
    service.abort(second.caller, runId)
    const turn = vi.mocked(options.local.run).mock.calls[0]![1]
    expect(turn.signal.aborted).toBe(false)
    service.clearWindow(first.caller.sender.id)
    await service.dispose()
    expect(first.events.at(-1)?.type).toBe('turn.aborted')
    expect(turn.signal.aborted).toBe(true)
    expect(() => service.sendMessage(first.caller, { prompt: 'Late' })).toThrow(
      'shutting down',
    )
  })

  it('requires a matching one-time preview in the same window', async () => {
    const { service, options, first } = setup()
    await service.saveConfig({ mode: 'byok', policy: 'workspace-write' })
    const selection = {
      workspaceId: 'ws',
      candidateId: 'candidate',
      keys: ['density'],
      expectedRevision: 4,
    }
    const request = { prompt: 'Confirm', confirmedCandidateAdopt: selection }
    service.sendMessage(first.caller, request)
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
    expect(options.byok.run).not.toHaveBeenCalled()
    vi.mocked(options.byok.run)
      .mockImplementationOnce(async (turn) => {
        expect(turn.request.previewCandidateAdopt).toEqual({
          workspaceId: 'ws',
          candidateId: 'candidate',
        })
        turn.emit({
          type: 'candidate.summary',
          candidate: {
            ...selection,
            summary: 'Preview',
            diffPreview: {},
            requiresConfirmation: true,
          },
        })
      })
      .mockImplementationOnce(async (turn) => {
        expect(await turn.canAdopt()).toBe(true)
      })
    service.sendMessage(first.caller, {
      prompt: 'Preview',
      previewCandidateAdopt: { workspaceId: 'ws', candidateId: 'candidate' },
    })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
    service.sendMessage(first.caller, request)
    await vi.waitFor(() => expect(options.byok.run).toHaveBeenCalledTimes(2))
    await vi.waitFor(async () =>
      expect((await service.getStatus(first.caller)).activeRunId).toBeNull(),
    )
    service.sendMessage(first.caller, request)
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
    expect(options.byok.run).toHaveBeenCalledTimes(2)
  })
})

it('persists sanitized completed and errored turns and authorizes history against the active workspace', async () => {
  const { service, options, first, second } = setup()
  const key = 'opaque-current-key'
  await service.saveConfig({ apiKey: key })
  vi.mocked(options.local.run)
    .mockImplementationOnce(async (_tool, turn) => {
      turn.emit({ type: 'text.delta', text: `Found ${key} and Bearer another-secret` })
      turn.emit({
        type: 'visual.capture',
        capture: {
          id: 'shot',
          step: 'route',
          outputPath: join(path, 'route.png'),
          byteLength: 10,
          dataUrl: 'data:image/png;base64,omitted',
        },
      })
    })
    .mockRejectedValueOnce(new Error(`Failed with ${key}`))
  service.sendMessage(first.caller, { prompt: `Inspect ${key}` })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
  service.sendMessage(first.caller, { prompt: 'Try again' })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
  const history = await service.getHistory(first.caller, path)
  expect(history).toMatchObject([
    {
      prompt: 'Inspect [REDACTED]',
      text: 'Found [REDACTED] and [REDACTED]',
      state: 'completed',
      captures: [{ step: 'route', outputPath: join(path, 'route.png') }],
    },
    { state: 'error', error: 'Failed with [REDACTED]' },
  ])
  expect(JSON.stringify(first.events)).not.toContain(key)
  const raw = await readFile(join(path, 'userdata', 'copilot-history.json'), 'utf8')
  expect(raw).not.toMatch(/opaque-current-key|another-secret|dataUrl|omitted/)
  await expect(service.getHistory(second.caller)).resolves.toEqual([])
  await expect(service.getHistory(second.caller, path)).rejects.toThrow(
    'active workspace',
  )
  await expect(service.clearHistory(first.caller, tmpdir())).rejects.toThrow(
    'active workspace',
  )
  await service.clearHistory(first.caller, path)
  await expect(service.getHistory(first.caller)).resolves.toEqual([])
})
