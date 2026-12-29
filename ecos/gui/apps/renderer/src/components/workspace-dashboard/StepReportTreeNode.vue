<template>
  <li>
    <button
      v-if="node.type === 'folder'"
      type="button"
      :title="node.relativePath"
      :aria-expanded="expanded"
      @click="open = !expanded"
    >
      <i
        :class="expanded ? 'ri-folder-open-line' : 'ri-folder-line'"
        aria-hidden="true"
      />
      <span data-user-content>{{ node.name }}</span>
    </button>
    <button
      v-else
      type="button"
      :title="node.relativePath"
      :aria-pressed="selectedPath === node.file.path"
      @click="$emit('select', node.file)"
    >
      <i class="ri-file-text-line" aria-hidden="true" />
      <span data-user-content>{{ node.name }}</span>
    </button>
    <ul v-if="node.type === 'folder' && expanded">
      <StepReportTreeNode
        v-for="child in node.children"
        :key="child.id"
        :node="child"
        :selected-path="selectedPath"
        :expand-matches="expandMatches"
        @select="$emit('select', $event)"
      />
    </ul>
  </li>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { StepReportFile } from '@/composables/useStepReportsBrowser'
import type { ReportTreeNode } from './stepReportsTree'

const props = defineProps<{
  node: ReportTreeNode
  selectedPath: string
  expandMatches: string
}>()
defineEmits<{ select: [file: StepReportFile] }>()
const open = ref<boolean>()
const expanded = computed(() => open.value ?? Boolean(props.expandMatches))
watch(
  () => props.expandMatches,
  () => {
    open.value = undefined
  },
)
</script>

<style scoped>
li,
ul {
  min-width: 0;
  list-style: none;
  padding: 0;
  margin: 0;
}
ul {
  padding-inline-start: 10px;
  border-inline-start: 1px solid var(--border-color);
  margin-inline-start: 6px;
}
button {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 4px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
button:hover,
button[aria-pressed='true'] {
  border-color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 10%, transparent);
}
span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
