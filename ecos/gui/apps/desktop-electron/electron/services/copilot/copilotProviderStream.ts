import type { CopilotByokProviderKind } from '@ecos-studio/shared'
import { abortable, lines, object } from './copilotRuntime'

export function validateCopilotEndpoint(value: string): URL {
  if (/[\s\p{Cc}\\]|%(?:0[\da-f]|1[\da-f]|7f)/iu.test(value))
    throw new Error('Invalid Copilot endpoint URL.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid Copilot endpoint URL.')
  }
  const host = url.hostname.replace(/\.$/, '')
  if (
    !/^https?:\/\//i.test(value) ||
    url.username ||
    url.password ||
    /[?#]/.test(value) ||
    /^https?:\/\/[^/]*@/i.test(value) ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)
      )) ||
    /^(169\.254\.|metadata\.google\.internal$|\[fd00:ec2::254\]$|\[::ffff:a9fe:)/i.test(
      host,
    )
  ) {
    throw new Error('Copilot endpoints require HTTPS or a loopback HTTP address.')
  }
  return url
}

export function isLoopback(url: URL): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
}

// Only trusted main-process profiles may opt in. Require an unambiguous private IP literal.
export function allowsNoAuth(url: URL, authorizedIntranet = false): boolean {
  return (
    isLoopback(url) ||
    (authorizedIntranet &&
      url.protocol === 'https:' &&
      /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname))
  )
}

export function providerUrl(baseUrl: string, kind: CopilotByokProviderKind): URL {
  const url = validateCopilotEndpoint(baseUrl)
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname =
    kind === 'anthropic'
      ? `${path.endsWith('/v1') ? path : `${path}/v1`}/messages`
      : `${path}/chat/completions`
  return url
}

export interface ProviderToolCall {
  id: string
  name: string
  json: string
}

export interface ProviderTurn {
  text: string
  calls: ProviderToolCall[]
  anthropicContent: Record<string, unknown>[]
}

async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  async function* chunks() {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return
      yield chunk.value
    }
  }
  let data = ''
  try {
    for await (const line of lines(chunks())) {
      if (line.startsWith('data:')) {
        data += (data ? '\n' : '') + line.slice(5).trimStart()
        if (data.length > 1_048_576) throw new Error('Provider SSE event is too large.')
      } else if (!line && data) {
        yield data
        data = ''
      }
    }
    if (data) yield data
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function readProviderTurn(
  body: ReadableStream<Uint8Array>,
  kind: CopilotByokProviderKind,
  emitText: (text: string) => void,
  signal: AbortSignal,
): Promise<ProviderTurn> {
  const calls = new Map<number, ProviderToolCall>()
  const blocks = new Map<number, Record<string, unknown>>()
  let text = ''
  let complete = false
  let totalBytes = 0
  const addText = (value: unknown) => {
    if (typeof value !== 'string' || !value) return
    text += value
    emitText(value)
  }
  const addCall = (index: unknown, id: unknown, name: unknown, json: unknown) => {
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= 32
    ) {
      throw new Error('Provider returned too many tool calls.')
    }
    const call = calls.get(index) ?? { id: '', name: '', json: '' }
    if (typeof id === 'string') call.id = id
    if (typeof name === 'string') call.name += name
    if (typeof json === 'string') call.json += json
    calls.set(index, call)
  }
  for await (const data of sseData(body)) {
    signal.throwIfAborted()
    totalBytes += data.length
    if (totalBytes > 2_097_152)
      throw new Error('Provider stream exceeded the size limit.')
    if (data === '[DONE]') break
    const event = object(JSON.parse(data))
    if (event.type === 'error' || event.error)
      throw new Error('The Copilot provider reported a streaming error.')
    if (kind === 'anthropic') {
      const index = event.index
      const delta = object(event.delta)
      if (event.type === 'message_stop') {
        complete = true
        break
      }
      if (typeof index !== 'number') continue
      if (event.type === 'content_block_start') {
        const block = object(event.content_block)
        blocks.set(index, block)
        if (block.type === 'tool_use') addCall(index, block.id, block.name, undefined)
        if (block.type === 'text') addText(block.text)
      } else if (event.type === 'content_block_delta') {
        const block = blocks.get(index)
        if (delta.type === 'text_delta' && block && typeof delta.text === 'string') {
          block.text = String(block.text ?? '') + delta.text
          addText(delta.text)
        } else if (delta.type === 'input_json_delta' && block?.type === 'tool_use') {
          addCall(index, undefined, undefined, delta.partial_json)
        }
      }
    } else {
      const choice = object(Array.isArray(event.choices) ? event.choices[0] : undefined)
      const delta = object(choice.delta)
      addText(delta.content)
      if (Array.isArray(delta.tool_calls)) {
        for (const value of delta.tool_calls) {
          const entry = object(value)
          const fn = object(entry.function)
          addCall(entry.index, entry.id, fn.name, fn.arguments)
        }
      }
      if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls')
        complete = true
      else if (typeof choice.finish_reason === 'string')
        throw new Error('The Copilot provider ended the response early.')
    }
  }
  signal.throwIfAborted()
  if (!complete) throw new Error('The Copilot provider stream ended before completion.')
  const sortedCalls = [...calls.entries()].sort(([a], [b]) => a - b)
  const ids = new Set<string>()
  for (const [index, call] of sortedCalls) {
    if (!call.id || !call.name || ids.has(call.id))
      throw new Error('Provider returned an invalid tool call.')
    ids.add(call.id)
    const block = blocks.get(index)
    if (block) {
      call.json ||= JSON.stringify(block.input ?? {})
      try {
        block.input = JSON.parse(call.json)
      } catch {
        block.input = {}
      }
    }
  }
  return {
    text,
    calls: sortedCalls.map(([, call]) => call),
    anthropicContent: [...blocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, block]) => block),
  }
}

export async function rejectsVisionContent(response: Response, signal: AbortSignal) {
  if (![400, 422].includes(response.status) || !response.body) return false
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let detail = ''
  try {
    while (detail.length < 8192) {
      const part = await abortable(reader.read(), signal)
      if (part.done) break
      detail += decoder.decode(part.value.subarray(0, 8192 - detail.length), {
        stream: true,
      })
    }
    return /image|vision|multimodal/i.test(detail)
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
