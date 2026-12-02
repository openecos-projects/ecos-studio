<template>
  <div class="source-tabs" :aria-label="t('frontendSourceTabs')">
    <div
      v-for="tab in tabs"
      :key="tab.path"
      class="source-tab"
      :class="{ active: tab.path === activePath }"
    >
      <button
        type="button"
        :title="tab.path"
        :aria-pressed="tab.path === activePath"
        @click="$emit('select', tab)"
      >
        {{ tab.label }}
        <span
          v-if="isDirty(tab.path)"
          class="source-tab-dirty"
          :aria-label="t('frontendSourceUnsaved')"
          >●</span
        >
      </button>
      <button
        type="button"
        :aria-label="t('frontendSourceCloseTab', { name: tab.label })"
        :disabled="busy"
        @click="$emit('close', tab)"
      >
        ×
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { FrontendSourceTab } from '../frontendSourceTabs'

defineProps<{
  tabs: FrontendSourceTab[]
  activePath?: string
  isDirty: (path: string) => boolean
  busy: boolean
}>()
defineEmits<{ select: [tab: FrontendSourceTab]; close: [tab: FrontendSourceTab] }>()
const { t } = useI18n()
</script>

<style scoped>
.source-tabs {
  display: flex;
  flex: 0 0 auto;
  overflow-x: auto;
  border-bottom: 1px solid var(--border-color);
  font-size: 0.75rem;
}
.source-tab {
  display: flex;
  align-items: center;
  border-inline-end: 1px solid var(--border-color);
  white-space: nowrap;
}
.source-tab.active {
  background: var(--bg-secondary);
  box-shadow: inset 0 -2px var(--accent-color);
}
.source-tab button {
  padding: 0.3rem 0.5rem;
  color: var(--text-primary);
  cursor: pointer;
}
.source-tab button + button {
  color: var(--text-secondary);
}
.source-tab-dirty {
  color: var(--accent-color);
}
</style>
