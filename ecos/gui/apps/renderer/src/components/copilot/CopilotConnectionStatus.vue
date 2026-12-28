<script setup lang="ts">
import { runtimeText, ui } from '@/i18n/messages'

import { computed } from 'vue'
import type { CopilotStatus } from '@ecos-studio/shared'
import { featureLabels, useConnectionCheck } from './copilotConnection'
import CopilotConnectionPill from './CopilotConnectionPill.vue'

const props = defineProps<{ status: CopilotStatus; busy: boolean }>()
defineEmits<{ verify: [] }>()
const check = useConnectionCheck()
const info = computed(() => check.display(props.status))
const scopes = { loopback: '本机', intranet: '内网', external: '公网', offline: '离线' }
</script>
<template>
  <section
    class="connection-card"
    :aria-label="ui('当前 AI 模型接入状态')"
    aria-live="polite"
  >
    <div class="line">
      <strong>{{ ui('当前 AI 模型接入状态') }}</strong>
      <CopilotConnectionPill :state="info.state" />
    </div>
    <div v-if="info.state !== 'offline' && info.state !== 'empty'" class="line details">
      <strong data-user-content>{{ info.model.label }}</strong>
      <span>{{
        info.model.transport === 'local-cli'
          ? ui('本机 CLI')
          : ui(scopes[info.model.networkScope])
      }}</span>
      <span v-if="info.latency !== undefined && info.state === 'ready'"
        >{{ ui('延迟') }} {{ info.latency }} ms</span
      >
    </div>
    <div
      v-if="info.state === 'ready' && info.model.capabilities.streaming"
      class="line features"
    >
      <template v-for="(label, key) in featureLabels" :key="key">
        <span v-if="info.model.capabilities[key]">✓ {{ ui(label) }}</span>
      </template>
    </div>
    <p v-if="info.state === 'failed'" role="alert">
      <template v-if="info.model.transport === 'local-cli'">{{
        ui('CLI 不可用，请检查安装和登录状态。')
      }}</template>
      <template v-else
        >{{ info.error && runtimeText(info.error) }}
        {{ ui('请检查 API Key、端口和服务是否已启动。') }}</template
      >
    </p>
    <button
      v-if="
        info.state === 'pending' ||
        (info.state === 'failed' && info.model.transport !== 'local-cli')
      "
      type="button"
      :disabled="busy"
      @click="$emit('verify')"
    >
      {{ ui('立即验证可用性') }}
    </button>
  </section>
</template>
<style scoped>
.connection-card {
  display: grid;
  gap: 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  padding: 10px;
  overflow-wrap: anywhere;
}
.line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: space-between;
}
.details,
.features {
  justify-content: flex-start;
  color: var(--text-secondary);
}
.details strong {
  color: var(--text-primary);
  font-size: 14px;
}
.features span {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--success-bg);
  color: var(--success-color);
}
p {
  color: var(--error-color);
  margin: 0;
}
button {
  color: var(--accent-color);
  border: 1px solid currentColor;
  border-radius: 6px;
  padding: 5px;
  cursor: pointer;
}
</style>
