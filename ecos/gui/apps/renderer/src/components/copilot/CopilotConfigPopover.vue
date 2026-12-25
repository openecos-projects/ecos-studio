<template>
  <form ref="form" class="config" :aria-label="ui('Copilot 设置')" @submit.prevent="save">
    <div class="summary">
      <strong>{{ title }}</strong>
      <div class="row">
        <span class="badge">{{ policies[egress] }}</span>
        <div class="mode-switch" role="group" :aria-label="ui('模型配置视图')">
          <button
            type="button"
            :aria-pressed="configView === 'simple'"
            @click="configView = 'simple'"
          >
            {{ ui('简单模式') }}
          </button>
          <button
            type="button"
            :disabled="connection.checking"
            :aria-pressed="configView === 'advanced'"
            @click="configView = 'advanced'"
          >
            {{ ui('高级配置') }}
          </button>
        </div>
        <button
          v-if="store.showConfig"
          type="button"
          :aria-label="ui('完成设置')"
          @click="store.showConfig = false"
        >
          {{ ui('完成') }}
        </button>
      </div>
    </div>
    <CopilotSimpleModelSetup
      v-if="configView === 'simple'"
      ref="simpleSetup"
      :status="props.status"
      @updated="syncFromSaved"
    />
    <template v-else>
      <div v-if="endpointSource" class="badges">
        <span
          v-for="(label, key) in badges"
          :key="key"
          class="badge"
          :data-ready="capabilities?.[key]"
          >{{ capabilities ? (capabilities[key] ? '✓' : '×') : '·' }} {{ label }}</span
        >
        <span v-if="probe">{{ probe.latencyMs }} ms</span>
      </div>
      <p v-for="hint in hints" :key="hint" class="warning">{{ hint }}</p>
      <label
        >{{ ui('模型来源') }}
        <select v-model="source" :aria-label="ui('模型来源')" @change="changeSource">
          <option value="local-discovered">
            {{ ui('本机已部署模型（自动发现 · 推荐）') }}
          </option>
          <option value="intranet-server">{{ ui('局域网自建大模型') }}</option>
          <option value="local-cli">{{ ui('本机 CLI 订阅（Claude / Codex）') }}</option>
          <option value="cloud-byok">{{ ui('第三方 API Key') }}</option>
          <option value="offline">{{ ui('纯离线分析（无模型）') }}</option>
        </select>
      </label>
      <template v-if="source === 'local-discovered'">
        <div class="summary">
          <span>{{ ui('仅扫描本机 · 不发送密钥') }}</span
          ><button type="button" :disabled="busy" @click="scan">
            {{ ui('重新扫描') }}
          </button>
        </div>
        <p v-if="local.some((item) => item.status === 'no_models')">
          {{
            ui(
              '检测到本机 Ollama 服务已运行，但尚未拉取模型（可执行 ollama pull 后重新扫描）。',
            )
          }}
        </p>
        <p v-else-if="!local.length">
          {{ ui('未发现服务。请启动本机模型后重新扫描。') }}
        </p>
        <p v-if="local.some((item) => item.status === 'auth_required')" class="warning">
          {{
            ui(
              '本机鉴权服务需要 API Key。可在简单模式填写密钥探测，或选择「局域网自建大模型」，使用密钥文件（file）或系统密钥环（keyring）。',
            )
          }}
        </p>
        <div class="models">
          <button
            v-for="item in local"
            :key="item.baseUrl + item.model"
            type="button"
            class="model"
            :disabled="busy || item.status !== 'ready'"
            :aria-pressed="
              item.status === 'ready' && item.model === model && item.baseUrl === baseUrl
            "
            @click="choose(item)"
          >
            <strong>{{
              item.model ||
              (item.status === 'auth_required'
                ? ui('服务已运行 · 需要 API Key')
                : item.status === 'no_models'
                  ? ui('服务已运行 · 未拉取模型')
                  : ui('服务未启动'))
            }}</strong>
            <small>{{ item.providerLabel }} · {{ item.baseUrl }}</small>
          </button>
        </div>
      </template>
      <template v-else-if="source === 'local-cli'">
        <div class="row">
          <label
            >{{ ui('本机客户端')
            }}<select v-model="localCliTool">
              <option value="claude">Claude Code</option>
              <option value="codex">Codex</option>
            </select></label
          >
          <span class="badge" :title="cli.detail ?? cli.version ?? ''">{{
            readiness[cli.availability]
          }}</span>
        </div>
        <p v-if="blocked" role="alert" class="warning">
          {{
            ui(
              '已阻止 · Claude / Codex 默认连接公网服务，请改用本机或内网模型，或明确选择允许公网。',
            )
          }}
        </p>
      </template>
      <p v-else-if="source === 'offline'">
        {{ ui('不调用大模型。保留工作区诊断、PPA 求解器和本地工具。') }}
      </p>
      <template v-else>
        <div class="row">
          <label v-if="source === 'cloud-byok'"
            >{{ ui('服务预设')
            }}<select v-model="preset" @change="selectPreset">
              <option v-for="item in presets" :key="item.id" :value="item.id">
                {{ item.label }}
              </option>
            </select></label
          >
          <label
            >{{ ui('API 协议')
            }}<select v-model="provider">
              <option value="openai-compatible">OpenAI-compatible</option>
              <option value="anthropic">Anthropic</option>
            </select></label
          >
        </div>
        <label
          >{{ ui('服务地址')
          }}<input
            v-model.trim="baseUrl"
            :aria-label="ui('服务地址')"
            required
            maxlength="2048"
            placeholder="http://10.x.x.x:8000/v1"
            @input="resetEndpoint"
        /></label>
        <label v-if="source === 'intranet-server'" class="check"
          ><input v-model="http" type="checkbox" />{{ ui('允许内网明文 HTTP') }}</label
        >
        <label
          >{{ ui('凭据方式')
          }}<select
            v-model="credential"
            :aria-label="ui('凭据方式')"
            @change="apiKey = ''"
          >
            <option v-if="source === 'intranet-server'" value="none">
              {{ ui('无需 Key') }}
            </option>
            <option value="env">{{ ui('环境变量引用') }}</option>
            <option value="file">{{ ui('0600 凭据文件') }}</option>
            <option value="session_memory">{{ ui('仅本次会话临时 Key') }}</option>
            <option v-if="config.encryptionAvailable" value="keyring">
              {{ ui('系统加密') }}
            </option>
          </select></label
        >
        <p v-if="!config.encryptionAvailable">
          {{ ui('系统加密不可用，可引用环境变量、0600 文件或使用会话临时 Key。') }}
        </p>
        <label v-if="credential === 'env'"
          >{{ ui('环境变量名称')
          }}<input v-model.trim="env" required placeholder="ECOS_AI_API_KEY"
        /></label>
        <label v-else-if="credential === 'file'"
          >{{ ui('凭据文件绝对路径')
          }}<input v-model.trim="file" required placeholder="/home/user/.config/ecos/key"
        /></label>
        <template v-else-if="credential !== 'none'">
          <label
            >{{ ui('API Key') }}
            {{ credential === 'session_memory' ? ui('· 仅保存在内存，退出后清除') : '' }}
            <input
              v-model.trim="apiKey"
              type="password"
              autocomplete="new-password"
              maxlength="4096"
              :placeholder="hasKey ? ui('已设置 · 输入以更换') : ui('输入 API Key')"
            />
          </label>
          <button v-if="hasKey" type="button" :disabled="busy" @click="clearKey">
            {{ ui('清除 Key') }}
          </button>
        </template>
        <button type="button" :disabled="busy || blocked || !baseUrl" @click="fetchList">
          {{ ui('拉取模型列表 (/v1/models)') }}
        </button>
        <select v-if="models.length" v-model="model" :aria-label="ui('模型列表')">
          <option value="">{{ ui('选择模型') }}</option>
          <option v-for="id in models" :key="id">{{ id }}</option>
        </select>
        <label
          >{{ ui('模型 ID')
          }}<input
            v-model.trim="model"
            required
            maxlength="256"
            :placeholder="ui('模型 ID')"
        /></label>
      </template>
      <div class="row">
        <label
          >{{ ui('数据安全')
          }}<select
            v-model="egress"
            :aria-label="ui('数据安全')"
            :disabled="source === 'offline'"
          >
            <option v-for="(label, id) in policies" :key="id" :value="id">
              {{ label }}
            </option>
          </select></label
        >
        <label
          >{{ ui('ECC 权限')
          }}<select v-model="policy" :aria-label="ui('ECC 权限')">
            <option>{{ ui('read-only') }}</option>
            <option>{{ ui('candidate') }}</option>
            <option>workspace-write</option>
          </select></label
        >
      </div>
      <p v-if="blocked && endpointSource" class="warning">
        {{ ui('当前数据策略阻止此连接，请检查服务范围和 HTTP 授权。') }}
      </p>
      <details>
        <summary>{{ ui('高级设置') }}</summary>
        <div class="advanced">
          <template v-if="endpointSource">
            <label
              >{{ ui('自定义 CA 证书路径')
              }}<input v-model.trim="ca" placeholder="/path/to/ca.pem"
            /></label>
            <label v-if="source !== 'local-discovered'"
              >{{ ui('代理 URL')
              }}<input v-model.trim="proxy" placeholder="http://127.0.0.1:7890"
            /></label>
            <div class="row">
              <label
                >{{ ui('对话 · chat')
                }}<input v-model.trim="chat" :placeholder="model || '默认模型'" /></label
              ><label
                >{{ ui('代码修复 · coding_repair')
                }}<input v-model.trim="coding" :placeholder="ui('默认模型')"
              /></label>
            </div>
          </template>
          <label
            >{{ ui('界面模式')
            }}<select v-model="experience">
              <option value="beginner">{{ ui('入门') }}</option>
              <option value="expert">{{ ui('专家') }}</option>
            </select></label
          >
          <label
            >{{ ui('Agent Priors 文件或目录')
            }}<input
              v-model.trim="priors"
              :placeholder="ui('默认读取 ECOS_AGENT_PRIORS_PATH')"
          /></label>
          <small v-if="status.priorsStatus"
            >{{ status.priorsStatus.sourceReleaseId || '默认先验' }} ·
            {{ status.priorsStatus.matchLevel }}</small
          >
        </div>
      </details>
      <section v-if="diagnostic" role="status" class="diagnostic">
        <strong
          >{{ diagnostic.reachable ? ui('已连接') : ui('自检失败') }} ·
          {{ diagnostic.latencyMs }} ms ·
          {{
            diagnostic.httpStatus ? 'HTTP ' + diagnostic.httpStatus : ui('无 HTTP 响应')
          }}
          {{ diagnostic.errorCode }}</strong
        >
        <div v-if="diagnostic.detectedProxyUrl">
          {{ diagnostic.proxyBypassed ? ui('已绕过代理') : ui('检测到代理') }} ·
          {{ diagnostic.detectedProxyUrl }}
        </div>
        <details v-if="diagnostic.discoveredModels.length">
          <summary>{{ ui('发现模型（最多 20 个）') }}</summary>
          {{ diagnostic.discoveredModels.join(' · ') }}
        </details>
        <p v-for="hint in diagnostic.fixHints" :key="hint">{{ hint }}</p>
      </section>
      <p v-if="message" role="status">{{ message }}</p>
      <div class="actions">
        <button
          v-if="endpointSource"
          type="button"
          :disabled="busy || blocked || !model || !baseUrl"
          @click="testConnection"
        >
          {{ ui('测试连接与能力自检') }}
        </button>
        <button
          v-if="endpointSource"
          type="button"
          :disabled="busy || blocked || !baseUrl"
          @click="diagnose"
        >
          {{ ui('模型连通性一键自检') }}
        </button>
        <button class="save" type="submit" :disabled="busy">{{ ui('保存设置') }}</button>
      </div>
    </template>
  </form>
