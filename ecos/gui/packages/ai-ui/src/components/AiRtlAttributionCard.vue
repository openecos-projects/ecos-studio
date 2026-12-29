<script setup lang="ts">
import type { PpaRtlAttributionRecommendation } from '@ecos/ai-core'
defineProps<{
  recommendations: readonly PpaRtlAttributionRecommendation[]
  showStudioAction?: boolean
  busy?: boolean
}>()
defineEmits<{ handoffStudio: [recommendation: PpaRtlAttributionRecommendation] }>()
const labels = {
  pipeline_depth: '流水线深度',
  combinational_tree: '组合逻辑树',
  clock_gating_power: '时钟门控与功耗',
  memory_macro: '存储宏',
  fanout_or_structure: '扇出与结构',
}
</script>
<template>
  <section v-if="recommendations.length" class="ecos-ai card" aria-label="RTL 微架构归因">
    <header>
      <h3>RTL 微架构归因</h3>
      <span class="pill">只读归因建议 · 不自动修改 RTL</span>
    </header>
    <article v-for="rec in recommendations" :key="rec.id" class="stack">
      <div class="row">
        <span class="pill" :title="rec.category">{{ labels[rec.category] }}</span
        ><strong>{{ rec.title }}</strong>
      </div>
      <p>{{ rec.summary }}</p>
      <ul v-if="rec.evidence.length">
        <li v-for="(line, i) in rec.evidence" :key="i">{{ line }}</li>
      </ul>
      <p class="action">{{ rec.suggestedAction }}</p>
      <button
        v-if="showStudioAction"
        type="button"
        :disabled="busy"
        @click="$emit('handoffStudio', rec)"
      >
        前往 AI RTL Studio 手动改写
      </button>
    </article>
    <slot v-if="!showStudioAction" name="guidance" />
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
ul {
  color: var(--ecos-ai-text-muted);
}
.action {
  border-inline-start: 3px solid var(--ecos-ai-accent);
  padding-inline-start: 0.6rem;
}
button {
  justify-self: start;
}
article + article {
  border-top: 1px solid var(--ecos-ai-border);
  padding-top: 0.75rem;
}
</style>
