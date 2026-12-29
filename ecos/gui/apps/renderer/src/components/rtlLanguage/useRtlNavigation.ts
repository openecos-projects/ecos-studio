import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { RtlHistory } from './rtlHistory'
import { useI18n } from '@/i18n'
import { attachRtlDiagnostics } from './rtlLiveDiagnostics'
import { attachRtlMonaco } from './rtlMonaco'
import { RtlService, type RtlSources } from './rtlService'
import type { RtlDocument, RtlEditorBridge, RtlIssue, RtlLocation } from './rtlTypes'

interface NavigationContext {
  root?: string
  sources(): RtlSources | undefined
  path(): string | undefined
  drafts: ReadonlyMap<string, { dirty: boolean; content: string }>
  open(target: RtlLocation): void
}

export function useRtlNavigation(context: NavigationContext) {
  const { t } = useI18n()
  const issues = shallowRef<RtlIssue[]>([])
  const history = reactive(new RtlHistory())
  const peek = shallowRef<{
    mode: 'definition' | 'references'
    locations: RtlLocation[]
    documents: readonly RtlDocument[]
  }>()
  const loading = ref(false)
  const partial = ref(false)
  const notice = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  let editor: Monaco.editor.IStandaloneCodeEditor | undefined
  const bindings: Monaco.IDisposable[] = []
  const service = new RtlService(context.root, (busy, incomplete) => {
    loading.value = busy
    partial.value = incomplete
  })

  function message(text: string) {
    clearTimeout(timer)
    notice.value = text
    timer = setTimeout(() => {
      notice.value = ''
    }, 3500)
  }

  function cursor(): RtlLocation | undefined {
    const path = context.path()
    const position = editor?.getPosition()
    if (!path || !position) return
    const { lineNumber: line, column } = position
    return { path, line, column, endColumn: column }
  }

  function closePeek() {
    peek.value = undefined
    editor?.focus()
  }

  function navigate(target: RtlLocation) {
    const origin = cursor()
    if (!origin) return
    if (
      origin.path !== target.path ||
      origin.line !== target.line ||
      origin.column !== target.column
    )
      history.record(origin)
    closePeek()
    context.open(target)
  }

  function move(direction: -1 | 1) {
    const origin = cursor()
    if (!origin) return
    const target = history.move(direction, origin)
    if (target) {
      closePeek()
      context.open(target)
    }
  }

  function attach(monaco: typeof Monaco, instance: Monaco.editor.IStandaloneCodeEditor) {
    editor = instance
    const bridge: RtlEditorBridge = {
      diagnostics(items) {
        issues.value = items
      },
      path: context.path,
      async query(request) {
        const sources = context.sources()
        if (!sources || !editor) return {}
        return service.query(request, sources, context.drafts, editor.getValue())
      },
      navigate,
      preview(mode, locations) {
        peek.value = { mode, locations, documents: service.documents }
      },
      history: move,
      message,
    }
    bindings.push(
      attachRtlMonaco(monaco, instance, bridge),
      attachRtlDiagnostics(monaco, instance, bridge, t),
    )
  }

  function invalidate() {
    clearTimeout(timer)
    notice.value = ''
    peek.value = undefined
    service.reset()
  }

  function detach() {
    bindings.splice(0).forEach((binding) => binding.dispose())
    issues.value = []
    editor = undefined
    invalidate()
  }

  watch(context.sources, () => {
    history.clear()
    invalidate()
  })
  // Source links may have been edited in another application while Studio
  // was in the background. Keep the cursor stacks and refresh on demand.
  onMounted(() => window.addEventListener('focus', invalidate))
  onBeforeUnmount(() => {
    window.removeEventListener('focus', invalidate)
    detach()
  })
  return {
    issues,
    attach,
    detach,
    invalidate,
    history,
    move,
    peek,
    navigate,
    closePeek,
    notice,
    loading,
    partial,
  }
}
