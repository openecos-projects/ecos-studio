import { DEFAULT_AGENT_PRIORS_DOCUMENT } from '@ecos/ai-core'
import { focusLayoutTarget } from './copilotVisualActions'
import { writeFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CopilotStreamEvent } from '@ecos-studio/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workspaceWindowRegistry } from '../workspaceWindowRegistry'
import { CopilotHistoryStore } from './copilotHistoryStore'
import { CopilotService } from './copilotService'

let path: string
let serviceUnderTest: CopilotService | undefined
beforeEach(async () => {
  path = await realpath(await mkdtemp(join(tmpdir(), 'copilot-workspace-')))
})
afterEach(async () => {
  // A provider call can settle before the final history write finishes.
  await serviceUnderTest?.dispose()
  serviceUnderTest = undefined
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
      command: '/bin/ecos-agent',
      launch: {
        command: '/bin/ecos-agent',
        prefixArgs: ['mcp'],
        source: 'path',
        version: '0.1.0',
        contractMajor: 1,
        contractDigest: 'a'.repeat(64),
      },
      commandSource: 'shim',
      eccVersion: '1',
      prerequisitesReady: true,
      missingPrerequisites: [],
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
  serviceUnderTest = new CopilotService(options)
  return {
    service: serviceUnderTest,
    options,
    settings,
    secrets,
    first,
    second,
  }
}

describe('Copilot main service', () => {
  it('blocks turns before launching an adapter and exposes missing prerequisites', async () => {
    const { service, options, first } = setup()
    const status = await options.getEccStatus()
    options.getEccStatus = async () => ({
      ...status,
      availability: 'prerequisites_missing',
      prerequisitesReady: false,
      missingPrerequisites: ['slang'],
    })
    expect((await service.getStatus(first.caller)).eccMcp.missingPrerequisites).toEqual([
      'slang',
    ])
    service.sendMessage(first.caller, { prompt: 'review' })
    await vi.waitFor(() =>
      expect(first.events).toEqual([
        expect.objectContaining({ type: 'turn.error', missingPrerequisites: ['slang'] }),
      ]),
    )
    expect(options.local.run).not.toHaveBeenCalled()
    expect(options.byok.run).not.toHaveBeenCalled()
  })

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
      expect(turn.launch?.command).toBe('/bin/ecos-agent')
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
    await service.saveConfig({
      sourceKind: 'local-cli',
      egressPolicy: 'external_allowed',
    })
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
  const { service, options, first, second, settings, secrets } = setup()
  const key = 'opaque-current-key'
  await settings.set('copilot.config', { mode: 'local-cli' })
  await secrets.setApiKey(key)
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

it('defaults to local-only, handles session secrets without keyring, and enforces offline and CLI restrictions', async () => {
  const {
    service,
    options,
    settings,
    secrets,
    first: { caller, events },
  } = setup()
  secrets.encryptionAvailable.mockReturnValue(false)
  const status = await service.getStatus(caller)
  expect(status.config.egressPolicy).toBe('local_only')
  await service.setSessionApiKey('temp-private')
  service.sendMessage(caller, { prompt: 'test' })
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe('turn.completed'))
  expect(options.byok.run).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    'temp-private',
  )
  expect(JSON.stringify(settings.set.mock.calls)).not.toContain('temp-private')
  expect(secrets.getApiKey).not.toHaveBeenCalled()
  await service.clearSessionApiKey()
  await service.saveConfig({
    sourceKind: 'local-cli',
    egressPolicy: 'intranet_only',
    experienceMode: 'expert',
  })
  service.sendMessage(caller, { prompt: 'blocked' })
  await vi.waitFor(() =>
    expect(events.at(-1)).toMatchObject({
      type: 'turn.error',
      message: expect.stringContaining('公网'),
    }),
  )
  expect(options.local.run).not.toHaveBeenCalled()
  await service.saveConfig({ sourceKind: 'offline' })
  service.sendMessage(caller, { prompt: 'diagnosis' })
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe('turn.completed'))
  expect(options.byok.run).toHaveBeenCalledTimes(1)
  expect((await service.getStatus(caller)).config.policy).toBe('read-only')
})
it.each(['ecc_tune_session', 'ecc_project_configure'] as const)(
  'rechecks permissions and consumes %s confirmations only once',
  async (tool) => {
    const { service, options, first, second } = setup()
    const tuning = tool === 'ecc_tune_session'
    const policy = tuning ? 'candidate' : 'workspace-write'
    await service.saveConfig({ policy, mode: 'byok' })
    const client = {
      initialize: vi.fn(async () => [{ name: tool, inputSchema: {} }]),
      callTool: vi.fn(async () => ({})),
      close: vi.fn(async () => {}),
    }
    options.connectProposal = () => client
    vi.mocked(options.byok.run).mockImplementation(async (turn) => {
      for (const id of ['p', 'd'])
        turn.emit({
          type: tuning ? 'tuning_launch.proposal' : 'project_config.proposal',
          proposal: {
            id,
            tool,
            args: { workspaceId: 'ws', action: tuning ? 'start' : 'configure' },
            status: 'pending',
            summary: 'change',
          },
        })
    })
    service.sendMessage(first.caller, { prompt: 'preview' })
    await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
    await expect(service.confirmProposal(second.caller, 'p')).rejects.toThrow(
      /Proposal unavailable/,
    )
    service.dismissProposal(first.caller, 'd')
    await expect(service.confirmProposal(first.caller, 'd')).rejects.toThrow(
      /Proposal unavailable/,
    )
    await service.saveConfig({ policy: 'read-only' })
    await expect(service.confirmProposal(first.caller, 'p')).rejects.toThrow(
      /Proposal unavailable/,
    )
    expect(client.callTool).not.toHaveBeenCalled()
    await service.saveConfig({ policy })
    await Promise.allSettled([
      service.confirmProposal(first.caller, 'p'),
      service.confirmProposal(first.caller, 'p'),
    ])
    if (tuning) {
      // Missing runner must never delegate a desktop job to standalone MCP.
      expect(client.callTool).not.toHaveBeenCalled()
    } else {
      expect(client.callTool).toHaveBeenCalledExactlyOnceWith(
        tool,
        expect.objectContaining({ workspaceId: 'ws' }),
      )
    }
  },
)
it('keeps selected history per workspace and confirms the active native layout target', async () => {
  const {
    service,
    options,
    first: { caller, events },
  } = setup()
  const thread = await service.createThread(caller, 'RTL')
  await service.saveConfig({ sourceKind: 'offline' })
  service.sendMessage(caller, { prompt: 'review' })
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe('turn.completed'))
  expect(await service.getHistory(caller)).toHaveLength(1)
  await service.selectThread(caller, 'default')
  expect(await service.getHistory(caller)).toHaveLength(0)
  await service.deleteThread(caller, thread.id)
  expect(await service.listThreads(caller)).toHaveLength(1)
  options.viewer = {
    isOpen: vi.fn().mockResolvedValue({ open: false }),
    open: vi.fn(),
    visualFocusTarget: vi.fn().mockResolvedValue({ focused: true }),
  }
  await service.focusLayoutTarget(
    caller,
    { kind: 'point', xUm: 2, yUm: 3 },
    { dbuPerMicron: 2000, step: 'route' },
  )
  expect(options.viewer.visualFocusTarget).toHaveBeenCalledWith(
    expect.objectContaining({
      projectPath: path,
      kind: 'bbox',
      target: '2000 4000 6000 8000',
    }),
  )
})
it('resolves headless credentials only in main and uses the selected role', async () => {
  const { service, options, first, settings, secrets } = setup()
  secrets.encryptionAvailable.mockReturnValue(false)
  vi.stubEnv('ECOS_AI_TEST', 'value-from-env')
  try {
    const credentialFilePath = join(path, 'private')
    await writeFile(credentialFilePath, 'value-from-file', { mode: 0o600 })
    for (const credentialMode of ['env', 'file'] as const) {
      await service.saveConfig({
        sourceKind: 'intranet-server',
        baseUrl: 'https://10.0.0.1/v1',
        egressPolicy: 'intranet_only',
        credentialMode,
        credentialEnvVar: 'ECOS_AI_TEST',
        credentialFilePath,
        model: 'chat',
        roleBindings: { coding_repair: 'coder' },
      })
      first.events.length = 0
      service.sendMessage(first.caller, { prompt: 'review', role: 'coding_repair' })
      await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
      expect(options.byok.run).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ model: 'coder' }),
        'value-from-' + credentialMode,
      )
    }
    expect(secrets.getApiKey).not.toHaveBeenCalled()
    expect(
      JSON.stringify([settings.set.mock.calls, await service.getStatus(first.caller)]),
    ).not.toContain('value-from-')
  } finally {
    vi.unstubAllEnvs()
  }
})
it('preserves native bbox units and validates canonical target kinds', () => {
  expect(
    focusLayoutTarget({ kind: 'bbox', x1: 0, y1: 3, x2: 100, y2: 230 }),
  ).toMatchObject({ target: '0 3 100 230' })
  for (const kind of ['net', 'instance'] as const)
    expect(focusLayoutTarget({ kind, name: 'clk', stepId: 'cts' })).toMatchObject({
      step: 'cts',
      kind,
      target: 'clk',
    })
  expect(focusLayoutTarget({ kind: 'drc', rule: 'M1', index: 0 })).toMatchObject({
    kind: 'drc',
    target: '#0',
  })
  expect(() => focusLayoutTarget({ kind: 'point', xUm: Infinity, yUm: 2 })).toThrow(
    'Invalid Chip Viewer',
  )
})

