import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { rpc, runViewerShim, type ShimCommand } from './chipViewerMcpBridge.test-helper'
import type { CopilotStreamPayload } from '@ecos-studio/shared'
import { describe, expect, it, vi } from 'vitest'
import { LocalCliCopilotAdapter } from './localCliCopilotAdapter'
import { copilotProcessFixture } from './copilotProcessFixture.test-helper'
import type { CopilotSpawn, CopilotTurn } from './copilotRuntime'

const context = {
  projectRoot: process.cwd(),
  projectId: 'project',
  workspacePath: process.cwd(),
  workspaceId: 'ws',
}
function turn(overrides: Partial<CopilotTurn> = {}): CopilotTurn {
  return {
    context,
    launch: {
      command: '/runtime with spaces/python3',
      prefixArgs: ['-I', '/data/agent.pyz', 'mcp'],
      source: 'path',
      version: '0.1.0',
      contractMajor: 1,
      contractDigest: 'a'.repeat(64),
    },
    env: {
      PATH: process.env.PATH,
      ECOS_ECC_BIN: '/tools/ecc',
      ECOS_FE_CLI: '/tools/fe',
      ECOS_SLANG: '/tools/slang',
      CHIPCOMPILER_OSS_CAD_DIR: '/tools/oss',
      OPENAI_API_KEY: 'secret',
    },
    signal: new AbortController().signal,
    policy: 'candidate',
    request: { prompt: '--literal', activeStep: 'route' },
    emit: vi.fn(),
    canAdopt: async () => false,
    ...overrides,
  }
}

function spawnOutput(stdout: string | null) {
  return vi.fn<CopilotSpawn>(() => {
    const child = copilotProcessFixture()
    if (stdout !== null) {
      queueMicrotask(() => {
        child.stdout.end(stdout)
        child.emit('close', 0)
      })
    }
    return child
  })
}

const jsonLines = (events: unknown[]) =>
  events.map((event) => JSON.stringify(event)).join('\n') + '\n'

