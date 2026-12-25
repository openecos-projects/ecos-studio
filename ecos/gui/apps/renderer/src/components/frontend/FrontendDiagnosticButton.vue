<template>
  <button
    type="button"
    class="diagnostic-button"
    @click.stop="store.openWithPrompt(prompt)"
  >
    <i class="ri-sparkling-line" aria-hidden="true"></i>
    {{ ui('交给 Copilot 诊断') }}
  </button>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { useCopilotStore } from '@/stores/copilotStore'

defineProps<{ prompt: string }>()
const store = useCopilotStore()
</script>

<style scoped>
.diagnostic-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--accent-color);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}

.diagnostic-button:hover {
  border-color: var(--accent-color);
}
</style>
