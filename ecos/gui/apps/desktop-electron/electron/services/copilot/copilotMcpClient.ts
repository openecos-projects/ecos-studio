import { spawn } from 'node:child_process'
import {
  abortable,
  childExit,
  eccMcpArgs,
  lines,
  object,
  stopChild,
  type CopilotTurn,
  type CopilotSpawn,
} from './copilotRuntime'

export interface McpTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export class CopilotMcpClient {
  private readonly child
  private readonly exited
  private readonly replies
  private id = 0
  private closing?: Promise<void>

  constructor(
    private readonly turn: CopilotTurn,
    launch: CopilotSpawn = spawn,
  ) {
    turn.signal.throwIfAborted()
    this.child = launch(turn.command, eccMcpArgs(turn), {
      cwd: turn.context.projectRoot,
      env: turn.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stderr.resume()
    this.child.stdin.on('error', () => undefined)
    this.exited = childExit(this.child)
    void this.exited.catch(() => undefined)
    this.replies = lines(this.child.stdout)
  }

  async initialize(): Promise<McpTool[]> {
    const result = await this.call('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'ECOS Studio Copilot', version: '1.0.0' },
    })
    if (
      result.protocolVersion !== '2025-03-26' &&
      result.protocolVersion !== '2024-11-05' &&
      result.protocolVersion !== '2025-06-18' &&
      result.protocolVersion !== '2025-11-25'
    ) {
      throw new Error('ECC MCP negotiated an unsupported protocol version.')
    }
    this.write({ method: 'notifications/initialized' })
    const tools: McpTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < 8; page++) {
      const listing = await this.call('tools/list', { cursor })
      if (!Array.isArray(listing.tools))
        throw new Error('ECC MCP returned an invalid tool list.')
      for (const item of listing.tools) {
        const { name, description, inputSchema } = object(item)
        if (
          typeof name === 'string' &&
          /^[A-Za-z0-9_-]{1,64}$/.test(name) &&
          object(inputSchema).type === 'object'
        ) {
          tools.push({
            name,
            description: typeof description === 'string' ? description : undefined,
            inputSchema: object(inputSchema),
          })
        }
      }
      if (typeof listing.nextCursor !== 'string' || !listing.nextCursor) return tools
      cursor = listing.nextCursor
    }
    throw new Error('ECC MCP tool list exceeded the pagination limit.')
  }

  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.call('tools/call', { name, arguments: args })
  }

  close(): Promise<void> {
    this.child.stdin.destroy()
    this.closing ??= stopChild(this.child, this.exited)
    return this.closing
  }

  private async call(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.closing) throw new Error('The Copilot ECC MCP session is closed.')
    const signal = AbortSignal.any([this.turn.signal, AbortSignal.timeout(30_000)])
    const id = ++this.id
    signal.throwIfAborted()
    this.write({ id, method, params })
    while (true) {
      const next = await abortable(this.replies.next(), signal).catch(
        async (error: unknown) => {
          await this.close()
          if (this.turn.signal.aborted) throw this.turn.signal.reason
          if (signal.aborted) throw new Error('ECC MCP did not reply within 30 seconds.')
          throw error
        },
      )
      if (next.done) throw new Error('ECC MCP closed before replying.')
      if (!next.value.trim()) continue
      const message = object(JSON.parse(next.value))
      if (message.jsonrpc !== '2.0')
        throw new Error('ECC MCP returned an invalid JSON-RPC message.')
      if (message.id !== id) continue
      if (message.error)
        throw new Error(
          String(object(message.error).message ?? 'ECC MCP request failed.'),
        )
      if (
        !message.result ||
        typeof message.result !== 'object' ||
        Array.isArray(message.result)
      )
        throw new Error('ECC MCP returned an invalid result.')
      return object(message.result)
    }
  }

  private write(message: Record<string, unknown>): void {
    this.turn.signal.throwIfAborted()
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
}
