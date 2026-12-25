<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed } from 'vue'
import { AiModelStatusBadge } from '@ecos/ai-ui'
import type { CopilotStatus } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotConnectionPill from './CopilotConnectionPill.vue'
import { useConnectionCheck } from './copilotConnection'

const props = defineProps<{ status: CopilotStatus; expanded: boolean }>()
defineEmits<{ configure: [] }>()
const store = useCopilotStore()
const check = useConnectionCheck()
const connection = computed(() => check.display(props.status, store.role))
const model = computed(() => connection.value.model)
const capabilities = {
  get streaming() {
    return ui('流式')
  },
  get toolCalling() {
    return ui('工具')
  },
  get structuredOutput() {
    return ui('结构化')
  },
  get vision() {
    return ui('视觉')
  },
}
const modes = {
  get beginner() {
    return ui('流片极简')
  },
  get expert() {
    return ui('EDA 专家')
  },
}
const egress = computed(() =>
  model.value.networkScope === 'offline'
    ? 'offline'
    : (props.status.config.egressPolicy ?? 'external_allowed'),
)
</script>
<template>
  <div class="model-bar">
    <div class="row">
      <AiModelStatusBadge
        :model="model"
        compact
        :aria-expanded="expanded"
        @configure="$emit('configure')"
      />
      <div class="modes" role="group" :aria-label="ui('体验模式')">
        <button
          v-for="(label, mode) in modes"
          :key="mode"
          type="button"
          :aria-pressed="store.experienceMode === mode"
          :disabled="expanded || store.switchingMode || store.refreshing || store.busy"
          @click="store.setExperienceMode(mode)"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div class="row features">
      <button
        type="button"
        class="connection"
        :aria-expanded="expanded"
        :title="ui('打开模型设置')"
        @click="$emit('configure')"
      >
        <CopilotConnectionPill :state="connection.state" compact />
      </button>
      <span :title="egress"> {{ egress }} </span>
      <span
        v-for="(label, key) in capabilities"
        :key="key"
        :class="{ enabled: model.capabilities[key] }"
        >{{ model.capabilities[key] ? '✓' : '–' }} {{ label }}</span
      >
    </div>
  </div>
</template>
<style scoped>
.model-bar {
  display: grid;
  gap: 6px;
  padding: 4px 14px;
  min-width: 0;
}
.row,
.modes {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.row {
  justify-content: space-between;
}
.modes {
  border: 1px solid var(--border-color);
  border-radius: 7px;
  padding: 2px;
}
.modes button {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  padding: 4px 6px;
  border-radius: 5px;
  font-size: 12px;
  cursor: pointer;
}
.modes button[aria-pressed='true'] {
  background: var(--bg-secondary);
  color: var(--accent-color);
  font-weight: 600;
}
.features {
  justify-content: flex-start;
  font-size: 11px;
  color: var(--text-secondary);
}
.connection {
  cursor: pointer;
}
.features > span {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-secondary);
}
.features .enabled {
  color: var(--success-color, var(--text-primary));
}
</style>