it('keeps calibrated guidance available offline and passes the same mode, priors and redacted snapshot into BYOK', async () => {
  const { service, options, first, secrets } = setup()
  const file = join(path, 'priors.json')
  await writeFile(
    file,
    JSON.stringify({
      ...DEFAULT_AGENT_PRIORS_DOCUMENT,
      release_id: 'lab',
      playbook_hints: {
        ...DEFAULT_AGENT_PRIORS_DOCUMENT.playbook_hints,
        hold_bloat_advice: 'custom hint password=hidden',
      },
      extensions: { privateNotes: 'main-only' },
    }),
  )
  await service.saveConfig({
    sourceKind: 'offline',
    agentPriorsPath: file,
    experienceMode: 'expert',
  })
  const status = await service.getPriorsStatus(first.caller)
  expect(status.experienceMode).toBe('expert')
  expect(status.diagnosis?.hints.holdBloatAdvice).toContain('custom hint')
  expect(JSON.stringify(status)).not.toMatch(/hidden|main-only/)
  expect(secrets.getApiKey).not.toHaveBeenCalled()
  await service.saveConfig({
    sourceKind: 'local-discovered',
    model: 'local',
    apiKey: 'private-secret-123',
  })
  const result = await service.saveConfig({ experienceMode: 'beginner' })
  expect(result.policy).toBe('read-only')
  service.sendMessage(first.caller, {
    prompt: 'private-secret-123',
    history: [{ role: 'assistant', content: 'password=hidden' }],
  })
  await vi.waitFor(() => expect(options.byok.run).toHaveBeenCalledOnce())
  const [turn] = vi.mocked(options.byok.run).mock.calls[0]
  expect(turn).toMatchObject({
    experienceMode: 'beginner',
    policy: 'read-only',
    priors: { sourceReleaseId: 'lab', active: true },
  })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
  expect(turn.snapshot).toContain('manifest=')
  expect(turn.snapshot).not.toContain('<workspace_snapshot>')
  expect(JSON.stringify(turn.request)).not.toMatch(/private-secret-123|hidden/)
})

