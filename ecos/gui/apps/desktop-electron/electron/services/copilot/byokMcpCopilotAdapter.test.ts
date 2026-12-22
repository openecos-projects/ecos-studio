import { sha256 } from '../rtlPatch'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { samplePng } from './chipViewerMcpBridge.test-helper'
import { createInterface } from 'node:readline'
import { AI_CONTRACT_VERSION, DEFAULT_RESOLVED_AGENT_PRIORS } from '@ecos/ai-core'
import type { CopilotStreamPayload } from '@ecos-studio/shared'
import { describe, expect, it, vi } from 'vitest'
import { ByokMcpCopilotAdapter } from './byokMcpCopilotAdapter'
import { CopilotMcpClient } from './copilotMcpClient'
import { validateCopilotEndpoint } from './copilotProviderStream'
import { copilotProcessFixture } from './copilotProcessFixture.test-helper'
import type { CopilotSpawn, CopilotTurn } from './copilotRuntime'

const context = {
  projectRoot: process.cwd(),
  projectId: 'demo',
  workspacePath: '/work/ws',
  workspaceId: 'ws',
}
const config = {
  baseUrl: 'https://203.0.113.1/v1',
  model: 'engineering',
  byokProvider: 'openai-compatible',
} as const
const adoptTool = {
  name: 'ecc_candidate_adopt',
  inputSchema: {
    type: 'object',
    properties: {
      workspaceId: {},
      candidateId: {},
      dryRun: {},
      expectedRevision: {},
      keys: {},
    },
  },
}

function setup(
  overrides: Partial<CopilotTurn> = {},
  geometry?: ConstructorParameters<typeof ByokMcpCopilotAdapter>[3],
) {
  const events: CopilotStreamPayload[] = []
  const turn: CopilotTurn = {
    context,
    launch: {
      command: '/bin/ecos-agent',
      prefixArgs: ['mcp'],
      source: 'path',
      version: '0.1.0',
      contractMajor: 1,
      contractDigest: 'a'.repeat(64),
    },
    env: {},
    policy: 'workspace-write',
    signal: new AbortController().signal,
    request: { prompt: 'Diagnose', activeStep: 'route' },
    emit: (event) => events.push(event),
    canAdopt: async () => true,
    workspaceStillActive: async () => true,
    ...overrides,
  }
  const viewer = {
    setOverlay: vi.fn(),
    visualFocusTarget: vi.fn(),
    captureViewport: vi.fn(),
  }
  const mcp = {
    initialize: vi.fn().mockResolvedValue([adoptTool]),
    callTool: vi.fn().mockResolvedValue({
      structuredContent: { summary: 'Preview', diff: { density: 0.65 }, revision: 7 },
    }),
    close: vi.fn().mockResolvedValue(undefined),
  }
  const request = vi.fn<typeof fetch>()
  const adapter = new ByokMcpCopilotAdapter(viewer, request, () => mcp, geometry)
  return { turn, viewer, mcp, request, adapter, events }
}

function sse(...events: unknown[]) {
  return new Response(
    events
      .map(
        (event) =>
          `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\r\n\r\n`,
      )
      .join(''),
  )
}
function openAi(delta: unknown, finish_reason: string | null = null) {
  return { choices: [{ index: 0, delta, finish_reason }] }
}
function tool(name: string, args: unknown, id = 'call') {
  return openAi(
    {
      tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }],
    },
    'tool_calls',
  )
}

