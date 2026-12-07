import { randomUUID } from 'node:crypto'
import type { CopilotCandidateAdopt, CopilotPublicConfig } from '@ecos-studio/shared'
import { redactValue } from './copilotRedaction'
import { CopilotMcpClient, type McpTool } from './copilotMcpClient'
import {
  isLoopback,
  providerUrl,
  readProviderTurn,
  type ProviderToolCall,
} from './copilotProviderStream'
import { abortable, object, turnInstructions, type CopilotTurn } from './copilotRuntime'
import {
  emitVisualHints,
  executeVisualAction,
  visualAction,
  visualTools,
  type CopilotViewer,
} from './copilotVisualActions'

const ADOPT = 'ecc_candidate_adopt'
const MAX_TOOL_ROUNDS = 8

type ByokConfig = Pick<CopilotPublicConfig, 'baseUrl' | 'byokProvider' | 'model'>
type Confirmation = CopilotCandidateAdopt
type McpClient = Pick<CopilotMcpClient, 'initialize' | 'callTool' | 'close'>

function candidateArgs(value: Record<string, unknown>): Confirmation {
  const workspaceId = value.workspaceId ?? value.workspace_id
  const candidateId = value.candidateId ?? value.candidate_id
  const expectedRevision = value.expectedRevision ?? value.expected_revision
  const { keys, reason } = value
  if (
    typeof workspaceId !== 'string' ||
    !workspaceId ||
    typeof candidateId !== 'string' ||
    !candidateId ||
    (keys !== undefined &&
      (!Array.isArray(keys) ||
        !keys.every((key): key is string => typeof key === 'string' && Boolean(key)))) ||
    (expectedRevision !== undefined &&
      (typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0)) ||
    (reason !== undefined && typeof reason !== 'string')
  )
    throw new Error('ECC candidate adoption requires valid workspace and candidate IDs.')
  return { workspaceId, candidateId, keys, expectedRevision, reason }
}

function adoptArgs(
  tool: McpTool,
  adoption: Confirmation,
  dryRun: boolean,
): Record<string, unknown> {
  const properties = object(tool.inputSchema.properties)
  const fields = { ...adoption, dryRun }
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        Object.hasOwn(properties, key)
          ? key
          : key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        value,
      ]),
  )
}

function resultData(result: Record<string, unknown>): Record<string, unknown> {
  const structured = object(result.structuredContent)
  if (Object.keys(structured).length) return structured
  if (Array.isArray(result.content)) {
    for (const part of result.content) {
      const { text } = object(part)
      if (typeof text !== 'string') continue
      try {
        return object(JSON.parse(text))
      } catch {
        /* keep the original MCP result */
      }
    }
  }
  return result
}

export class ByokMcpCopilotAdapter {
  constructor(
    private readonly viewer: CopilotViewer,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly connect: (turn: CopilotTurn) => McpClient = (turn) =>
      new CopilotMcpClient(turn),
  ) {}

