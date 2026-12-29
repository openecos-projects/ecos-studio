<template>
  <dialog
    v-if="store.showConfig"
    ref="dialog"
    class="copilot-settings-dialog"
    :aria-label="ui('Copilot 设置')"
    @cancel.prevent="requestClose"
    @click.self="requestClose"
  >
    <div class="copilot-settings-shell">
      <header class="copilot-settings-header">
        <div class="heading">
          <h2>
            <i class="ri-settings-3-line" aria-hidden="true" />
            {{ ui('AI 模型与 Copilot 设置') }}
          </h2>
          <div v-if="connectionInfo" class="summary">
            <CopilotConnectionPill :state="connectionInfo.state" compact />
            <span class="badge">{{ policies[egress] }}</span>
            <strong :title="title" data-user-content>{{ title }}</strong>
          </div>
        </div>
        <div class="actions">
          <div class="mode-switch" role="group" :aria-label="ui('模型配置视图')">
            <button
              type="button"
              :aria-pressed="configView === 'simple'"
              :disabled="busy || connection.checking"
              @click="configView = 'simple'"
            >
              {{ ui('简单模式') }}
            </button>
            <button
              type="button"
              :aria-pressed="configView === 'advanced'"
              :disabled="busy || connection.checking"
              @click="configView = 'advanced'"
            >
              {{ ui('高级配置') }}
            </button>
          </div>
          <button
            type="button"
            class="close-btn"
            :aria-label="ui('关闭')"
            :disabled="busy || connection.checking"
            @click="requestClose"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
      </header>
      <div ref="bodyRef" class="copilot-settings-body">
        <p v-if="!store.status && store.refreshing" role="status">
          {{ ui('正在读取模型配置…') }}
        </p>
        <div v-else-if="!store.status" role="alert" class="actions">
          {{ store.error || ui('无法读取模型配置') }}
          <button type="button" @click="store.refresh()">{{ ui('重新检测') }}</button>
        </div>
        <form
          v-else
          id="copilot-settings-form"
          ref="form"
          class="config"
          :aria-label="ui('Copilot 设置')"
          @submit.prevent="save"
        >
          <CopilotSimpleModelSetup
            v-if="configView === 'simple'"
            ref="simpleSetup"
            :status="store.status"
            @updated="syncFromSaved"
          />
          <div v-else class="adv-grid">
            <div v-if="endpointSource" class="badges">
              <span
                v-for="(label, key) in badges"
                :key="key"
                class="badge"
                :data-ready="capabilities?.[key]"
                >{{ capabilities ? (capabilities[key] ? '✓' : '×') : '·' }}
                {{ label }}</span
              >
              <span v-if="probe">{{ probe.latencyMs }} ms</span>
            </div>
            <p v-for="hint in hints" :key="hint" class="warning">
              {{ runtimeText(hint) }}
            </p>
            <div class="row source-bar">
              <label>
                {{ ui('模型来源') }}

                <select
                  v-model="source"
                  :aria-label="ui('模型来源')"
                  @change="changeSource"
                >
                  <option value="local-discovered">
                    {{ ui('本机已部署模型（自动发现 · 推荐）') }}
                  </option>
                  <option value="intranet-server">{{ ui('局域网自建大模型') }}</option>
                  <option value="local-cli">
                    {{ ui('本机 CLI 订阅（Claude / Codex）') }}
                  </option>
                  <option value="cloud-byok">{{ ui('第三方 API Key') }}</option>
                  <option value="offline">{{ ui('纯离线分析（无模型）') }}</option>
                </select>
              </label>
              <button
                type="button"
                class="preset-qwen"
                :disabled="busy"
                @click="applyLocalQwenPreset"
              >
                <i class="ri-server-line" aria-hidden="true" />
                {{ ui('本机 / 内网 Qwen（OpenAI 兼容）') }}
              </button>
            </div>
            <template v-if="source === 'local-discovered'">
              <div class="actions">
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
              <p
                v-if="local.some((item) => item.status === 'auth_required')"
                class="warning"
              >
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
                    item.status === 'ready' &&
                    item.model === model &&
                    item.baseUrl === baseUrl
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
                <label>
                  {{ ui('本机客户端') }}
                  <select v-model="localCliTool">
                    <option value="claude">Claude Code</option>
                    <option value="codex">Codex</option>
                  </select></label
                >
                <span class="badge" v-if="cli" :title="cli.detail ?? cli.version ?? ''">{{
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
                <label v-if="source === 'cloud-byok'">
                  {{ ui('服务预设') }}
                  <select v-model="preset" @change="selectPreset">
                    <option v-for="item in presets" :key="item.id" :value="item.id">
                      {{ item.label }}
                    </option>
                  </select></label
                >
                <label>
                  {{ ui('API 协议') }}
                  <select v-model="provider">
                    <option value="openai-compatible">OpenAI-compatible</option>
                    <option value="anthropic">Anthropic</option>
                  </select></label
                >
              </div>
              <label>
                {{ ui('服务地址') }}
                <input
                  v-model.trim="baseUrl"
                  :aria-label="ui('服务地址')"
                  required
                  maxlength="2048"
                  placeholder="http://10.x.x.x:8000/v1"
                  @input="resetEndpoint"
              /></label>
              <label v-if="source === 'intranet-server'" class="check"
                ><input v-model="http" type="checkbox" />{{
                  ui('允许内网明文 HTTP')
                }}</label
              >
              <div class="row">
                <label>
                  {{ ui('凭据方式') }}
                  <select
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
                    <option
                      v-if="store.status.config.encryptionAvailable"
                      value="keyring"
                    >
                      {{ ui('系统加密') }}
                    </option>
                  </select></label
                >
                <label v-if="credential === 'env'">
                  {{ ui('环境变量名称') }}
                  <input v-model.trim="env" required placeholder="ECOS_AI_API_KEY"
                /></label>
                <label v-else-if="credential === 'file'">
                  {{ ui('凭据文件绝对路径') }}
                  <input
                    v-model.trim="file"
                    required
                    placeholder="/home/user/.config/ecos/key"
                /></label>
                <template v-else-if="credential !== 'none'">
                  <label>
                    {{ ui('API Key') }}

                    {{
                      credential === 'session_memory'
                        ? ui('· 仅保存在内存，退出后清除')
                        : ''
                    }}
                    <input
                      v-model.trim="apiKey"
                      type="password"
                      autocomplete="new-password"
                      maxlength="4096"
                      :placeholder="
                        hasKey ? ui('已设置 · 输入以更换') : ui('输入 API Key')
                      "
                    />
                  </label>
                  <button v-if="hasKey" type="button" :disabled="busy" @click="clearKey">
                    {{ ui('清除 Key') }}
                  </button>
                </template>
              </div>
              <p v-if="!store.status.config.encryptionAvailable">
                {{ ui('系统加密不可用，可引用环境变量、0600 文件或使用会话临时 Key。') }}
              </p>
              <div class="row model-fields">
                <button
                  type="button"
                  :disabled="busy || blocked || !baseUrl"
                  @click="fetchList"
                >
                  {{ ui('拉取模型列表 (/v1/models)') }}
                </button>
                <select v-if="models.length" v-model="model" :aria-label="ui('模型列表')">
                  <option value="">{{ ui('选择模型') }}</option>
                  <option v-for="id in models" :key="id">{{ id }}</option>
                </select>
                <label>
                  {{ ui('模型 ID') }}
                  <input
                    v-model.trim="model"
                    required
                    maxlength="256"
                    :placeholder="ui('模型 ID')"
                /></label>
              </div>
            </template>
            <div class="row">
              <label>
                {{ ui('数据安全') }}
                <select
                  v-model="egress"
                  :aria-label="ui('数据安全')"
                  :disabled="source === 'offline'"
                >
                  <option v-for="(label, id) in policies" :key="id" :value="id">
                    {{ label }}
                  </option>
                </select></label
              >
              <label>
                {{ ui('ECC 权限') }}
                <select v-model="policy" :aria-label="ui('ECC 权限')">
                  <option value="read-only">{{ ui('read-only') }}</option>
                  <option value="candidate">{{ ui('candidate') }}</option>
                  <option value="workspace-write">workspace-write</option>
                </select></label
              >
            </div>
            <p v-if="blocked && endpointSource" class="warning">
              {{ ui('当前数据策略阻止此连接，请检查服务范围和 HTTP 授权。') }}
            </p>
            <details>
              <summary>{{ ui('高级设置') }}</summary>
              <div class="adv-grid advanced">
                <template v-if="endpointSource">
                  <div class="row">
                    <label>
                      {{ ui('自定义 CA 证书路径') }}
                      <input v-model.trim="ca" placeholder="/path/to/ca.pem"
                    /></label>
                    <label v-if="source !== 'local-discovered'">
                      {{ ui('代理 URL') }}
                      <input v-model.trim="proxy" placeholder="http://127.0.0.1:7890"
                    /></label>
                  </div>
                  <div class="row">
                    <label>
                      {{ ui('对话 · chat') }}
                      <input
                        v-model.trim="chat"
                        :placeholder="model || ui('默认模型')" /></label
                    ><label>
                      {{ ui('代码修复 · coding_repair') }}
                      <input v-model.trim="coding" :placeholder="ui('默认模型')"
                    /></label>
                  </div>
                </template>
                <div class="row">
                  <label>
                    {{ ui('界面模式') }}
                    <select v-model="experience">
                      <option value="beginner">{{ ui('入门') }}</option>
                      <option value="expert">{{ ui('专家') }}</option>
                    </select></label
                  >
                  <label>
                    {{ ui('Agent Priors 文件或目录') }}
                    <input
                      v-model.trim="priors"
                      :placeholder="ui('默认读取 ECOS_AGENT_PRIORS_PATH')"
                  /></label>
                </div>
                <small v-if="store.status.priorsStatus"
                  >{{ store.status.priorsStatus.sourceReleaseId || ui('默认先验') }} ·
                  {{ store.status.priorsStatus.matchLevel }}</small
                >
              </div>
            </details>
            <section v-if="diagnostic" role="status" class="diagnostic">
              <strong
                >{{ diagnostic.reachable ? ui('已连接') : ui('自检失败') }} ·
                {{ diagnostic.latencyMs }} ms ·
                {{
                  diagnostic.httpStatus
                    ? 'HTTP ' + diagnostic.httpStatus
                    : ui('无 HTTP 响应')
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
              <p v-for="hint in diagnostic.fixHints" :key="hint">
                {{ runtimeText(hint) }}
              </p>
            </section>
            <p v-if="message" role="status" class="status-message">{{ message }}</p>
          </div>
        </form>
      </div>
      <footer v-if="store.status" class="copilot-settings-footer">
        <template v-if="configView === 'advanced'">
          <div v-if="endpointSource" class="actions">
            <button
              type="button"
              :disabled="busy || blocked || !model || !baseUrl"
              @click="testConnection"
            >
              {{ ui('测试连接与能力自检') }}
            </button>
            <button
              type="button"
              :disabled="busy || blocked || !baseUrl"
              @click="diagnose"
            >
              {{ ui('模型连通性一键自检') }}
            </button>
          </div>
          <div class="actions end">
            <button
              type="button"
              class="secondary-btn"
              :disabled="busy"
              @click="requestClose"
            >
              {{ ui('取消') }}
            </button>
            <button
              type="submit"
              form="copilot-settings-form"
              class="primary-btn save"
              :disabled="busy"
            >
              {{ ui('保存并应用') }}
            </button>
          </div>
        </template>
        <template v-else>
          <button
            type="button"
            :disabled="connection.checking"
            @click="configView = 'advanced'"
          >
            {{ ui('切换到高级配置') }}
          </button>
          <button
            type="button"
            class="primary-btn"
            :disabled="connection.checking"
            @click="requestClose"
          >
            {{ ui('完成') }}
          </button>
        </template>
      </footer>
    </div>
  </dialog>
</template>
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  COPILOT_BYOK_PRESETS,
  type AiProviderDiagnostic,
  type CopilotConfigSaveInput,
  type CopilotCredentialMode,
  type CopilotProbeResult,
  type CopilotPublicConfig,
  type CopilotSourceKind,
  type DiscoveredLocalModel,
} from '@ecos-studio/shared'
import { runtimeText, ui } from '@/i18n/messages'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotConnectionPill from './CopilotConnectionPill.vue'
import CopilotSimpleModelSetup from './CopilotSimpleModelSetup.vue'
import { connectionError, useConnectionCheck } from './copilotConnection'

const props = defineProps<{ initialView?: 'simple' | 'advanced' }>()
const store = useCopilotStore()
const connection = useConnectionCheck()
const connectionInfo = computed(() => store.status && connection.display(store.status))
const dialog = ref<HTMLDialogElement>()
const bodyRef = ref<HTMLDivElement>()
const form = ref<HTMLFormElement>()
const simpleSetup = ref<InstanceType<typeof CopilotSimpleModelSetup>>()
const configView = ref<'simple' | 'advanced'>('simple')
let previousFocus: HTMLElement | null = null
let hydrated = false

const source = ref<CopilotSourceKind>('local-discovered')
const egress = ref<NonNullable<CopilotPublicConfig['egressPolicy']>>('local_only')
const policy = ref<CopilotPublicConfig['policy']>('read-only')
const experience = ref<NonNullable<CopilotPublicConfig['experienceMode']>>('beginner')
const localCliTool = ref<CopilotPublicConfig['localCliTool']>('claude')
const cli = computed(() => store.status?.localClis?.[localCliTool.value])
const readiness = computed(() => ({
  ready: ui('可用'),
  missing: ui('未安装'),
  error: ui('检查失败'),
}))
const policies = computed(() => ({
  local_only: ui('仅本机'),
  intranet_only: ui('仅内网'),
  external_allowed: ui('允许公网'),
}))
const badges = computed(() => ({
  streaming: ui('对话'),
  toolCalling: ui('工具'),
  structuredOutput: 'JSON',
  vision: ui('识图'),
}))
const baseUrl = ref('')
const model = ref('')
const provider = ref<CopilotPublicConfig['byokProvider']>('openai-compatible')
const presets = COPILOT_BYOK_PRESETS.filter(
  (p) => p.id !== 'ollama' && p.id !== 'local-qwen',
)
const preset = ref<(typeof presets)[number]['id']>('custom')
const fallback = computed(() =>
  store.status?.config.encryptionAvailable ? 'keyring' : 'session_memory',
)
const credential = ref<CopilotCredentialMode>('none')
const env = ref('')
const file = ref('')
const http = ref(false)
const apiKey = ref('')
const hasKey = computed(() => {
  const config = store.status?.config
  return (
    config?.hasApiKey &&
    config.baseUrl === baseUrl.value &&
    credential.value === (config.credentialMode ?? 'keyring')
  )
})
const ca = ref('')
const proxy = ref('')
const chat = ref('')
const coding = ref('')
const priors = ref('')
const busy = ref(false)
const message = ref('')
const local = computed(() => store.status?.localModels ?? [])
const models = ref<string[]>([])
const diagnostic = ref<AiProviderDiagnostic>()
const probe = ref<CopilotProbeResult>()
const dirty = ref(false)
const capabilities = computed(
  () =>
    probe.value?.capabilities ?? (!dirty.value ? store.status?.capabilities : undefined),
)
const hints = computed(
  () => probe.value?.hints ?? (!dirty.value ? store.status?.hints : []),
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
let revision = 0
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
    revision++
    probe.value = undefined
    diagnostic.value = undefined
    dirty.value = true
    message.value = ''
  },
  { flush: 'sync' },
)

function syncFromSaved(saved: CopilotPublicConfig) {
  resetEndpoint()
  source.value =
    saved.sourceKind ?? (saved.mode === 'local-cli' ? 'local-cli' : 'cloud-byok')
  egress.value =
    saved.egressPolicy ??
    (source.value === 'local-discovered' ? 'local_only' : 'external_allowed')
  policy.value = saved.policy
  experience.value = saved.experienceMode ?? 'beginner'
  localCliTool.value = saved.localCliTool
  priors.value = saved.agentPriorsPath ?? ''
  chat.value = saved.roleBindings?.chat ?? ''
  coding.value = saved.roleBindings?.coding_repair ?? ''
  proxy.value = saved.proxyUrl ?? ''
  ca.value = saved.customCaCertPath ?? ''
  provider.value = saved.byokProvider
  baseUrl.value = saved.baseUrl
  model.value = saved.model
  preset.value = presets.find((p) => p.baseUrl === saved.baseUrl)?.id ?? 'custom'
  credential.value =
    !saved.credentialMode || saved.credentialMode === 'keyring'
      ? fallback.value
      : saved.credentialMode
  env.value = saved.credentialMode === 'file' ? '' : (saved.credentialEnvVar ?? '')
  file.value = saved.credentialMode === 'env' ? '' : (saved.credentialFilePath ?? '')
  http.value = !!saved.allowPlaintextHttp
  probe.value = undefined
  diagnostic.value = undefined
  message.value = ''
  dirty.value = false
}

function hydrate() {
  if (!store.showConfig || hydrated || !store.status) return
  syncFromSaved(store.status.config)
  hydrated = true
}

function requestClose() {
  if (busy.value || connection.checking) return
  store.closeSettings()
}

function closeDialog() {
  hydrated = false
  apiKey.value = ''
  if (dialog.value?.open) dialog.value.close()
  const target = previousFocus
  previousFocus = null
  void nextTick(() => {
    if (target?.isConnected) target.focus()
  })
}

watch(
  () => store.showConfig,
  (open) => {
    if (!open) {
      closeDialog()
      return
    }
    previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    configView.value = props.initialView ?? store.settingsView ?? 'simple'
    if (store.status) hydrate()
    else void store.refresh()
  },
  { immediate: true },
)
watch(() => store.status?.config, hydrate)
watch(
  dialog,
  (el) => {
    if (el && !el.open) el.showModal()
  },
  { flush: 'post' },
)
watch(
  () => connection.checking,
  (checking) => {
    if (checking && bodyRef.value) bodyRef.value.scrollTop = 0
  },
)
onBeforeUnmount(closeDialog)

function applyLocalQwenPreset() {
  const qwen = COPILOT_BYOK_PRESETS.find((p) => p.id === 'local-qwen')!
  resetEndpoint()
  source.value = 'intranet-server'
  provider.value = qwen.provider
  baseUrl.value = qwen.baseUrl
  model.value = qwen.model
  credential.value = 'none'
  http.value = true
  egress.value = 'intranet_only'
}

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
    credential.value = fallback.value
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
    message.value = runtimeText(connectionError(error, apiKey.value))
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
    dirty.value = false
    store.closeSettings()
    return ''
  })
}
function choose(item: DiscoveredLocalModel) {
  resetEndpoint()
  baseUrl.value = item.baseUrl
  model.value = item.model
  provider.value = item.transport
  credential.value = 'none'
  egress.value = 'local_only'
}
function scan() {
  return perform(async () => {
    await store.discoverLocalModels()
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
    const current = revision
    const result = await store.probeCapabilities(payload())
    if (current !== revision) return ''
    probe.value = result
    return result.ok
      ? ui('自检完成')
      : result.error
        ? runtimeText(connectionError(result.error, apiKey.value))
        : ui('自检失败')
  })
}
function diagnose() {
  return perform(async () => {
    diagnostic.value = undefined
    const current = revision
    const result = await store.diagnoseAiProvider(payload())
    if (current !== revision) return ''
    diagnostic.value = result
    models.value = result.discoveredModels
    return ''
  })
}
</script>
<style scoped>
.copilot-settings-dialog {
  --accent-soft: color-mix(in srgb, var(--accent-color) 12%, var(--bg-secondary));
  margin: auto;
  width: min(820px, calc(100vw - 32px));
  max-height: min(86vh, 820px);
  padding: 0;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: var(--shadow-popover);
  overflow: hidden;
  font-size: 13px;
}
.copilot-settings-dialog::backdrop {
  background: rgb(6 13 24 / 55%);
}
.copilot-settings-shell {
  display: flex;
  flex-direction: column;
  max-height: min(86vh, 820px);
  min-height: 0;
}
.copilot-settings-header,
.copilot-settings-footer,
.actions,
.summary,
.badges,
.check,
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.copilot-settings-header,
.copilot-settings-footer,
.actions,
.badges {
  flex-wrap: wrap;
}
.copilot-settings-header,
.copilot-settings-footer {
  flex-shrink: 0;
  justify-content: space-between;
  padding: 14px 20px;
}
.copilot-settings-header {
  border-bottom: 1px solid var(--border-color);
}
.heading {
  min-width: 0;
  flex: 1 1 300px;
}
h2 {
  font-size: 16px;
  font-weight: 600;
  margin: 0;
}
.summary {
  margin-top: 6px;
  font-size: 12px;
}
.summary strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.copilot-settings-body {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  padding: 18px 20px;
}
.copilot-settings-footer {
  border-top: 1px solid var(--border-color);
}
.end {
  margin-left: auto;
}
.adv-grid,
.models,
label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 12px 16px;
}
.row > label,
.row > select {
  flex: 1 1 240px;
}
.model-fields > select,
.model-fields > label {
  flex-basis: 180px;
}
label {
  gap: 5px;
  min-width: 0;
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
  padding: 7px 10px;
  accent-color: var(--accent-color);
}
button,
summary {
  cursor: pointer;
  font-weight: 550;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:hover:not(:disabled),
button[aria-pressed='true'],
.preset-qwen {
  color: var(--accent-ink, var(--accent-color));
  border-color: var(--accent-color);
  background: var(--accent-soft);
}
.mode-switch {
  display: flex;
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-primary);
}
.mode-switch button:not([aria-pressed='true']),
.close-btn {
  border-color: transparent;
  background: transparent;
}
.close-btn {
  padding: 5px 8px;
  font-size: 18px;
}
.primary-btn,
.primary-btn:hover:not(:disabled) {
  background: var(--accent-color);
  color: var(--accent-contrast, #fff);
  border-color: transparent;
}
.primary-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}
.badge {
  padding: 3px 8px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-secondary);
}
.badge[data-ready='true'] {
  color: var(--success-color);
}
.badge[data-ready='false'],
.warning {
  color: var(--warning-color);
}
.models {
  grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
  gap: 10px;
}
.model {
  display: grid;
  text-align: left;
  gap: 4px;
  padding: 12px;
}
small,
p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}
.advanced {
  padding-top: 14px;
}
.diagnostic,
.status-message {
  border-left: 3px solid var(--accent-color);
  padding: 8px 12px;
  line-height: 1.7;
  background: var(--bg-primary);
  color: var(--text-primary);
}
@media (max-width: 600px) {
  .copilot-settings-header,
  .copilot-settings-footer,
  .copilot-settings-body {
    padding: 10px 12px;
  }
  .copilot-settings-header .actions {
    width: 100%;
    justify-content: space-between;
  }
  .row > label,
  .row > select {
    flex-basis: 100%;
  }
}
</style>
