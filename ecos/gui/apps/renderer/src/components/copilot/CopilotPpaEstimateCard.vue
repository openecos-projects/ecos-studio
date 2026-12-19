<script setup lang="ts">
import type { PpaSummary } from '@ecos-studio/shared'
import PpaSummaryView from '@/views/area/PpaSummaryView.vue'
import { optimizationPrompt } from '@/views/area/quickPpa'
defineProps<{ estimate: PpaSummary; disabled?: boolean }>()
defineEmits<{ prompt: [text: string] }>()
</script>
<template>
  <section class="card" aria-label="Copilot PPA 评估">
    <strong>快速 PPA 评估 · 项目 RTL</strong>
    <PpaSummaryView :estimate="estimate" />
    <div>
      <button :disabled="disabled" @click="$emit('prompt', optimizationPrompt(estimate))">
        优化关键路径
      </button>
      <button
        v-if="estimate.expected != null"
        :disabled="disabled"
        @click="
          $emit(
            'prompt',
            '请推演评估 ' + estimate.snapshotId + ' 在高拥塞条件下的频率范围。',
          )
        "
      >
        推演高拥塞
      </button>
      <button @click="$router.push('/area-estimate')">完整评估</button>
    </div>
  </section>
</template>
<style scoped>
.card {
  display: grid;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
}
button {
  font-size: 12px;
  color: var(--accent-ink);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  margin: 2px;
  padding: 5px 9px;
  cursor: pointer;
  border-radius: 6px;
}
button:disabled {
  opacity: 0.55;
}
</style>