  async run(turn: CopilotTurn, config: ByokConfig, apiKey: string | null): Promise<void> {
    const confirmed = turn.request.confirmedCandidateAdopt
    const url = confirmed ? null : providerUrl(config.baseUrl, config.byokProvider)
    if (url && (!config.model || (!apiKey && !isLoopback(url)))) {
      throw new Error('Configure a Copilot model and API key before sending a message.')
    }
    const mcp = this.connect(turn)
    try {
      const eccTools = (await mcp.initialize()).filter(
        (tool) => !visualTools.some((visual) => visual.name === tool.name),
      )
      const tools = new Map(
        [...eccTools, ...visualTools].map((tool) => [tool.name, tool]),
      )
      if (confirmed) {
        if (!(await turn.canAdopt()))
          throw new Error('The active workspace changed before candidate adoption.')
        const result = await this.invoke(ADOPT, { ...confirmed }, tools, mcp, turn, true)
        if (result.isError)
          throw new Error('ECC could not adopt the candidate. Review the tool result.')
        return
      }
      if (!url) return
      const anthropic = config.byokProvider === 'anthropic'
      const system = turnInstructions(turn)
      const messages: unknown[] = [
        ...(anthropic ? [] : [{ role: 'system', content: system }]),
        ...(turn.request.history ?? []),
        { role: 'user', content: turn.request.prompt },
      ]
      const providerTools = [...tools.values()].map(
        ({ name, description, inputSchema }) =>
          anthropic
            ? { name, description, input_schema: inputSchema }
            : {
                type: 'function',
                function: { name, description, parameters: inputSchema },
              },
      )
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      }
      if (anthropic) headers['anthropic-version'] = '2023-06-01'
      if (apiKey) {
        if (anthropic) headers['x-api-key'] = apiKey
        else headers.Authorization = `Bearer ${apiKey}`
      }
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(60_000)])
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal,
          body: JSON.stringify({
            model: config.model,
            stream: true,
            messages,
            tools: providerTools,
            ...(anthropic ? { system, max_tokens: 4096 } : {}),
          }),
        })
        if (!response.ok || !response.body) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error(`Copilot provider returned HTTP ${response.status}.`)
        }
        const reply = await readProviderTurn(
          response.body,
          config.byokProvider,
          (text) => turn.emit({ type: 'text.delta', text }),
          signal,
        )
        if (!reply.calls.length) return
        if (round === MAX_TOOL_ROUNDS)
          throw new Error('Copilot reached the tool round limit.')
        messages.push(
          anthropic
            ? { role: 'assistant', content: reply.anthropicContent }
            : {
                role: 'assistant',
                content: reply.text || null,
                tool_calls: reply.calls.map(({ id, name, json }) => ({
                  id,
                  type: 'function',
                  function: { name, arguments: json },
                })),
              },
        )
        const results = []
        for (const call of reply.calls) {
          turn.signal.throwIfAborted()
          results.push(await this.handleCall(call, tools, mcp, turn, anthropic, apiKey))
        }
        if (anthropic) messages.push({ role: 'user', content: results })
        else messages.push(...results)
      }
    } finally {
      await mcp.close()
    }
  }

  private async handleCall(
    call: ProviderToolCall,
    tools: Map<string, McpTool>,
    mcp: McpClient,
    turn: CopilotTurn,
    anthropic: boolean,
    apiKey: string | null,
  ) {
    let result: { isError: boolean; value: unknown }
    let args: unknown
    try {
      args = JSON.parse(call.json || '{}')
    } catch {
      args = null
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      result = {
        isError: true,
        value: { message: 'Tool arguments must be a JSON object.' },
      }
    } else {
      result = await this.invoke(call.name, object(args), tools, mcp, turn, false)
    }
    const content = JSON.stringify(redactValue(result.value, apiKey))
    return anthropic
      ? { type: 'tool_result', tool_use_id: call.id, content, is_error: result.isError }
      : { role: 'tool', tool_call_id: call.id, content }
  }

  private async invoke(
    name: string,
    args: Record<string, unknown>,
    tools: Map<string, McpTool>,
    mcp: McpClient,
    turn: CopilotTurn,
    confirmed: boolean,
  ): Promise<{ isError: boolean; value: unknown }> {
    const id = randomUUID()
    const visual = visualTools.some((tool) => tool.name === name)
    const started = Date.now()
    let isError = false
    let value: unknown
    try {
      turn.signal.throwIfAborted()
      const tool = tools.get(name)
      if (!tool) throw new Error('Unknown Copilot tool.')
      const candidate = name === ADOPT ? candidateArgs(args) : null
      if (turn.workspaceStillActive && !(await turn.workspaceStillActive())) {
        throw new Error('The active workspace changed before the tool call.')
      }
      if (candidate) {
        if (turn.policy !== 'workspace-write' && confirmed)
          throw new Error('Candidate adoption requires workspace-write policy.')
        if (candidate.workspaceId !== turn.context.workspaceId)
          throw new Error('Candidate belongs to a different workspace.')
        if (
          !confirmed &&
          candidate.expectedRevision === undefined &&
          turn.readWorkspaceRevision
        ) {
          candidate.expectedRevision = await turn.readWorkspaceRevision()
        }
        args = adoptArgs(tool, candidate, !confirmed)
      }
      turn.emit({
        type: 'tool.call',
        id,
        name,
        args,
        source: visual ? 'chip-viewer' : 'ecc-mcp',
      })
      turn.signal.throwIfAborted()
      if (visual) {
        const action = visualAction(name, args, turn.request.activeStep)
        value = await abortable(
          executeVisualAction(this.viewer, action, turn),
          AbortSignal.any([turn.signal, AbortSignal.timeout(30_000)]),
        )
      } else {
        const result = await mcp.callTool(name, args)
        isError = result.isError === true
        value = result
        if (!isError && candidate) {
          const data = resultData(result)
          const revision =
            data.expectedRevision ?? data.expected_revision ?? data.revision
          turn.emit({
            type: 'candidate.summary',
            candidate: {
              workspaceId: candidate.workspaceId,
              candidateId: candidate.candidateId,
              keys: candidate.keys,
              expectedRevision:
                typeof revision === 'number' &&
                Number.isSafeInteger(revision) &&
                revision >= 0
                  ? revision
                  : candidate.expectedRevision,
              summary:
                typeof data.summary === 'string'
                  ? data.summary
                  : confirmed
                    ? 'Candidate adopted.'
                    : 'Preview candidate changes.',
              diffPreview:
                data.diffPreview ??
                data.diff_preview ??
                data.diff ??
                (Array.isArray(data.sets) && Array.isArray(data.unsets)
                  ? { sets: data.sets, unsets: data.unsets }
                  : data),
              requiresConfirmation: !confirmed,
              adopted: confirmed,
            },
          })
        }
        if (!isError) emitVisualHints(result, turn)
      }
    } catch (error) {
      turn.signal.throwIfAborted()
      isError = true
      value = { message: error instanceof Error ? error.message : 'Copilot tool failed.' }
    }
    turn.emit({
      type: 'tool.result',
      id,
      ok: !isError,
      result: value,
      durationMs: Date.now() - started,
    })
    return { isError, value }
  }
}
