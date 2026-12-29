<script setup lang="ts">
import { computed } from 'vue'
import type { AiModelCapabilityBadgeState } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'

const props = defineProps<{ model: AiModelCapabilityBadgeState; compact?: boolean }>()
defineEmits<{ configure: [] }>()
const scopes = { loopback: '本机', intranet: '内网', external: '外网', offline: '离线' }
const features = {
  streaming: '流式输出',
  toolCalling: '工具调用',
  structuredOutput: '结构化输出',
  vision: '视觉',
}
const description = computed(() => {
  const { capabilities, transport } = props.model
  const enabled = (Object.keys(features) as (keyof typeof features)[])
    .filter((key) => capabilities[key])
    .map((key) => features[key])
  return [transport, enabled.join('、') || '无可用能力'].filter(Boolean).join(' · ')
})
</script>

<template>
  <button
    class="ecos-ai model"
    type="button"
    :data-scope="model.networkScope"
    :title="description"
    :aria-label="
      ['配置模型', model.label, scopes[model.networkScope], description, model.warning]
        .filter(Boolean)
        .join('，')
    "
    @click="$emit('configure')"
  >
    <AiIcon name="settings" />
    <strong>{{ model.label }}</strong>
    <span>{{ scopes[model.networkScope] }}</span>
    <small v-if="!compact">{{ description }}</small>
    <strong v-if="model.warning" class="warning">{{ model.warning }}</strong>
  </button>
</template>

<style scoped>
.model {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid var(--ecos-ai-border);
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface);
  color: var(--ecos-ai-text);
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  text-align: start;
  padding: 0.4rem 0.6rem;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.model:hover {
  border-color: var(--ecos-ai-accent);
}
.model:focus-visible {
  outline: 2px solid var(--ecos-ai-accent);
  outline-offset: 2px;
}
span {
  color: var(--ecos-ai-success);
}
small,
[data-scope='offline'] span {
  color: var(--ecos-ai-text-muted);
}
.warning,
[data-scope='external'] span {
  color: var(--ecos-ai-warn);
}
</style>
