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

<style scoped src="./chips.css"></style>
