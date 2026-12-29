import type { CopilotByokProviderKind, CopilotProbeResult } from '@ecos-studio/shared'
import { providerUrl } from './copilotProviderStream'
import { abortable, object } from './copilotRuntime'
import { parseEndpoint, type NetworkOptions } from './networkPolicy'
import { providerRequest } from './providerTransport'

export interface ProviderInput extends NetworkOptions {
  onTarget?: (local: boolean) => void
  onResponse?: (status: number) => void
  baseUrl: string
  provider: CopilotByokProviderKind
  apiKey?: string | null
}
const toolHint =
  '当前本地模型未开启 Tool Calling；若使用 vLLM 请在启动参数增加 --enable-auto-tool-choice --tool-call-parser，或自动降级为纯对话诊断模式。'
const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

export function extractProviderText(
  response: unknown,
  provider: CopilotByokProviderKind,
): string | undefined {
  const data = object(response)
  const anthropic = provider === 'anthropic'
  const choice = Array.isArray(data.choices) ? object(data.choices[0]) : {}
  const content = anthropic ? data.content : object(choice.message).content
  if (!anthropic && typeof content === 'string') return content
  if (!Array.isArray(content)) return
  const text = content
    .map(object)
    .flatMap((part) =>
      part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
    )
  if (text.length) return text.join('\n')
  const fallback = object(content[0]).text
  if (anthropic && typeof fallback === 'string') return fallback
}

export function stripJsonFence(text: string) {
  const trimmed = text.trim()
  return trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? trimmed
}

