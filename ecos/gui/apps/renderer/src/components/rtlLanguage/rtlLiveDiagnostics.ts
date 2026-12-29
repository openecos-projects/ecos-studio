import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { watch } from 'vue'
import { useI18n } from '@/i18n'
import type { RtlEditorBridge, RtlIssue } from './rtlTypes'

const owner = 'ecos-rtl-live'
const captions = {
  'blocking-clocked': 'frontendRtlBlockingClocked',
  'nonblocking-comb': 'frontendRtlNonblockingComb',
  'self-assign': 'frontendRtlSelfAssign',
  'wide-expression': 'frontendRtlWideExpression',
  'many-loads': 'frontendRtlManyLoads',
} as const

export function isRtlWarning(issue: RtlIssue) {
  return issue.code !== 'wide-expression' && issue.code !== 'many-loads'
}

export function attachRtlDiagnostics(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  bridge: RtlEditorBridge,
  t: ReturnType<typeof useI18n>['t'],
): Monaco.IDisposable {
  const { locale } = useI18n()
  const hints = editor.createDecorationsCollection()
  let marked: Monaco.editor.ITextModel | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let disposed = false

  function clear(keepVisible = false) {
    generation++
    clearTimeout(timer)
    if (keepVisible || !marked) return
    if (!marked.isDisposed()) monaco.editor.setModelMarkers(marked, owner, [])
    marked = undefined
    hints.clear()
    bridge.diagnostics?.([])
  }

  function show(model: Monaco.editor.ITextModel, issues: RtlIssue[]) {
    const lines = new Map<number, RtlIssue>()
    const markers = issues.map((issue) => {
      const previous = lines.get(issue.line)
      if (!previous || (!isRtlWarning(previous) && isRtlWarning(issue)))
        lines.set(issue.line, issue)
      return {
        severity: isRtlWarning(issue)
          ? monaco.MarkerSeverity.Warning
          : monaco.MarkerSeverity.Info,
        message: t(captions[issue.code], { count: issue.count ?? 0 }),
        startLineNumber: issue.line,
        endLineNumber: issue.line,
        startColumn: issue.column,
        endColumn: issue.endColumn,
        source: 'RTL',
      }
    })
    marked = model
    monaco.editor.setModelMarkers(model, owner, markers)
    // View-only injected text leaves the real line and its final cursor stop intact.
    hints.set(
      Array.from(lines.values(), (issue) => {
        const end = model.getLineMaxColumn(issue.line)
        const key = captions[issue.code]
        const params = { count: issue.count ?? 0 }
        return {
          range: new monaco.Range(issue.line, end, issue.line, end),
          options: {
            showIfCollapsed: true,
            hoverMessage: { value: t(key, params), isTrusted: false },
            after: {
              content: '  ' + t(`${key}Short`, params),
              inlineClassName: isRtlWarning(issue) ? 'rtl-live-warning' : 'rtl-live-info',
              cursorStops: monaco.editor.InjectedTextCursorStops.Left,
            },
          },
        }
      }),
    )
    bridge.diagnostics?.(issues)
  }

  function schedule(keepVisible = false) {
    clear(keepVisible)
    const model = editor.getModel()
    if (
      disposed ||
      !model ||
      model.isDisposed() ||
      !['verilog', 'systemverilog'].includes(model.getLanguageId())
    )
      return
    const generationAtStart = generation
    timer = setTimeout(async () => {
      const path = bridge.path()
      if (
        !path ||
        editor.getOption(monaco.editor.EditorOption.readOnly) ||
        model.isDisposed()
      )
        return
      const version = model.getVersionId()
      const current = () =>
        generation === generationAtStart &&
        editor.getModel() === model &&
        !model.isDisposed() &&
        model.getVersionId() === version &&
        bridge.path() === path
      let issues: RtlIssue[] | undefined
      try {
        issues = (await bridge.query({ kind: 'diagnostics', path, line: 1, column: 1 }))
          .issues
      } catch (error) {
        if (current()) {
          console.error('RTL diagnostics failed', error)
          bridge.message(t('frontendRtlQueryFailed'))
        }
        return
      }
      if (current() && issues) show(model, issues)
    }, 550)
  }

  const reset = () => schedule()
  const stop = watch([locale, () => bridge.path()], reset, { immediate: true })
  const subscriptions = [
    editor.onDidChangeModelContent(reset),
    editor.onDidChangeModel(reset),
    editor.onDidChangeModelLanguage(reset),
    // Jumping from the issue count focuses the editor. Keep all targets available
    // until their replacements arrive, even when jumping repeatedly.
    editor.onDidFocusEditorText(() => schedule(true)),
    editor.onDidChangeConfiguration((event) => {
      if (event.hasChanged(monaco.editor.EditorOption.readOnly)) schedule()
    }),
    editor.onDidDispose(dispose),
  ]
  function dispose() {
    if (disposed) return
    disposed = true
    stop()
    subscriptions.forEach((item) => item.dispose())
    clear()
  }
  return { dispose }
}