describe('BYOK MCP adapter', () => {
  it.each([
    { rounds: 8, extraCall: true, answer: 'Timing is met.' },
    { rounds: 1, extraCall: false, answer: 'Slack is negative.' },
    { rounds: 1, extraCall: false, answer: '  ' },
  ])(
    'synthesizes once after $rounds tool rounds (answer "$answer")',
    async ({ rounds, extraCall, answer }) => {
      const { adapter, mcp, turn, request, events } = setup({ policy: 'candidate' })
      const name = 'ecc_tune_session'
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      for (let i = 0; i < rounds; i++)
        request.mockResolvedValueOnce(sse(tool(name, { action: 'status' }, String(i))))
      request
        .mockResolvedValueOnce(
          sse(extraCall ? tool(name, {}, 'excess') : openAi({ content: '  ' }, 'stop')),
        )
        .mockResolvedValueOnce(sse(openAi({ content: answer }, 'stop')))
      await adapter.run(turn, config, 'key')
      expect(mcp.callTool).toHaveBeenCalledTimes(rounds)
      expect(request).toHaveBeenCalledTimes(rounds + 2)
      const body = JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))
      expect(body).not.toHaveProperty('tools')
      expect(
        body.messages.filter((m: { role: string }) => m.role === 'tool'),
      ).toHaveLength(rounds)
      expect(body.messages.at(-1)).toMatchObject({
        role: 'user',
        content: expect.stringContaining('final answer'),
      })
      expect(events.at(-1)).toEqual({
        type: 'text.delta',
        text: answer.trim() || expect.stringContaining('重试'),
      })
    },
  )

  it('does not request recovery if an earlier tool round already emitted text', async () => {
    const { adapter, turn, request, events } = setup()
    request
      .mockResolvedValueOnce(
        sse(
          openAi({ content: 'Preview follows.' }),
          tool('ecc_candidate_adopt', { workspaceId: 'ws', candidateId: 'cand' }),
        ),
      )
      .mockResolvedValueOnce(sse(openAi({}, 'stop')))
    await adapter.run(turn, config, 'key')
    expect(request).toHaveBeenCalledTimes(2)
    expect(events).toContainEqual({ type: 'text.delta', text: 'Preview follows.' })
  })

  it('allows keyless HTTPS intranet use only with explicit authorization', async () => {
    const { adapter, turn, request } = setup()
    const intranet = { ...config, baseUrl: 'https://192.168.10.2/v1' }
    await expect(adapter.run(turn, intranet, null)).rejects.toThrow('API key')
    await expect(
      adapter.run(turn, { ...config, authorizedIntranet: true }, null),
    ).rejects.toThrow('API key')
    request.mockResolvedValueOnce(sse(openAi({ content: 'ready' }, 'stop')))
    await adapter.run(turn, { ...intranet, authorizedIntranet: true }, null)
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization')
  })

  it.each([
    ['ecc_tune_session', 'start', 'tuning_launch', 'budget_confirm'],
    ['ecc_project_configure', 'configure', 'project_config', 'confirm'],
  ])(
    'creates a pending %s proposal without executing it',
    async (name, action, proposalKind) => {
      const { adapter, mcp, turn, request, events } = setup()
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      request
        .mockResolvedValueOnce(sse(tool(name, { action, confirmed: true })))
        .mockResolvedValueOnce(sse(openAi({ content: 'waiting' }, 'stop')))
      await adapter.run(turn, config, 'key')
      expect(mcp.callTool).not.toHaveBeenCalled()
      expect(events).toContainEqual(
        expect.objectContaining({
          type: proposalKind + '.proposal',
          proposal: expect.objectContaining({
            status: 'pending',
            tool: name,
            args: expect.objectContaining({ action, workspaceId: 'ws' }),
          }),
        }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'tool.result',
          ok: true,
          result: expect.objectContaining({
            status: 'proposal_ready',
            requiresConfirmation: true,
          }),
        }),
      )
    },
  )
  it('rejects restricted egress before the provider receives any messages', async () => {
    const { adapter, turn, request } = setup({ egressPolicy: 'local_only' })
    await expect(adapter.run(turn, config, 'key')).rejects.toThrow(/egress/)
    expect(request).not.toHaveBeenCalled()
  })
  it.each([['ecc_param_apply', 'apply', 'param_apply', 'revision']])(
    'blocks %s without a Studio confirmation card',
    async (name, action, proposalKind, guard) => {
      const { adapter, mcp, turn, request, events } = setup()
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      request
        .mockResolvedValueOnce(sse(tool(name, { action, confirmed: true })))
        .mockResolvedValueOnce(sse(openAi({ content: 'Stopped' }, 'stop')))

      await adapter.run(turn, config, 'key')

      expect(mcp.callTool).not.toHaveBeenCalled()
      const error = {
        code: 'PROPOSAL_REQUIRED',
        schemaVersion: AI_CONTRACT_VERSION,
        requiresConfirmation: true,
        proposalKind,
        guard,
      }
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'tool.result',
          ok: false,
          result: expect.objectContaining(error),
        }),
      )
      const { messages } = JSON.parse(String(request.mock.calls[1]?.[1]?.body))
      expect(JSON.parse(messages.at(-1).content)).toMatchObject(error)
    },
  )

  it.each([
    ['ecc_tune_session', 'status'],
    ['ecc_tune_session', 'list'],
    ['ecc_project_configure', 'discover'],
  ])('allows read-only %s %s', async (name, action) => {
    const { adapter, mcp, turn, request, events } = setup({ policy: 'read-only' })
    mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
    request
      .mockResolvedValueOnce(sse(tool(name, { action })))
      .mockResolvedValueOnce(sse(openAi({ content: 'Done' }, 'stop')))

    await adapter.run(turn, config, 'key')

    expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith(name, { action })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool.result', ok: true }),
    )
  })

  it('forces RTL dry run and emits a locally prechecked immutable preview', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rtl-preview-'))
    const content = 'module top; endmodule'
    try {
      const { adapter, mcp, turn, request, events } = setup({
        context: { ...context, projectRoot: root },
      })
      const name = 'ecc_file_patch'
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      mcp.callTool.mockResolvedValue({
        structuredContent: {
          baseSha256: sha256(''),
          nextSha256: sha256(content),
          unifiedDiff: '+module top; endmodule',
          addedLines: 1,
          removedLines: 0,
        },
      })
      request
        .mockResolvedValueOnce(
          sse(tool(name, { path: 'top.sv', content, dryRun: false })),
        )
        .mockResolvedValueOnce(sse(openAi({ content: 'Confirm' }, 'stop')))
      await adapter.run(turn, config, 'key')
      expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith(name, {
        path: 'top.sv',
        content,
        dryRun: true,
      })
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'rtl.proposal',
          proposal: expect.objectContaining({
            proposedContent: content,
            status: 'pending',
          }),
        }),
      )
      await expect(realpath(join(root, 'top.sv'))).rejects.toThrow(/ENOENT/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60000)
  it('renders full local review content when a dry run exceeds the MCP output limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'large-rtl-preview-'))
    try {
      const { adapter, mcp, turn, request, events } = setup({
        context: { ...context, projectRoot: root },
      })
      const name = 'ecc_file_patch',
        content = 'module top;\n//' + 'x'.repeat(20000) + '\nendmodule'
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      mcp.callTool.mockResolvedValue({
        content: [{ type: 'text', text: JSON.stringify({ truncated: true }) }],
      })
      request
        .mockResolvedValueOnce(sse(tool(name, { path: 'top.sv', content })))
        .mockResolvedValueOnce(sse(openAi({ content: 'Confirm' }, 'stop')))
      await adapter.run(turn, config, 'key')
      const event = events.find((e) => e.type === 'rtl.proposal')
      expect(event?.proposal).toMatchObject({
        nextSha256: sha256(content),
        addedLines: 3,
        removedLines: 0,
        unifiedDiff: expect.stringContaining('@@ -0,0 +1,3 @@'),
      })
      expect(event?.proposal.unifiedDiff).toContain(
        '+endmodule\n\\ No newline at end of file',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60000)
  it.each(['set', 'remove', 'import'])(
    'reads placements without forwarding macro %s',
    async (action) => {
      const { adapter, mcp, turn, request, events } = setup(
        { readWorkspaceRevision: async () => 7 },
        async () => ({
          inventory: [
            {
              instance: 'u',
              placed: true,
              orientation: 'R0',
              x: 0,
              y: 0,
              width: 1,
              height: 1,
            },
          ],
          dbuPerMicron: 1000,
          dieArea: { lx: 0, ly: 0, hx: 10, hy: 10 },
          coreArea: null,
        }),
      )
      const name = 'ecc_macro_manage'
      mcp.initialize.mockResolvedValue([{ ...adoptTool, name }])
      mcp.callTool.mockResolvedValue({ structuredContent: { placements: [] } })
      request
        .mockResolvedValueOnce(
          sse(
            tool(name, {
              action,
              workspaceId: 'ws',
              instance: 'u',
              x: 1,
              y: 3,
              orientation: 'R0',
              content: 'placeInstance u 2 2 R0',
            }),
          ),
        )
        .mockResolvedValueOnce(sse(openAi({ content: 'Confirm' }, 'stop')))
      await adapter.run(turn, config, 'key')
      expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith(name, {
        action: 'show',
        workspaceId: 'ws',
      })
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'macro.proposal',
          proposal: expect.objectContaining({ expectedRevision: 7, status: 'pending' }),
        }),
      )
    },
  )
  it.each([
    'http://192.0.2.1/v1',
    'file:///tmp/file',
    'https://user:pass@host.test',
    'https://@host.test',
    'https://169.254.169.254',
    'https://169.254.170.2',
    'https://[fd00:ec2::254]',
    'https://[::ffff:169.254.169.254]',
    'https://metadata.google.internal.',
    'https://host.test\n',
    'https://host.test/?key=plaintext',
  ])('rejects endpoint %s', (endpoint) =>
    expect(() => validateCopilotEndpoint(endpoint)).toThrow(/Copilot endpoint/i),
  )

  it.each([
    'https://host.test/v1',
    'http://127.0.0.1:11434/v1',
    'http://localhost/v1',
    'http://[::1]/v1',
  ])('allows endpoint %s', (endpoint) => {
    expect(validateCopilotEndpoint(endpoint)).toBeInstanceOf(URL)
  })

  it('round-trips OpenAI streamed tool fragments and forces candidate dry run', async () => {
    const { turn, adapter, request, mcp, events } = setup()
    request
      .mockResolvedValueOnce(
        sse(
          openAi({ content: 'Checking. ' }),
          openAi({
            tool_calls: [
              {
                index: 0,
                id: 'adopt',
                function: {
                  name: 'ecc_candidate_adopt',
                  arguments: '{"workspaceId":"ws",',
                },
              },
            ],
          }),
          openAi(
            {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"candidateId":"cand","dryRun":false}' },
                },
              ],
            },
            'tool_calls',
          ),
          '[DONE]',
        ),
      )
      .mockResolvedValueOnce(sse(openAi({ content: 'Preview ready.' }, 'stop'), '[DONE]'))
    await adapter.run(turn, config, 'sk-provider-test')
    expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith('ecc_candidate_adopt', {
      workspaceId: 'ws',
      candidateId: 'cand',
      dryRun: true,
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'candidate.summary',
        candidate: expect.objectContaining({
          candidateId: 'cand',
          expectedRevision: 7,
          requiresConfirmation: true,
          diffPreview: { density: 0.65 },
        }),
      }),
    )
    expect(request.mock.calls[0]?.[0].toString()).toBe(
      'https://203.0.113.1/v1/chat/completions',
    )
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer sk-provider-test' },
      signal: expect.any(AbortSignal),
    })
    const nextBody = JSON.parse(String(request.mock.calls[1]?.[1]?.body))
    expect(nextBody.messages.at(-1)).toMatchObject({
      role: 'tool',
      tool_call_id: 'adopt',
    })
    expect(mcp.close).toHaveBeenCalledOnce()
  })

  it('previews an explicit sweep selection locally and emits a confirmation card', async () => {
    const { turn, adapter, request, mcp, events } = setup({
      request: {
        prompt: 'Preview',
        previewCandidateAdopt: { workspaceId: 'ws', candidateId: 'cand' },
      },
      readWorkspaceRevision: async () => 7,
      canAdopt: async () => false,
    })
    await adapter.run(turn, config, null)
    expect(request).not.toHaveBeenCalled()
    expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith('ecc_candidate_adopt', {
      workspaceId: 'ws',
      candidateId: 'cand',
      expectedRevision: 7,
      dryRun: true,
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'candidate.summary',
        candidate: expect.objectContaining({
          workspaceId: 'ws',
          candidateId: 'cand',
          expectedRevision: 7,
          requiresConfirmation: true,
          adopted: false,
        }),
      }),
    )
  })

  it('adopts only a confirmed workspace selection and skips the LLM during adoption', async () => {
    const { turn, adapter, request, mcp, events } = setup({
      request: {
        prompt: 'I confirm',
        confirmedCandidateAdopt: {
          workspaceId: 'ws',
          candidateId: 'cand',
          expectedRevision: 7,
          keys: ['density'],
        },
      },
    })
    await adapter.run(turn, config, null)
    expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith('ecc_candidate_adopt', {
      workspaceId: 'ws',
      candidateId: 'cand',
      dryRun: false,
      expectedRevision: 7,
      keys: ['density'],
    })
    expect(request).not.toHaveBeenCalled()
    expect(events).toContainEqual(
      expect.objectContaining({
        candidate: expect.objectContaining({
          adopted: true,
          requiresConfirmation: false,
        }),
      }),
    )
    await expect(
      adapter.run({ ...turn, canAdopt: async () => false }, config, null),
    ).rejects.toThrow('workspace changed')
    expect(mcp.callTool).toHaveBeenCalledTimes(1)
  })

  it('routes visual tools to the bound workspace and emits a retry chip when the viewer is closed', async () => {
    const { turn, adapter, request, viewer, events } = setup()
    viewer.captureViewport.mockRejectedValue(
      Object.assign(new Error('closed'), { code: 'VIEWER_NOT_OPEN' }),
    )
    request
      .mockResolvedValueOnce(
        sse(
          tool('chip_viewer_capture_viewport', {
            outputPath: '../../elsewhere.png',
            projectPath: '/wrong',
            width: 320,
            height: 240,
          }),
        ),
      )
      .mockResolvedValueOnce(sse(openAi({ content: 'Open the viewer.' }, 'stop')))
    await adapter.run(turn, { ...config, baseUrl: 'http://127.0.0.1:11434/v1' }, null)
    expect(viewer.captureViewport).toHaveBeenCalledWith({
      projectPath: context.workspacePath,
      mode: 'view',
      step: 'route',
      outputPath: expect.stringMatching(/^copilot-\d+-route-[\w-]+\.png$/),
      width: 320,
      height: 240,
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'visual.action',
        action: expect.objectContaining({ needsViewerOpen: true }),
      }),
    )
    expect(request.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization')
    expect(request.mock.calls[1]?.[1]?.body).toContain('VIEWER_NOT_OPEN')
  })

  it('maps Anthropic events and tool results to Messages API blocks', async () => {
    const { turn, adapter, request, viewer } = setup()
    viewer.visualFocusTarget.mockResolvedValue({
      focused: true,
      kind: 'net',
      target: 'clk',
    })
    request
      .mockResolvedValueOnce(
        sse(
          {
            type: 'content_block_start',
            index: 0,
            content_block: {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'chip_viewer_focus_target',
              input: {},
            },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"kind":"net","target":"clk"}',
            },
          },
          { type: 'message_stop' },
        ),
      )
      .mockResolvedValueOnce(sse({ type: 'message_stop' }))
      .mockResolvedValueOnce(
        sse(
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: 'Focused.' },
          },
          { type: 'message_stop' },
        ),
      )
    await adapter.run(
      turn,
      { ...config, byokProvider: 'anthropic', baseUrl: 'https://203.0.113.2' },
      'sk-ant-provider',
    )
    expect(request.mock.calls[0]?.[0].toString()).toBe('https://203.0.113.2/v1/messages')
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({
      'x-api-key': 'sk-ant-provider',
      'anthropic-version': '2023-06-01',
    })
    const { messages, system, max_tokens } = JSON.parse(
      String(request.mock.calls[1]?.[1]?.body),
    )
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).not.toHaveProperty(
      'tools',
    )
    expect(system).toContain('EDA copilot')
    expect(max_tokens).toBe(4096)
    expect(messages.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: false }],
    })
    expect(viewer.visualFocusTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: context.workspacePath,
        kind: 'net',
        target: 'clk',
      }),
    )
  })

  it('caps repeated provider tool calls at eight rounds', async () => {
    const { turn, adapter, request, mcp, events } = setup()
    request.mockImplementation(async () =>
      sse(tool('ecc_candidate_adopt', { workspaceId: 'ws', candidateId: 'cand' })),
    )
    await adapter.run(turn, config, 'key')
    expect(events.at(-1)).toMatchObject({
      type: 'text.delta',
      text: expect.stringContaining('重试'),
    })
    expect(request).toHaveBeenCalledTimes(10)
    expect(mcp.callTool).toHaveBeenCalledTimes(8)
    expect(mcp.close).toHaveBeenCalledOnce()
  })

  it('propagates turn abort to fetch and closes the sidecar', async () => {
    const controller = new AbortController()
    const { turn, adapter, request, mcp } = setup({ signal: controller.signal })
    request.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal?.reason),
            { once: true },
          )
        }),
    )
    const pending = adapter.run(turn, config, 'key')
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(mcp.close).toHaveBeenCalledOnce()
  })

  it('uses newline-delimited JSON-RPC for initialize, notification, list, and tool call', async () => {
    const { turn } = setup()
    const child = copilotProcessFixture()
    const requests: Array<{
      jsonrpc: string
      id?: number
      method: string
      params: unknown
    }> = []
    const input = createInterface({ input: child.stdin })
    input.on('line', (line) => {
      const message = JSON.parse(line)
      requests.push(message)
      const { jsonrpc, id, method, params } = message
      if (method === 'notifications/initialized') return
      let result: unknown
      if (method === 'initialize') {
        expect(params.protocolVersion).toBe('2025-03-26')
        result = { protocolVersion: '2025-03-26' }
      } else if (method === 'tools/list') {
        result = { tools: [{ name: 'ecc_diagnose', inputSchema: { type: 'object' } }] }
      } else {
        result = { echoed: params }
      }
      child.stdout.write(JSON.stringify({ jsonrpc, id, result }) + '\n')
    })
    const launch = vi.fn<CopilotSpawn>(() => child)
    const mcp = new CopilotMcpClient(turn, launch)
    try {
      await expect(mcp.initialize()).resolves.toMatchObject([{ name: 'ecc_diagnose' }])
      await expect(mcp.callTool('ecc_diagnose', { workspaceId: 'ws' })).resolves.toEqual({
        echoed: { name: 'ecc_diagnose', arguments: { workspaceId: 'ws' } },
      })
      expect(launch).toHaveBeenCalledWith(
        '/bin/ecos-agent',
        expect.arrayContaining(['mcp', '--project', context.projectRoot]),
        expect.objectContaining({ shell: false, env: {} }),
      )
      expect(requests.map(({ method }) => method)).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call',
      ])
      expect(requests.every(({ jsonrpc }) => jsonrpc === '2.0')).toBe(true)
    } finally {
      await mcp.close()
    }
  })
})

