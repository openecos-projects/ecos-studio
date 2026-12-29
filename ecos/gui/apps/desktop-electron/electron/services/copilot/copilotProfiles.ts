import { isAbsolute } from 'node:path'
import {
  COPILOT_BYOK_PRESETS,
  type CopilotConfigSaveInput,
  type CopilotPublicConfig,
  type CopilotProbeResult,
} from '@ecos-studio/shared'
import type { SettingsStore } from '../settingsStore'
import type { CopilotSecretStore } from './copilotSecretStore'
import {
  CredentialResolver,
  isCredentialVariable,
  type CredentialReference,
} from './credentialResolver'
import { isLoopback, validateCopilotEndpoint } from './copilotProviderStream'
import { validateProxyUrl } from './networkPolicy'
import { fetchEndpointModels, probeProviderCapabilities } from './providerProbe'
import { object } from './copilotRuntime'

type Config = Omit<CopilotPublicConfig, 'hasApiKey' | 'encryptionAvailable'> &
  Required<Pick<CopilotPublicConfig, 'egressPolicy' | 'credentialMode' | 'sourceKind'>>
const CONFIG_KEY = 'copilot.config'
const defaultUrl = 'http://127.0.0.1:11434/v1'
function loopback(url: string) {
  try {
    return isLoopback(new URL(url))
  } catch {
    return false
  }
}
function restore(stored: Record<string, unknown>): Config {
  const fresh = !Object.keys(stored).length
  const baseUrl =
    typeof stored.baseUrl === 'string'
      ? stored.baseUrl
      : fresh
        ? defaultUrl
        : COPILOT_BYOK_PRESETS[0].baseUrl
  const local = loopback(baseUrl)
  const source = stored.sourceKind
  const sourceKind =
    source === 'offline' ||
    source === 'intranet-server' ||
    source === 'local-discovered' ||
    source === 'local-cli' ||
    source === 'cloud-byok'
      ? source
      : fresh
        ? 'local-discovered'
        : stored.mode === 'byok'
          ? local
            ? 'local-discovered'
            : 'cloud-byok'
          : 'local-cli'
  const policy = stored.egressPolicy
  const mode = stored.credentialMode
  const roles = object(stored.roleBindings)
  const string = (value: unknown) => (typeof value === 'string' ? value : '')
  return {
    sourceKind,
    mode: sourceKind === 'local-cli' ? 'local-cli' : 'byok',
    egressPolicy:
      policy === 'external_allowed' ||
      policy === 'intranet_only' ||
      policy === 'local_only'
        ? policy
        : policy !== undefined ||
            sourceKind === 'local-discovered' ||
            sourceKind === 'offline'
          ? 'local_only'
          : sourceKind === 'intranet-server'
            ? 'intranet_only'
            : 'external_allowed',
    credentialMode:
      mode === 'env' ||
      mode === 'file' ||
      mode === 'session_memory' ||
      mode === 'none' ||
      mode === 'keyring'
        ? mode
        : fresh || sourceKind === 'intranet-server'
          ? 'none'
          : 'keyring',
    credentialEnvVar: mode === 'file' ? '' : string(stored.credentialEnvVar),
    credentialFilePath: mode === 'env' ? '' : string(stored.credentialFilePath),
    proxyUrl: string(stored.proxyUrl),
    customCaCertPath: string(stored.customCaCertPath),
    agentPriorsPath: string(stored.agentPriorsPath),
    allowPlaintextHttp: stored.allowPlaintextHttp === true,
    experienceMode: stored.experienceMode === 'expert' ? 'expert' : 'beginner',
    roleBindings: {
      chat: string(roles.chat),
      coding_repair: string(roles.coding_repair),
    },
    localCliTool: stored.localCliTool === 'codex' ? 'codex' : 'claude',
    policy:
      stored.policy === 'workspace-write' || stored.policy === 'candidate'
        ? stored.policy
        : 'read-only',
    byokProvider: stored.byokProvider === 'anthropic' ? 'anthropic' : 'openai-compatible',
    baseUrl,
    model:
      typeof stored.model === 'string'
        ? stored.model
        : fresh
          ? ''
          : COPILOT_BYOK_PRESETS[0].model,
  }
}

