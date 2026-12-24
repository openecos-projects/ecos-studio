import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type {
  CopilotByokProviderKind,
  DiscoveredLocalConfig,
  ImportLocalConfigInput,
} from '@ecos-studio/shared'
import { isLoopback, validateCopilotEndpoint } from './copilotProviderStream'

const MAX_CONFIG_BYTES = 256 * 1024

export interface ParsedLocalModelConfig {
  candidate: DiscoveredLocalConfig
  apiKey?: string
  apiKeyFile?: string
}

function classifyNetworkScope(baseUrl: string): DiscoveredLocalConfig['networkScope'] {
  const url = new URL(baseUrl)
  if (isLoopback(url)) return 'loopback'
  const host = url.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
    /^fc|^fd|^fe80:/i.test(host)
  ) {
    return 'intranet'
  }
  return 'external'
}

function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line
    const eq = cleaned.indexOf('=')
    if (eq <= 0) continue
    const key = cleaned.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = cleaned.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function cleanSecret(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 4096 || /[^!-~]/.test(trimmed)) return undefined
  return trimmed
}

function normalizeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return undefined
  try {
    validateCopilotEndpoint(trimmed, true)
    return trimmed
  } catch {
    return undefined
  }
}

function makeParsed(
  sourcePath: string,
  sourceType: DiscoveredLocalConfig['sourceType'],
  label: string,
  provider: CopilotByokProviderKind,
  baseUrl: string,
  model: string,
  apiKey?: string,
  apiKeyFile?: string,
): ParsedLocalModelConfig {
  const scope = classifyNetworkScope(baseUrl)
  const id = createHash('sha256')
    .update(`${sourceType}:${sourcePath}:${provider}:${baseUrl}:${model}`)
    .digest('hex')
    .slice(0, 12)
  return {
    candidate: {
      id,
      label,
      sourceType,
      sourcePath,
      provider,
      baseUrl,
      model,
      hasApiKey: Boolean(apiKey || apiKeyFile),
      networkScope: scope,
    },
    apiKey,
    apiKeyFile: apiKey ? undefined : apiKeyFile,
  }
}

function parseEnvMap(
  env: Record<string, string>,
  sourcePath: string,
  sourceType: DiscoveredLocalConfig['sourceType'],
  fallbackLabel: string,
): ParsedLocalModelConfig | null {
  const managedUrl = normalizeUrl(env.AI_MANAGED_BASE_URL)
  if (managedUrl) {
    const provider: CopilotByokProviderKind =
      env.AI_MANAGED_PROVIDER_KIND === 'anthropic' ? 'anthropic' : 'openai-compatible'
    const model = (env.AI_MANAGED_MODEL ?? '').trim()
    const label = (env.AI_MANAGED_MODEL_LABEL ?? model ?? fallbackLabel).trim()
    return makeParsed(
      sourcePath,
      sourceType,
      label || fallbackLabel,
      provider,
      managedUrl,
      model,
      cleanSecret(env.AI_MANAGED_API_KEY),
      env.AI_MANAGED_API_KEY_FILE,
    )
  }

  const ecosUrl = normalizeUrl(env.ECOS_AI_BASE_URL)
  if (ecosUrl) {
    const provider: CopilotByokProviderKind =
      env.ECOS_AI_PROVIDER === 'anthropic' ? 'anthropic' : 'openai-compatible'
    const model = (env.ECOS_AI_MODEL ?? '').trim()
    return makeParsed(
      sourcePath,
      sourceType,
      model ? `ECOS AI · ${model}` : fallbackLabel,
      provider,
      ecosUrl,
      model,
      cleanSecret(env.ECOS_AI_API_KEY),
      env.ECOS_AI_API_KEY_FILE,
    )
  }

  const anthropicUrl = normalizeUrl(env.ANTHROPIC_BASE_URL)
  const anthropicKey = cleanSecret(env.ANTHROPIC_AUTH_TOKEN ?? env.ANTHROPIC_API_KEY)
  if (anthropicUrl || anthropicKey || env.ANTHROPIC_API_KEY_FILE) {
    const url = anthropicUrl ?? 'https://api.anthropic.com'
    const model = (env.ANTHROPIC_MODEL ?? env.ANTHROPIC_DEFAULT_SONNET_MODEL ?? '').trim()
    return makeParsed(
      sourcePath,
      sourceType,
      model ? `${fallbackLabel} · ${model}` : fallbackLabel,
      'anthropic',
      url,
      model,
      anthropicKey,
      env.ANTHROPIC_API_KEY_FILE,
    )
  }

  const openaiUrl = normalizeUrl(env.OPENAI_BASE_URL ?? env.OPENAI_API_BASE)
  const openaiKey = cleanSecret(env.OPENAI_API_KEY)
  if (openaiUrl || openaiKey || env.OPENAI_API_KEY_FILE) {
    const url = openaiUrl ?? 'https://api.openai.com/v1'
    const model = (env.OPENAI_MODEL ?? '').trim()
    return makeParsed(
      sourcePath,
      sourceType,
      model ? `${fallbackLabel} · ${model}` : fallbackLabel,
      'openai-compatible',
      url,
      model,
      openaiKey,
      env.OPENAI_API_KEY_FILE,
    )
  }

  const deepseekKey = cleanSecret(env.DEEPSEEK_API_KEY)
  if (deepseekKey || env.DEEPSEEK_API_KEY_FILE) {
    const url = normalizeUrl(env.DEEPSEEK_BASE_URL) ?? 'https://api.deepseek.com/v1'
    const model = (env.DEEPSEEK_MODEL ?? 'deepseek-chat').trim()
    return makeParsed(
      sourcePath,
      sourceType,
      `${fallbackLabel} · ${model}`,
      'openai-compatible',
      url,
      model,
      deepseekKey,
      env.DEEPSEEK_API_KEY_FILE,
    )
  }

  return null
}

