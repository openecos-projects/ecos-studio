<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { useProjectSourcesI18n } from './projectSourcesI18n'

const props = defineProps<{
  content: string
  path: string
  language: string
  readonly: boolean
  location?: { line: number; column?: number }
}>()
const emit = defineEmits<{ edit: [text: string]; save: [] }>()
const t = useProjectSourcesI18n()
const host = ref<HTMLElement>()
const loading = ref(true)
const error = ref('')
let editor: Monaco.editor.IStandaloneCodeEditor | undefined
let model: Monaco.editor.ITextModel | undefined
let highlight: Monaco.editor.IEditorDecorationsCollection | undefined
let disposed = false

function reveal() {
  if (!editor || !model || !props.location) return
  const line = Math.max(1, Math.min(props.location.line, model.getLineCount()))
  const column = Math.max(
    1,
    Math.min(props.location.column ?? 1, model.getLineMaxColumn(line)),
  )
  editor.setPosition({ lineNumber: line, column })
  editor.revealLineInCenter(line)
  highlight?.set([
    {
      range: { startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: 1 },
      options: { isWholeLine: true, className: 'project-source-highlight' },
    },
  ])
}

onMounted(async () => {
  try {
    const runtime = await import('../monacoRuntime')
    if (disposed || !host.value) return
    const monaco = runtime.getMonacoRuntime(
      document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    )
    model = monaco.editor.createModel(props.content, props.language)
    editor = monaco.editor.create(host.value, {
      model,
      ariaLabel: props.path,
      automaticLayout: true,
      readOnly: props.readonly,
      minimap: { enabled: false },
      fontFamily: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      fontSize: 13,
      padding: { top: 10 },
      renderLineHighlight: 'all',
      scrollBeyondLastLine: false,
      tabSize: 2,
    })
    highlight = editor.createDecorationsCollection()
    editor.onDidChangeModelContent(() => {
      const text = model?.getValue(undefined, true)
      if (text !== undefined && text !== props.content) emit('edit', text)
    })
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => emit('save'))
    reveal()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    loading.value = false
  }
})

watch(
  () => props.content,
  (content) => {
    if (model && content !== model.getValue(undefined, true)) {
      model.setValue(content)
      reveal()
    }
  },
)
watch(
  () => props.readonly,
  (readOnly) => editor?.updateOptions({ readOnly }),
)
watch(() => props.location, reveal, { flush: 'post' })
onBeforeUnmount(() => {
  disposed = true
  editor?.dispose()
  model?.dispose()
})
</script>

<template>
  <div class="source-editor">
    <div ref="host" class="source-editor-host monaco-widget-overflow-host" />
    <p v-if="error || loading" class="source-editor-status" role="status">
      {{ error || t('loadingEditor') }}
    </p>
  </div>
</template>

<style scoped>
.source-editor {
  position: relative;
  flex: 1;
  min-height: 24rem;
}

.source-editor-host {
  position: absolute;
  inset: 0;
}

.source-editor-status {
  position: relative;
  margin: 1rem;
  pointer-events: none;
}

.source-editor :deep(.project-source-highlight) {
  background: var(--accent-soft);
}
</style>
