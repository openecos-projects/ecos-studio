import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, it, expect, vi } from 'vitest'
import { AiProviderGateway } from './aiProviderGateway'
import { providerRequest } from '../copilot/providerTransport'

const gateway = new AiProviderGateway({ turn: vi.fn() })
const options = { provider: 'openai-compatible', egressPolicy: 'local_only' } as const
afterEach(() => vi.unstubAllEnvs())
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
  ).toMatchObject({ reachable: false, errorCode: 'POLICY', httpStatus: null })
})