describe('subscription CLI adapter', () => {
  it('probes PATH using --version with a four second deadline', async () => {
    const launch = spawnOutput('1.2.3')
    const adapter = new LocalCliCopilotAdapter(launch)
    await expect(adapter.probe('claude')).resolves.toMatchObject({
      availability: 'ready',
      version: '1.2.3',
    })
    expect(launch).toHaveBeenCalledWith(
      'claude',
      ['--version'],
      expect.objectContaining({ shell: false, timeout: 4000 }),
    )
    const missing = new LocalCliCopilotAdapter(() => {
      const child = copilotProcessFixture()
      queueMicrotask(() =>
        child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })),
      )
      return child
    })
    await expect(missing.probe('codex')).resolves.toMatchObject({
      availability: 'missing',
      command: null,
    })
  })

  it.each(['claude', 'codex'] as const)(
    'closes stdin while %s is running',
    async (tool) => {
      const launch = spawnOutput(null)
      const pending = new LocalCliCopilotAdapter(launch).run(tool, turn())
      await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
      const child = launch.mock.results[0]!.value
      const args = launch.mock.calls[0]![1]
      expect(args.join(' ')).not.toContain('--literal')
      if (tool === 'codex') expect(args.at(-1)).toBe('-')
      expect(child.stdin.read().toString('utf8')).toMatch(/--literal$/)
      const stdinEnded = child.stdin.writableEnded
      child.stdout.end()
      child.emit('close', 0)
      await pending
      expect(stdinEnded).toBe(true)
    },
  )

  it.each(['claude', 'codex'] as const)(
    'streams large UTF-8 prompts and history to %s privately',
    async (tool) => {
      const prompt = '秘密RTL'.repeat(30000)
      const history = [{ role: 'user' as const, content: 'private history' }]
      const child = copilotProcessFixture()
      let input = ''
      child.stdin.setEncoding('utf8').on('data', (chunk) => {
        input += chunk
      })
      child.stdin.on('end', () => {
        child.stdout.end()
        child.emit('close', 0)
      })
      const launch = vi.fn<CopilotSpawn>(() => child)
      await new LocalCliCopilotAdapter(launch).run(
        tool,
        turn({
          snapshot: 'logExcerpt=private-workspace password=hidden',
          experienceMode: 'expert',
          request: { prompt, history },
        }),
      )
      expect(launch.mock.calls[0]![1].join(' ')).not.toMatch(
        /秘密|private history|private-workspace|hidden/,
      )
      expect(input).toContain('Expert mode')
      expect(input).toContain('private-workspace')
      expect(input).not.toContain('hidden')
      expect(input).toContain(JSON.stringify(history))
      expect(input.endsWith(prompt)).toBe(true)
    },
  )

  it('rejects oversized input before spawning', async () => {
    const launch = spawnOutput(null)
    await expect(
      new LocalCliCopilotAdapter(launch).run(
        'codex',
        turn({ request: { prompt: '密'.repeat(1500000) } }),
      ),
    ).rejects.toThrow('4 MiB')
    expect(launch).not.toHaveBeenCalled()
  })

  it('mounts private Claude MCP config, parses partial text and tool results, and removes config', async () => {
    const execute = spawnOutput(
      jsonLines([
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Review ' },
          },
        },
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Review ' },
              { type: 'tool_use', id: 'a', name: 'mcp__ecc__ecc_diagnose', input: {} },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'a',
                content: [
                  { text: JSON.stringify({ findings: [{ kind: 'drc', target: '51' }] }) },
                ],
              },
            ],
          },
        },
      ]),
    )
    let config = ''
    const launch = vi.fn(
      (command: string, args: string[], options: Parameters<typeof execute>[2]) => {
        config = args[args.indexOf('--mcp-config') + 1]!
        const parsed = JSON.parse(readFileSync(config, 'utf8'))
        expect(parsed.mcpServers.ecc).toMatchObject({
          command: '/runtime with spaces/python3',
          args: [
            '-I',
            '/data/agent.pyz',
            'mcp',
            '--mode',
            'local',
            '--policy',
            'candidate',
            '--project',
            context.projectRoot,
            '--max-output-bytes',
            '16384',
            '--ecc-bin',
            '/tools/ecc',
          ],
          env: {
            ECOS_FE_CLI: '/tools/fe',
            ECOS_SLANG: '/tools/slang',
            CHIPCOMPILER_OSS_CAD_DIR: '/tools/oss',
          },
        })
        if (process.platform !== 'win32') {
          expect(statSync(config).mode & 0o777).toBe(0o600)
          expect(statSync(dirname(config)).mode & 0o777).toBe(0o700)
        }
        return execute(command, args, options)
      },
    )
    const emit = vi.fn<(event: CopilotStreamPayload) => void>()
    await new LocalCliCopilotAdapter(launch).run('claude', turn({ emit }))
    expect(existsSync(config)).toBe(false)
    expect(launch.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([
        '--strict-mcp-config',
        '--allowedTools',
        'mcp__ecc__*',
        'mcp__ecc__ecc_candidate_adopt',
        '--input-format',
        'text',
      ]),
    )
    expect(launch.mock.calls[0]?.[2]).toMatchObject({
      shell: false,
      cwd: context.projectRoot,
    })
    expect(launch.mock.calls[0]?.[2].env).not.toHaveProperty('OPENAI_API_KEY')
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual([
      'text.delta',
      'tool.call',
      'tool.result',
      'visual.action',
    ])
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ step: 'route', kind: 'focusTarget' }),
      }),
    )
  })

  it('passes Codex overrides as individual argv entries and parses completed items', async () => {
    const launch = spawnOutput(
      jsonLines([
        {
          type: 'item.completed',
          item: {
            id: 'tool',
            type: 'mcp_tool_call',
            tool: 'ecc_diagnose',
            status: 'completed',
            result: { content: [] },
          },
        },
        {
          type: 'item.completed',
          item: { id: 'message', type: 'agent_message', text: 'Done.' },
        },
      ]),
    )
    const request = turn({ policy: 'workspace-write' })
    await new LocalCliCopilotAdapter(launch).run('codex', request)
    expect(launch).toHaveBeenCalledWith(
      'codex',
      expect.arrayContaining([
        'exec',
        '--json',
        '--sandbox',
        'workspace-write',
        'mcp_servers.ecc.command="/runtime with spaces/python3"',
        'mcp_servers.ecc.disabled_tools=["ecc_candidate_adopt","ecc_project_configure","ecc_tune_session"]',
      ]),
      expect.objectContaining({ shell: false }),
    )
    expect(launch.mock.calls[0]?.[1]).not.toContain('--ignore-user-config')
    expect(request.emit).toHaveBeenCalledWith({ type: 'text.delta', text: 'Done.' })
  })

  it('cleans up Claude config when cancelled during a turn', async () => {
    const controller = new AbortController()
    let config: string | undefined
    const execute = spawnOutput(null)
    const launch = vi.fn(
      (command: string, args: string[], options: Parameters<typeof execute>[2]) => {
        config = args[args.indexOf('--mcp-config') + 1]
        return execute(command, args, options)
      },
    )
    const pending = new LocalCliCopilotAdapter(launch).run(
      'claude',
      turn({ signal: controller.signal }),
    )
    await vi.waitFor(() => expect(launch).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(config).toBeDefined()
    expect(existsSync(config!)).toBe(false)
  })
})

