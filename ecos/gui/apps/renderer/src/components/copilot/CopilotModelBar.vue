<script setup lang="ts">
import { computed } from 'vue'
import type { CopilotStatus } from '@ecos-studio/shared'
import { runtimeText, ui } from '@/i18n/messages'
import { useCopilotStore } from '@/stores/copilotStore'
import { useConnectionCheck } from './copilotConnection'

const props = defineProps<{ status: CopilotStatus; expanded: boolean }>()
defineEmits<{ configure: [] }>()
const store = useCopilotStore()
const check = useConnectionCheck()
const connection = computed(() => check.display(props.status, store.role))
const model = computed(() => connection.value.model)
const isCustomModelName = computed(
  () =>
    connection.value.state !== 'empty' &&
    connection.value.state !== 'offline' &&
    model.value.transport !== 'local-cli',
)
const scopes = { loopback: '本机', intranet: '内网', external: '公网', offline: '离线' }
const states = {
  ready: '已接入 · 模型可用',
  pending: '已配置 · 待验证',
  checking: '正在验证连通性…',
  failed: '接入异常 / 连接失败',
  offline: '纯离线模式',
  empty: '未接入模型',
}
const scopeLabel = computed(() =>
  model.value.transport === 'local-cli'
    ? ui('本机 CLI')
    : ui(scopes[model.value.networkScope]),
)
const stateLabel = computed(() => ui(states[connection.value.state]))
const modelWarning = computed(
  () => model.value.warning && runtimeText(model.value.warning),
)
const pillTitle = computed(() => {
  const { label, capabilities } = model.value
  return [
    stateLabel.value,
    label,
    scopeLabel.value,
    capabilities.streaming && ui('流式'),
    capabilities.toolCalling && ui('工具'),
    capabilities.structuredOutput && ui('结构化'),
    capabilities.vision && ui('视觉'),
    modelWarning.value,
    ui('打开模型设置'),
  ]
    .filter(Boolean)
    .join(' · ')
})
const pillAriaLabel = computed(() =>
  [
    ui('打开模型设置'),
    model.value.label,
    scopeLabel.value,
    stateLabel.value,
    modelWarning.value,
  ]
    .filter(Boolean)
    .join(' · '),
)
const policyLabel = computed(() =>
  props.status.config.policy === 'workspace-write'
    ? 'workspace-write'
    : ui(props.status.config.policy),
)
const policyIcons = {
  'read-only': 'ri-eye-line',
  candidate: 'ri-git-branch-line',
  'workspace-write': 'ri-edit-2-line',
}
const mcpUnavailable = computed(() =>
  ['error', 'unsupported_cli'].includes(props.status.eccMcp?.availability ?? ''),
)
const modes = { beginner: '流片极简', expert: 'EDA 专家' }
</script>

<template>
  <div class="model-bar">
    <button
      type="button"
      class="model-pill"
      :data-state="connection.state"
      :data-scope="model.networkScope"
      :aria-expanded="expanded"
      aria-haspopup="dialog"
      :title="pillTitle"
      :aria-label="pillAriaLabel"
      @click="$emit('configure')"
    >
      <span class="status-dot" aria-hidden="true"></span>
      <span
        class="model-name"
        :data-user-content="isCustomModelName ? true : undefined"
        >{{ model.label }}</span
      >
      <span class="scope-tag">{{ scopeLabel }}</span>
    </button>
    <div class="bar-controls">
      <span class="policy-tag" :title="ui('ECC 权限') + ': ' + policyLabel">
        <i :class="policyIcons[status.config.policy]" aria-hidden="true"></i>
        {{ policyLabel }}
      </span>
      <span
        v-if="mcpUnavailable"
        class="mcp-tag"
        :title="status.eccMcp.detail ?? undefined"
      >
        <i
          class="ri-error-warning-line"
          aria-hidden="true"
          :title="status.eccMcp.detail ?? ui('ECC MCP 不可用')"
        ></i>
        {{ ui('ECC MCP 不可用') }}
      </span>
      <div class="modes" role="group" :aria-label="ui('体验模式')">
        <button
          v-for="(label, mode) in modes"
          :key="mode"
          type="button"
          :aria-pressed="store.experienceMode === mode"
          :disabled="store.switchingMode || store.refreshing || store.busy"
          @click="store.setExperienceMode(mode)"
        >
          {{ ui(label) }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.model-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 14px;
  min-width: 0;
  border-bottom: 1px solid var(--border-subtle, var(--border-color));
  container-type: inline-size;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: 11px;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.model-pill {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 3px 7px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-secondary);
}
.model-pill:hover,
.model-pill[aria-expanded='true'] {
  border-color: var(--accent-color);
}
.status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-tertiary, var(--text-secondary));
}
[data-state='ready'] .status-dot {
  background: var(--success-color);
}
[data-state='pending'] .status-dot,
[data-state='empty'] .status-dot {
  background: var(--warning-color);
}
[data-state='failed'] .status-dot {
  background: var(--error-color);
}
[data-state='checking'] .status-dot {
  background: var(--accent-color);
}
@media (prefers-reduced-motion: no-preference) {
  [data-state='checking'] .status-dot {
    animation: pulse 1s ease-in-out infinite alternate;
  }
}
@keyframes pulse {
  to {
    opacity: 0.3;
  }
}
.model-name,
.scope-tag {
  overflow: hidden;
  text-overflow: ellipsis;
}
.model-name {
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
}
.scope-tag {
  flex: none;
  max-width: 80px;
}
@container (max-width: 365px) {
  .model-pill {
    padding-inline: 5px;
    gap: 4px;
  }
  .scope-tag {
    max-width: 43px;
    font-size: 10px;
  }
}
.bar-controls,
.modes {
  display: flex;
  align-items: center;
}
.bar-controls {
  gap: 5px;
  flex-shrink: 0;
}
.mcp-tag {
  color: var(--error-color);
}
.policy-tag i,
.mcp-tag i {
  display: none;
}
@container (max-width: 550px) {
  .mcp-tag {
    font-size: 0;
  }
  .mcp-tag i {
    display: inline;
    font-size: 15px;
  }
}
@container (max-width: 450px) {
  .policy-tag {
    font-size: 0;
  }
  .policy-tag i {
    display: inline;
    font-size: 14px;
  }
}
@container (min-width: 360px) {
  .policy-tag:lang(zh) {
    font-size: inherit;
  }
  .policy-tag:lang(zh) i {
    display: none;
  }
}
.modes {
  border: 1px solid var(--border-color);
  border-radius: 7px;
  padding: 2px;
}
.modes button {
  border: 0;
  background: transparent;
  padding: 2px 6px;
  border-radius: 5px;
  font-size: 11px;
}
.modes button:hover:enabled {
  background: var(--hover-bg);
}
.modes button[aria-pressed='true'] {
  background: var(--bg-secondary);
  color: var(--accent-ink, var(--accent-color));
  font-weight: 600;
}
.modes button:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
