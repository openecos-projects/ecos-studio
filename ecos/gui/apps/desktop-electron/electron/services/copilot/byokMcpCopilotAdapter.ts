import { providerRequest } from './providerTransport'
import type { NetworkOptions } from './networkPolicy'
import { randomUUID } from 'node:crypto'
import { AI_CONTRACT_VERSION, classifyToolProposalPolicy } from '@ecos/ai-core'
import type { CopilotCandidateAdopt, CopilotPublicConfig } from '@ecos-studio/shared'
import { redactValue } from './copilotRedaction'
import { CopilotMcpClient, type McpTool } from './copilotMcpClient'
import {
  isLoopback,
  rejectsProviderFeature,
  providerUrl,
  readProviderTurn,
  type ProviderToolCall,
} from './copilotProviderStream'
import { object, turnInstructions, type CopilotTurn } from './copilotRuntime'
import {
  emitVisualHints,
  runVisualTool,
  visualTools,
  type CopilotViewer,
} from './copilotVisualActions'

import {
  eccProposal,
  rtlProposal,
  macroProposal,
  type MacroGeometry,
} from './copilotProposals'
const ADOPT = 'ecc_candidate_adopt'
const MAX_TOOL_ROUNDS = 8

type ByokConfig = Pick<
  CopilotPublicConfig,
  'baseUrl' | 'byokProvider' | 'model' | 'credentialMode'
