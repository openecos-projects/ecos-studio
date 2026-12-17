<script setup lang="ts">
import type { AiActionSuggestion } from '@ecos/ai-core'
import { useOptionalAiHost } from '../hostContext'
import AiIcon from './AiIcon.vue'

const props = defineProps<{
  actions: readonly AiActionSuggestion[]
  disabled?: boolean
  autoDispatch?: boolean
}>()
const emit = defineEmits<{ select: [action: AiActionSuggestion] }>()
const host = useOptionalAiHost()

function select(action: AiActionSuggestion) {
  if (props.disabled) return
  emit('select', action)
  if (props.autoDispatch) return host?.actions.dispatch(action)
}
</script>

<template>
  <div class="ecos-ai ai-chips" role="group">
    <button
      v-for="action in actions"
      :key="action.id"
      type="button"
      :disabled="disabled"
      :title="action.detail"
      @click="select(action)"
    >
      <span>{{ action.label }}</span>
      <AiIcon :name="action.requiresConfirmation ? 'shield' : 'arrow'" />
    </button>
  </div>
</template>

<style scoped>
.ai-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.ai-chips button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  max-width: 100%;
  padding: 0.5rem 0.625rem;
  background: var(--ecos-ai-surface);
  border: 1px solid var(--ecos-ai-border);
  border-radius: var(--ecos-ai-radius);
  color: var(--ecos-ai-text);
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1.4;
  text-align: start;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.ai-chips svg {
  color: var(--ecos-ai-accent);
}
.ai-chips button:enabled:hover {
  background: var(--ecos-ai-accent-soft);
  border-color: var(--ecos-ai-accent);
}
.ai-chips button:focus-visible {
  outline: 2px solid var(--ecos-ai-accent);
  outline-offset: 2px;
}
.ai-chips button:disabled {
  color: var(--ecos-ai-text-muted);
  background: var(--ecos-ai-surface-alt);
  cursor: not-allowed;
}
</style>
