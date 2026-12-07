import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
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
    command: '/runtime with spaces/ecc',
    env: { PATH: process.env.PATH, OPENAI_API_KEY: 'secret' },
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
      const stdinEnded = child.stdin.writableEnded
      child.stdout.end()
      child.emit('close', 0)
      await pending
      expect(stdinEnded).toBe(true)
    },
  )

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
          command: '/runtime with spaces/ecc',
          args: [
            'mcp',
            '--mode',
            'local',
            '--policy',
            'candidate',
            '--project',
            context.projectRoot,
            '--max-output-bytes',
            '16384',
          ],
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
        '--literal',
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
        'mcp_servers.ecc.command="/runtime with spaces/ecc"',
        'mcp_servers.ecc.disabled_tools=["ecc_candidate_adopt"]',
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