> &
  Partial<NetworkOptions> & {
    toolsEnabled?: boolean
    authorizedIntranet?: boolean
  }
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
    private readonly fetchImpl?: typeof fetch,
    private readonly connect: (turn: CopilotTurn) => McpClient = (turn) =>
      new CopilotMcpClient(turn),
    private readonly geometry?: (
      workspace: string,
      step: string,
    ) => Promise<MacroGeometry>,
  ) {}

  async run(turn: CopilotTurn, config: ByokConfig, apiKey: string | null): Promise<void> {
    const confirmed = turn.request.confirmedCandidateAdopt
    const preview = turn.request.previewCandidateAdopt
    const selection = confirmed ?? preview
    const url = selection ? null : providerUrl(config.baseUrl, config.byokProvider)
    if (
      url &&
      (!config.model ||
        (!apiKey &&
          !isLoopback(url) &&
          !config.authorizedIntranet &&
          config.credentialMode !== 'none'))
    ) {
      throw new Error('Configure a Copilot model and API key before sending a message.')
    }
    if (selection && !turn.launch) throw Error('ecos-agent is unavailable.')
    const mcp =
      turn.launch && (selection || config.toolsEnabled !== false)
        ? this.connect(turn)
        : null
    try {
      const eccTools = ((await mcp?.initialize()) ?? []).filter(
        (tool) => !visualTools.some((visual) => visual.name === tool.name),
      )
      const tools = new Map(
        [...eccTools, ...visualTools].map((tool) => [tool.name, tool]),
      )
      if (selection && mcp) {
        if (confirmed && !(await turn.canAdopt()))
          throw new Error('The active workspace changed before candidate adoption.')
        const result = await this.invoke(
          ADOPT,
          { ...selection },
          tools,
          mcp,
          turn,
          Boolean(confirmed),
        )
        if (result.isError)
          throw new Error(
            confirmed
              ? 'ECC could not adopt the candidate. Review the tool result.'
              : 'ECC could not preview candidate adoption. Review the tool result.',
          )
        return
      }
      if (!url) return
      const anthropic = config.byokProvider === 'anthropic'
      const system = turnInstructions(turn, apiKey ? [apiKey] : [])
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
      const imageMessages = new Set<unknown>()
      let visionEnabled = true
      let toolsEnabled = config.toolsEnabled !== false
      const fetchRound = (signal: AbortSignal) =>
        providerRequest(
          url,
          {
            ...config,
            egressPolicy: turn.egressPolicy ?? config.egressPolicy ?? 'external_allowed',
          },
          {
            method: 'POST',
            headers,
            redirect: 'error',
            signal,
            body: JSON.stringify({
              model: config.model,
              stream: true,
              messages,
              tools: toolsEnabled ? providerTools : undefined,
              ...(anthropic ? { system, max_tokens: 4096 } : {}),
            }),
          },
          this.fetchImpl,
          Boolean(apiKey),
        )
      let emittedText = ''
      let synthesizing = false
      for (let round = 0; ; round++) {
        turn.signal.throwIfAborted()
        const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(60_000)])
        let response = await fetchRound(signal)
        if (
          round === 0 &&
          toolsEnabled &&
          (await rejectsProviderFeature(
            response,
            signal,
            /tool[_ -]?(?:choice|call|parser)|tools (?:are )?not supported/i,
          ))
        ) {
          toolsEnabled = false
          turn.emit({
            type: 'text.delta',
            text: '当前模型未开启工具调用，已切换为纯对话诊断。\n\n',
          })
          response = await fetchRound(signal)
        }
        if (
          !anthropic &&
          imageMessages.size &&
          (await rejectsProviderFeature(response, signal, /image|vision|multimodal/i))
        ) {
          for (let i = messages.length - 1; i >= 0; i--) {
            if (imageMessages.has(messages[i])) messages.splice(i, 1)
          }
          imageMessages.clear()
          visionEnabled = false
          response = await fetchRound(signal)
        }
        if (!response.ok || !response.body) {
          if (!response.bodyUsed) void response.body?.cancel().catch(() => undefined)
          throw new Error(`Copilot provider returned HTTP ${response.status}.`)
        }
        const reply = await readProviderTurn(
          response.body,
          config.byokProvider,
          (text) => {
            emittedText += text
            turn.emit({ type: 'text.delta', text })
          },
          signal,
        )
        if (synthesizing) {
          if (!reply.text.trim())
            turn.emit({
              type: 'text.delta',
              text: '模型完成了工具查询，但未生成最终文字结论，请缩小范围或重试。',
            })
          return
        }
        // Each previous round contributed tool results. Do not append unanswered
        // tool calls to the history sent for the final text-only response.
        if (!reply.calls.length && (round === 0 || emittedText.trim())) return
        if (!toolsEnabled || !mcp) throw Error('Tool calling disabled.')
        if (!reply.calls.length || round === MAX_TOOL_ROUNDS) {
          synthesizing = true
          toolsEnabled = false
          messages.push({
            role: 'user',
            content:
              'Tool calls are closed. Give a concise final answer using the collected tool results. State any remaining uncertainty.',
          })
          continue
        }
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
        const previews = []
        for (const call of reply.calls) {
          turn.signal.throwIfAborted()
          const { result, preview } = await this.handleCall(
            call,
            tools,
            mcp,
            turn,
            anthropic,
            apiKey,
          )
          results.push(result)
          if (preview && visionEnabled) {
            imageMessages.add(preview)
            previews.push(preview)
          }
        }
        if (anthropic) messages.push({ role: 'user', content: results })
        else messages.push(...results, ...previews)
      }
    } finally {
      await mcp?.close()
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
    let result: Awaited<ReturnType<ByokMcpCopilotAdapter['invoke']>>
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
    const image = result.image
    if (anthropic) {
      const blocks = image
        ? [
            { type: 'text', text: content },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: image.base64 },
            },
          ]
        : content
      return {
        result: {
          type: 'tool_result',
          tool_use_id: call.id,
          content: blocks,
          is_error: result.isError,
        },
      }
    }
    return {
      result: { role: 'tool', tool_call_id: call.id, content },
      preview: image
        ? {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Captured Chip Viewer layout viewport for visual inspection.',
              },
              { type: 'image_url', image_url: { url: image.dataUrl } },
            ],
          }
        : undefined,
    }
  }

  private async invoke(
    name: string,
    args: Record<string, unknown>,
    tools: Map<string, McpTool>,
    mcp: McpClient,
    turn: CopilotTurn,
    confirmed: boolean,
  ): Promise<{
    isError: boolean
    value: unknown
    image?: Awaited<ReturnType<typeof runVisualTool>>['image']
  }> {
    if (visualTools.some((tool) => tool.name === name)) {
      return runVisualTool(this.viewer, name, args, turn)
    }
    const id = randomUUID()
    const started = Date.now()
    let isError = false
    let value: unknown
    try {
      turn.signal.throwIfAborted()
      const tool = tools.get(name)
      if (!tool) throw new Error('Unknown Copilot tool.')
      if (
        (name === 'ecc_file_patch' || name === 'ecc_macro_manage') &&
        args.projectId !== undefined &&
        args.projectId !== '.' &&
        args.projectId !== turn.context.projectId
      )
        throw Error('Proposal requires the active project')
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
        args:
          name === 'ecc_file_patch'
            ? { path: args.path }
            : name === 'ecc_macro_manage'
              ? { action: args.action, instance: args.instance }
              : args,
        source: 'ecc-mcp',
      })
      turn.signal.throwIfAborted()
      let result: Record<string, unknown>
      const policy = classifyToolProposalPolicy(name, args)
      if (name === 'ecc_file_patch') {
        if (turn.policy !== 'workspace-write')
          throw Error('Workspace write access required')
        const proposal = await rtlProposal(turn, args, async () => {
          const result = await mcp.callTool(name, { ...args, dryRun: true })
          const preview = resultData(result)
          if (result.isError) {
            throw new Error(
              typeof preview.error === 'string'
                ? preview.error
                : 'ECC rejected the RTL dry run.',
            )
          }
          return preview
        })
        turn.emit({ type: 'rtl.proposal', proposal })
        const { path, baseSha256, addedLines, removedLines, fastcheck } = proposal
        result = {
          status: 'proposal_ready',
          requiresConfirmation: true,
          path,
          baseSha256,
          addedLines,
          removedLines,
          fastcheck,
        }
      } else if (name === 'ecc_macro_manage' && policy.requiresProposal) {
        if (
          turn.policy !== 'workspace-write' ||
          !['set', 'import', 'remove'].includes(String(args.action)) ||
          !this.geometry
        )
          throw Error('Macro proposal unavailable')
        const step =
          turn.request.activeStep &&
          ['prefloorplan', 'macroplacement'].includes(
            turn.request.activeStep.toLowerCase().replace(/_/g, ''),
          )
            ? turn.request.activeStep
            : 'pre_floorplan'
        const proposal = await macroProposal(
          turn,
          args,
          () => this.geometry!(turn.context.workspacePath, step),
          async () => {
            const show = await mcp.callTool(name, {
              workspaceId: turn.context.workspaceId,
              action: 'show',
            })
            if (show.isError) throw Error('Cannot read macro placements')
            if (
              Array.isArray(show.content) &&
              typeof object(show.content[0]).text === 'string'
            )
              return JSON.parse(object(show.content[0]).text as string)
            return show.structuredContent ?? show
          },
        )
        turn.emit({ type: 'macro.proposal', proposal: { ...proposal, step } })
        result = {
          status: 'proposal_ready',
          requiresConfirmation: true,
          workspaceId: proposal.workspaceId,
          validation: proposal.validation,
        }
      } else if (
        policy.requiresProposal &&
        (name === 'ecc_project_configure' || name === 'ecc_tune_session')
      ) {
        const proposal = await eccProposal(turn, name, args)
        turn.emit({
          type:
            name === 'ecc_tune_session'
              ? 'tuning_launch.proposal'
              : 'project_config.proposal',
          proposal,
        })
        result = {
          status: 'proposal_ready',
          requiresConfirmation: true,
          proposalKind: policy.proposalKind,
        }
      } else if (policy.requiresProposal && !candidate) {
        // Adoption already has a forced preview or an explicit desktop confirmation.
        result = {
          isError: true,
          code: 'PROPOSAL_REQUIRED',
          schemaVersion: AI_CONTRACT_VERSION,
          requiresConfirmation: true,
          proposalKind: policy.proposalKind,
          guard: policy.guard,
          message: `${name} requires a confirmation card that Studio does not yet support.`,
        }
      } else result = await mcp.callTool(name, args)
      isError = result.isError === true
      value = result
      if (!isError && candidate) {
        const data = resultData(result)
        const revision = data.expectedRevision ?? data.expected_revision ?? data.revision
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