function updated(previous: Config, input: CopilotConfigSaveInput): Config {
  const { apiKey, ...changes } = input
  const next = { ...previous, ...changes }
  const changed =
    next.baseUrl !== previous.baseUrl || next.byokProvider !== previous.byokProvider
  if (!input.sourceKind) {
    if (input.mode === 'local-cli') next.sourceKind = 'local-cli'
    else if (input.mode === 'byok' || changed)
      next.sourceKind = loopback(next.baseUrl) ? 'local-discovered' : 'cloud-byok'
  }
  next.mode = next.sourceKind === 'local-cli' ? 'local-cli' : 'byok'
  if (changed || next.sourceKind !== previous.sourceKind) {
    next.credentialMode =
      input.credentialMode ?? (next.sourceKind === 'cloud-byok' ? 'keyring' : 'none')
    next.allowPlaintextHttp = input.allowPlaintextHttp ?? false
    next.proxyUrl = input.proxyUrl ?? ''
    next.customCaCertPath = input.customCaCertPath ?? ''
    next.roleBindings = input.roleBindings ?? {}
    next.credentialEnvVar = input.credentialEnvVar ?? ''
    next.credentialFilePath = input.credentialFilePath ?? ''
    if (
      !input.egressPolicy &&
      next.sourceKind === 'intranet-server' &&
      previous.egressPolicy === 'external_allowed'
    )
      next.egressPolicy = 'intranet_only'
    if (!input.egressPolicy && next.sourceKind === 'local-discovered')
      next.egressPolicy = 'local_only'
  }
  if (apiKey && !input.credentialMode) next.credentialMode = 'keyring'
  if (next.sourceKind === 'offline') next.egressPolicy = 'local_only'
  if (next.sourceKind === 'offline' || next.mode === 'local-cli')
    next.credentialMode = 'none'
  if (next.credentialMode === 'env') next.credentialFilePath = ''
  if (next.credentialMode === 'file') next.credentialEnvVar = ''
  if (next.mode === 'byok' && next.sourceKind !== 'offline') {
    const url = validateCopilotEndpoint(next.baseUrl, next.allowPlaintextHttp)
    if (next.sourceKind === 'local-discovered' && !isLoopback(url))
      throw Error('本机模型必须使用回环地址。')
    if (next.proxyUrl) validateProxyUrl(next.proxyUrl)
  }
  if (
    apiKey &&
    [
      next.baseUrl,
      next.model,
      next.customCaCertPath,
      next.proxyUrl,
      next.agentPriorsPath,
      next.credentialEnvVar,
      next.credentialFilePath,
      ...Object.values(next.roleBindings ?? {}),
    ].some((v) => v?.includes(apiKey))
  )
    throw Error('Enter the API key only in the API key field.')
  if (next.credentialMode === 'file' && !next.credentialFilePath)
    throw Error('请提供凭据文件绝对路径。')
  if (next.credentialMode === 'env' && !isCredentialVariable(next.credentialEnvVar ?? ''))
    throw Error('请使用 ECOS_AI_* 或受支持的 API_KEY 环境变量。')
  for (const path of [
    next.customCaCertPath,
    next.agentPriorsPath,
    next.credentialMode === 'file' ? next.credentialFilePath : null,
  ])
    if (path && !isAbsolute(path)) throw Error('请提供绝对路径。')
  return next
}

function identity(c: Config) {
  return JSON.stringify([
    c.sourceKind,
    c.baseUrl,
    c.byokProvider,
    c.roleBindings?.chat || c.model,
    c.egressPolicy,
    c.credentialMode,
    c.credentialEnvVar,
    c.credentialFilePath,
    c.proxyUrl,
    c.customCaCertPath,
    c.allowPlaintextHttp,
  ])
}

