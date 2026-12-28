import { runtimeText, ui } from '@/i18n/messages'
import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { CopilotPublicConfig, CopilotStatus } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import { modelBadge, modelConnection } from './copilotCards'

export const featureLabels = {
  streaming: '流式',
  toolCalling: '工具',
  structuredOutput: 'JSON',
  vision: '识图',
}

export function connectionError(error: unknown, ...secrets: (string | undefined)[]) {
  let text = error instanceof Error ? error.message : String(error)
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, ui('[已隐藏]'))
  return text
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .replace(
      /(?:Bearer\s+|(?:api[_ -]?key|token|authorization)\s*[:=]\s*(?:Bearer\s+)?|sk-)[^\s，]+/gi,
      ui('[已隐藏]'),
    )
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200)
}

function target(config: CopilotPublicConfig) {
  return JSON.stringify([
    config.sourceKind,
    config.baseUrl,
    config.byokProvider,
    config.roleBindings?.chat || config.model,
    config.credentialMode,
    config.credentialFilePath,
    config.credentialEnvVar,
    config.egressPolicy,
    config.allowPlaintextHttp,
    config.customCaCertPath,
    config.proxyUrl,
  ])
}

// Retain the last verification across settings sessions, without retaining input keys.
export const useConnectionCheck = defineStore('copilot-connection-check', () => {
  const store = useCopilotStore()
  const checking = ref(false)
  const last = ref<{
    target: string
    error?: string
    verifiedAt?: string
    latency?: number
  }>()

  function display(status: CopilotStatus, role: 'chat' | 'coding_repair' = 'chat') {
    const check = last.value?.target === target(status.config) ? last.value : undefined
    const model = modelBadge(status, role)
    const current =
      check &&
      status.capabilities?.lastVerifiedAt === check.verifiedAt &&
      model.label === (status.config.roleBindings?.chat || status.config.model)
        ? check
        : undefined
    const state = checking.value
      ? 'checking'
      : current?.error
        ? 'failed'
        : modelConnection(model)
    return { model, state, error: current?.error, latency: current?.latency } as const
  }

  async function verify(
    config: CopilotPublicConfig,
    action: 'save' | 'import' | 'manual',
    secret?: string,
  ) {
    const id = target(config)
    const name = config.roleBindings?.chat || config.model
    let verifiedAt = store.status?.capabilities?.lastVerifiedAt
    try {
      const result = await store.probeCapabilities()
      verifiedAt = result.capabilities.lastVerifiedAt
      if (!result.ok || !result.capabilities.streaming)
        throw Error(result.error || ui('未收到有效的流式对话响应。'))
      last.value = { target: id, verifiedAt, latency: result.latencyMs }
      const features = [
        ui('流式'),
        result.capabilities.toolCalling && ui('工具'),
        result.capabilities.structuredOutput && ui('结构化'),
        result.capabilities.vision && ui('识图'),
      ]
        .filter(Boolean)
        .join('/')
      const prefix = action === 'import' ? ui('已导入并启用：{0} ·', name) + ' ' : ''
      return (
        prefix +
        ui('已接入并验证可用：{0}（延迟 {1} ms · {2}）', name, result.latencyMs, features)
      )
    } catch (cause) {
      const error = connectionError(cause, secret)
      last.value = { target: id, error, verifiedAt }
      return (
        (action !== 'manual'
          ? ui('已保存配置，但连通性验证失败：')
          : ui('连通性验证失败：')) + runtimeText(error)
      )
    }
  }
  return { checking, display, verify }
})
