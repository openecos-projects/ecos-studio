<script setup lang="ts">
import { ref, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import FrontendInputCode from './FrontendInputCode.vue'

const props = defineProps<{ root: string; path: string }>()
defineEmits<{ close: [] }>()
const text = ref<string>()
const error = ref('')
const generation = ref(0)
watch(
  () => [props.root, props.path, generation.value],
  async (_, __, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    text.value = undefined
    error.value = ''
    try {
      const value = await getDesktopApi().workspace.readFrontendArtifact(
        props.root,
        props.path,
      )
      if (current) text.value = value
    } catch (e) {
      if (current) error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true },
)
</script>
<template>
  <section class="preview" aria-label="Workspace file preview">
    <header>
      <div>
        <strong>{{ path.split('/').pop() }}</strong>
        <small :title="path">{{ path }}</small>
      </div>
      <span><i class="ri-lock-line" aria-hidden="true"></i> Read only</span>
      <button aria-label="Refresh preview" title="Refresh preview" @click="generation++">
        <i class="ri-refresh-line" aria-hidden="true"></i>
      </button>
      <button aria-label="Close preview" title="Close preview" @click="$emit('close')">
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="text === undefined" role="status">Reading file…</p>
    <FrontendInputCode v-else :key="path" :path="path" :text="text" />
  </section>
</template>
<style scoped>
.preview {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  font-size: 12px;
}
header {
  display: flex;
  align-items: center;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-color);
  gap: 8px;
  white-space: nowrap;
}
header div {
  flex: 1;
  min-width: 0;
}
strong,
small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
p {
  overflow-wrap: anywhere;
  padding: 12px;
}
p,
small,
span,
button {
  color: var(--text-secondary);
}
button {
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
  font-size: 16px;
}
button:hover {
  color: var(--accent-color);
  background: var(--accent-soft);
}
[role='alert'] {
  color: var(--danger-color);
}
</style>