it.each(['claude', 'codex'] as const)(
  'injects both MCP servers into %s, relays a Viewer call and removes its socket directory',
  async (tool) => {
    const viewer = {
      setOverlay: vi.fn().mockResolvedValue({ visible: true }),
      visualFocusTarget: vi.fn(),
      captureViewport: vi.fn(),
    }
    const active = turn({ workspaceStillActive: async () => true })
    let configDir = ''
    let result: Promise<string> | undefined
    const launch: CopilotSpawn = (command, args, options) => {
      expect(command).toBe(tool)
      expect(options.shell).toBe(false)
      let chip: ShimCommand
      if (tool === 'claude') {
        const { mcpServers } = JSON.parse(
          readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8'),
        )
        expect(args).toContain('mcp__ecc__*,mcp__chip_viewer__*')
        expect(mcpServers.ecc.command).toBe(active.launch!.command)
        chip = mcpServers.chip_viewer
        expect(chip.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
      } else {
        expect(args).toContain(
          `mcp_servers.ecc.command=${JSON.stringify(active.launch!.command)}`,
        )
        expect(args).toContain('mcp_servers.chip_viewer.env.ELECTRON_RUN_AS_NODE="1"')
        const config = (key: string) =>
          JSON.parse(args.find((arg) => arg.startsWith(key))!.slice(key.length))
        chip = {
          command: config('mcp_servers.chip_viewer.command='),
          args: config('mcp_servers.chip_viewer.args='),
        }
      }
      configDir = dirname(chip.args[0]!)
      const child = copilotProcessFixture()
      result = runViewerShim(
        chip,
        rpc('tools/call', {
          name: 'chip_viewer_set_overlay',
          arguments: { kind: 'congestion' },
        }) + '\n',
      )
      void result.then(
        () => {
          const echoes =
            tool === 'claude'
              ? [
                  {
                    type: 'assistant',
                    message: {
                      content: [
                        {
                          type: 'tool_use',
                          id: 'echo',
                          name: 'mcp__chip_viewer__chip_viewer_set_overlay',
                        },
                      ],
                    },
                  },
                  {
                    type: 'user',
                    message: { content: [{ type: 'tool_result', tool_use_id: 'echo' }] },
                  },
                ]
              : [
                  {
                    type: 'item.completed',
                    item: { type: 'mcp_tool_call', server: 'chip_viewer', id: 'echo' },
                  },
                ]
          child.stdout.end(jsonLines(echoes))
          child.emit('close', 0)
        },
        (error) => child.emit('error', error),
      )
      return child
    }
    await new LocalCliCopilotAdapter(launch, viewer).run(tool, active)
    expect(JSON.parse((await result)!)).toMatchObject({ result: { isError: false } })
    expect(viewer.setOverlay).toHaveBeenCalledOnce()
    expect(active.emit).toHaveBeenCalledTimes(3)
    expect(active.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tool.call', source: 'chip-viewer' }),
    )
    expect(configDir).not.toBe('')
    expect(existsSync(configDir)).toBe(false)
  },
)
it('never launches a cloud CLI in restricted mode', async () => {
  const launch = vi.fn<CopilotSpawn>()
  const adapter = new LocalCliCopilotAdapter(launch)
  for (const egressPolicy of ['local_only', 'intranet_only'] as const)
    await expect(adapter.run('claude', turn({ egressPolicy }))).rejects.toThrow('已阻止')
  expect(launch).not.toHaveBeenCalled()
})

it('does not relay raw provider responses from CLI failure events', async () => {
  const launch = spawnOutput(
    jsonLines([
      {
        type: 'turn.failed',
        error: {
          message: 'hidden-content',
          ecos_error: {
            schema_version: 1,
            occurrence_id: 'err_12345678',
            category: 'external_dependency',
            code: 'ai.provider.stream_interrupted',
            retryable: true,
            retry_mode: 'transient',
            message: 'hidden-body',
          },
        },
      },
    ]),
  )
  const error = await new LocalCliCopilotAdapter(launch)
    .run('codex', turn())
    .catch((e: unknown) => e)
  expect(error).toMatchObject({ ecos_error: { code: 'ai.provider.stream_interrupted' } })
  expect(String(error) + JSON.stringify(error)).not.toContain('hidden-')
})
