<script setup lang="ts">
import { onErrorCaptured, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    panelName?: string
    resetLabel?: string
  }>(),
  {
    panelName: 'panel',
    resetLabel: 'Reload panel',
  },
)

const emit = defineEmits<{
  (
    event: 'captured',
    payload: { panelName: string; message: string; error: unknown },
  ): void
  (event: 'reset', payload: { panelName: string }): void
}>()

const capturedMessage = ref<string | null>(null)
const resetEpoch = ref(0)

onErrorCaptured((err) => {
  const message = err instanceof Error ? err.message : String(err)
  capturedMessage.value = message || 'Unexpected panel rendering error'
  emit('captured', {
    panelName: props.panelName,
    message: capturedMessage.value,
    error: err,
  })
  return false
})

function handleReset(): void {
  capturedMessage.value = null
  resetEpoch.value += 1
  emit('reset', { panelName: props.panelName })
}
</script>

<template>
  <div class="ecos-error-boundary-shell">
    <div
      v-if="capturedMessage"
      key="boundary-fallback"
      class="ecos-error-boundary"
      role="alert"
      data-testid="ecos-error-boundary"
    >
      <p class="ecos-error-boundary__title">Panel isolated ({{ panelName }})</p>
      <p class="ecos-error-boundary__message" data-testid="boundary-message">
        {{ capturedMessage }}
      </p>
      <button
        type="button"
        class="ecos-error-boundary__reset"
        data-testid="boundary-reset"
        @click="handleReset"
      >
        {{ resetLabel }}
      </button>
    </div>
    <div
      v-else
      :key="`boundary-content-${resetEpoch}`"
      class="ecos-error-boundary__content"
    >
      <slot />
    </div>
  </div>
</template>
