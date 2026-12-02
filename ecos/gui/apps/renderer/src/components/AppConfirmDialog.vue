<template>
  <Dialog
    :visible="visible"
    :header="displayed?.options.title"
    :draggable="false"
    :close-on-escape="false"
    :base-z-index="1000"
    :aria-describedby="messageId"
    modal
    dismissable-mask
    class="app-confirm-dialog"
    @update:visible="dismiss"
    @after-hide="showNext"
  >
    <p :id="messageId" class="app-confirm-message">{{ displayed?.options.message }}</p>
    <template #footer>
      <Button
        :label="displayed?.options.cancelLabel"
        class="app-confirm-cancel"
        autofocus
        @click="dismiss"
      />
      <Button
        :label="displayed?.options.confirmLabel"
        class="app-confirm-action"
        :class="displayed?.options.tone"
        @click="answer(true)"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, useId, watch } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import { useConfirmDialog } from '@/composables/useConfirmDialog'

const { active, settle, dismissAll } = useConfirmDialog()
const displayed = shallowRef(active.value)
const visible = computed(() =>
  Boolean(displayed.value && active.value === displayed.value),
)
const messageId = useId()

watch(active, () => {
  if (!displayed.value) showNext()
})

function showNext(): void {
  displayed.value = active.value
}

function answer(accepted: boolean): void {
  if (displayed.value) settle(displayed.value, accepted)
}

function dismiss(): void {
  answer(false)
}

// PrimeVue listens for Escape on document for every open dialog.
function handleEscape(event: KeyboardEvent): void {
  if (!displayed.value || event.key !== 'Escape') return
  event.stopImmediatePropagation()
  event.preventDefault()
  dismiss()
}

onMounted(() => document.addEventListener('keydown', handleEscape, true))
onUnmounted(() => {
  document.removeEventListener('keydown', handleEscape, true)
  dismissAll()
})
</script>

<style scoped>
.app-confirm-dialog {
  width: min(440px, calc(100vw - 32px));
  border-color: var(--border-color);
  background: var(--bg-primary);
  color: var(--text-primary);
}

.app-confirm-message {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.app-confirm-dialog .app-confirm-cancel,
.app-confirm-dialog .app-confirm-action {
  border-color: var(--button-border);
  background: var(--button-bg);
  color: var(--text-primary);
}

.app-confirm-cancel {
  --button-border: var(--border-color);
  --button-bg: var(--bg-secondary);
}

.app-confirm-action {
  --button-border: var(--accent-color);
  --button-bg: color-mix(in srgb, var(--button-border) 14%, var(--bg-primary));
}

.app-confirm-action.warn {
  --button-border: var(--warn-color);
}

.app-confirm-action.danger {
  --button-border: var(--danger-color);
}

.app-confirm-dialog .app-confirm-cancel:hover,
.app-confirm-dialog .app-confirm-action:hover {
  background: color-mix(in srgb, var(--button-border) 23%, var(--bg-primary));
}

.app-confirm-dialog button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}
</style>
