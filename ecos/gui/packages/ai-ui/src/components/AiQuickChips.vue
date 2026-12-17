<script setup lang="ts">
import type { AiQuickChip } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
defineProps<{ chips: readonly AiQuickChip[]; disabled?: boolean }>()
defineEmits<{ select: [chip: AiQuickChip] }>()
</script>

<template>
  <div class="ecos-ai ai-chips" role="group" aria-label="快捷提问">
    <button
      v-for="chip in chips"
      :key="chip.id"
      type="button"
      :disabled="disabled"
      :data-tone="chip.tone"
      :title="chip.prompt"
      :aria-label="chip.label + (chip.autoSend ? '，直接发送' : '，填入输入框')"
      @click="$emit('select', chip)"
    >
      <span>{{ chip.label }}</span>
      <AiIcon :name="chip.autoSend ? 'send' : 'arrow'" />
    </button>
  </div>
</template>

<style scoped src="./chips.css"></style>
<style scoped>
button[data-tone='rescue'] svg {
  color: var(--ecos-ai-warn);
}
button[data-tone='optimize'] svg {
  color: var(--ecos-ai-success);
}
</style>
