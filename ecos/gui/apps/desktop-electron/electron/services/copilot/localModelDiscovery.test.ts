import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { discoverLocalModels } from './localModelDiscovery'

const servers: Server[] = []
async function local(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture address')
  return `http://127.0.0.1:${address.port}`
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        }),
    ),
  )
})

it('merges both Ollama APIs and OpenAI-compatible responses using numeric loopback only', async () => {
  const requests: string[] = []
  const headers: unknown[] = []
  const ollama = await local((req, res) => {
    requests.push(req.url!)
    headers.push(req.headers)
    res.end(
      JSON.stringify(
        req.url === '/api/tags'
          ? { models: [{ name: 'llama' }, { model: 'gemma' }] }
          : { data: [{ id: 'llama' }] },
      ),
    )
  })
  const vllm = await local((req, res) => {
    requests.push(req.url!)
    headers.push(req.headers)
    res.end(
      JSON.stringify({
        data: [{ id: 'model-vllm' }, null, { id: 55 }],
        secret: 'private',
      }),
    )
  })
  const models = await discoverLocalModels({
    OLLAMA_HOST: ollama.replace('127.0.0.1', 'localhost'),
    ECOS_AI_BASE_URL: vllm + '/v1',
    OPENAI_API_KEY: 'private',
  })
  expect(requests.sort()).toEqual(['/api/tags', '/v1/models', '/v1/models'])
  expect(
    models
      .filter((m) => m.baseUrl === ollama + '/v1')
      .map((m) => m.model)
      .sort(),
  ).toEqual(['gemma', 'llama'])
  expect(models).toContainEqual(
    expect.objectContaining({
      model: 'model-vllm',
      baseUrl: vllm + '/v1',
      requiresApiKey: false,
      transport: 'openai-compatible',
      networkScope: 'loopback',
      status: 'ready',
    }),
  )
  expect(JSON.stringify({ models, headers })).not.toContain('private')
  for (const model of models) expect(new URL(model.baseUrl).hostname).toBe('127.0.0.1')
})

it('ignores credential-bearing URLs, remote presets, malformed payloads and redirects', async () => {
  let hits = 0
  const destination = await local((_, res) => {
    hits++
    res.end()
  })
  const source = await local((req, res) => {
    if (req.url === '/api/tags') res.end('{invalid')
    else res.writeHead(302, { location: destination }).end()
  })
  const results = await discoverLocalModels({
    OLLAMA_HOST: source,
    ECOS_AI_BASE_URL: destination + '?token=private',
  })
  await discoverLocalModels({
    OLLAMA_HOST: 'http://remote.invalid:1234',
    ECOS_AI_BASE_URL: destination.replace('http://', 'http://user:private@'),
  })
  expect(hits).toBe(0)
  expect(JSON.stringify(results)).not.toContain('private')
  expect(results.some((m) => m.baseUrl === source + '/v1')).toBe(false)
})

it('bounds stalled bodies and accepts unreachable ports without failing discovery', async () => {
  const url = await local((_, res) => {
    res.write('[')
  })
  const start = Date.now()
  const results = await discoverLocalModels({
    OLLAMA_HOST: url,
    ECOS_AI_BASE_URL: 'http://127.0.0.1:1',
  })
  expect(Date.now() - start).toBeLessThan(1500)
  expect(results.some((m) => m.baseUrl === url + '/v1')).toBe(false)
})

it('reports an installed CLI without executing it when the daemon is stopped', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ollama-'))
  try {
    await writeFile(join(directory, 'ollama'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    const models = await discoverLocalModels({
      PATH: directory,
      OLLAMA_HOST: '127.0.0.1:1',
    })
    expect(models).toContainEqual(
      expect.objectContaining({
        providerLabel: 'Ollama',
        status: 'daemon_stopped',
        baseUrl: 'http://127.0.0.1:1/v1',
      }),
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('reports no_models when Ollama daemon responds 200 with an empty model list', async () => {
  const ollama = await local((req, res) => {
    res.end(
      req.url === '/api/tags'
        ? JSON.stringify({ models: [] })
        : JSON.stringify({ data: [] }),
    )
  })
  const models = await discoverLocalModels({ OLLAMA_HOST: ollama })
  expect(models).toContainEqual(
    expect.objectContaining({
      providerLabel: 'Ollama',
      status: 'no_models',
      baseUrl: ollama + '/v1',
    }),
  )
})

it.each([401, 403])(
  'reports HTTP %i once per extra port, without sending credentials',
  async (code) => {
    const requests: unknown[] = []
    const url = await local((req, res) => {
      requests.push([req.url, req.headers.authorization])
      res.writeHead(code).end()
    })
    const port = new URL(url).port
    const results = await discoverLocalModels({
      ECOS_AI_DISCOVERY_PORTS: [
        '0',
        '-1',
        '65536',
        '5e2',
        '1.5',
        url,
        ' ' + port,
        port,
      ].join(','),
    })
    expect(requests).toEqual([['/v1/models', undefined]])
    expect(results.filter((m) => m.baseUrl === url + '/v1')).toEqual([
      expect.objectContaining({
        status: 'auth_required',
        requiresApiKey: true,
        model: '',
        networkScope: 'loopback',
      }),
    ])
  },
)

it('limits discovery to eight distinct extra ports and prefers public Ollama tags', async () => {
  const urls = await Promise.all(
    Array.from({ length: 9 }, () => local((_, res) => res.writeHead(401).end())),
  )
  const ollama = await local((req, res) => {
    if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'public' }] }))
    else res.writeHead(401).end()
  })
  const results = await discoverLocalModels({
    ECOS_AI_DISCOVERY_PORTS: urls.map((url) => new URL(url).port).join(','),
    OLLAMA_HOST: ollama,
  })
  expect(results.filter((m) => urls.includes(new URL(m.baseUrl).origin))).toHaveLength(8)
  expect(results.filter((m) => m.baseUrl === ollama + '/v1')).toEqual([
    expect.objectContaining({ status: 'ready', model: 'public', requiresApiKey: false }),
  ])
})