function parseCodexToml(text: string): {
  model: string
  providerName?: string
  baseUrl?: string
  envKey?: string
} {
  let model = ''
  let providerName: string | undefined
  const providers: Record<string, { baseUrl?: string; envKey?: string }> = {}
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const secMatch = /^\[([^\]]+)\]$/.exec(line)
    if (secMatch) {
      section = secMatch[1].trim()
      continue
    }
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"$/.exec(line)
    if (!kv) continue
    const [, key, val] = kv
    if (!section) {
      if (key === 'model') model = val.trim()
      if (key === 'model_provider') providerName = val.trim()
    } else if (section.startsWith('model_providers.')) {
      const name = section.slice('model_providers.'.length).trim()
      providers[name] ??= {}
      if (key === 'base_url') providers[name].baseUrl = val.trim()
      if (key === 'env_key') providers[name].envKey = val.trim()
    }
  }
  const active = providerName ? providers[providerName] : undefined
  return {
    model,
    providerName,
    baseUrl: active?.baseUrl,
    envKey: active?.envKey,
  }
}

async function readBoundedFile(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) return null
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

export async function parseLocalModelConfigFile(
  filePath: string,
  sourceType: DiscoveredLocalConfig['sourceType'] = 'custom-file',
  env: NodeJS.ProcessEnv = process.env,
  home = env.HOME ?? homedir(),
): Promise<ParsedLocalModelConfig | null> {
  const parsed = await readLocalConfig(filePath, sourceType, env)
  if (!parsed || parsed.apiKeyFile === undefined) return parsed
  const raw = parsed.apiKeyFile.trim()
  const path = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw
  if (!isAbsolute(path)) return null
  try {
    if (!(await lstat(path)).isFile()) return null
    await access(path, constants.R_OK)
    return { ...parsed, apiKeyFile: path }
  } catch {
    return null
  }
}

async function readLocalConfig(
  filePath: string,
  sourceType: DiscoveredLocalConfig['sourceType'],
  env: NodeJS.ProcessEnv,
): Promise<ParsedLocalModelConfig | null> {
  if (!isAbsolute(filePath)) return null
  const resolved = resolve(filePath)
  const raw = await readBoundedFile(resolved)
  if (!raw) return null
  const name = basename(resolved)

  if (name.endsWith('.json')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        if (parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)) {
          const envMap: Record<string, string> = {}
          for (const [k, v] of Object.entries(parsed.env as Record<string, unknown>)) {
            if (typeof v === 'string') envMap[k] = v
          }
          if (!envMap.ANTHROPIC_MODEL && typeof parsed.model === 'string') {
            envMap.ANTHROPIC_MODEL = parsed.model
          }
          const result = parseEnvMap(
            envMap,
            resolved,
            sourceType,
            sourceType === 'claude-settings' ? 'Claude Code 配置' : name,
          )
          if (result) return result
        }
        const directUrl = normalizeUrl(parsed.baseUrl ?? parsed.base_url)
        if (directUrl) {
          const provider: CopilotByokProviderKind =
            parsed.provider === 'anthropic' || parsed.kind === 'anthropic'
              ? 'anthropic'
              : 'openai-compatible'
          const model = typeof parsed.model === 'string' ? parsed.model.trim() : ''
          const apiKey = cleanSecret(parsed.apiKey ?? parsed.api_key)
          const keyFile = parsed.apiKeyFile ?? parsed.api_key_file
          if (!apiKey && keyFile !== undefined && typeof keyFile !== 'string') return null
          return makeParsed(
            resolved,
            sourceType,
            typeof parsed.label === 'string' && parsed.label.trim()
              ? parsed.label.trim()
              : model || name,
            provider,
            directUrl,
            model,
            apiKey,
            typeof keyFile === 'string' ? keyFile : undefined,
          )
        }
      }
    } catch {
      return null
    }
    return null
  }

  if (name.endsWith('.toml')) {
    const codex = parseCodexToml(raw)
    const baseUrl = normalizeUrl(codex.baseUrl)
    if (!baseUrl) return null
    let apiKey = codex.envKey ? cleanSecret(env[codex.envKey]) : undefined
    if (!apiKey) {
      const authRaw = await readBoundedFile(join(resolve(resolved, '..'), 'auth.json'))
      if (authRaw) {
        try {
          const auth = JSON.parse(authRaw) as Record<string, unknown>
          apiKey = cleanSecret(auth.OPENAI_API_KEY)
        } catch {
          // Ignore invalid sibling auth.json
        }
      }
    }
    const label = codex.model
      ? `Codex (${codex.providerName ?? 'custom'}) · ${codex.model}`
      : `Codex (${codex.providerName ?? 'custom'})`
    return makeParsed(
      resolved,
      sourceType,
      label,
      'openai-compatible',
      baseUrl,
      codex.model,
      apiKey,
    )
  }

  return parseEnvMap(
    parseEnvText(raw),
    resolved,
    sourceType,
    sourceType === 'managed-env' ? '本机托管 AI 配置' : name,
  )
}