export class CopilotProfiles {
  private writes: Promise<unknown> = Promise.resolve()
  private readonly resolver: CredentialResolver
  private profile?: { endpoint: string; reference: CredentialReference }
  private last?: { id: string; result: CopilotProbeResult }
  private disposed = false
  constructor(
    private readonly settings: Pick<SettingsStore, 'get' | 'set'>,
    private readonly secrets: Pick<
      CopilotSecretStore,
      'encryptionAvailable' | 'hasApiKey' | 'getApiKey' | 'setApiKey' | 'clearApiKey'
    >,
  ) {
    this.resolver = new CredentialResolver((id) =>
      id === 'default' ? secrets : undefined,
    )
  }
  private write<T>(run: () => Promise<T>) {
    const next = this.writes.then(() => {
      if (this.disposed) throw Error('Copilot is shutting down.')
      return run()
    })
    this.writes = next.catch(() => undefined)
    return next
  }
  private async read() {
    return restore(object(await this.settings.get(CONFIG_KEY)))
  }
  private clear() {
    this.profile = undefined
    this.resolver.dispose()
  }
  dispose() {
    this.disposed = true
    this.clear()
  }
  useCredential(endpoint: string, reference: CredentialReference, value?: string) {
    return this.write(async () => {
      const config = await this.read()
      if (config.baseUrl !== endpoint) throw Error('Copilot endpoint changed.')
      validateCopilotEndpoint(endpoint, config.allowPlaintextHttp)
      this.clear()
      if (reference.kind === 'session_memory')
        this.resolver.setSessionSecret(reference.profileId, endpoint, value ?? '')
      this.profile = { endpoint, reference: { ...reference } }
    })
  }
  private async key(config: Config, useProfile = true) {
    if (useProfile && this.profile?.endpoint === config.baseUrl)
      return this.resolver.resolve(this.profile.reference, config.baseUrl)
    switch (config.credentialMode) {
      case 'keyring':
        return this.secrets.getApiKey()
      case 'none':
        return null
      case 'env':
        return this.resolver.resolve({
          kind: 'env',
          varName: config.credentialEnvVar ?? '',
        })
      case 'file':
        return this.resolver.resolve({
          kind: 'file',
          path: config.credentialFilePath ?? '',
        })
      case 'session_memory':
        throw Error('请重新输入会话临时 Key。')
    }
  }
  private async publicConfig(c: Config): Promise<CopilotPublicConfig> {
    return {
      ...c,
      encryptionAvailable: this.secrets.encryptionAvailable(),
      hasApiKey:
        c.credentialMode === 'keyring'
          ? await this.secrets.hasApiKey()
          : c.credentialMode === 'session_memory' && this.profile?.endpoint === c.baseUrl,
    }
  }
  current() {
    return this.write(() => this.read())
  }
  status() {
    return this.write(async () => {
      const c = await this.read()
      const last = this.last?.id === identity(c) ? this.last.result : undefined
      return {
        config: await this.publicConfig(c),
        capabilities: last?.capabilities,
        hints: last?.hints,
      }
    })
  }
  save(input: CopilotConfigSaveInput, expectedEndpoint?: string) {
    return this.write(async () => {
      const previous = await this.read()
      if (expectedEndpoint !== undefined && expectedEndpoint !== previous.baseUrl)
        throw Error('Copilot endpoint changed.')
      const c = updated(previous, input)
      const { apiKey } = input
      const changed =
        c.baseUrl !== previous.baseUrl || c.byokProvider !== previous.byokProvider
      if (apiKey && c.credentialMode === 'keyring' && !this.secrets.encryptionAvailable())
        throw Error('COPILOT_ENCRYPTION_UNAVAILABLE')
      if (
        apiKey &&
        c.credentialMode !== 'keyring' &&
        c.credentialMode !== 'session_memory'
      )
        throw Error('Unexpected credential.')
      if (changed || apiKey !== undefined || previous.credentialMode !== c.credentialMode)
        this.clear()
      if (
        changed ||
        apiKey === '' ||
        (previous.credentialMode === 'keyring' && c.credentialMode !== 'keyring')
      )
        await this.secrets.clearApiKey()
      await this.settings.set(CONFIG_KEY, c)
      if (apiKey) {
        if (c.credentialMode === 'session_memory') {
          this.resolver.setSessionSecret('default', c.baseUrl, apiKey)
          this.profile = {
            endpoint: c.baseUrl,
            reference: { kind: 'session_memory', profileId: 'default' },
          }
        } else await this.secrets.setApiKey(apiKey)
      }
      return this.publicConfig(c)
    })
  }
  clearSession() {
    return this.write(async () => {
      this.clear()
      return this.publicConfig(await this.read())
    })
  }
  turn(skipKey = false) {
    return this.write(async () => {
      const config = await this.read()
      const key =
        skipKey || config.sourceKind === 'offline' ? null : await this.key(config)
      const authorizedIntranet =
        this.profile?.reference.kind === 'none' ||
        (config.sourceKind === 'intranet-server' && config.credentialMode === 'none')
      const toolsEnabled =
        this.last?.id === identity(config) && this.last.result.ok
          ? this.last.result.capabilities.toolCalling
          : true
      return { config, key, authorizedIntranet, toolsEnabled }
    })
  }
  async probeInput(input: CopilotConfigSaveInput = {}) {
    return this.write(async () => {
      const current = await this.read()
      const c = updated(current, input)
      if (c.sourceKind === 'offline' || c.mode !== 'byok') throw Error('请选择模型服务。')
      const same =
        c.baseUrl === current.baseUrl && c.byokProvider === current.byokProvider
      const apiKey =
        input.apiKey ||
        (!same && ['keyring', 'session_memory'].includes(c.credentialMode)
          ? null
          : await this.key(c, same && c.credentialMode === current.credentialMode))
      return {
        id: identity(c),
        params: {
          ...c,
          provider: c.byokProvider,
          model: c.roleBindings?.chat || c.model,
          apiKey,
        },
      }
    })
  }
  async fetchModels(input?: CopilotConfigSaveInput) {
    return fetchEndpointModels((await this.probeInput(input)).params)
  }
  async probe(input?: CopilotConfigSaveInput) {
    const { id, params } = await this.probeInput(input)
    const result = await probeProviderCapabilities(params)
    this.last = { id, result }
    return result
  }
}