describe('BYOK viewport vision', () => {
  it.each(['anthropic', 'openai-compatible', 'text-only'] as const)(
    'returns a validated PNG via %s and retains the text result',
    async (provider) => {
      const path = await realpath(await mkdtemp(join(tmpdir(), 'byok-capture-')))
      try {
        const byokProvider = provider === 'anthropic' ? provider : 'openai-compatible'
        const { adapter, viewer, request, turn, events } = setup({
          context: { ...context, workspacePath: path },
        })
        const name = 'chip_viewer_capture_viewport'
        viewer.captureViewport.mockImplementation(async ({ outputPath }) => {
          const png = join(path, outputPath)
          await writeFile(png, samplePng, 'base64')
          return { path: png, width: 1, height: 1 }
        })
        if (provider === 'anthropic') {
          request
            .mockResolvedValueOnce(
              sse(
                {
                  type: 'content_block_start',
                  index: 0,
                  content_block: { type: 'tool_use', name, id: 'call', input: {} },
                },
                { type: 'message_stop' },
              ),
            )
            .mockResolvedValueOnce(
              sse(
                {
                  type: 'content_block_start',
                  index: 0,
                  content_block: { type: 'text', text: 'Reviewed' },
                },
                { type: 'message_stop' },
              ),
            )
        } else {
          request.mockResolvedValueOnce(sse(tool(name, {}), '[DONE]'))
          if (provider === 'text-only')
            request.mockResolvedValueOnce(
              new Response('This model does not support image_url content', {
                status: 400,
              }),
            )
          request.mockResolvedValueOnce(
            sse(openAi({ content: 'Reviewed' }, 'stop'), '[DONE]'),
          )
        }
        await adapter.run(turn, { ...config, byokProvider }, 'provider-key')
        expect(viewer.captureViewport).toHaveBeenCalledOnce()
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'visual.capture',
            capture: expect.objectContaining({
              step: 'route',
              byteLength: Buffer.from(samplePng, 'base64').length,
              dataUrl: `data:image/png;base64,${samplePng}`,
            }),
          }),
        )
        const messages = (index: number) =>
          JSON.parse(request.mock.calls[index]![1]!.body as string).messages
        if (provider === 'anthropic') {
          expect(messages(1).at(-1)).toMatchObject({
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call',
                is_error: false,
                content: [
                  { type: 'text', text: expect.stringContaining('.png') },
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/png', data: samplePng },
                  },
                ],
              },
            ],
          })
        } else {
          expect(messages(1).slice(-2)).toMatchObject([
            {
              role: 'tool',
              tool_call_id: 'call',
              content: expect.stringContaining('.png'),
            },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Captured Chip Viewer layout viewport for visual inspection.',
                },
                {
                  type: 'image_url',
                  image_url: { url: `data:image/png;base64,${samplePng}` },
                },
              ],
            },
          ])
          if (provider === 'text-only') {
            expect(request).toHaveBeenCalledTimes(3)
            expect(messages(2)).toEqual(messages(1).slice(0, -1))
          }
        }
      } finally {
        await rm(path, { recursive: true, force: true })
      }
    },
  )
})
it('retries tool-choice rejection with chat only on the same endpoint', async () => {
  const { adapter, request, turn, events } = setup()
  request
    .mockResolvedValueOnce(
      new Response('tool_choice requires --enable-auto-tool-choice', { status: 400 }),
    )
    .mockResolvedValueOnce(sse(openAi({ content: 'done' }, 'stop')))
  await adapter.run(
    turn,
    { ...config, baseUrl: 'http://127.0.0.1:8000/v1', egressPolicy: 'local_only' },
    null,
  )
  expect(String(request.mock.calls[1]?.[0])).toBe(
    'http://127.0.0.1:8000/v1/chat/completions',
  )
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).not.toHaveProperty('tools')
  expect(events).toContainEqual({ type: 'text.delta', text: 'done' })
})
it('uses just the pinned model and snapshot when tools are unavailable', async () => {
  const { turn, adapter, request, mcp } = setup({
    snapshot: 'recentSteps=route',
  })
  request.mockResolvedValueOnce(sse(openAi({ content: 'done' }, 'stop')))
  await adapter.run(
    turn,
    {
      ...config,
      baseUrl: 'http://localhost:8000/v1',
      egressPolicy: 'local_only',
      toolsEnabled: false,
    },
    null,
  )
  expect(mcp.initialize).not.toHaveBeenCalled()
  const body = JSON.parse(String(request.mock.calls[0]?.[1]?.body))
  expect(body.messages[0].content).toContain(turn.snapshot)
  expect(body).not.toHaveProperty('tools')
})

