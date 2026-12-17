<script setup lang="ts">
import type { AiExperienceMode } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'

const { mode = 'beginner', tone = 'info' } = defineProps<{
  mode?: AiExperienceMode
  tone?: 'info' | 'warn' | 'offline' | 'local'
}>()
</script>

<template>
  <div class="ecos-ai ai-guard" :data-tone="tone" role="status">
    <AiIcon name="shield" />
    <span>
      <slot>
        <template v-if="mode === 'beginner'"
          >修改前会先展示预览卡片，确认后才会生效。探索性调参默认在安全副本中运行。</template
        >
        <template v-else>应用前请核对差异和工作区版本。启动调参前请确认预算。</template>
      </slot>
    </span>
  </div>
</template>

<style scoped>
.ai-guard {
  --ecos-ai-tone: var(--ecos-ai-accent);
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--ecos-ai-border);
  border-inline-start: 3px solid var(--ecos-ai-tone);
  border-radius: var(--ecos-ai-radius);
  background: color-mix(in srgb, var(--ecos-ai-tone) 7%, var(--ecos-ai-surface));
  color: var(--ecos-ai-text);
  font-size: 0.8125rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ai-guard svg {
  margin-top: 0.125rem;
  color: var(--ecos-ai-tone);
}
.ai-guard[data-tone='warn'] {
  --ecos-ai-tone: var(--ecos-ai-warn);
}
.ai-guard[data-tone='offline'] {
  --ecos-ai-tone: var(--ecos-ai-text-muted);
}
.ai-guard[data-tone='local'] {
  --ecos-ai-tone: var(--ecos-ai-success);
}
</style>
