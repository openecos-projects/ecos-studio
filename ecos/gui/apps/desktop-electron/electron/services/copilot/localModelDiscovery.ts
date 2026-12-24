import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { get } from 'node:http'
import { delimiter, isAbsolute, join } from 'node:path'

import type { DiscoveredLocalModel } from '@ecos-studio/shared'
export type { DiscoveredLocalModel } from '@ecos-studio/shared'

const defaults = new Map([
  [8000, 'vLLM'],
  [8080, 'llama-server / LocalAI'],
  [1234, 'LM Studio'],
  [9997, 'Xinference'],
  [30000, 'SGLang'],
])

function presetPort(value: string | undefined, fallback: number): number | undefined {
  // Only retain a numeric port. Never forward credentials, paths, query strings or hostnames.
  const match =
    /^(?:http:\/\/)?(?:localhost|127\.0\.0\.1)(?::(\d{1,5}))?(?:\/v1)?\/?$/i.exec(
      value ?? '',
    )
  if (!match) return
  const port = Number(match[1] ?? fallback)
  return port > 0 && port <= 65535 ? port : undefined
}

async function hasOllama(env: NodeJS.ProcessEnv): Promise<boolean> {
  // Check PATH directly. Running "ollama list" could contact a remote OLLAMA_HOST.
  for (const directory of (env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const file = join(directory, 'ollama')
    try {
      if (!(await stat(file)).isFile()) continue
      await access(file, constants.X_OK)
      return true
    } catch {
      continue
    }
  }
  return false
}

function modelNames(body: string, tags: boolean): { valid: boolean; names: string[] } {
  const json = JSON.parse(body)
  if (!json || typeof json !== 'object') return { valid: false, names: [] }
  const items = tags ? json.models : json.data
  if (!Array.isArray(items)) {
    return {
      valid: !tags && json.object === 'list' && items === null,
      names: [],
    }
  }
  return {
    valid: true,
    names: items
      .map((item) => (tags ? (item?.name ?? item?.model) : item?.id))
      .filter(
        (name): name is string =>
          typeof name === 'string' &&
          !!name.trim() &&
          name.length <= 256 &&
          !/\p{Cc}/u.test(name),
      ),
  }
}

// Direct HTTP with no proxy, DNS, redirects, shared agent or ambient auth.
function probe(
  port: number,
  tags: boolean,
  signal: AbortSignal,
): Promise<{ valid: boolean; names: string[]; authRequired?: boolean } | null> {
  return new Promise((resolve) => {
    const request = get(
      {
        host: '127.0.0.1',
        port,
        path: tags ? '/api/tags' : '/v1/models',
        agent: false,
        signal,
      },
      (response) => {
        response.on('error', () => resolve(null))
        if (response.statusCode !== 200) {
          response.destroy()
          resolve({
            valid: false,
            names: [],
            authRequired:
              !tags && (response.statusCode === 401 || response.statusCode === 403),
          })
          return
        }
        const chunks: Buffer[] = []
        let bytes = 0
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 1024 * 1024) {
            response.destroy()
            resolve({ valid: false, names: [] })
          } else chunks.push(chunk)
        })
        response.on('end', () => {
          try {
            resolve(modelNames(Buffer.concat(chunks).toString('utf8'), tags))
          } catch {
            resolve({ valid: false, names: [] })
          }
        })
      },
    )
    request.on('error', () => resolve(null))
  })
}

export async function discoverLocalModels(
  env: NodeJS.ProcessEnv = process.env,
): Promise<DiscoveredLocalModel[]> {
  const ports = new Map(defaults)
  const custom = presetPort(env.ECOS_AI_BASE_URL, 80)
  if (custom && !ports.has(custom)) ports.set(custom, 'Local OpenAI-compatible')
  const ollama = presetPort(env.OLLAMA_HOST, 11434) ?? 11434
  ports.set(11434, 'Ollama')
  ports.set(ollama, 'Ollama')
  let extra = 0
  for (const token of (env.ECOS_AI_DISCOVERY_PORTS ?? '').split(',')) {
    const port = Number(token)
    if (!/^\d{1,5}$/.test(token.trim()) || port < 1 || port > 65535 || ports.has(port))
      continue
    ports.set(port, 'Local OpenAI-compatible')
    if (++extra === 8) break
  }
  const signal = AbortSignal.timeout(500)
  const installed = Promise.race([
    hasOllama(env),
    new Promise<boolean>((resolve) =>
      signal.addEventListener('abort', () => resolve(false), { once: true }),
    ),
  ])
  let ollamaResponded = false
  let ollamaValidApi = false
  const models = await Promise.all(
    [...ports].map(async ([port, providerLabel]) => {
      const isOllama = providerLabel === 'Ollama'
      const responses = await Promise.all([
        probe(port, false, signal),
        ...(isOllama ? [probe(port, true, signal)] : []),
      ])
      if (port === ollama && responses.some((result) => result !== null))
        ollamaResponded = true
      if (port === ollama && responses.some((result) => result?.valid))
        ollamaValidApi = true
      const names = [...new Set(responses.flatMap((result) => result?.names ?? []))]
      if (!names.length && responses[0]?.authRequired)
        return [discovered(port, providerLabel, '', 'auth_required')]
      return names.map((model) => discovered(port, providerLabel, model, 'ready'))
    }),
  )
  const results = models.flat()
  if (
    ollamaValidApi &&
    !results.some((m) => m.baseUrl === `http://127.0.0.1:${ollama}/v1`)
  )
    results.push(discovered(ollama, 'Ollama', '', 'no_models'))
  else if (!ollamaResponded && (await installed))
    results.push(discovered(ollama, 'Ollama', '', 'daemon_stopped'))
  return results
}

function discovered(
  port: number,
  providerLabel: string,
  model: string,
  status: DiscoveredLocalModel['status'],
): DiscoveredLocalModel {
  return {
    providerLabel,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model,
    transport: 'openai-compatible',
    requiresApiKey: status === 'auth_required',
    networkScope: 'loopback',
    status,
  }
}
