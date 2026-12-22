import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, it, expect, vi } from 'vitest'
import { AiProviderGateway } from './aiProviderGateway'
import * as probe from '../copilot/providerProbe'
import { providerRequest } from '../copilot/providerTransport'

const gateway = new AiProviderGateway({ turn: vi.fn() })
const options = { provider: 'openai-compatible', egressPolicy: 'local_only' } as const
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})
it.each([200, 401, 404])(
  'diagnoses HTTP %s directly without disclosing secrets',
  async (status) => {
    vi.stubEnv('HTTP_PROXY', 'http://user:secret@127.0.0.1:1/private')
    const server = createServer((req, res) => {
      expect(req.url).toBe('/v1/models')
      res.writeHead(status)
      res.end(
        JSON.stringify({
          data: [
            { id: 'secret' },
            ...Array.from({ length: 24 }, (_, i) => ({ id: 'model' + i })),
          ],
        }),
      )
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw Error()
      const result = await gateway.diagnoseAiProvider({
        ...options,
        apiKey: 'secret',
        baseUrl: 'http://localhost:' + address.port,
      })
      expect(result).toMatchObject({
        proxyBypassed: true,
        detectedProxyUrl: 'http://127.0.0.1:1',
        httpStatus: status,
        reachable: status === 200,
        errorCode: status === 200 ? null : status === 401 ? 'AUTH' : 'NOT_FOUND',
      })
      expect(JSON.stringify(result)).not.toContain('secret')
      expect(result.discoveredModels).toHaveLength(status === 200 ? 20 : 0)
      if (status !== 200) expect(result.fixHints.length).toBeGreaterThan(0)
    } finally {
      server.close()
    }
  },
)
it.each(['[::1]', '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1'])(
  'bypasses proxy for %s after validating scope',
  async (host) => {
    const target = vi.fn()
    await providerRequest(
      new URL('http://' + host),
      {
        egressPolicy: 'intranet_only',
        allowPlaintextHttp: true,
        proxyUrl: 'http://127.0.0.1:1',
      },
      { signal: AbortSignal.timeout(1000) },
      async () => new Response(),
      true,
      target,
    )
    expect(target).toHaveBeenCalledWith(true)
  },
)
it('keeps egress policy authoritative', async () => {
  expect(
    await gateway.diagnoseAiProvider({ ...options, baseUrl: 'http://10.0.0.1' }),
  ).toMatchObject({
    reachable: false,
    errorCode: 'POLICY',
    httpStatus: null,
    ecos_error: { code: 'ai.provider.egress_blocked' },
  })
})

it('sanitizes provider configuration errors before issuing a structured request', async () => {
  const gateway = new AiProviderGateway({
    turn: vi.fn().mockRejectedValue(new Error('hidden-configuration')),
  })
  await expect(
    gateway.structured('request', (v): v is string => typeof v === 'string'),
  ).rejects.toThrow('模型请求失败或返回的 RTL 格式无效。')
})

it('projects provider failure metadata without copying response bodies into diagnostics', async () => {
  vi.spyOn(probe, 'fetchEndpointModels').mockRejectedValueOnce({
    ecos_error: {
      schema_version: 1,
      occurrence_id: 'err_12345678',
      code: 'ai.provider.upstream_unavailable',
      category: 'external_dependency',
      retryable: true,
      retry_mode: 'transient',
      message: 'hidden-body',
      details: { response: 'hidden-provider-response' },
    },
  })
  const result = await gateway.diagnoseAiProvider({
    ...options,
    baseUrl: 'http://127.0.0.1',
  })
  expect(result.ecos_error).toMatchObject({
    occurrence_id: 'err_12345678',
    code: 'ai.provider.upstream_unavailable',
  })
  expect(JSON.stringify(result)).not.toContain('hidden-')
})

it('classifies HTTP 503 without passing the server response through', async () => {
  vi.spyOn(probe, 'fetchEndpointModels').mockImplementationOnce(async (input) => {
    input.onResponse?.(503)
    throw new Error('hidden-provider-body')
  })
  const result = await gateway.diagnoseAiProvider({
    ...options,
    baseUrl: 'http://127.0.0.1',
  })
  expect(result).toMatchObject({
    reachable: false,
    httpStatus: 503,
    ecos_error: { code: 'ai.provider.upstream_unavailable', retry_mode: 'transient' },
  })
  expect(JSON.stringify(result)).not.toContain('hidden-')
})

it('parses a fenced RTL response after an Anthropic thinking block', async () => {
  const server = createServer((_req, res) => {
    res.end(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'internal' },
          { type: 'text', text: '```json\n{"rtl":"module top; endmodule"}\n```' },
        ],
      }),
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error()
    const gateway = new AiProviderGateway({
      turn: vi.fn().mockResolvedValue({
        key: null,
        config: {
          baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
          byokProvider: 'anthropic',
          egressPolicy: 'local_only',
          mode: 'byok',
          model: 'reasoner',
        },
      }),
    })
    await expect(
      gateway.structured(
        'Generate a mock module',
        (v): v is { rtl: string } =>
          !!v && typeof v === 'object' && 'rtl' in v && typeof v.rtl === 'string',
      ),
    ).resolves.toEqual({ rtl: 'module top; endmodule' })
  } finally {
    server.close()
  }
})
