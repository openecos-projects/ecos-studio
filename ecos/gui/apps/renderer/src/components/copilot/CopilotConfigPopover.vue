<template>
  <form class="config" aria-label="Copilot 设置" @submit.prevent="save">
    <label>
      连接方式
      <select v-model="mode">
        <option value="local-cli">本机 Claude / Codex 订阅</option>
        <option value="byok">自带 API Key / Ollama</option>
      </select>
    </label>

    <div v-if="mode === 'local-cli'" class="row">
      <label>
        本机客户端
        <select v-model="localCliTool">
          <option value="claude">Claude Code</option>
          <option value="codex">Codex</option>
        </select>
      </label>
      <span
        class="badge"
        :title="cli.detail ?? cli.version ?? ''"
        :data-ready="cli.availability === 'ready'"
      >
        {{ readiness[cli.availability] }}
      </span>
    </div>
    <template v-else>
      <label>
        服务预设
        <select v-model="preset" @change="selectPreset">
          <option v-for="item in COPILOT_BYOK_PRESETS" :key="item.id" :value="item.id">
            {{ item.label }}
          </option>
        </select>
      </label>
      <label>
        API 协议
        <select v-model="byokProvider">
          <option value="openai-compatible">OpenAI-compatible</option>
          <option value="anthropic">Anthropic</option>
        </select>
      </label>
      <label>
        Base URL
        <input
          v-model.trim="baseUrl"
          required
          maxlength="2048"
          placeholder="https://api.example.com/v1"
        />
      </label>
      <label>
        模型
        <input v-model.trim="model" required maxlength="256" placeholder="模型 ID" />
      </label>
      <label>
        API Key
        <input
          v-model.trim="apiKey"
          type="password"
          autocomplete="new-password"
          maxlength="4096"
          :disabled="!status.config.encryptionAvailable"
          :placeholder="
            status.config.hasApiKey ? '已保存 · 输入以更换' : '本地 Ollama 可留空'
          "
        />
      </label>
      <div class="row secret-state">
        <span class="badge" :data-ready="status.config.encryptionAvailable">
          {{ status.config.encryptionAvailable ? '系统加密可用' : '系统加密不可用' }}
        </span>
        <button
          v-if="status.config.hasApiKey"
          type="button"
          :disabled="saving"
          @click="clearKey"
        >
          清除 Key
        </button>
      </div>
    </template>

    <label>
      ECC 权限
      <select v-model="policy">
        <option value="read-only">read-only</option>
        <option value="candidate">candidate</option>
        <option value="workspace-write">workspace-write</option>
      </select>
    </label>
    <p v-if="message" role="status">{{ message }}</p>
    <button class="save" type="submit" :disabled="saving">保存设置</button>
  </form>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { COPILOT_BYOK_PRESETS, type CopilotStatus } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'

const props = defineProps<{ status: CopilotStatus }>()
const store = useCopilotStore()
const mode = ref(props.status.config.mode)
const policy = ref(props.status.config.policy)
const localCliTool = ref(props.status.config.localCliTool)
const byokProvider = ref(props.status.config.byokProvider)
const baseUrl = ref(props.status.config.baseUrl)
const model = ref(props.status.config.model)
const apiKey = ref('')
const preset = ref(
  COPILOT_BYOK_PRESETS.find(
    (item) => item.baseUrl === baseUrl.value && item.provider === byokProvider.value,
  )?.id ?? 'custom',
)
const saving = ref(false)
const message = ref('')
const cli = computed(() => props.status.localClis[localCliTool.value])
const readiness = { ready: '可用', missing: '未安装', error: '检查失败' }

function selectPreset(): void {
  const selected = COPILOT_BYOK_PRESETS.find((item) => item.id === preset.value)
  if (!selected || selected.id === 'custom') return
  byokProvider.value = selected.provider
  baseUrl.value = selected.baseUrl
  model.value = selected.model
  apiKey.value = ''
}

async function save(): Promise<void> {
  saving.value = true
  message.value = ''
  try {
    await store.saveConfig({
      mode: mode.value,
      policy: policy.value,
      localCliTool: localCliTool.value,
      ...(mode.value === 'byok'
        ? {
            byokProvider: byokProvider.value,
            baseUrl: baseUrl.value,
            model: model.value,
            ...(apiKey.value ? { apiKey: apiKey.value } : {}),
          }
        : {}),
    })
    apiKey.value = ''
    message.value = '设置已保存'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}

async function clearKey(): Promise<void> {
  saving.value = true
  try {
    await store.clearApiKey()
    apiKey.value = ''
    message.value = 'API Key 已清除'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.config {
  display: grid;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-secondary);
  overflow: auto;
  max-height: 60%;
  flex-shrink: 0;
  font-size: 12px;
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
  font: inherit;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 6px 8px;
}
button {
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.5;
}
.row {
  display: flex;
  align-items: end;
  gap: 8px;
}
.secret-state {
  align-items: center;
  justify-content: space-between;
}
.badge {
  border: 1px solid var(--border-color);
  border-radius: 999px;
  padding: 3px 8px;
  color: var(--text-secondary);
}
.badge[data-ready='true'] {
  color: var(--text-primary);
}
.save {
  justify-self: end;
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