it('launches a confirmed desktop tuning proposal once without a second MCP run', async () => {
  const { service, options, first } = setup()
  await service.saveConfig({ policy: 'candidate', mode: 'byok' })
  const launch = vi.fn(async () => 'tune-1')
  options.launchTuning = launch
  const callTool = vi.fn()
  options.connectProposal = () => ({
    initialize: async () => [{ name: 'ecc_tune_session', inputSchema: {} }],
    callTool,
    close: vi.fn(),
  })
  vi.mocked(options.byok.run).mockImplementation(async (turn) => {
    turn.emit({
      type: 'tuning_launch.proposal',
      proposal: {
        id: 'p',
        tool: 'ecc_tune_session',
        status: 'pending',
        summary: 'tune',
        args: { workspaceId: 'ws', action: 'start' },
      },
    })
  })
  service.sendMessage(first.caller, { prompt: 'preview' })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
  await expect(service.confirmTuningLaunchProposal(first.caller, 'p')).resolves.toBe(
    'tune-1',
  )
  await expect(service.confirmTuningLaunchProposal(first.caller, 'p')).rejects.toThrow(
    'Proposal unavailable',
  )
  expect(launch).toHaveBeenCalledExactlyOnceWith(
    1,
    '/project',
    expect.objectContaining({ id: 'p' }),
  )
  expect(callTool).not.toHaveBeenCalled()
})

