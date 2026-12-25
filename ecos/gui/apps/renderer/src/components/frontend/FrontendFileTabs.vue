<script setup lang="ts">
defineProps<{ workspace?: boolean; pending?: boolean }>()
const view = defineModel<'files' | 'inputs' | 'sources'>({ required: true })
</script>
<template>
  <nav aria-label="Source views">
    <button :aria-pressed="view === 'files'" @click="view = 'files'">
      <i aria-hidden="true" class="ri-folder-3-line"></i> Files
      <span v-if="pending" title="Unsaved changes" aria-label="Unsaved changes">•</span>
    </button>
    <button :aria-pressed="view === 'inputs'" @click="view = 'inputs'">
      Project inputs
    </button>
    <button v-if="workspace" :aria-pressed="view === 'sources'" @click="view = 'sources'">
      Sources
    </button>
  </nav>
</template>
<style scoped>
nav {
  display: flex;
  align-items: stretch;
  border-bottom: 1px solid var(--border-color);
  padding: 0 6px;
  gap: 3px;
  font-size: 12px;
  color: var(--text-secondary);
}
button {
  flex: auto;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  padding: 9px 3px 7px;
}
button:hover {
  color: var(--text-primary);
}
button[aria-pressed='true'] {
  color: var(--accent-color);
  font-weight: 600;
  border-color: currentColor;
}
span {
  color: var(--accent-color);
}
</style>
