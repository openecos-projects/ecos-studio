<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { onMounted, ref } from 'vue'
defineProps<{ title: string; busy: boolean; error: string }>()
defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
</script>
<template>
  <dialog
    ref="dialog"
    class="desktop-ai-dialog"
    :aria-label="title"
    @cancel.prevent="!busy && $emit('close')"
  >
    <header>
      <strong>{{ title }}</strong
      ><button
        class="ai-btn"
        :aria-label="ui('关闭')"
        :disabled="busy"
        @click="$emit('close')"
      >
        <i class="ri-close-line" />
      </button>
    </header>
    <div class="ai-body"><slot /></div>
    <p v-if="error" role="alert">{{ error }}</p>
  </dialog>
</template>
<style>
.desktop-ai-dialog {
  --accent-soft: color-mix(in srgb, var(--accent-color) 12%, var(--bg-secondary));
  margin: auto;
  width: min(920px, 94vw);
  max-height: 90vh;
  overflow: auto;
  padding: 0;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 13px;
  box-shadow: var(--shadow-popover);
}
.desktop-ai-dialog::backdrop {
  background: rgb(6 13 24 / 55%);
}
.desktop-ai-dialog > header,
.desktop-ai-dialog > p[role='alert'] {
  position: sticky;
  z-index: 1;
  background: var(--bg-secondary);
  padding: 12px 20px;
}
.desktop-ai-dialog > header {
  top: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 16px;
  border-bottom: 1px solid var(--border-color);
}
.desktop-ai-dialog > p[role='alert'] {
  bottom: 0;
  color: var(--error-color);
  overflow-wrap: anywhere;
  max-height: 25vh;
  overflow: auto;
}
.desktop-ai-dialog .ai-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  padding: 18px 20px;
}
.desktop-ai-dialog .ai-row {
  display: flex;
  gap: 8px 14px;
  flex-wrap: wrap;
  align-items: center;
}
.desktop-ai-dialog .ai-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
  align-items: end;
}
.desktop-ai-dialog .ai-fields label {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.desktop-ai-dialog .ai-choice {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}
.desktop-ai-dialog .ai-btn,
.desktop-ai-dialog .ai-input {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  padding: 7px 10px;
  font: inherit;
  min-width: 0;
}
.desktop-ai-dialog .ai-btn {
  cursor: pointer;
  font-weight: 550;
}
.desktop-ai-dialog .ai-btn:is(:hover, [aria-pressed='true']) {
  color: var(--accent-ink);
  border-color: var(--accent-color);
  background: var(--accent-soft);
}
.desktop-ai-dialog .ai-btn.primary {
  background: var(--accent-color);
  color: var(--accent-contrast, #fff);
}
.desktop-ai-dialog .ai-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.desktop-ai-dialog .ai-note {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  font-size: 12px;
}
.desktop-ai-dialog input {
  accent-color: var(--accent-color);
}
</style>
