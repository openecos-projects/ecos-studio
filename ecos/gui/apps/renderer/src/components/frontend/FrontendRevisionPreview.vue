<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import FrontendInputCode from './FrontendInputCode.vue'

const props = defineProps<{ root: string; revision: string }>()
defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const files = ref<string[]>()
const path = ref('')
const text = ref<string>()
const error = ref('')
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

onMounted(async () => {
  dialog.value?.showModal()
  try {
    files.value = await getDesktopApi().workspace.frontendRevisionFiles(
      props.root,
      props.revision,
    )
  } catch (e) {
    error.value = messageOf(e)
  }
})
watch(path, async (file, _, onCleanup) => {
  let current = true
  onCleanup(() => {
    current = false
  })
  text.value = undefined
  error.value = ''
  try {
    const value = await getDesktopApi().workspace.readFrontendRevision(
      props.root,
      props.revision,
      file,
    )
    if (current) text.value = value
  } catch (e) {
    if (current) error.value = messageOf(e)
  }
})
</script>

<template>
  <dialog ref="dialog" aria-label="RTL revision files" @close="$emit('close')">
    <div class="revision-title">
      <code :title="revision">{{ revision.slice(0, 7) }}</code>
      <strong :title="path">{{ path || 'RTL files' }}</strong>
      <span><i class="ri-lock-line" aria-hidden="true"></i> Read only</span>
      <button aria-label="Close revision preview" autofocus @click="dialog?.close()">
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>
    <aside>
      <button
        v-for="file in files"
        :key="file"
        :aria-pressed="path === file"
        @click="path = file"
      >
        {{ file }}
      </button>
    </aside>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!files" role="status">Reading files…</p>
    <p v-else-if="!files.length">This revision has no files.</p>
    <p v-else-if="!path">Select a file to preview its contents.</p>
    <p v-else-if="text === undefined" role="status">Reading file…</p>
    <FrontendInputCode v-else :key="path" :path="path" :text="text" />
  </dialog>
</template>
<style scoped>
dialog {
  margin: auto;
  padding: 0;
  width: min(95vw, 1100px);
  height: 76vh;
  color: var(--text-primary);
  background: var(--bg-primary);
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 12px;
}
dialog[open] {
  display: grid;
  grid-template-columns: minmax(160px, 25%) minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
}
dialog::backdrop {
  background: rgb(0 0 0 / 36%);
}
.revision-title {
  width: 100%;
  min-width: 0;
  max-width: none;
  white-space: nowrap;
  display: flex;
  align-items: center;
  grid-column: 1 / -1;
  gap: 12px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-color);
}
.revision-title button {
  font-size: 16px;
}
.revision-title strong {
  display: block;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
span,
p {
  color: var(--text-secondary);
}
p {
  padding: 14px;
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: var(--danger-color);
}
aside {
  padding: 6px;
  border-right: 1px solid var(--border-color);
  background: var(--bg-secondary);
  overflow: auto;
}
button {
  cursor: pointer;
  text-align: left;
  border-radius: 4px;
  padding: 6px;
}
aside button {
  width: 100%;
  overflow-wrap: anywhere;
}
button[aria-pressed='true'],
button:hover {
  color: var(--accent-color);
  background: var(--accent-soft);
}
</style>
