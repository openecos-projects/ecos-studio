<template>
  <div class="simple-setup" aria-label="简单模式模型配置">
    <section class="card">
      <div class="card-head">
        <strong>① 本机 / 内网已部署模型</strong>
        <button type="button" :disabled="busy" @click="scanAll">重新扫描</button>
      </div>
      <div v-if="readyLocal.length" class="models">
        <button
          v-for="item in readyLocal"
          :key="item.baseUrl + item.model"
          type="button"
          class="model"
          :disabled="busy"
          :aria-pressed="isActive(item.baseUrl, item.model)"
          @click="chooseLocal(item)"
        >
          <strong>{{ item.model }}</strong>
          <small>{{ item.providerLabel }} · {{ item.baseUrl }} · 无需 Key</small>
        </button>
      </div>
      <p v-else-if="noModelsOllama" class="hint">
        检测到本机 Ollama 服务已运行（{{ noModelsOllama.baseUrl }}），但尚未拉取模型。
        可执行 <code>ollama pull qwen2.5:7b</code> 后点「重新扫描」。
      </p>
      <p v-else-if="stoppedOllama" class="hint">
        检测到本机已安装 Ollama，但服务未启动。启动后点「重新扫描」。
      </p>
      <p v-else class="hint">
        未自动扫描到运行中的本机推理服务，可在下方填入地址一键探测。
      </p>
      <div class="probe-row">
        <input
          v-model.trim="endpointInput"
          aria-label="本机或内网模型地址"
          placeholder="例如 http://127.0.0.1:8000 或 http://10.x.x.x:11434"
          :disabled="busy"
        />
        <button type="button" :disabled="busy || !endpointInput" @click="probeEndpoint">
          探测模型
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
          <strong>{{ name }}</strong>
          <small>{{ probedBaseUrl }} · 一键启用</small>
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <strong>② 一键导入本机已有配置</strong>
        <button type="button" :disabled="busy" @click="pickFile">
          选择配置文件 (.env / .json / .toml)
        </button>
      </div>
      <div v-if="configs.length" class="models">
        <div v-for="item in configs" :key="item.id" class="config-item">
          <div class="config-info">
            <div class="config-title">
              <strong>{{ item.label }}</strong>
              <span class="pill">{{ scopeLabel[item.networkScope] }}</span>
              <span class="pill">{{ item.hasApiKey ? '含 Key' : '无 Key' }}</span>
            </div>
            <small>{{ item.model || '未指定模型' }} · {{ item.baseUrl }}</small>
            <small class="path">{{ item.sourcePath }}</small>
          </div>
          <button
            type="button"
            class="primary-btn"
            :disabled="busy || (item.networkScope === 'external' && !allowExternal)"
            @click="importCandidate(item)"
          >
            一键导入
          </button>
        </div>
      </div>
      <p v-else class="hint">
        未在默认位置发现配置文件，可点击右上角选择本地 .env / .json / .toml 文件导入。
      </p>
      <label v-if="hasExternalConfig" class="consent">
        <input v-model="allowExternal" type="checkbox" />
        <span>允许导入并连接公网模型地址（密钥仅在主进程本地安全保存）</span>
      </label>
    </section>

    <details class="card">
      <summary>③ 极简手动填写（地址 + 模型 + Key）</summary>
      <div class="quick-form">
        <div class="row">
          <select v-model="quickProvider" aria-label="快捷协议">
            <option value="openai-compatible">OpenAI 兼容</option>
            <option value="anthropic">Anthropic</option>
          </select>
          <input
            v-model.trim="quickBaseUrl"
            aria-label="快捷服务地址"
            placeholder="https://api.deepseek.com/v1"
          />
        </div>
        <div class="row">
          <input
            v-model.trim="quickModel"
            aria-label="快捷模型 ID"
            placeholder="模型名，例如 deepseek-flash"
          />
          <input
            v-model.trim="quickKey"
            type="password"
            aria-label="快捷 API Key"
            placeholder="API Key（本机可留空）"
            autocomplete="new-password"
          />
        </div>
        <button
          type="button"
          class="primary-btn"
          :disabled="busy || !quickBaseUrl || !quickModel"
          @click="saveQuick"
        >
          保存并启用
        </button>
      </div>
    </details>

    <p v-if="message" role="status" class="status-msg">{{ message }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  CopilotByokProviderKind,
  CopilotConfigSaveInput,
  CopilotPublicConfig,
  CopilotStatus,
  DiscoveredLocalConfig,
  DiscoveredLocalModel,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'

const props = defineProps<{ status: CopilotStatus }>()
const emit = defineEmits<{ updated: [config: CopilotPublicConfig] }>()
const store = useCopilotStore()

const local = ref<DiscoveredLocalModel[]>(props.status.localModels ?? [])
const configs = ref<DiscoveredLocalConfig[]>(props.status.localConfigs ?? [])
const busy = ref(false)
const message = ref('')
const allowExternal = ref(props.status.config.egressPolicy === 'external_allowed')

const endpointInput = ref('')
const probedBaseUrl = ref('')
const probedModels = ref<string[]>([])

const quickProvider = ref<CopilotByokProviderKind>(props.status.config.byokProvider)
const quickBaseUrl = ref(props.status.config.baseUrl)
const quickModel = ref(props.status.config.model)
const quickKey = ref('')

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

const readyLocal = computed(() => local.value.filter((item) => item.status === 'ready'))
const noModelsOllama = computed(() =>
  local.value.find((item) => item.status === 'no_models'),
)
const stoppedOllama = computed(() =>
  local.value.find((item) => item.status === 'daemon_stopped'),
)
const hasExternalConfig = computed(() =>
  configs.value.some((item) => item.networkScope === 'external'),
)

function isActive(baseUrl: string, model: string) {
  return (
    props.status.config.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, '') &&
    props.status.config.model === model
  )
}