it('publishes and records local PPA evidence without an online provider', async () => {
  const { service, options, first } = setup()
  const { TimingEstimateService } = await import('../timingEstimateService')
  const { analyzePostSynthTiming } = await import('@ecos/ai-core')
  const measurement = (
    await import('../../../../../packages/ai-core/src/__tests__/timing.json')
  ).default as import('@ecos/ai-core').EccTimingMeasurementV1
  const timing = new TimingEstimateService({
    executable: () => null,
    environment: () => ({}),
  })
  options.timingEstimate = timing
  vi.spyOn(timing, 'run').mockResolvedValue({
    measurement,
    timingAnalysis: analyzePostSynthTiming({ measurement }),
    physicalEstimate: null,
    fit: null,
    mode: 'combined',
    snapshotId: 'id',
  })
  await service.saveConfig({ sourceKind: 'offline' })
  service.sendMessage(first.caller, { prompt: '检查 Fmax 和关键路径' })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.completed'))
  expect(first.events).toContainEqual(
    expect.objectContaining({
      type: 'ppa.estimate',
      estimate: expect.objectContaining({ verifiedSignoffFmaxMhz: null, fmax: 279.33 }),
    }),
  )
  expect((await service.getHistory(first.caller, path)).at(-1)?.ppa?.path?.endpoint).toBe(
    'b/D',
  )
  expect(options.byok.run).not.toHaveBeenCalled()
})

it.each(['rejected', 'emitted'])(
  'projects a single %s provider failure and keeps private data out of history',
  async (kind) => {
    const { service, first, options } = setup()
    const key = 'opaque-session-credential'
    await service.saveConfig({ mode: 'byok', apiKey: key })
    const identity = {
      schema_version: 1,
      occurrence_id: 'err_12345678',
      code: 'ai.provider.stream_interrupted',
      category: 'external_dependency',
      retryable: true,
      retry_mode: 'transient',
      request_id: 'req-upstream',
    } as const
    const failure = {
      message: 'hidden-response-body ' + key,
      ecos_error: {
        ...identity,
        message: 'hidden-provider-body ' + key,
        details: { body: 'hidden-json', accessToken: key },
        field_errors: [{ path: 'response', code: 'body', message: 'hidden-field' }],
      },
    }
    vi.mocked(options.byok.run).mockImplementation(async (turn) => {
      if (kind === 'emitted') turn.emit({ type: 'turn.error', ...failure })
      else
        throw Object.assign(new Error(failure.message), {
          ecos_error: failure.ecos_error,
        })
    })
    service.sendMessage(first.caller, { prompt: 'Review' })
    await vi.waitFor(() =>
      expect(first.events.at(-1)).toMatchObject({
        type: 'turn.error',
        ecos_error: identity,
      }),
    )
    expect(first.events.filter((event) => event.type === 'turn.error')).toHaveLength(1)
    const history = await service.getHistory(first.caller, path)
    expect(history.at(-1)).toMatchObject({ state: 'error', error: expect.any(String) })
    const serialized = JSON.stringify([first.events, history])
    expect(serialized).not.toContain(key)
    expect(serialized).not.toMatch(/hidden-|field_errors|accessToken/)
  },
)

