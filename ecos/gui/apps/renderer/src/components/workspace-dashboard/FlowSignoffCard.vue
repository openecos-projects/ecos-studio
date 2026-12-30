<template>
  <article
    class="flow-signoff-card flow-signoff-card--compact"
    :class="{ 'is-eligible': eligible }"
    :aria-label="label('Signoff delivery milestone', '签核交付里程碑')"
  >
    <header>
      <span>{{ w('signoff') }}</span>
      <i class="ri-shield-check-fill" aria-hidden="true" />
    </header>
    <strong>{{
      eligible
        ? label('Ready for review', '可进行签核审查')
        : label('Waiting for verification', '等待验证完成')
    }}</strong>
    <button type="button" @click="emit('review')">
      {{ label('Review & export', '审查与导出') }}
    </button>
  </article>
</template>

<script setup lang="ts">
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'

const { w, label } = useWorkbenchI18n()
defineProps<{ eligible: boolean }>()
const emit = defineEmits<{ review: [] }>()
</script>

<style scoped>
.flow-signoff-card {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 10px;
  text-align: center;
}
.flow-signoff-card--compact {
  width: var(--flow-step-width, 172px);
  height: var(--flow-step-height, 108px);
  padding: 0 7px 7px;
  border-radius: 8px;
}
.flow-signoff-card--compact header {
  display: flex;
  flex: 0 0 24px;
  align-items: center;
  justify-content: space-between;
  align-self: stretch;
  font-size: 12px;
  font-weight: 700;
}
.flow-signoff-card--compact i {
  color: color-mix(in srgb, var(--accent-color) 65%, var(--text-secondary));
  font-size: 13px;
}
.flow-signoff-card--compact.is-eligible i {
  color: var(--success-color);
}
.flow-signoff-card--compact strong {
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.flow-signoff-card--compact button {
  width: 100%;
  padding-block: 4px;
  background: var(--bg-primary);
  font-size: 11px;
  font-weight: 600;
}
.flow-signoff-card--compact.is-eligible button {
  border-color: color-mix(in srgb, var(--accent-color) 35%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-secondary));
}
.flow-signoff-card--compact button:hover {
  border-color: var(--accent-color);
}
button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 5px;
  background: transparent;
  color: var(--accent-color);
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
}
</style>
