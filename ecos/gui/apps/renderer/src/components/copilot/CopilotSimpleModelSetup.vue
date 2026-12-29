<template>
  <div class="simple-setup" :aria-label="ui('简单模式模型配置')">
    <CopilotConnectionStatus :status="status" :busy="busy" @verify="verifyCurrent" />
    <p v-if="message" role="status" class="status-msg">{{ message }}</p>
    <section class="card">
      <div class="card-head">
        <strong>{{ ui('① 本机 / 内网已部署模型') }}</strong>
        <button type="button" :disabled="busy" @click="scanAll">
          {{ ui('重新扫描') }}
        </button>
      </div>
      <button
        type="button"
        class="preset-qwen"
        :disabled="busy"
        @click="applyLocalQwenPreset"
      >
        <i class="ri-server-line" aria-hidden="true" />
        {{ ui('本机 / 内网 Qwen（OpenAI 兼容）') }}
      </button>
      <div v-if="readyLocal.length || profiles.length || activeManual" class="models">
        <button
          v-if="activeManual"
          type="button"
          class="model"
          aria-pressed="true"
          :disabled="busy"
          @click="verifyCurrent"
        >
          <strong
            >{{ activeManual }} <span class="active">{{ ui('当前已启用') }}</span></strong
          >
          <small>{{ status.config.baseUrl }} {{ ui('· 重新验证') }}</small>
        </button>
        <button
          v-for="item in profiles"
          :key="item.id"
          type="button"
          class="model"
          :disabled="busy"
          :aria-pressed="isActive(item.baseUrl, item.model, item.provider)"
          @click="importCandidate(item)"
        >
          <strong
            >{{ item.label }}
            <span
              v-if="isActive(item.baseUrl, item.model, item.provider)"
              class="active"
              >{{ ui('当前已启用') }}</span
            ></strong
          >
          <small
            >{{ ui(scopeLabel[item.networkScope]) }} ·
            <template v-if="!item.model || !item.label.includes(item.model)"
              >{{ item.model || ui('未指定模型') }} ·
            </template>
            {{ item.hasApiKey ? ui('含 Key') : ui('无 Key') }}</small
          >
          <small>{{ item.baseUrl }}</small>
        </button>
        <button
          v-for="item in readyLocal"
          :key="item.baseUrl + item.model"
          type="button"
          class="model"
          :disabled="busy"
          :aria-pressed="isActive(item.baseUrl, item.model)"
          @click="chooseLocal(item)"
        >
          <strong
            >{{ item.model }}
            <span v-if="isActive(item.baseUrl, item.model)" class="active">{{
              ui('当前已启用')
            }}</span></strong
          >
          <small
            >{{ item.providerLabel }} · {{ item.baseUrl }} {{ ui('· 无需 Key') }}</small
          >
        </button>
      </div>
      <p v-else-if="noModelsOllama" class="hint">
        {{
          ui(
            '检测到本机 Ollama 服务已运行（{0}），但尚未拉取模型。可执行',
            noModelsOllama.baseUrl,
          )
        }}
        <code>ollama pull qwen2.5:7b</code>
        {{ ui('后点「重新扫描」。') }}
      </p>
      <p v-else-if="stoppedOllama" class="hint">
        {{ ui('检测到本机已安装 Ollama，但服务未启动。启动后点「重新扫描」。') }}
      </p>
      <p v-else-if="!protectedServices.length" class="hint">
        {{ ui('未自动扫描到运行中的本机推理服务，可在下方填入地址一键探测。') }}
      </p>
      <div
        v-for="service in protectedServices"
        :key="service.baseUrl"
        class="config-item"
      >
        <p class="hint">
          {{ ui('检测到本机鉴权服务（{0}）', service.baseUrl) }}
          <template v-if="!activeManual || service.baseUrl !== status.config.baseUrl">{{
            ui('· 需填写 API Key 探测或导入配置文件')
          }}</template>
        </p>
        <button type="button" :disabled="busy" @click="prefill(service.baseUrl)">
          {{ ui('填入地址') }}
        </button>
      </div>
      <div class="probe-row" @keydown.enter.prevent="endpointInput && probeEndpoint()">
        <input
          v-model.trim="endpointInput"
          :aria-label="ui('本机或内网模型地址')"
          :placeholder="ui('服务地址，如 http://localhost:8000')"
          :disabled="busy"
        />
        <input
          ref="keyInput"
          v-model.trim="endpointKey"
          type="password"
          autocomplete="new-password"
          :aria-label="ui('探测 API Key')"
          :placeholder="ui('API Key（可选）')"
          :disabled="busy"
        />
        <button type="button" :disabled="busy || !endpointInput" @click="probeEndpoint">
          {{ ui('探测模型') }}
        </button>
      </div>
      <div v-if="probedModels.length" class="models">
        <button
          v-for="name in probedModels"
          :key="name"
          type="button"
          class="model"
          :disabled="busy"
          :aria-pressed="isActive(probedBaseUrl, name)"
          @click="chooseProbed(name)"
        >
          <strong
            >{{ name }}
            <span v-if="isActive(probedBaseUrl, name)" class="active">{{
              ui('当前已启用')
            }}</span></strong
          >
          <small>{{ probedBaseUrl }} {{ ui('· 一键启用') }}</small>
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <strong>{{ ui('② 一键导入本机已有配置') }}</strong>
        <button type="button" :disabled="busy" @click="pickFile">
          {{ ui('选择配置文件 (.env / .json / .toml)') }}
        </button>
      </div>
      <div v-if="otherConfigs.length" class="models">
        <div v-for="item in otherConfigs" :key="item.id" class="config-item">
          <div class="config-info">
            <div class="config-title">
              <strong>{{ item.label }}</strong>
              <span class="pill">{{ ui(scopeLabel[item.networkScope]) }}</span>
              <span class="pill">{{ item.hasApiKey ? ui('含 Key') : ui('无 Key') }}</span>
            </div>
            <small>{{ item.model || ui('未指定模型') }} · {{ item.baseUrl }}</small>
            <small data-user-content class="path">{{ item.sourcePath }}</small>
          </div>
          <button
            type="button"
            class="primary-btn"
            :disabled="busy || (item.networkScope === 'external' && !allowExternal)"
            @click="importCandidate(item)"
          >
            {{ ui('一键导入') }}
          </button>
        </div>
      </div>
      <p v-else class="hint">
        {{ ui('可点击右上角选择其他本地 .env / .json / .toml 文件导入。') }}
      </p>
      <label v-if="hasExternalConfig" class="consent">
        <input v-model="allowExternal" type="checkbox" />
        <span>{{ ui('允许导入并连接公网模型地址（密钥仅在主进程本地安全保存）') }}</span>
      </label>
    </section>

    <details
      class="card"
      :open="quickOpen"
      @toggle="quickOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary>{{ ui('③ 极简手动填写（地址 + 模型 + Key）') }}</summary>
      <div class="quick-form">
        <div class="row">
          <select v-model="quickProvider" :aria-label="ui('快捷协议')">
            <option value="openai-compatible">{{ ui('OpenAI 兼容') }}</option>
            <option value="anthropic">Anthropic</option>
          </select>
          <input
            v-model.trim="quickBaseUrl"
            :aria-label="ui('快捷服务地址')"
            placeholder="https://api.deepseek.com/v1"
          />
        </div>
        <div class="row">
          <input
            v-model.trim="quickModel"
            :aria-label="ui('快捷模型 ID')"
            :placeholder="ui('模型名，例如 deepseek-flash')"
          />
          <input
            v-model.trim="quickKey"
            type="password"
            :aria-label="ui('快捷 API Key')"
            :placeholder="ui('API Key（本机可留空）')"
            autocomplete="new-password"
          />
        </div>
        <button
          type="button"
          class="primary-btn"
          :disabled="busy || !quickBaseUrl || !quickModel"
          @click="saveQuick"
        >
          {{ ui('保存并启用') }}
        </button>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { runtimeText, ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import {
  COPILOT_BYOK_PRESETS,
  type CopilotByokProviderKind,
  type CopilotConfigSaveInput,
  type CopilotPublicConfig,
  type CopilotStatus,
  type DiscoveredLocalConfig,
  type DiscoveredLocalModel,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotConnectionStatus from './CopilotConnectionStatus.vue'
import { connectionError, useConnectionCheck } from './copilotConnection'

const props = defineProps<{ status: CopilotStatus }>()
const emit = defineEmits<{ updated: [config: CopilotPublicConfig] }>()
const store = useCopilotStore()

const local = ref<DiscoveredLocalModel[]>(props.status.localModels ?? [])
const configs = ref<DiscoveredLocalConfig[]>(props.status.localConfigs ?? [])
const check = useConnectionCheck()
const working = ref(false)
const busy = computed(() => working.value || check.checking)
const message = ref('')
const allowExternal = ref(props.status.config.egressPolicy === 'external_allowed')

const endpointInput = ref('')
const endpointKey = ref('')
const keyInput = ref<HTMLInputElement>()
const probedBaseUrl = ref('')
const probedModels = ref<string[]>([])

const quickOpen = ref(false)
const quickProvider = ref<CopilotByokProviderKind>(props.status.config.byokProvider)
const quickBaseUrl = ref(props.status.config.baseUrl)
const quickModel = ref(props.status.config.model)
const quickKey = ref('')
let quickQwenPreset = false

watch(
  [quickBaseUrl, quickProvider, quickModel],
  () => {
    quickQwenPreset = false
  },
  { flush: 'sync' },
)

function applyLocalQwenPreset() {
  const preset = COPILOT_BYOK_PRESETS.find((item) => item.id === 'local-qwen')!
  endpointInput.value = preset.baseUrl
  quickProvider.value = preset.provider
  quickBaseUrl.value = preset.baseUrl
  quickModel.value = preset.model
  quickQwenPreset = true
  quickOpen.value = true
  message.value = ui(
    '已预填本机 / 内网 Qwen（OpenAI 兼容），可点击「探测模型」或「保存并启用」。',
  )
}

watch(
  () => props.status.localModels,
  (next) => {
    if (next) local.value = next
  },
)
watch(
  () => props.status.localConfigs,
  (next) => {
    if (next) configs.value = next
  },
)

const scopeLabel: Record<DiscoveredLocalConfig['networkScope'], string> = {
  loopback: '本机',
  intranet: '内网',
  external: '公网',
}

watch(quickBaseUrl, () => {
  quickKey.value = ''
})
watch(endpointInput, () => {
  endpointKey.value = ''
})
watch([endpointInput, endpointKey, allowExternal], () => {
  probedModels.value = []
})
function prefill(url: string) {
  endpointInput.value = url
  keyInput.value?.focus()
}

function managed(item: DiscoveredLocalConfig) {
  return item.sourceType === 'managed-env' && item.networkScope !== 'external'
}
const profiles = computed(() => configs.value.filter(managed))
const otherConfigs = computed(() => configs.value.filter((item) => !managed(item)))
const protectedServices = computed(() =>
  local.value.filter(
    (item) =>
      item.status === 'auth_required' &&
      !profiles.value.some((profile) => profile.baseUrl === item.baseUrl),
  ),
)
const readyLocal = computed(() => local.value.filter((item) => item.status === 'ready'))
// Keep manually connected models selectable after clearing the probe password and list.
const activeManual = computed(() => {
  const { config } = props.status
  if (config.sourceKind !== 'local-discovered' && config.sourceKind !== 'intranet-server')
    return ''
  if (
    profiles.value.some((item) => isActive(item.baseUrl, item.model, item.provider)) ||
    readyLocal.value.some((item) => isActive(item.baseUrl, item.model)) ||
    probedModels.value.some((name) => isActive(probedBaseUrl.value, name))
  )
    return ''
  return config.roleBindings?.chat || config.model
})
const noModelsOllama = computed(() =>
  local.value.find((item) => item.status === 'no_models'),
)
const stoppedOllama = computed(() =>
  local.value.find((item) => item.status === 'daemon_stopped'),
)
const hasExternalConfig = computed(() =>
  configs.value.some((item) => item.networkScope === 'external'),
)

function isActive(
  baseUrl: string,
  model: string,
  provider: CopilotByokProviderKind = 'openai-compatible',
) {
  const { config } = props.status
  return (
    !!model &&
    config.mode === 'byok' &&
    config.sourceKind !== 'offline' &&
    config.byokProvider === provider &&
    config.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, '') &&
    (config.roleBindings?.chat || config.model) === model
  )
}

function classifyUrl(raw: string): {
  normalized: string
  scope: 'loopback' | 'intranet' | 'external'
} {
  let text = raw.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(text)) text = 'http://' + text
  if (!URL.canParse(text) || /[?#@]/.test(text))
    throw Error(ui('请输入有效的模型服务地址。'))
  const url = new URL(text)
  if (!url.pathname || url.pathname === '/') url.pathname = '/v1'
  const host = url.hostname.toLowerCase()
  const loopback =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.startsWith('127.')
  const intranet =
    !loopback &&
    (host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.lan') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(host))
  return {
    normalized: url.toString().replace(/\/+$/, ''),
    scope: loopback ? 'loopback' : intranet ? 'intranet' : 'external',
  }
}

async function perform(action: () => Promise<string>, verifying = false) {
  if (busy.value) return
  working.value = true
  if (verifying) check.checking = true
  message.value = ''
  try {
    message.value = await action()
  } catch (error) {
    message.value = runtimeText(connectionError(error, endpointKey.value, quickKey.value))
  } finally {
    working.value = false
    if (verifying) check.checking = false
  }
}

function scanAll() {
  return perform(async () => {
    const [models, discoveredConfigs] = await Promise.all([
      store.discoverLocalModels(),
      store.discoverLocalConfigs().catch(() => configs.value),
    ])
    local.value = models
    configs.value = discoveredConfigs
    return ui('扫描完成')
  })
}

function endpoint(
  raw: string,
  apiKey: string,
  provider: CopilotByokProviderKind = 'openai-compatible',
): CopilotConfigSaveInput {
  const { normalized, scope } = classifyUrl(raw)
  return {
    mode: 'byok',
    sourceKind:
      scope === 'loopback'
        ? 'local-discovered'
        : scope === 'intranet'
          ? 'intranet-server'
          : 'cloud-byok',
    egressPolicy:
      scope === 'loopback'
        ? 'local_only'
        : scope === 'intranet'
          ? 'intranet_only'
          : 'external_allowed',
    byokProvider: provider,
    baseUrl: provider === 'anthropic' ? raw.trim().replace(/\/+$/, '') : normalized,
    allowPlaintextHttp: scope !== 'external' && normalized.startsWith('http://'),
    credentialMode: !apiKey
      ? 'none'
      : props.status.config.encryptionAvailable
        ? 'keyring'
        : 'session_memory',
    ...(apiKey ? { apiKey } : {}),
  }
}

function verifyCurrent() {
  return perform(() => check.verify(props.status.config, 'manual'), true)
}

function connect(
  url: string,
  model: string,
  key = '',
  provider?: CopilotByokProviderKind,
  intranetPreset = false,
) {
  return perform(async () => {
    const input = endpoint(url, key, provider)
    // Match the advanced preset without changing ordinary loopback connections.
    if (intranetPreset) {
      input.sourceKind = 'intranet-server'
      input.egressPolicy = 'intranet_only'
    }
    const { config } = props.status
    const same =
      config.baseUrl === input.baseUrl && config.byokProvider === input.byokProvider
    const roleBindings =
      same && config.roleBindings?.coding_repair
        ? { coding_repair: config.roleBindings.coding_repair }
        : {}
    await store.saveConfig({ ...input, model, roleBindings })
    endpointKey.value = ''
    quickKey.value = ''
    const saved = store.status?.config
    if (!saved) throw Error(ui('无法读取已保存的模型配置。'))
    emit('updated', saved)
    return check.verify(saved, 'save', input.apiKey)
  }, true)
}

function chooseLocal(item: DiscoveredLocalModel) {
  return connect(item.baseUrl, item.model)
}

function probeEndpoint() {
  return perform(async () => {
    const input = endpoint(endpointInput.value, endpointKey.value)
    if (input.egressPolicy === 'external_allowed' && !allowExternal.value) {
      throw new Error(ui('该地址属于公网服务，请在下方勾选允许公网或使用「高级配置」。'))
    }
    probedModels.value = []
    const result = await store.fetchModels(input).catch((error: unknown) => {
      const detail = connectionError(error, endpointKey.value)
      if (/HTTP (401|403)/.test(detail))
        throw Error(detail + ui('，请填写或检查 API Key。'))
      throw error
    })
    probedBaseUrl.value = input.baseUrl!
    probedModels.value = result.models
    return result.models.length
      ? ui('发现 {0} 个模型，点击即可启用', result.models.length)
      : ui('服务已响应，但未返回可用模型')
  })
}

function chooseProbed(model: string) {
  return connect(probedBaseUrl.value, model, endpointKey.value)
}

function pickFile() {
  return perform(async () => {
    const picked = await store.pickLocalConfigFile()
    if (picked.canceled || !picked.config) return ''
    const existing = configs.value.filter(
      (item) => item.sourcePath !== picked.config!.sourcePath,
    )
    configs.value = [picked.config, ...existing]
    return ui('已识别配置「{0}」，点击右侧「一键导入」即可启用', picked.config.label)
  })
}

function importCandidate(item: DiscoveredLocalConfig) {
  return perform(async () => {
    const saved = await store.importLocalConfig({
      sourcePath: item.sourcePath,
      allowExternal: item.networkScope === 'external' && allowExternal.value,
    })
    emit('updated', saved)
    return check.verify(saved, managed(item) ? 'save' : 'import')
  }, true)
}

function saveQuick() {
  return connect(
    quickBaseUrl.value,
    quickModel.value,
    quickKey.value,
    quickProvider.value,
    quickQwenPreset,
  )
}

defineExpose({ submitQuick: saveQuick })
</script>

<style scoped>
.simple-setup,
.card,
.models {
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
button,
input,
select {
  min-width: 0;
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 6px 8px;
  font: inherit;
  background: var(--bg-primary);
}
button,
summary {
  cursor: pointer;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
button:hover:not(:disabled) {
  border-color: var(--accent-color);
}
.model[aria-pressed='true'],
.active {
  background: var(--success-bg);
  border-color: var(--success-color);
}
.active {
  color: var(--success-color);
  font-size: 11px;
  white-space: nowrap;
  border-radius: 10px;
  padding: 2px 6px;
}
.model small {
  font-size: 11px;
  color: var(--text-secondary);
}
.config-item button {
  flex-shrink: 0;
}
.preset-qwen {
  justify-self: start;
  border-radius: 999px;
  padding: 7px 12px;
  color: var(--accent-ink, var(--accent-color));
  background: var(--accent-soft);
  font-weight: 550;
}
.simple-setup {
  display: grid;
  gap: 14px;
}
.card {
  display: grid;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.probe-row,
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.probe-row input,
.row input,
.row select {
  flex: 1 1 160px;
  min-width: 0;
}
.probe-row input:first-child {
  flex: 2 1 260px;
}
.models {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
  gap: 10px;
  max-height: 240px;
  overflow: auto;
  padding: 3px;
}
.model {
  display: grid;
  text-align: left;
  gap: 5px;
  padding: 12px;
  align-content: start;
}
.model:hover:not(:disabled) {
  box-shadow: 0 2px 5px rgb(6 13 24 / 12%);
}
.config-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
.config-info {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.config-title {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.pill {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
}
.path {
  opacity: 0.75;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.consent {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
.quick-form {
  display: grid;
  gap: 6px;
  padding-top: 6px;
}
.primary-btn {
  background: var(--accent-color, #4868cb);
  color: white;
  border-color: transparent;
  white-space: nowrap;
}
.hint,
.status-msg {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
</style>