it('omits invalid envelopes and unstructured provider response text', async () => {
  const { service, first, options } = setup()
  await service.saveConfig({ mode: 'byok', apiKey: 'private-secret-123' })
  vi.mocked(options.byok.run).mockRejectedValue(
    Object.assign(new Error('hidden-body'), {
      ecos_error: { code: 'ai.provider.invalid', message: 'hidden-envelope' },
    }),
  )
  service.sendMessage(first.caller, { prompt: 'Review' })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
  expect(first.events.at(-1)).not.toHaveProperty('ecos_error')
  expect(JSON.stringify(first.events)).not.toContain('hidden-')
})

it('never forwards credential resolver exceptions before a key has been resolved', async () => {
  const { service, first, settings } = setup()
  settings.get.mockRejectedValue(new Error('hidden-profile-error'))
  service.sendMessage(first.caller, { prompt: 'Review' })
  await vi.waitFor(() => expect(first.events.at(-1)?.type).toBe('turn.error'))
  expect(JSON.stringify(first.events)).not.toContain('hidden-profile-error')
})

it('clears credential fields that belong to a different credential mode', async () => {
  const { service, settings, first } = setup()
  await settings.set('copilot.config', {
    mode: 'byok',
    credentialMode: 'env',
    credentialEnvVar: 'ECOS_AI_API_KEY',
    credentialFilePath: 'ECOS_AI_API_KEY',
  })
  await expect(service.getStatus(first.caller)).resolves.toMatchObject({
    config: {
      credentialMode: 'env',
      credentialFilePath: '',
      credentialEnvVar: 'ECOS_AI_API_KEY',
    },
  })
  await expect(
    service.saveConfig({
      credentialMode: 'file',
      credentialFilePath: '/tmp/model-key',
      credentialEnvVar: 'ECOS_AI_API_KEY',
    }),
  ).resolves.toMatchObject({ credentialFilePath: '/tmp/model-key', credentialEnvVar: '' })
  await expect(
    service.saveConfig({
      credentialMode: 'env',
      credentialEnvVar: 'ECOS_AI_API_KEY',
      credentialFilePath: 'ECOS_AI_API_KEY',
    }),
  ).resolves.toMatchObject({
    credentialFilePath: '',
    credentialEnvVar: 'ECOS_AI_API_KEY',
  })
})

it('imports an existing credential file in place without keyring or managed copies', async () => {
  const { service, options, secrets, settings } = setup()
  secrets.encryptionAvailable.mockReturnValue(false)
  options.credentialsDir = join(path, 'copies')
  const file = join(path, 'credential')
  const sourcePath = join(path, 'service.json')
  const secret = crypto.randomUUID()
  await writeFile(file, secret, { mode: 0o600 })
  await writeFile(
    sourcePath,
    JSON.stringify({
      baseUrl: 'http://localhost:8000/v1',
      model: 'local',
      apiKeyFile: file,
    }),
  )
  const saved = await service.importLocalConfig({ sourcePath })
  expect(saved).toMatchObject({
    credentialMode: 'file',
    credentialFilePath: file,
    model: 'local',
  })
  expect(secrets.setApiKey).not.toHaveBeenCalled()
  expect(JSON.stringify(settings.set.mock.calls)).not.toContain(secret)
  await expect(readFile(options.credentialsDir)).rejects.toMatchObject({ code: 'ENOENT' })
})