function classifyUrl(raw: string): {
  normalized: string
  scope: 'loopback' | 'intranet' | 'external'
} {
  let text = raw.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(text)) text = 'http://' + text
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

function scanAll() {
  return perform(async () => {
    const [models, discoveredConfigs] = await Promise.all([
      store.discoverLocalModels(),
      store.discoverLocalConfigs().catch(() => configs.value),
    ])
    local.value = models
    configs.value = discoveredConfigs
    return '扫描完成'
  })
}

function chooseLocal(item: DiscoveredLocalModel) {
  return perform(async () => {
    await store.saveConfig({
      sourceKind: 'local-discovered',
      mode: 'byok',
      byokProvider: item.transport,
      baseUrl: item.baseUrl,
      model: item.model,
      credentialMode: 'none',
      egressPolicy: 'local_only',
    })
    if (store.status?.config) emit('updated', store.status.config)
    return `已启用本机模型：${item.model}`
  })
}

function probeEndpoint() {
  return perform(async () => {
    const { normalized, scope } = classifyUrl(endpointInput.value)
    if (scope === 'external' && !allowExternal.value) {
      throw new Error('该地址属于公网服务，请在下方勾选允许公网或使用「高级配置」。')
    }
    const probeInput: CopilotConfigSaveInput = {
      sourceKind:
        scope === 'loopback'
          ? 'local-discovered'
          : scope === 'intranet'
            ? 'intranet-server'
            : 'cloud-byok',
      mode: 'byok',
      byokProvider: 'openai-compatible',
      baseUrl: normalized,
      credentialMode: 'none',
      allowPlaintextHttp: scope !== 'external' && normalized.startsWith('http://'),
      egressPolicy:
        scope === 'loopback'
          ? 'local_only'
          : scope === 'intranet'
            ? 'intranet_only'
            : 'external_allowed',
    }
    const result = await store.fetchModels(probeInput)
    probedBaseUrl.value = normalized
    probedModels.value = result.models
    return result.models.length
      ? `发现 ${result.models.length} 个模型，点击即可启用`
      : '服务已响应，但未返回可用模型'
  })
}

function chooseProbed(modelName: string) {
  return perform(async () => {
    const { normalized, scope } = classifyUrl(probedBaseUrl.value)
    await store.saveConfig({
      sourceKind:
        scope === 'loopback'
          ? 'local-discovered'
          : scope === 'intranet'
            ? 'intranet-server'
            : 'cloud-byok',
      mode: 'byok',
      byokProvider: 'openai-compatible',
      baseUrl: normalized,
      model: modelName,
      credentialMode: 'none',
      allowPlaintextHttp: scope !== 'external' && normalized.startsWith('http://'),
      egressPolicy:
        scope === 'loopback'
          ? 'local_only'
          : scope === 'intranet'
            ? 'intranet_only'
            : 'external_allowed',
    })
    if (store.status?.config) emit('updated', store.status.config)
    return `已启用模型：${modelName}`
  })
}

function pickFile() {
  return perform(async () => {
    const picked = await store.pickLocalConfigFile()
    if (picked.canceled || !picked.config) return ''
    const existing = configs.value.filter(
      (item) => item.sourcePath !== picked.config!.sourcePath,
    )
    configs.value = [picked.config, ...existing]
    return `已识别配置「${picked.config.label}」，点击右侧「一键导入」即可启用`
  })
}

function importCandidate(item: DiscoveredLocalConfig) {
  return perform(async () => {
    const saved = await store.importLocalConfig({
      sourcePath: item.sourcePath,
      allowExternal: item.networkScope === 'external' ? allowExternal.value : true,
    })
    emit('updated', saved)
    return `已导入并启用：${saved.model || item.label}`
  })
}

function saveQuick() {
  return perform(async () => {
    const { normalized, scope } = classifyUrl(quickBaseUrl.value)
    const useKeyring = props.status.config.encryptionAvailable
    const targetModel = quickModel.value
    await store.saveConfig({
      sourceKind:
        scope === 'loopback'
          ? 'local-discovered'
          : scope === 'intranet'
            ? 'intranet-server'
            : 'cloud-byok',
      mode: 'byok',
      byokProvider: quickProvider.value,
      baseUrl:
        quickProvider.value === 'anthropic'
          ? quickBaseUrl.value.trim().replace(/\/+$/, '')
          : normalized,
      model: targetModel,
      credentialMode: !quickKey.value
        ? 'none'
        : useKeyring
          ? 'keyring'
          : 'session_memory',
      ...(quickKey.value ? { apiKey: quickKey.value } : {}),
      allowPlaintextHttp:
        scope !== 'external' && quickBaseUrl.value.startsWith('http://'),
      egressPolicy:
        scope === 'loopback'
          ? 'local_only'
          : scope === 'intranet'
            ? 'intranet_only'
            : 'external_allowed',
    })
    quickKey.value = ''
    if (store.status?.config) emit('updated', store.status.config)
    return `已启用模型：${targetModel}`
  })
}

defineExpose({ submitQuick: saveQuick })
</script>

<style scoped>
.simple-setup {
  display: grid;
  gap: 10px;
}
.card {
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.probe-row,
.row {
  display: flex;
  gap: 6px;
}
.probe-row input,
.row input,
.row select {
  flex: 1;
  min-width: 0;
}
.models {
  display: grid;
  gap: 6px;
  max-height: 150px;
  overflow: auto;
}
.model {
  display: grid;
  text-align: left;
  gap: 2px;
  padding: 7px 9px;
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