</template>
<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import CopilotSimpleModelSetup from './CopilotSimpleModelSetup.vue'
import {
  COPILOT_BYOK_PRESETS,
  type CopilotConfigSaveInput,
  type CopilotPublicConfig,
  type CopilotStatus,
  type AiProviderDiagnostic,
  type CopilotSourceKind,
  type DiscoveredLocalModel,
  type CopilotProbeResult,
  type CopilotCredentialMode,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import { useConnectionCheck } from './copilotConnection'
const props = defineProps<{
  status: CopilotStatus
  initialView?: 'simple' | 'advanced'
}>()
const store = useCopilotStore()
const connection = useConnectionCheck()
const form = ref<HTMLFormElement>()
watch(
  () => connection.checking,
  (checking) => {
    if (checking && form.value) form.value.scrollTop = 0
  },
)
const configView = ref<'simple' | 'advanced'>(props.initialView ?? 'simple')
const simpleSetup = ref<{ submitQuick: () => Promise<void> }>()
const config = computed(() => props.status.config)
const initial = config.value
const source = ref<CopilotSourceKind>(
  initial.sourceKind ?? (initial.mode === 'local-cli' ? 'local-cli' : 'cloud-byok'),
)
const egress = ref(
  initial.egressPolicy ??
    (source.value === 'local-discovered' ? 'local_only' : 'external_allowed'),
)
const policy = ref(initial.policy)
const experience = ref(initial.experienceMode ?? 'beginner')
const localCliTool = ref(initial.localCliTool)
const cli = computed(() => props.status.localClis[localCliTool.value])
const readiness = {
  get ready() {
    return ui('可用')
  },
  get missing() {
    return ui('未安装')
  },
  get error() {
    return ui('检查失败')
  },
}
const policies = {
  get local_only() {
    return ui('仅本机')
  },
  get intranet_only() {
    return ui('仅内网')
  },
  get external_allowed() {
    return ui('允许公网')
  },
}
const badges = {
  get streaming() {
    return ui('对话')
  },
  get toolCalling() {
    return ui('工具')
  },
  structuredOutput: 'JSON',
  get vision() {
    return ui('识图')
  },
}
const baseUrl = ref(initial.baseUrl)
const model = ref(initial.model)
const provider = ref(initial.byokProvider)
const presets = COPILOT_BYOK_PRESETS.filter((p) => p.id !== 'ollama')
const preset = ref(presets.find((p) => p.baseUrl === baseUrl.value)?.id ?? 'custom')
const fallback = initial.encryptionAvailable ? 'keyring' : 'session_memory'
const credential = ref<CopilotCredentialMode>(
  initial.credentialMode === 'keyring' || !initial.credentialMode
    ? fallback
    : initial.credentialMode,
)
const env = ref(initial.credentialMode === 'file' ? '' : (initial.credentialEnvVar ?? ''))
const file = ref(
  initial.credentialMode === 'env' ? '' : (initial.credentialFilePath ?? ''),
)
const http = ref(!!initial.allowPlaintextHttp)
const apiKey = ref('')
const hasKey = computed(
  () =>
    config.value.hasApiKey &&
    config.value.baseUrl === baseUrl.value &&
    credential.value === (config.value.credentialMode ?? 'keyring'),
)
const ca = ref(initial.customCaCertPath ?? '')
const proxy = ref(initial.proxyUrl ?? '')
const chat = ref(initial.roleBindings?.chat ?? '')
const coding = ref(initial.roleBindings?.coding_repair ?? '')
const priors = ref(initial.agentPriorsPath ?? '')
const busy = ref(false)
const message = ref('')
const local = ref(props.status.localModels ?? [])
const models = ref<string[]>([])
const diagnostic = ref<AiProviderDiagnostic>()
let diagnosticRevision = 0
function diagnose() {
  return perform(async () => {
    diagnostic.value = undefined
    const revision = diagnosticRevision
    const result = await store.diagnoseAiProvider(payload())
    if (revision !== diagnosticRevision) return ''
    diagnostic.value = result
    models.value = result.discoveredModels
    return ''
  })
}
const probe = ref<CopilotProbeResult>()
const dirty = ref(false)
const capabilities = computed(
  () =>
    probe.value?.capabilities ?? (!dirty.value ? props.status.capabilities : undefined),
)
const hints = computed(
  () => probe.value?.hints ?? (!dirty.value ? props.status.hints : []),
)
const endpointSource = computed(() => !['offline', 'local-cli'].includes(source.value))
const title = computed(() =>
  source.value === 'offline'
    ? ui('离线分析')
    : source.value === 'local-cli'
      ? localCliTool.value
      : chat.value || model.value || ui('尚未选择模型'),
)
const blocked = computed(() => {
  if (source.value === 'local-cli' || source.value === 'cloud-byok')
    return egress.value !== 'external_allowed'
  if (source.value === 'intranet-server')
    return egress.value === 'local_only' || (/^http:/i.test(baseUrl.value) && !http.value)
  return false
})
watch(
  [
    source,
    provider,
    baseUrl,
    model,
    egress,
    chat,
    ca,
    proxy,
    http,
    credential,
    apiKey,
    env,
    file,
  ],
  () => {
    diagnosticRevision++
    probe.value = undefined
    diagnostic.value = undefined
    dirty.value = true
    message.value = ''
  },
  { flush: 'sync' },
)
function resetEndpoint() {
  apiKey.value = ''
  models.value = []
  http.value = false
  chat.value = ''
  coding.value = ''
  ca.value = ''
  proxy.value = ''
  env.value = ''
  file.value = ''
}
function selectPreset() {
  resetEndpoint()
  const p = presets.find((p) => p.id === preset.value)
  if (p) {
    baseUrl.value = p.baseUrl
    model.value = p.model
    provider.value = p.provider
  }
}
function changeSource() {
  resetEndpoint()
  provider.value = 'openai-compatible'
  credential.value = 'none'
  if (source.value === 'cloud-byok') {
    credential.value = fallback
    preset.value = 'deepseek'
    selectPreset()
  } else if (source.value === 'intranet-server' || source.value === 'local-discovered') {
    egress.value = source.value === 'intranet-server' ? 'intranet_only' : 'local_only'
    baseUrl.value = source.value === 'intranet-server' ? '' : 'http://127.0.0.1:11434/v1'
    model.value = ''
    if (source.value === 'local-discovered' && !local.value.length) void scan()
  } else if (source.value === 'offline') egress.value = 'local_only'
}
function payload(): CopilotConfigSaveInput {
  return {
    sourceKind: source.value,
    mode: source.value === 'local-cli' ? 'local-cli' : 'byok',
    policy: policy.value,
    egressPolicy: egress.value,
    experienceMode: experience.value,
    agentPriorsPath: priors.value,
    localCliTool: localCliTool.value,
    ...(endpointSource.value
      ? {
          baseUrl: baseUrl.value,
          byokProvider: provider.value,
          model: model.value,
          credentialMode: credential.value,
          credentialEnvVar: credential.value === 'env' ? env.value : '',
          credentialFilePath: credential.value === 'file' ? file.value : '',
          allowPlaintextHttp: http.value,
          customCaCertPath: ca.value,
          proxyUrl: proxy.value,
          roleBindings: { chat: chat.value, coding_repair: coding.value },
          ...(apiKey.value ? { apiKey: apiKey.value } : {}),
        }
      : {}),
  }
}
async function perform(action: () => Promise<string>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    message.value = await action()
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  } finally {
    busy.value = false
  }
}
function save() {
  if (configView.value === 'simple') {
    return simpleSetup.value?.submitQuick()
  }
  return perform(async () => {
    await store.saveConfig(payload())
    apiKey.value = ''
    return ui('设置已保存')
  })
}
function choose(item: DiscoveredLocalModel) {
  resetEndpoint()
  baseUrl.value = item.baseUrl
  model.value = item.model
  provider.value = item.transport
  credential.value = 'none'
  egress.value = 'local_only'
  return save()
}
function scan() {
  return perform(async () => {
    local.value = await store.discoverLocalModels()
    return ui('扫描完成')
  })
}
function clearKey() {
  return perform(async () => {
    if (credential.value === 'session_memory') await store.clearSessionApiKey()
    else await store.clearApiKey()
    apiKey.value = ''
    return ui('API Key 已清除')
  })
}
function fetchList() {
  return perform(async () => {
    models.value = (await store.fetchModels(payload())).models
    return models.value.length ? ui('请选择模型') : ui('未返回可用模型')
  })
}
function testConnection() {
  return perform(async () => {
    const result = await store.probeCapabilities(payload())
    probe.value = result
    return result.ok ? ui('自检完成') : (result.error ?? '自检失败')
  })
}
function syncFromSaved(saved?: CopilotPublicConfig) {
  if (!saved) return
  resetEndpoint()
  chat.value = saved.roleBindings?.chat ?? ''
  coding.value = saved.roleBindings?.coding_repair ?? ''
  proxy.value = saved.proxyUrl ?? ''
  ca.value = saved.customCaCertPath ?? ''
  source.value =
    saved.sourceKind ?? (saved.mode === 'local-cli' ? 'local-cli' : 'cloud-byok')
  egress.value = saved.egressPolicy ?? 'local_only'
  provider.value = saved.byokProvider
  baseUrl.value = saved.baseUrl
  model.value = saved.model
  credential.value = saved.credentialMode ?? fallback
  env.value = saved.credentialMode === 'file' ? '' : (saved.credentialEnvVar ?? '')
  file.value = saved.credentialMode === 'env' ? '' : (saved.credentialFilePath ?? '')
  http.value = !!saved.allowPlaintextHttp
  dirty.value = false
}
</script>
<style scoped>
.diagnostic {
  border-left: 3px solid var(--accent-color);
  padding: 8px 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  background: var(--bg-primary);
}
.config,
.advanced,
.models {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
.config {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-secondary);
  overflow: auto;
  max-height: 66%;
  flex-shrink: 0;
  font-size: 12px;
}
.summary,
.badges,
.row,
.actions,
.check {
  display: flex;
  align-items: center;
  gap: 6px;
}
.summary {
  justify-content: space-between;
}
.summary strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badges,
.actions {
  flex-wrap: wrap;
}
.badge {
  border: 1px solid var(--border-color);
  border-radius: 999px;
  padding: 3px 8px;
  white-space: nowrap;
  color: var(--text-secondary);
}
.badge[data-ready='true'] {
  color: var(--success-color, #289565);
}
.badge[data-ready='false'],
.warning {
  color: var(--warning-color, #bf8129);
}
label {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 4px;
}
input,
select,
button {
  min-width: 0;
  font: inherit;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 6px 8px;
}
button,
summary {
  cursor: pointer;
}
button:hover:not(:disabled),
.model[aria-pressed='true'] {
  border-color: var(--accent-color, #688ee8);
}
button:disabled {
  opacity: 0.52;
  cursor: default;
}
.models {
  max-height: 160px;
  overflow: auto;
  gap: 5px;
}
.model {
  display: grid;
  text-align: left;
  overflow-wrap: anywhere;
  gap: 3px;
}
small,
p {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
  overflow-wrap: anywhere;
}
.advanced {
  padding-top: 10px;
}
.save {
  margin-left: auto;
  background: var(--accent-color, #4868cb);
  color: white;
}
.mode-switch {
  display: inline-flex;
  gap: 4px;
}
.mode-switch button[aria-pressed='true'] {
  border-color: var(--accent-color, #688ee8);
  color: var(--accent-color, #4868cb);
}
</style>
