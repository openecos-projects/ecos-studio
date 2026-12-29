import { extractProviderText } from './providerProbe'
import { describe, it, expect, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  fetchEndpointModels,
  parseStructuredJsonWithRepair,
  probeProviderCapabilities,
} from './providerProbe'
const input = {
  baseUrl: 'http://127.0.0.1:8000/v1',
  provider: 'openai-compatible',
  model: 'local',
  egressPolicy: 'local_only',
} as const
describe('provider probes', () => {
  it('combines Ollama tags with sorted OpenAI IDs without auth', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'z' }, { id: 'a' }] }))
      .mockResolvedValueOnce(Response.json({ models: [{ name: 'a' }, { model: 'm' }] }))
    const result = await fetchEndpointModels(
      { ...input, baseUrl: 'http://localhost:11434/v1/' },
      request,
    )
    expect(result.models).toEqual(['a', 'm', 'z'])
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      'http://localhost:11434/v1/models',
      'http://localhost:11434/api/tags',
    ])
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(request.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization')
  })
  it('pins live requests, refuses redirects and enforces egress before I/O', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/v1/models') res.end('{"data":[{"id":"local"}]}')
      else {
        res.writeHead(302, { Location: '/v1/models' })
        res.end()
      }
    }).listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw Error()
      const baseUrl = 'http://localhost:' + address.port
      const lookup = vi.fn(async () => [{ address: '127.0.0.1' }])
      await expect(
        fetchEndpointModels({
          ...input,
          baseUrl: 'http://test.local:' + address.port,
          lookup,
        }),
      ).rejects.toThrow(/local_only/)
      expect(lookup).not.toHaveBeenCalled()
      expect(
        (await fetchEndpointModels({ ...input, baseUrl: baseUrl + '/v1', lookup }))
          .models,
      ).toEqual(['local'])
      expect(lookup).toHaveBeenCalledOnce()
      await expect(fetchEndpointModels({ ...input, baseUrl, lookup })).rejects.toThrow(
        /redirect/,
      )
      const mock = vi.fn()
      await expect(
        fetchEndpointModels({ ...input, baseUrl: 'https://10.0.1.1' }, mock),
      ).rejects.toThrow(/egress/)
      expect(mock).not.toHaveBeenCalled()
    } finally {
      server.close()
    }
  })
  it('sends four minimal probes and explains unsupported tool choice', async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      if (body.stream)
        return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n')
      if (body.tools)
        return new Response('tool_choice requires --enable-auto-tool-choice', {
          status: 400,
        })
      if (body.response_format)
        return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
      return new Response('', { status: 422 })
    })
    const result = await probeProviderCapabilities(input, request)
    expect(request).toHaveBeenCalledTimes(4)
    expect(result).toMatchObject({
      ok: true,
      capabilities: {
        streaming: true,
        toolCalling: false,
        structuredOutput: true,
        vision: false,
      },
    })
    expect(result.hints.join('')).toContain('--tool-call-parser')
  })
  it('bounds the whole operation even for stalled transports', async () => {
    vi.useFakeTimers()
    try {
      const stuck = vi.fn<typeof fetch>(() => new Promise(() => {}))
      const models = fetchEndpointModels(input, stuck).catch((error) => error)
      const probe = probeProviderCapabilities(input, stuck)
      await vi.advanceTimersByTimeAsync(3000)
      expect(await models).toMatchObject({ message: 'Provider timeout' })
      await vi.advanceTimersByTimeAsync(12000)
      expect(await probe).toMatchObject({ ok: false, latencyMs: 15000 })
    } finally {
      vi.useRealTimers()
    }
  })
  it('repairs fences and trailing commas while preserving strings and requiring a schema', () => {
    const valid = (v: unknown): v is { x: string } =>
      !!v && typeof v === 'object' && 'x' in v && typeof v.x === 'string'
    expect(
      parseStructuredJsonWithRepair('Output:\n```json\n{"x":",}",}\n```', valid),
    ).toEqual({ x: ',}' })
    expect(parseStructuredJsonWithRepair('{"x":42}', valid)).toBeNull()
    expect(parseStructuredJsonWithRepair('process.exit()', valid)).toBeNull()
  })
})
it('checks native Anthropic blocks, API headers and rejects invalid JSON output', async () => {
  const request = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe('http://127.0.0.1:8000/v1/messages')
    expect(init?.headers).toMatchObject({ 'x-api-key': 'value' })
    const body = JSON.parse(String(init?.body))
    if (body.stream) return new Response('data: {"type":"message_start"}\n\n')
    return Response.json({
      content: [
        body.tools
          ? { type: 'tool_use', name: 'ping' }
          : { type: 'text', text: 'not JSON' },
      ],
    })
  })
  const result = await probeProviderCapabilities(
    { ...input, provider: 'anthropic', apiKey: 'value' },
    request,
  )
  expect(result.capabilities).toMatchObject({
    streaming: true,
    toolCalling: true,
    structuredOutput: false,
    vision: true,
  })
})

it('extracts only ordered text blocks from reasoning providers', async () => {
  expect(
    extractProviderText(
      {
        choices: [
          {
            message: {
              reasoning_content: 'hidden',
              content: [
                { type: 'text', text: 'one' },
                { type: 'image_url' },
                { type: 'text', text: 'two' },
              ],
            },
          },
        ],
      },
      'openai-compatible',
    ),
  ).toBe('one\ntwo')
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (body.stream) return new Response('data: {"type":"message_start"}\n\n')
    return Response.json({
      content: [
        { type: 'thinking', thinking: 'hidden' },
        body.tools
          ? { type: 'tool_use', name: 'ping' }
          : { type: 'text', text: '{"ok":true}' },
      ],
    })
  })
  const result = await probeProviderCapabilities(
    { ...input, provider: 'anthropic' },
    request,
  )
  expect(result.capabilities).toMatchObject({
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: true,
  })
})

it('allows thinking before final content and tool calls, including reasoning-only SSE', async () => {
  const budgets: number[] = []
  const result = await probeProviderCapabilities(input, async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    budgets.push(body.max_tokens)
    if (body.stream)
      return new Response(
        'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n',
      )
    const message = {
      reasoning_content: 'thinking',
      ...(body.max_tokens > 32
        ? body.tools
          ? { tool_calls: [{ function: { name: 'ping' } }] }
          : { content: body.response_format ? '{"ok":true}' : 'OK' }
        : {}),
    }
    return Response.json({ choices: [{ message }] })
  })
  expect(budgets.sort((a, b) => a - b)).toEqual([16, 384, 384, 384])
  expect(result).toMatchObject({
    ok: true,
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
    },
  })
})

it.each([
  [{ role: 'assistant' }, false],
  [{ tool_calls: [{ index: 0 }] }, true],
] as const)('validates stream payload %j', async (delta, valid) => {
  const result = await probeProviderCapabilities(
    input,
    async () =>
      new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'),
  )
  expect(result.ok).toBe(valid)
})
