import { providerEnvelope } from '../copilot/copilotErrors'
import { errorEnvelope } from '../errorEnvelope'
import type { AiProviderDiagnostic } from '@ecos-studio/shared'
import type { CopilotProfiles } from '../copilot/copilotProfiles'
import { parseEndpoint } from '../copilot/networkPolicy'
import { redactSecrets } from '../copilot/copilotRedaction'
import {
  requestProviderCompletion,
  fetchEndpointModels,
  type ProviderInput,
  parseStructuredJsonWithRepair,
} from '../copilot/providerProbe'

import { cleanOutbound } from './rtlRedaction'

export class AiProviderGateway {
  constructor(private readonly profiles: Pick<CopilotProfiles, 'turn'>) {}
  async diagnoseAiProvider(input: ProviderInput): Promise<AiProviderDiagnostic> {
    const start = Date.now()
    const env = process.env
    const proxy =
      input.proxyUrl ||
      (input.baseUrl.startsWith('https:') && (env.HTTPS_PROXY || env.https_proxy)) ||
      env.HTTP_PROXY ||
      env.http_proxy ||
      env.ALL_PROXY ||
      env.all_proxy ||
      env.HTTPS_PROXY ||
      env.https_proxy
    const result: AiProviderDiagnostic = {
      reachable: false,
      latencyMs: 0,
      proxyBypassed: false,
      detectedProxyUrl: null,
      httpStatus: null,
      discoveredModels: [],
      errorCode: null,
      fixHints: [],
    }
    if (proxy) {
      const url = URL.parse(proxy)
      result.detectedProxyUrl =
        url && ['http:', 'https:', 'socks5:'].includes(url.protocol)
          ? url.protocol + '//' + url.host
          : '已隐藏'
    }
    try {
      const url = parseEndpoint(input.baseUrl)
      if (url.pathname === '/') url.pathname = '/v1'
      const { models } = await fetchEndpointModels({
        ...input,
        baseUrl: url.href,
        onTarget(local) {
          result.proxyBypassed = local && !!proxy
        },
        onResponse(status) {
          if (!result.httpStatus || status < 300) result.httpStatus = status
        },
      })
      result.reachable = true
      result.discoveredModels = models.slice(0, 20)
      if (!models.length)
        result.fixHints.push('服务已连接，请先下载或加载模型，再刷新列表。')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const status = result.httpStatus
      const [code, hint] =
        status === 401 || status === 403
          ? ['AUTH', '检查 API Key、凭据来源和访问权限。']
          : status === 404
            ? ['NOT_FOUND', '检查服务地址是否包含 /v1，Ollama 请确认 /api/tags 可用。']
            : status
              ? [
                  status >= 400 ? 'HTTP_ERROR' : 'INVALID_RESPONSE',
                  '核对模型列表接口和服务端日志。',
                ]
              : /policy|blocked|allowlist|HTTPS|Invalid Copilot/.test(message)
                ? ['POLICY', '检查服务地址、数据出境策略、内网白名单及 HTTPS 设置。']
                : /timeout/i.test(message)
                  ? ['TIMEOUT', '连接超时，请检查防火墙、代理与模型服务负载。']
                  : [
                      'CONNECTION_FAILED',
                      '请启动 Ollama、vLLM 或 LM Studio，检查监听地址、端口及证书。',
                    ]
      result.errorCode = code
      result.fixHints.push(hint)
      const incoming = providerEnvelope(error, hint, input.apiKey)
      if (incoming) result.ecos_error = incoming
      else if (code === 'POLICY')
        result.ecos_error = errorEnvelope(
          'ai.provider.egress_blocked',
          'auth_security',
          'with_changes',
          hint,
        )
      else if (code === 'CONNECTION_FAILED' || (status && status >= 500))
        result.ecos_error = errorEnvelope(
          'ai.provider.upstream_unavailable',
          'external_dependency',
          'transient',
          hint,
        )
    }
    result.latencyMs = Date.now() - start
    return result
  }
  async structured<T>(prompt: string, validate: (v: unknown) => v is T): Promise<T> {
    const attempt = await this.completeStructuredAttempt(prompt, validate)
    if (!attempt.ok) throw Error('模型请求失败或返回的 RTL 格式无效。')
    return attempt.data
  }
  async completeStructuredAttempt<T>(
    prompt: string | ((redact: (text: string) => string) => string),
    validate: (v: unknown) => v is T,
  ) {
    let policy: string | undefined
    let credential: string | null = null
    try {
      const { config, key } = await this.profiles.turn()
      policy = config.egressPolicy
      credential = key
      const model = config.roleBindings?.coding_repair || config.model
      if (config.sourceKind === 'offline' || config.mode !== 'byok' || !model.trim())
        throw Error('请选择可用的模型服务。')
      const text = await requestProviderCompletion(
        { ...config, provider: config.byokProvider, apiKey: key, model },
        typeof prompt === 'string'
          ? cleanOutbound(prompt, key)
          : prompt((value) => cleanOutbound(value, key)),
      )
      // Check raw and decoded output before schema validation. Even a malformed
      // answer containing a credential must terminate the entire repair loop.
      const data = parseStructuredJsonWithRepair(text, (v): v is unknown => v !== null)
      if (key && (text.includes(key) || JSON.stringify(data).includes(key)))
        throw Error('Invalid RTL response')
      try {
        if (data !== null && validate(data))
          return {
            ok: true as const,
            data,
            redact: (value: string) => redactSecrets(value, key),
          }
      } catch {
        // Schema validators may throw on invalid draft paths or sizes.
      }
      return {
        ok: false as const,
        reason: 'Invalid JSON or draft schema. Return a complete valid draft.',
      }
    } catch (error) {
      throw sanitizedProviderError(error, policy, credential)
    }
  }
}

// Provider errors may contain credentials and response bodies. Do not pass them across IPC.
function sanitizedProviderError(error: unknown, policy?: string, key?: string | null) {
  if (error instanceof Error && error.message === '请选择可用的模型服务。')
    return Error('请选择可用的模型服务。')
  const blocked =
    policy &&
    error instanceof Error &&
    error.message.startsWith('Copilot endpoint blocked by egress policy')
  const message = blocked
    ? 'RTL Studio blocked by egress policy: ' + policy
    : '模型请求失败或返回的 RTL 格式无效。'
  const ecos_error =
    providerEnvelope(error, message, key) ??
    (blocked
      ? errorEnvelope(
          'ai.provider.egress_blocked',
          'auth_security',
          'with_changes',
          message,
        )
      : undefined)
  return Object.assign(new Error(message), { ecos_error })
}