export function parseStructuredJsonWithRepair<T>(
  rawText: string,
  validator: (v: unknown) => v is T,
): T | null {
  if (typeof rawText !== 'string') return null
  const raw = stripJsonFence(rawText)
  const start = raw.search(/[[{]/)
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'))
  const text = start >= 0 && end >= start ? raw.slice(start, end + 1) : raw
  try {
    // Skip quoted strings so a literal ",}" stays intact.
    const data: unknown = JSON.parse(
      text.replace(/"(?:[^"\\]|\\.)*"|,\s*(?=[}\]])/g, (match) =>
        match.startsWith(',') ? '' : match,
      ),
    )
    return validator(data) ? data : null
  } catch {
    return null
  }
}
async function request(
  input: ProviderInput,
  url: URL,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
  body?: unknown,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const anthropic = input.provider === 'anthropic'
  if (anthropic) headers['anthropic-version'] = '2023-06-01'
  if (input.apiKey)
    headers[anthropic ? 'x-api-key' : 'Authorization'] = anthropic
      ? input.apiKey
      : 'Bearer ' + input.apiKey
  const res = await providerRequest(
    url,
    input,
    {
      method: body ? 'POST' : 'GET',
      headers,
      signal,
      body: JSON.stringify(body),
      redirect: 'error',
    },
    fetchImpl,
    true,
    input.onTarget,
  )
  input.onResponse?.(res.status)
  if (!res.ok || !res.body) {
    void res.body?.cancel().catch(() => undefined)
    throw Error('Provider HTTP ' + res.status)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  try {
    let size = 0
    while (true) {
      const next = await reader.read()
      if (next.done) return Buffer.concat(chunks).toString('utf8')
      size += next.value.length
      if (size > 1048576) throw Error('Provider response too large.')
      chunks.push(next.value)
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}
async function bounded<T>(ms: number, task: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(Error('Provider timeout')), ms)
  try {
    return await abortable(task(controller.signal), controller.signal)
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

export async function fetchEndpointModels(
  input: ProviderInput,
  fetchImpl?: typeof fetch,
) {
  return bounded(3000, async (signal) => {
    const url = parseEndpoint(input.baseUrl)
    const path = url.pathname.replace(/\/+$/, '')
    url.pathname =
      (input.provider === 'anthropic' && !path.endsWith('/v1') ? path + '/v1' : path) +
      '/models'
    const urls = [url]
    if (url.port === '11434') urls.push(new URL('/api/tags', url))
    const replies = await Promise.allSettled(
      urls.map(async (endpoint, i) => {
        const raw = await request(input, endpoint, signal, fetchImpl)
        let json: Record<string, unknown>
        try {
          json = object(JSON.parse(raw))
        } catch {
          throw Error('Invalid provider model list.')
        }
        const rows = i ? json.models : json.data
        if (!Array.isArray(rows)) throw Error('Invalid provider model list.')
        return rows
          .map((item) => (i ? (item?.name ?? item?.model) : item?.id))
          .filter(
            (id): id is string =>
              typeof id === 'string' &&
              !!id.trim() &&
              !(input.apiKey && id.includes(input.apiKey)) &&
              id.length <= 256 &&
              !/\p{Cc}/u.test(id),
          )
      }),
    )
    if (replies.every((res) => res.status === 'rejected')) throw replies[0]?.reason
    return {
      models: [
        ...new Set(
          replies.flatMap((res) => (res.status === 'fulfilled' ? res.value : [])),
        ),
      ].sort(),
    }
  })
}

export async function probeProviderCapabilities(
  input: ProviderInput & { model: string },
  fetchImpl?: typeof fetch,
): Promise<CopilotProbeResult> {
  const started = Date.now()
  const capabilities: CopilotProbeResult['capabilities'] = {
    streaming: false,
    toolCalling: false,
    vision: false,
    structuredOutput: false,
    unattended: false,
  }
  const hints: string[] = []
  const anthropic = input.provider === 'anthropic'
  let error: string | undefined
  try {
    await bounded(15000, async (signal) => {
      if (!input.model.trim()) throw Error('请先选择模型。')
      const url = providerUrl(input.baseUrl, input.provider)
      const schema = { type: 'object', properties: {} }
      const tool = { name: 'ping', description: 'Check connection' }
      const image = anthropic
        ? {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: pixel },
          }
        : { type: 'image_url', image_url: { url: 'data:image/png;base64,' + pixel } }
      const run = async (
        kind: 'streaming' | 'toolCalling' | 'structuredOutput' | 'vision',
      ) => {
        const stream = kind === 'streaming'
        const prompt =
          kind === 'structuredOutput'
            ? 'Return JSON object {"ok":true}'
            : kind === 'toolCalling'
              ? 'Call ping.'
              : 'Reply OK'
        const raw = await request(input, url, signal, fetchImpl, {
          model: input.model,
          stream,
          max_tokens: stream ? 16 : anthropic ? 512 : 384,
          messages: [
            {
              role: 'user',
              content:
                kind === 'vision' ? [{ type: 'text', text: prompt }, image] : prompt,
            },
          ],
          ...(kind === 'toolCalling'
            ? {
                tools: [
                  anthropic
                    ? { ...tool, input_schema: schema }
                    : { type: 'function', function: { ...tool, parameters: schema } },
                ],
                tool_choice: anthropic ? { type: 'auto' } : 'auto',
              }
            : {}),
          ...(kind === 'structuredOutput' && !anthropic
            ? { response_format: { type: 'json_object' } }
            : {}),
        })
        signal.throwIfAborted()
        if (stream) {
          capabilities.streaming = raw.split(/\r?\n/).some((line) => {
            if (!line.startsWith('data:')) return false
            try {
              const event = JSON.parse(line.slice(5))
              if (anthropic)
                return ['message_start', 'content_block_delta'].includes(event.type)
              const delta = event.choices?.[0]?.delta
              return (
                (typeof delta?.content === 'string' && !!delta.content) ||
                (typeof delta?.reasoning_content === 'string' &&
                  !!delta.reasoning_content) ||
                (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0)
              )
            } catch {
              return false
            }
          })
          return
        }
        const response = JSON.parse(raw)
        if (!response || response.error) return
        const message = response.choices?.[0]?.message
        capabilities[kind] =
          kind === 'structuredOutput'
            ? !!parseStructuredJsonWithRepair(
                extractProviderText(response, input.provider) ?? '',
                (v): v is object => !!v && typeof v === 'object' && !Array.isArray(v),
              )
            : kind === 'toolCalling'
              ? anthropic
                ? Array.isArray(response.content) &&
                  response.content.some(
                    (part: { type: string }) => part?.type === 'tool_use',
                  )
                : !!message?.tool_calls?.length
              : !!extractProviderText(response, input.provider)?.trim()
      }
      const [chat] = await Promise.allSettled([
        run('streaming'),
        run('toolCalling'),
        run('structuredOutput'),
        run('vision'),
      ])
      if (chat.status === 'rejected') throw chat.reason
      if (!capabilities.streaming) throw Error('未收到有效的流式对话响应。')
    })
  } catch (cause) {
    error = cause instanceof Error ? cause.message : '能力自检失败'
    if (input.apiKey) error = error.replaceAll(input.apiKey, '[REDACTED]')
  }
  if (!capabilities.toolCalling && capabilities.streaming) hints.push(toolHint)
  capabilities.lastVerifiedAt = new Date().toISOString()
  return {
    ok: !error,
    capabilities,
    hints,
    latencyMs: Date.now() - started,
    ...(error ? { error } : {}),
  }
}

/** Non-streaming completions share the probe's pinned transport and body limits. */
export async function requestProviderCompletion(
  input: ProviderInput & { model: string },
  prompt: string,
) {
  return bounded(60000, async (signal) => {
    const url = providerUrl(input.baseUrl, input.provider)
    const raw = await request(input, url, signal, undefined, {
      model: input.model,
      stream: false,
      max_tokens: 8192,
      messages: [{ role: 'user', content: prompt }],
    })
    const response = JSON.parse(raw)
    const content = extractProviderText(response, input.provider)
    if (response?.error || typeof content !== 'string')
      throw Error('Invalid model response')
    return content
  })
}
