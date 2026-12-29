<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { DemoTemplateFile } from '@ecos/ai-core/demos'

const props = defineProps<{ files: readonly DemoTemplateFile[] }>()
const panelId = useId()
const expanded = ref(false)
const selected = ref(0)
const index = computed(() => (props.files[selected.value] ? selected.value : 0))

function navigate(event: KeyboardEvent) {
  const count = props.files.length
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? count - 1
        : (index.value + (event.key === 'ArrowRight' ? 1 : -1) + count) % count
  selected.value = next
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.querySelectorAll('button')[next]?.focus()
  }
}
</script>

<template>
  <div v-if="files.length" class="preview">
    <button type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      查看代码与配置
    </button>
    <template v-if="expanded">
      <div
        role="tablist"
        aria-label="工程文件"
        @keydown.left.right.home.end.prevent="navigate"
      >
        <button
          v-for="(file, i) in files"
          :id="panelId + '-' + i"
          :key="file.path"
          type="button"
          role="tab"
          :aria-controls="panelId"
          :aria-selected="index === i"
          :tabindex="index === i ? 0 : -1"
          @click="selected = i"
        >
          {{ file.path }}
        </button>
      </div>
      <pre
        :id="panelId"
        :key="files[index].path"
        role="tabpanel"
        :aria-labelledby="panelId + '-' + index"
        tabindex="0"
      ><code>{{ files[index].content }}</code></pre>
    </template>
  </div>
</template>

<style scoped src="./card.css"></style>
<style scoped>
[aria-expanded] {
  color: var(--ecos-ai-accent);
  border: none;
  background: transparent;
  padding: 0.2rem;
}
[aria-expanded]::before {
  content: '';
  width: 0.38rem;
  height: 0.38rem;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
}
[aria-expanded='true']::before {
  transform: rotate(45deg);
}
[role='tablist'] {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0.5rem 0;
}
[role='tab'] {
  font: 0.75rem/1.5 var(--ecos-ai-font-mono);
  text-align: start;
}
[aria-selected='true'] {
  border-color: var(--ecos-ai-accent);
  color: var(--ecos-ai-accent);
}
pre {
  margin: 0;
  padding: 0.75rem;
  border: 1px solid var(--ecos-ai-border);
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface-alt);
  overflow: auto;
  max-height: clamp(12rem, 34vh, 24rem);
  font-size: 0.8rem;
  tab-size: 2;
}
</style>