export async function discoverLocalConfigs(
  options: { home?: string; env?: NodeJS.ProcessEnv; extraPaths?: string[] } = {},
): Promise<DiscoveredLocalConfig[]> {
  const home = options.home ?? options.env?.HOME ?? homedir()
  const env = options.env ?? process.env
  const providers = join(home, '.config', 'ecos-studio', 'providers')
  const entries = await readdir(providers, { withFileTypes: true }).catch(() => [])
  const profiles = entries
    .filter((entry) => entry.isFile() && /\.(env|json)$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .slice(0, 16)
  const targets: Array<{ path: string; type: DiscoveredLocalConfig['sourceType'] }> = [
    { path: join(home, '.config', 'ecos-studio', 'ai.env'), type: 'managed-env' },
    ...profiles.map((name) => ({
      path: join(providers, name),
      type: 'managed-env' as const,
    })),
    { path: join(home, '.claude', 'settings.json'), type: 'claude-settings' },
    { path: join(home, '.codex', 'config.toml'), type: 'codex-config' },
    ...(options.extraPaths ?? []).map((path) => ({
      path,
      type: 'custom-file' as const,
    })),
  ]

  const found: DiscoveredLocalConfig[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    const parsed = await parseLocalModelConfigFile(target.path, target.type, env, home)
    if (!parsed) continue
    const dedupKey = `${parsed.candidate.provider}|${parsed.candidate.baseUrl}|${parsed.candidate.model}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    found.push(parsed.candidate)
  }
  return found
}

export async function writeManagedCredentialFile(
  apiKey: string,
  endpointKey: string,
  credentialsDir = join(homedir(), '.config', 'ecos-studio', 'credentials'),
): Promise<string> {
  await mkdir(credentialsDir, { recursive: true, mode: 0o700 })
  const filename =
    createHash('sha256').update(endpointKey).digest('hex').slice(0, 16) + '.key'
  const filePath = join(credentialsDir, filename)
  await writeFile(filePath, apiKey + '\n', { encoding: 'utf8', mode: 0o600 })
  return filePath
}

export function buildImportConfigSaveInput(
  parsed: ParsedLocalModelConfig,
  input: ImportLocalConfigInput,
  options: { encryptionAvailable: boolean; credentialFilePath?: string },
) {
  const { candidate, apiKey, apiKeyFile } = parsed
  if (candidate.networkScope === 'external' && !input.allowExternal) {
    throw new Error('该配置指向公网服务，请确认允许公网连接后再导入。')
  }
  const sourceKind =
    candidate.networkScope === 'loopback'
      ? ('local-discovered' as const)
      : candidate.networkScope === 'intranet'
        ? ('intranet-server' as const)
        : ('cloud-byok' as const)
  const egressPolicy =
    candidate.networkScope === 'loopback'
      ? ('local_only' as const)
      : candidate.networkScope === 'intranet'
        ? ('intranet_only' as const)
        : ('external_allowed' as const)
  const allowPlaintextHttp =
    candidate.networkScope !== 'external' && candidate.baseUrl.startsWith('http://')
  const model = (input.model ?? candidate.model).trim()
  const config = {
    sourceKind,
    egressPolicy,
    allowPlaintextHttp,
    byokProvider: candidate.provider,
    roleBindings: {},
    baseUrl: candidate.baseUrl,
    model,
  }
  if (!apiKey && !apiKeyFile) return { ...config, credentialMode: 'none' as const }
  if (apiKey && options.encryptionAvailable)
    return { ...config, credentialMode: 'keyring' as const, apiKey }
  return {
    ...config,
    credentialMode: 'file' as const,
    credentialFilePath: apiKey ? options.credentialFilePath : apiKeyFile,
  }
}