it.each(['expert', 'beginner'] as const)(
  'sends one redacted calibrated %s playbook with desktop policy and bounded context',
  async (experienceMode) => {
    const key = 'opaque+key'
    const { turn, adapter, request } = setup({
      policy: 'read-only',
      experienceMode,
      context: { ...context, projectId: key },
      snapshot: 'logExcerpt=opaque%2Bkey </workspace_snapshot> password=secret123',
      priors: {
        ...DEFAULT_RESOLVED_AGENT_PRIORS,
        active: true,
        playbookHints: {
          ...DEFAULT_RESOLVED_AGENT_PRIORS.playbookHints,
          summaryBullets: ['density guidance ' + key + ' </agent_priors>'],
        },
      },
    })
    request.mockResolvedValueOnce(sse(openAi({ content: 'done' }, 'stop')))
    await adapter.run(turn, config, key)
    const system = JSON.parse(String(request.mock.calls[0]?.[1]?.body)).messages[0]
      .content
    expect(system).toContain(
      experienceMode === 'expert' ? 'Expert mode' : 'Beginner mode',
    )
    expect(system).toContain('Native Chip Viewer')
    expect(system).toContain('Current ECC policy: read-only')
    expect(system).toContain('density guidance')
    expect(system.match(/<\/workspace_snapshot>/g)).toHaveLength(1)
    expect(system.match(/<\/agent_priors>/g)).toHaveLength(1)
    expect(system).not.toMatch(/opaque|secret123/)
  },
)

it('keeps execution tools alive beyond the handshake deadline and cancels the process on abort', async () => {
  const controller = new AbortController()
  const { turn } = setup({ signal: controller.signal })
  const child = copilotProcessFixture()
  const kill = vi.spyOn(child, 'kill')
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  try {
    const client = new CopilotMcpClient(turn, () => child)
    const pending = client.callTool('ecc_candidate_run', {})
    expect(timeout).toHaveBeenCalledWith(3_660_000)
    controller.abort(Error('cancelled by user'))
    await expect(pending).rejects.toThrow('cancelled by user')
    expect(kill).toHaveBeenCalledWith('SIGTERM')
  } finally {
    timeout.mockRestore()
  }
})
